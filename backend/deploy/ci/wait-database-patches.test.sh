#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$SCRIPT_DIR/wait-database-patches.sh"

fail() {
    echo "FAIL: $*" >&2
    exit 1
}

bash -n "$SCRIPT" || fail "wait-database-patches.sh must be syntactically valid bash"
[[ -x "$SCRIPT" ]] || fail "wait-database-patches.sh must be executable"

TMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TMP_ROOT"' EXIT

FAKE_GH="$TMP_ROOT/gh"
STATE_DIR="$TMP_ROOT/state"
mkdir -p "$STATE_DIR"

# A fake `gh` CLI, driven entirely by environment variables and a per-run
# call-counter state file, so each test scenario below can script exactly
# what the real GitHub API/CLI would have returned across successive polls.
#
# It also enforces the query-shape contract the real script must uphold:
#   - the primary `workflows/database-patches.yml/runs?...` lookup URL must
#     contain both `head_sha=$HEAD_SHA` and `branch=$REF_NAME` (a preview run
#     for the same SHA must not satisfy a main gate, and vice versa);
#   - the fallback `gh run list ... --jq` expression must filter on
#     `$HEAD_SHA` (a stale/different-commit run must not satisfy the gate).
# A caller that drops either check gets exit 99 from the shim, which every
# scenario below turns into an empty/garbage lookup and a scenario failure.
cat >"$FAKE_GH" <<'FAKE_GH_EOF'
#!/usr/bin/env bash
set -euo pipefail

state_dir="${FAKE_GH_STATE_DIR:?FAKE_GH_STATE_DIR is required}"

cmd="${1:-}"; shift || true

case "$cmd" in
    api)
        endpoint="${1:-}"; shift || true
        case "$endpoint" in
            */compare/*)
                [[ "${COMPARE_FAIL:-0}" == 1 ]] && exit 1
                if [[ -n "${CHANGED_FILES:-}" ]]; then
                    printf '%s\n' "${CHANGED_FILES}"
                fi
                ;;
            */actions/workflows/database-patches.yml/runs)
                flags=" $* "
                cutoff_pattern=' -f created=([<>])([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z) '
                if [[ "$flags" != *" --method GET "* || "$flags" != *" -f branch=$REF_NAME "* ||
                      "$flags" == *" -f event="* ||
                      "$flags" != *" --paginate "* || ! "$flags" =~ $cutoff_pattern ]]; then
                    echo "fake gh: history lookup must scope runs by branch and creation time without filtering events" >&2
                    exit 99
                fi
                cutoff_operator="${BASH_REMATCH[1]}"
                cutoff_time="${BASH_REMATCH[2]}"
                counter_file="$state_dir/history_calls"
                count=0
                [[ -f "$counter_file" ]] && count="$(cat "$counter_file")"
                count=$((count + 1))
                echo "$count" >"$counter_file"
                if (( count <= ${PREVIOUS_FAILURES:-0} )); then
                    exit 1
                fi
                while [[ "$1" != --jq ]]; do
                    shift
                done
                empty_history='{"workflow_runs":[]}'
                history_json="${PREVIOUS_RUNS_JSON:-$empty_history}"
                if [[ "$flags" == *" -f status=completed "* ]]; then
                    history_json="$(/usr/bin/jq '.workflow_runs |= map(select(.status == "completed"))' <<<"$history_json")"
                fi
                history_json="$(/usr/bin/jq --arg branch "$REF_NAME" --arg op "$cutoff_operator" --arg time "$cutoff_time" '
                    .workflow_runs |= map(select(
                        (.head_branch // $branch) == $branch and
                        (if $op == "<" then .created_at < $time else .created_at > $time end)
                    ))
                ' <<<"$history_json")"
                /usr/bin/jq -r "$2" <<<"$history_json"
                ;;
            */actions/workflows/database-patches.yml/runs\?*)
                [[ "${PRIMARY_FAIL:-0}" == 1 ]] && exit 1
                if [[ -n "${HEAD_SHA:-}" && "$endpoint" != *"head_sha=$HEAD_SHA"* ]]; then
                    echo "fake gh: primary lookup URL missing head_sha=$HEAD_SHA: $endpoint" >&2
                    exit 99
                fi
                if [[ -n "${REF_NAME:-}" && "$endpoint" != *"branch=$REF_NAME"* ]]; then
                    echo "fake gh: primary lookup URL missing branch=$REF_NAME: $endpoint" >&2
                    exit 99
                fi
                if [[ -n "${RUNS_PRIMARY:-}" ]]; then
                    printf '%s\n' "${RUNS_PRIMARY}"
                fi
                ;;
            */actions/runs/*/jobs*)
                # Must precede the generic */actions/runs/* case, which would
                # otherwise swallow this endpoint. Serves a RAW jobs payload and
                # applies the script's own --jq filter with real jq, so the
                # script's name/conclusion extraction is genuinely exercised.
                id="${endpoint#*/actions/runs/}"
                id="${id%%/*}"
                counter_file="$state_dir/jobs_calls_$id"
                count=0
                [[ -f "$counter_file" ]] && count="$(cat "$counter_file")"
                count=$((count + 1))
                echo "$count" >"$counter_file"

                fail_always_var="JOBS_FAIL_ALWAYS_$id"
                [[ "${!fail_always_var:-0}" == 1 ]] && exit 1
                fail_until_var="JOBS_FAIL_UNTIL_$id"
                fail_until="${!fail_until_var:-0}"
                if (( count <= fail_until )); then
                    exit 1
                fi

                json_var="JOBS_JSON_$id"
                if [[ -z "${!json_var:-}" ]]; then
                    echo "fake gh: no JOBS_JSON_$id fixture for $endpoint" >&2
                    exit 98
                fi
                jq_expr=""
                args=("$@")
                for ((i = 0; i < ${#args[@]}; i++)); do
                    if [[ "${args[$i]}" == "--jq" ]]; then
                        jq_expr="${args[$((i + 1))]:-}"
                    fi
                done
                if [[ -n "$jq_expr" ]]; then
                    printf '%s' "${!json_var}" | /usr/bin/jq -r "$jq_expr"
                else
                    printf '%s' "${!json_var}"
                fi
                ;;
            */actions/runs/*)
                id="${endpoint##*/actions/runs/}"
                if [[ "$*" == '--jq .created_at // empty' ]]; then
                    created_var="RUN_CREATED_AT_$id"
                    printf '%s' "${!created_var:-}"
                    exit 0
                fi
                counter_file="$state_dir/calls_$id"
                count=0
                [[ -f "$counter_file" ]] && count="$(cat "$counter_file")"
                count=$((count + 1))
                echo "$count" >"$counter_file"

                fail_until_var="RUN_STATUS_FAIL_UNTIL_$id"
                fail_until="${!fail_until_var:-0}"
                if (( count <= fail_until )); then
                    exit 1
                fi

                seq_var="RUN_STATUS_SEQUENCE_$id"
                seq="${!seq_var:-completed:success}"
                IFS='|' read -r -a stages <<<"$seq"
                idx=$((count - 1))
                if (( idx >= ${#stages[@]} )); then
                    idx=$((${#stages[@]} - 1))
                fi
                stage="${stages[$idx]}"
                printf '%s %s\n' "${stage%%:*}" "${stage#*:}"
                ;;
            *)
                echo "fake gh: unhandled api endpoint: $endpoint" >&2
                exit 2
                ;;
        esac
        ;;
    run)
        sub="${1:-}"; shift || true
        case "$sub" in
            list)
                [[ "${FALLBACK_FAIL:-0}" == 1 ]] && exit 1
                jq_expr=""
                args=("$@")
                for ((i = 0; i < ${#args[@]}; i++)); do
                    if [[ "${args[$i]}" == "--jq" ]]; then
                        jq_expr="${args[$((i + 1))]:-}"
                    fi
                done
                if [[ -n "${HEAD_SHA:-}" && "$jq_expr" != *"$HEAD_SHA"* ]]; then
                    echo "fake gh: run list --jq missing HEAD_SHA=$HEAD_SHA: $jq_expr" >&2
                    exit 99
                fi
                if [[ -n "${RUNS_FALLBACK:-}" ]]; then
                    printf '%s\n' "${RUNS_FALLBACK}"
                fi
                ;;
            *)
                echo "fake gh: unhandled run subcommand: $sub" >&2
                exit 2
                ;;
        esac
        ;;
    *)
        echo "fake gh: unhandled command: $cmd" >&2
        exit 2
        ;;
esac
FAKE_GH_EOF
chmod 700 "$FAKE_GH"

ZERO_SHA="0000000000000000000000000000000000000000"
BEFORE_SHA_FIXTURE="1111111111111111111111111111111111111111"
HEAD_SHA_FIXTURE="2222222222222222222222222222222222222222"

# run_script [calls_dir]
# Optionally takes an explicit call-counter directory so a scenario can
# inspect how many times a given run id's status was polled afterward. When
# omitted, a fresh one is created and discarded (its contents don't matter).
# Note: a caller that needs to inspect the directory MUST pass it in rather
# than have run_script report it back, since `out="$(run_script)"` runs this
# function in a subshell — any variable it assigned would not propagate to
# the caller.
run_script() {
    local calls_dir="${1:-}"
    if [[ -z "$calls_dir" ]]; then
        calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
    fi
    env \
        GH_BIN="$FAKE_GH" \
        FAKE_GH_STATE_DIR="$calls_dir" \
        GH_TOKEN=fake-token \
        GITHUB_REPOSITORY="acme/widgets" \
        HEAD_SHA="$HEAD_SHA_FIXTURE" \
        REF_NAME="${REF_NAME:-main}" \
        BEFORE_SHA="${BEFORE_SHA:-$BEFORE_SHA_FIXTURE}" \
        POLL_SECONDS="${POLL_SECONDS:-0}" \
        APPEAR_TIMEOUT_SECONDS="${APPEAR_TIMEOUT_SECONDS:-0}" \
        COMPLETE_TIMEOUT_SECONDS="${COMPLETE_TIMEOUT_SECONDS:-3600}" \
        CHANGED_FILES="${CHANGED_FILES:-}" \
        COMPARE_FAIL="${COMPARE_FAIL:-0}" \
        RUNS_PRIMARY="${RUNS_PRIMARY:-}" \
        PRIMARY_FAIL="${PRIMARY_FAIL:-0}" \
        RUNS_FALLBACK="${RUNS_FALLBACK:-}" \
        FALLBACK_FAIL="${FALLBACK_FAIL:-0}" \
        REQUIRED_JOB_NAME="${REQUIRED_JOB_NAME:-}" \
        bash "$SCRIPT"
}

reset_scenario_env() {
    unset BEFORE_SHA POLL_SECONDS APPEAR_TIMEOUT_SECONDS COMPLETE_TIMEOUT_SECONDS
    unset CHANGED_FILES COMPARE_FAIL RUNS_PRIMARY PRIMARY_FAIL RUNS_FALLBACK FALLBACK_FAIL
    unset REF_NAME REQUIRED_JOB_NAME PREVIOUS_RUNS_JSON PREVIOUS_FAILURES
    for name in $(compgen -v | grep -E '^RUN_STATUS_SEQUENCE_|^RUN_STATUS_FAIL_UNTIL_|^RUN_CREATED_AT_|^JOBS_JSON_|^JOBS_FAIL_' || true); do
        unset "$name"
    done
}

# --- Scenario 1: no run + expected=no -> exit 0 fast, no prisma changes. ---
reset_scenario_env
CHANGED_FILES=$'backend/src/foo.ts\nREADME.md'
RUNS_PRIMARY=""
RUNS_FALLBACK=""
out="$(run_script)" || fail "scenario 1: expected exit 0 (no run expected) but the script failed: $out"
grep -Fq "No Database Patches run for $HEAD_SHA_FIXTURE" <<<"$out" \
    || fail "scenario 1: expected the no-run-expected message, got: $out"

# --- Scenario 2: no run + expected=yes -> exit 1 after the appear timeout. ---
reset_scenario_env
CHANGED_FILES=$'backend/prisma/migrations/20260903_x/migration.sql'
RUNS_PRIMARY=""
RUNS_FALLBACK=""
APPEAR_TIMEOUT_SECONDS=0
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 2: expected exit 1 when a required run never appears, got exit $status: $out"
grep -Fq '::error::' <<<"$out" || fail "scenario 2: expected an ::error:: annotation, got: $out"

# --- Scenario 3: run in_progress then success across two polls -> exit 0. ---
reset_scenario_env
RUNS_PRIMARY="101 in_progress -"
export RUN_STATUS_SEQUENCE_101="in_progress:-|completed:success"
out="$(run_script)" || fail "scenario 3: expected exit 0 once the run completes successfully: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 3: expected the success message, got: $out"

# --- Scenario 4: run completed with failure -> exit 1. ---
reset_scenario_env
RUNS_PRIMARY="102 completed failure"
export RUN_STATUS_SEQUENCE_102="completed:failure"
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 4: expected exit 1 for a failed run, got exit $status: $out"
grep -Fq '::error::Database Patches run 102 concluded failure' <<<"$out" \
    || fail "scenario 4: expected a concluded-failure error message, got: $out"

# --- Scenario 5: primary lookup empty, fallback finds the run -> waits on it. ---
reset_scenario_env
RUNS_PRIMARY=""
RUNS_FALLBACK="103 completed success"
export RUN_STATUS_SEQUENCE_103="completed:success"
out="$(run_script)" || fail "scenario 5: expected exit 0 once the fallback-found run succeeds: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 5: expected the success message from the fallback-found run, got: $out"

# --- Scenario 6: unknown BEFORE_SHA (zeros) + no run -> exit 0 with a warning. ---
reset_scenario_env
BEFORE_SHA="$ZERO_SHA"
RUNS_PRIMARY=""
RUNS_FALLBACK=""
APPEAR_TIMEOUT_SECONDS=0
out="$(run_script)" || fail "scenario 6: expected exit 0 when BEFORE_SHA is unknown and no run appears: $out"
grep -Fq '::warning::' <<<"$out" \
    || fail "scenario 6: expected a ::warning:: annotation, got: $out"

# --- Scenario 7: run never completes -> exit 1 once COMPLETE_TIMEOUT_SECONDS
#     elapses. Also guards against POLL_SECONDS spinning without advancing
#     elapsed time. (Mutation check performed separately: changing this
#     branch's `exit 1` to `exit 0` must fail this scenario.)
reset_scenario_env
RUNS_PRIMARY="201 in_progress -"
export RUN_STATUS_SEQUENCE_201="in_progress:-"
POLL_SECONDS=1
COMPLETE_TIMEOUT_SECONDS=1
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 7: expected exit 1 once the complete-timeout elapses, got exit $status: $out"
grep -Fq 'timed out waiting' <<<"$out" \
    || fail "scenario 7: expected 'timed out waiting' in the output, got: $out"

# --- Scenario 8: a transient run-status lookup failure must not fail the
#     gate — the script must keep polling until the run is actually
#     completed. The shim fails the first 2 lookups for run 301, then
#     succeeds; the run's own status sequence only reaches "completed
#     success" once (default), so success is verifiable as having taken at
#     least 3 calls (2 failures + 1 real success), not been synthesized
#     from the failure branch itself. (Mutation check performed separately:
#     changing `|| echo "unknown -"` to `|| echo "completed success"` must
#     fail this scenario.)
reset_scenario_env
RUNS_PRIMARY="301 in_progress -"
export RUN_STATUS_FAIL_UNTIL_301=2
POLL_SECONDS=1
scenario8_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
out="$(run_script "$scenario8_calls_dir")" || fail "scenario 8: expected exit 0 once the transient status-lookup failures clear: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 8: expected the success message, got: $out"
calls_file="$scenario8_calls_dir/calls_301"
[[ -f "$calls_file" ]] || fail "scenario 8: expected a call-count file for run 301"
call_count="$(cat "$calls_file")"
(( call_count >= 3 )) \
    || fail "scenario 8: expected at least 3 status lookups (2 transient failures + 1 success), got $call_count"

# --- Scenario 9: primary lookup is scoped by both head_sha and branch — the
#     shared shim (see above) rejects any call missing either, so this
#     scenario just needs to succeed normally to prove the real script sends
#     both. (Mutation checks performed separately on the script's query
#     string and jq filter — see scenario 10 and the implementer's report.)
reset_scenario_env
RUNS_PRIMARY="401 completed success"
export RUN_STATUS_SEQUENCE_401="completed:success"
out="$(run_script)" || fail "scenario 9: expected exit 0 with a correctly head_sha+branch scoped primary URL: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 9: expected the success message, got: $out"

# --- Scenario 10: fallback `gh run list --jq` must filter on $HEAD_SHA —
#     same shared-shim mechanism, exercised via the fallback path (empty
#     primary lookup).
reset_scenario_env
RUNS_PRIMARY=""
RUNS_FALLBACK="501 completed success"
export RUN_STATUS_SEQUENCE_501="completed:success"
out="$(run_script)" || fail "scenario 10: expected exit 0 with a correctly HEAD_SHA-filtered fallback lookup: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 10: expected the success message, got: $out"

# --- BJJ-484: REQUIRED_JOB_NAME. A run can conclude "success" while the job
#     that patches this backend's database was skipped. The fixtures are raw
#     GitHub job payloads. The fake gh applies the script's --jq with real jq.
REQUIRED_JOB="apply production database patches"

jobs_json() {
    # jobs_json <name:conclusion>...  ->  {"jobs":[{"name":..,"conclusion":..},..]}
    local entry first=true out='{"jobs":['
    for entry in "$@"; do
        [[ "$first" == true ]] || out+=','
        first=false
        out+="{\"name\":\"${entry%%:*}\",\"conclusion\":\"${entry#*:}\",\"status\":\"completed\"}"
    done
    printf '%s]}' "$out"
}

# --- Scenario 11: required job succeeded -> exit 0 (the permitting direction).
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY="601 completed success"
export RUN_STATUS_SEQUENCE_601="completed:success"
export JOBS_JSON_601
JOBS_JSON_601="$(jobs_json "apply production database patches:success")"
out="$(run_script)" || fail "scenario 11: expected exit 0 when the required job succeeded: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 11: expected the success message, got: $out"

# --- Scenario 12: run success but main's production patch job skipped -> exit 1.
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY="602 completed success"
export RUN_STATUS_SEQUENCE_602="completed:success"
export JOBS_JSON_602
JOBS_JSON_602="$(jobs_json "apply production database patches:skipped")"
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 12: expected exit 1 for a skipped required job, got exit $status: $out"
grep -Fq '::error::Database Patches run 602' <<<"$out" \
    || fail "scenario 12: expected an error naming run 602, got: $out"
grep -Fq "job 'apply production database patches' is skipped" <<<"$out" \
    || fail "scenario 12: expected the job name and skipped conclusion, got: $out"
grep -Fq 'https://github.com/acme/widgets/actions/runs/602' <<<"$out" \
    || fail "scenario 12: expected the run URL, got: $out"
grep -Fq 'did not patch the database this backend uses' <<<"$out" \
    || fail "scenario 12: expected the wrong-database explanation, got: $out"
if grep -Fq 'Database Patches run(s) succeeded' <<<"$out"; then
    fail "scenario 12: a skipped required job must not print the success message: $out"
fi

# --- Scenario 13: run success but required job absent from the jobs list.
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY="603 completed success"
export RUN_STATUS_SEQUENCE_603="completed:success"
export JOBS_JSON_603
JOBS_JSON_603="$(jobs_json "apply dev database patches:success")"
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 13: expected exit 1 for a missing required job, got exit $status: $out"
grep -Fq "job 'apply production database patches' is missing" <<<"$out" \
    || fail "scenario 13: expected the job to be reported missing, got: $out"

# --- Scenario 13b: preview accepts the dev patch job with production skipped.
reset_scenario_env
REF_NAME="preview"
export REQUIRED_JOB_NAME="apply dev database patches"
RUNS_PRIMARY="604 completed success"
export RUN_STATUS_SEQUENCE_604="completed:success"
export JOBS_JSON_604
JOBS_JSON_604="$(jobs_json "$REQUIRED_JOB_NAME:success" "$REQUIRED_JOB:skipped")"
out="$(run_script)" || fail "scenario 13b: expected exit 0 for preview when the dev job succeeded: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 13b: expected the success message, got: $out"

# --- Scenario 13b (negative): preview rejects a successful run for the wrong database.
JOBS_JSON_604="$(jobs_json "$REQUIRED_JOB:success" "$REQUIRED_JOB_NAME:skipped")"
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 13b: expected exit 1 when only a different job succeeded, got exit $status: $out"
grep -Fq "job '$REQUIRED_JOB_NAME' is skipped" <<<"$out" \
    || fail "scenario 13b: expected the skipped required job, got: $out"

# --- Scenario 13c: required job failed -> exit 1 naming the conclusion.
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY="605 completed success"
export RUN_STATUS_SEQUENCE_605="completed:success"
export JOBS_JSON_605
JOBS_JSON_605="$(jobs_json "apply production database patches:failure")"
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 13c: expected exit 1 for a failed required job, got exit $status: $out"
grep -Fq "is failure" <<<"$out" || fail "scenario 13c: expected the failure conclusion, got: $out"

# --- Scenario 13d: two runs for the commit; the second one skipped the
#     required job -> exit 1 (every run is checked, not just the first).
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY=$'606 completed success\n607 completed success'
export RUN_STATUS_SEQUENCE_606="completed:success"
export RUN_STATUS_SEQUENCE_607="completed:success"
export JOBS_JSON_606 JOBS_JSON_607
JOBS_JSON_606="$(jobs_json "apply production database patches:success")"
JOBS_JSON_607="$(jobs_json "apply production database patches:skipped")"
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 13d: expected exit 1 when any run skipped the required job, got exit $status: $out"
grep -Fq '::error::Database Patches run 607' <<<"$out" \
    || fail "scenario 13d: expected the error to name run 607, got: $out"

# --- Scenario 14: a transient jobs lookup failure is retried, not read as
#     "missing" -> exit 0, after at least 3 lookups (2 failures + 1 success).
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY="608 completed success"
export RUN_STATUS_SEQUENCE_608="completed:success"
export JOBS_JSON_608 JOBS_FAIL_UNTIL_608=2
JOBS_JSON_608="$(jobs_json "apply production database patches:success")"
scenario14_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
out="$(run_script "$scenario14_calls_dir")" || fail "scenario 14: expected exit 0 once the transient jobs lookup failures clear: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 14: expected the success message, got: $out"
call_count="$(cat "$scenario14_calls_dir/jobs_calls_608")"
(( call_count == 3 )) || fail "scenario 14: expected exactly 3 jobs lookups (2 transient failures + 1 success), got $call_count"

# --- Scenario 15: the jobs lookup never recovers -> fail closed with a
#     distinct error after 5 attempts, never a "missing"/"skipped" pass.
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY="609 completed success"
export RUN_STATUS_SEQUENCE_609="completed:success"
export JOBS_FAIL_ALWAYS_609=1
scenario15_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
set +e
out="$(run_script "$scenario15_calls_dir" 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 15: expected exit 1 when jobs can never be read, got exit $status: $out"
grep -Fq 'could not read jobs of run 609' <<<"$out" \
    || fail "scenario 15: expected the 'could not read jobs' error, got: $out"
call_count="$(cat "$scenario15_calls_dir/jobs_calls_609")"
(( call_count == 5 )) || fail "scenario 15: expected exactly 5 jobs lookup attempts, got $call_count"

# --- Scenario 16: REQUIRED_JOB_NAME unset -> the jobs endpoint is never
#     called and a success run passes exactly as before (no fixture is
#     provided, so any jobs call would exit 98 and fail the gate).
reset_scenario_env
RUNS_PRIMARY="610 completed success"
export RUN_STATUS_SEQUENCE_610="completed:success"
scenario16_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
out="$(run_script "$scenario16_calls_dir")" || fail "scenario 16: expected exit 0 with REQUIRED_JOB_NAME unset: $out"
grep -Fq 'Database Patches run(s) succeeded' <<<"$out" \
    || fail "scenario 16: expected the success message, got: $out"
[[ ! -e "$scenario16_calls_dir/jobs_calls_610" ]] \
    || fail "scenario 16: the jobs endpoint must not be called when REQUIRED_JOB_NAME is unset"

# --- Scenario 17: no current or prior run exists, so warn and proceed. ---
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
CHANGED_FILES=$'backend/src/foo.ts'
out="$(run_script)" || fail "scenario 17: expected exit 0 on the no-run path with REQUIRED_JOB_NAME set: $out"
grep -Fq '::warning::No Database Patches run' <<<"$out" \
    || fail "scenario 17: expected an empty-history warning, got: $out"
grep -Fq "No Database Patches run for $HEAD_SHA_FIXTURE" <<<"$out" \
    || fail "scenario 17: expected the no-run-expected message, got: $out"

# --- Scenario 18: a failed run is still reported by the run-level check
#     before any job lookup, even with REQUIRED_JOB_NAME set.
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
RUNS_PRIMARY="611 completed failure"
export RUN_STATUS_SEQUENCE_611="completed:failure"
set +e
out="$(run_script 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || fail "scenario 18: expected exit 1 for a failed run, got exit $status: $out"
grep -Fq '::error::Database Patches run 611 concluded failure' <<<"$out" \
    || fail "scenario 18: expected the run-level failure message, got: $out"

# --- Scenario 19: the previous push's required job succeeded. ---
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
CHANGED_FILES='backend/src/foo.ts'
export PREVIOUS_RUNS_JSON JOBS_JSON_701
PREVIOUS_RUNS_JSON='{"workflow_runs":[{"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"previous","status":"completed","conclusion":"success"}]}'
JOBS_JSON_701="$(jobs_json "$REQUIRED_JOB:success")"
out="$(run_script)" || fail "scenario 19: expected a previous success to allow deployment: $out"
grep -Fq 'Previous Database Patches run 701' <<<"$out" \
    || fail "scenario 19: expected confirmation of the prior push run: $out"
if grep -Fq '::warning::' <<<"$out"; then
    fail "scenario 19: expected no history warning after confirming success: $out"
fi

# --- Scenarios 20 and 21: a failed or cancelled job in the newest eligible
#     run blocks deployment even if an older run succeeded. ---
for conclusion in failure cancelled; do
    reset_scenario_env
    export REQUIRED_JOB_NAME="$REQUIRED_JOB"
    CHANGED_FILES='backend/src/foo.ts'
    export PREVIOUS_RUNS_JSON JOBS_JSON_701 JOBS_JSON_702
    PREVIOUS_RUNS_JSON='{"workflow_runs":[
        {"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"older","status":"completed","conclusion":"success"},
        {"id":702,"created_at":"2026-09-04T12:00:00Z","head_sha":"newer","status":"completed","conclusion":"'"$conclusion"'"}
    ]}'
    JOBS_JSON_701="$(jobs_json "$REQUIRED_JOB:success")"
    JOBS_JSON_702="$(jobs_json "$REQUIRED_JOB:$conclusion")"
    status=0
    out="$(run_script 2>&1)" || status=$?
    [[ "$status" -eq 1 ]] || fail "prior $conclusion: expected exit 1, got exit $status: $out"
    grep -Fq "https://github.com/acme/widgets/actions/runs/702" <<<"$out" \
        || fail "prior $conclusion: expected the latest failed run URL: $out"
    grep -Fq "is $conclusion" <<<"$out" || fail "prior $conclusion: expected the job conclusion: $out"
    grep -Fq 'target=production' <<<"$out" || fail "prior $conclusion: expected production recovery guidance: $out"
done

# --- Scenario 22: skip a newer run with the required job skipped and use
#     the older success. Ignore a same-SHA push appearing in the history. ---
reset_scenario_env
export REQUIRED_JOB_NAME='apply dev database patches'
REF_NAME=preview
CHANGED_FILES='backend/src/foo.ts'
export PREVIOUS_RUNS_JSON JOBS_JSON_701 JOBS_JSON_702
PREVIOUS_RUNS_JSON='{"workflow_runs":[
    {"id":703,"created_at":"2026-09-05T12:00:00Z","head_sha":"'"$HEAD_SHA_FIXTURE"'","event":"push","status":"completed","conclusion":"failure"},
    {"id":702,"created_at":"2026-09-04T12:00:00Z","head_sha":"newer","status":"completed","conclusion":"success"},
    {"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"older","status":"completed","conclusion":"success"}
]}'
JOBS_JSON_702="$(jobs_json "$REQUIRED_JOB_NAME:skipped" "$REQUIRED_JOB:success")"
JOBS_JSON_701="$(jobs_json "$REQUIRED_JOB_NAME:success")"
history_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
out="$(run_script "$history_calls_dir")" || fail "scenario 22: expected to use the older dev success: $out"
grep -Fq 'Previous Database Patches run 701' <<<"$out" || fail "scenario 22: expected the older run: $out"
[[ -f "$history_calls_dir/jobs_calls_702" && ! -e "$history_calls_dir/jobs_calls_703" ]] \
    || fail "scenario 22: expected the skipped job to be inspected and the same SHA to be ignored"

# The same preview history should block once the latest eligible job failed.
JOBS_JSON_702="$(jobs_json "$REQUIRED_JOB_NAME:failure")"
status=0
out="$(run_script 2>&1)" || status=$?
[[ "$status" -eq 1 ]] || fail "scenario 22: expected a failed dev patch to block preview: $out"
grep -Fq 'target=dev' <<<"$out" || fail "scenario 22: expected dev recovery guidance: $out"

# --- Scenario 23: unavailable history warns and proceeds after five attempts. ---
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB" PREVIOUS_FAILURES=5
CHANGED_FILES='backend/src/foo.ts'
history_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
out="$(run_script "$history_calls_dir")" || fail "scenario 23: expected to proceed when history is unavailable: $out"
grep -Fq '::warning::could not list Database Patches runs' <<<"$out" \
    || fail "scenario 23: expected a history lookup warning: $out"
[[ "$(cat "$history_calls_dir/history_calls")" -eq 5 ]] || fail "scenario 23: expected five history lookup attempts"

# --- Scenario 24: replay script changes alone require a same-commit run. ---
reset_scenario_env
CHANGED_FILES='backend/scripts/replay-service-record-patch.sh'
status=0
out="$(run_script 2>&1)" || status=$?
[[ "$status" -eq 1 ]] || fail "scenario 24: expected exit 1 when the replay patch run is missing, got $status: $out"
grep -Fq 'patch trigger paths changed' <<<"$out" || fail "scenario 24: expected the patch trigger error: $out"

# --- Scenario 25: unreadable historical jobs warn after retrying. ---
reset_scenario_env
export REQUIRED_JOB_NAME="$REQUIRED_JOB" JOBS_FAIL_ALWAYS_701=1 PREVIOUS_RUNS_JSON
CHANGED_FILES='backend/src/foo.ts'
PREVIOUS_RUNS_JSON='{"workflow_runs":[{"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"previous","status":"completed","conclusion":"success"}]}'
history_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
out="$(run_script "$history_calls_dir")" || fail "scenario 25: expected to proceed when historical jobs are unavailable: $out"
grep -Fq '::warning::could not read jobs of previous Database Patches run 701' <<<"$out" \
    || fail "scenario 25: expected a historical jobs lookup warning: $out"
[[ "$(cat "$history_calls_dir/jobs_calls_701")" -eq 5 ]] || fail "scenario 25: expected five jobs lookup attempts"

# --- Scenarios 26 and 27: a cancelled run blocks even without an executed patch job. ---
for job_conclusion in missing skipped; do
    reset_scenario_env
    export REQUIRED_JOB_NAME="$REQUIRED_JOB"
    CHANGED_FILES='backend/src/foo.ts'
    export PREVIOUS_RUNS_JSON JOBS_JSON_701 JOBS_JSON_702
    PREVIOUS_RUNS_JSON='{"workflow_runs":[
        {"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"older","status":"completed","conclusion":"success"},
        {"id":702,"created_at":"2026-09-04T12:00:00Z","head_sha":"newer","status":"completed","conclusion":"cancelled"}
    ]}'
    JOBS_JSON_701="$(jobs_json "$REQUIRED_JOB:success")"
    JOBS_JSON_702='{"total_count":0,"jobs":[]}'
    if [[ "$job_conclusion" == skipped ]]; then
        JOBS_JSON_702="$(jobs_json "$REQUIRED_JOB:skipped")"
    fi
    status=0
    out="$(run_script 2>&1)" || status=$?
    [[ "$status" -eq 1 ]] || fail "cancelled run with $job_conclusion job: expected exit 1, got exit $status: $out"
    grep -Fq "https://github.com/acme/widgets/actions/runs/702" <<<"$out" \
        || fail "cancelled run with $job_conclusion job: expected the latest run URL: $out"
    grep -Fq "job '$REQUIRED_JOB' is $job_conclusion" <<<"$out" \
        || fail "cancelled run with $job_conclusion job: expected the job conclusion: $out"
    grep -Fq 'run concluded cancelled' <<<"$out" \
        || fail "cancelled run with $job_conclusion job: expected the run conclusion: $out"
    grep -Fq 'Re-run this Database Patches run or dispatch Database Patches on main with target=production' <<<"$out" \
        || fail "cancelled run with $job_conclusion job: expected recovery guidance: $out"
done

# --- Scenario 28: a successful run with no target job falls back to the older success,
#     whether its conclusion was available at lookup or returned by polling. ---
for run_status in completed in_progress; do
    reset_scenario_env
    export REQUIRED_JOB_NAME="$REQUIRED_JOB"
    CHANGED_FILES='backend/src/foo.ts'
    export PREVIOUS_RUNS_JSON JOBS_JSON_701 JOBS_JSON_702
    listed_conclusion='"success"'
    if [[ "$run_status" == in_progress ]]; then
        listed_conclusion=null
        export RUN_STATUS_SEQUENCE_702="in_progress:-|completed:success"
    fi
    PREVIOUS_RUNS_JSON='{"workflow_runs":[
        {"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"older","status":"completed","conclusion":"success"},
        {"id":702,"created_at":"2026-09-04T12:00:00Z","head_sha":"newer","status":"'"$run_status"'","conclusion":'"$listed_conclusion"'}
    ]}'
    JOBS_JSON_701="$(jobs_json "$REQUIRED_JOB:success")"
    JOBS_JSON_702='{"total_count":0,"jobs":[]}'
    out="$(run_script 2>&1)" || fail "scenario 28 ($run_status): expected exit 0 after skipping the run without the target job: $out"
    grep -Fq "Previous Database Patches run 701 confirmed" <<<"$out" \
        || fail "scenario 28 ($run_status): expected confirmation of the older success: $out"
done

# --- Scenarios 29 and 30: wait for the latest in-progress run, then use its result. ---
for run_conclusion in success failure; do
    reset_scenario_env
    export REQUIRED_JOB_NAME="$REQUIRED_JOB"
    CHANGED_FILES='backend/src/foo.ts'
    export PREVIOUS_RUNS_JSON JOBS_JSON_701 JOBS_JSON_702
    PREVIOUS_RUNS_JSON='{"workflow_runs":[
        {"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"older","status":"completed","conclusion":"success"},
        {"id":702,"created_at":"2026-09-04T12:00:00Z","head_sha":"newer","status":"in_progress","conclusion":null}
    ]}'
    JOBS_JSON_701="$(jobs_json "$REQUIRED_JOB:success")"
    JOBS_JSON_702="$(jobs_json "$REQUIRED_JOB:$run_conclusion")"
    export RUN_STATUS_SEQUENCE_702="in_progress:-|completed:$run_conclusion"
    history_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
    status=0
    out="$(run_script "$history_calls_dir" 2>&1)" || status=$?
    if [[ "$run_conclusion" == success ]]; then
        [[ "$status" -eq 0 ]] || fail "unfinished run succeeded: expected exit 0, got exit $status: $out"
        grep -Fq "Previous Database Patches run 702 confirmed" <<<"$out" \
            || fail "unfinished run succeeded: expected confirmation of the latest run: $out"
    else
        [[ "$status" -eq 1 ]] || fail "unfinished run failed: expected exit 1, got exit $status: $out"
        grep -Fq "job '$REQUIRED_JOB' is failure" <<<"$out" \
            || fail "unfinished run failed: expected the failure from the latest run: $out"
    fi
    [[ -f "$history_calls_dir/calls_702" && "$(cat "$history_calls_dir/calls_702")" -eq 2 ]] \
        || fail "unfinished run $run_conclusion: expected two status polls: $out"
    [[ ! -e "$history_calls_dir/jobs_calls_701" ]] \
        || fail "unfinished run $run_conclusion: expected the older run to be ignored: $out"
done

# A dispatch can repair a failed push from another commit or from HEAD.
# The required job depends on the branch, even when both runs are successful.
for branch in main preview; do
    for dispatch_sha in newer "$HEAD_SHA_FIXTURE"; do
        reset_scenario_env
        REF_NAME="$branch"
        export REQUIRED_JOB_NAME="$REQUIRED_JOB"
        other_job='apply dev database patches'
        if [[ "$branch" == preview ]]; then
            REQUIRED_JOB_NAME='apply dev database patches'
            other_job="$REQUIRED_JOB"
        fi
        CHANGED_FILES='backend/scripts/run-prisma-db-execute.sh'
        export PREVIOUS_RUNS_JSON JOBS_JSON_701 JOBS_JSON_702
        PREVIOUS_RUNS_JSON='{"workflow_runs":[
            {"id":701,"created_at":"2026-09-03T12:00:00Z","head_sha":"older","event":"push","status":"completed","conclusion":"failure"},
            {"id":702,"created_at":"2026-09-04T12:00:00Z","head_sha":"'"$dispatch_sha"'","event":"workflow_dispatch","status":"completed","conclusion":"success"}
        ]}'
        JOBS_JSON_701="$(jobs_json "$REQUIRED_JOB_NAME:failure")"
        JOBS_JSON_702="$(jobs_json "$REQUIRED_JOB_NAME:success" "$other_job:skipped")"
        out="$(run_script 2>&1)" || fail "history dispatch on $branch ($dispatch_sha): expected exit 0: $out"
        grep -Fq "Previous Database Patches run 702 confirmed '$REQUIRED_JOB_NAME' succeeded" <<<"$out" \
            || fail "history dispatch on $branch ($dispatch_sha): expected the recovery run to be named: $out"

        JOBS_JSON_702="$(jobs_json "$REQUIRED_JOB_NAME:skipped" "$other_job:success")"
        status=0
        out="$(run_script 2>&1)" || status=$?
        [[ "$status" -eq 1 ]] || fail "wrong-target dispatch on $branch ($dispatch_sha): expected exit 1, got $status: $out"
        grep -Fq "Previous Database Patches run 701" <<<"$out" \
            || fail "wrong-target dispatch on $branch ($dispatch_sha): expected the older failure: $out"
    done
done

# When the current push was required, only a newer same-branch run with
# a successful target job can clear its failure. Poll unfinished candidates.
for run_status in completed in_progress; do
    reset_scenario_env
    export REQUIRED_JOB_NAME="$REQUIRED_JOB"
    CHANGED_FILES='backend/prisma/migrations/20260903_x/migration.sql'
    RUNS_PRIMARY='711 completed failure'
    export RUN_STATUS_SEQUENCE_711='completed:failure'
    export RUN_CREATED_AT_711='2026-09-05T12:00:00Z'
    export PREVIOUS_RUNS_JSON JOBS_JSON_712 JOBS_JSON_713 JOBS_JSON_714 JOBS_JSON_715
    listed_conclusion='"success"'
    if [[ "$run_status" == in_progress ]]; then
        listed_conclusion=null
        export RUN_STATUS_SEQUENCE_713='in_progress:-|completed:success'
    fi
    PREVIOUS_RUNS_JSON='{"workflow_runs":[
        {"id":712,"created_at":"2026-09-04T12:00:00Z","head_sha":"older","event":"push","status":"completed","conclusion":"success"},
        {"id":713,"created_at":"2026-09-06T12:00:00Z","head_sha":"'"$HEAD_SHA_FIXTURE"'","event":"workflow_dispatch","status":"'"$run_status"'","conclusion":'"$listed_conclusion"'},
        {"id":714,"created_at":"'"$RUN_CREATED_AT_711"'","head_sha":"'"$HEAD_SHA_FIXTURE"'","event":"workflow_dispatch","status":"completed","conclusion":"success"},
        {"id":715,"created_at":"2026-09-07T12:00:00Z","head_branch":"preview","head_sha":"'"$HEAD_SHA_FIXTURE"'","event":"workflow_dispatch","status":"completed","conclusion":"success"}
    ]}'
    JOBS_JSON_712="$(jobs_json "$REQUIRED_JOB:success")"
    JOBS_JSON_713="$(jobs_json "$REQUIRED_JOB:success")"
    JOBS_JSON_714="$(jobs_json "$REQUIRED_JOB:success")"
    JOBS_JSON_715="$(jobs_json "$REQUIRED_JOB:success")"
    recovery_calls_dir="$(mktemp -d "$STATE_DIR/calls.XXXXXX")"
    out="$(run_script "$recovery_calls_dir" 2>&1)" || fail "expected push with $run_status dispatch: expected exit 0: $out"
    grep -Fq 'cleared run 711' <<<"$out" \
        && grep -Fq 'https://github.com/acme/widgets/actions/runs/713' <<<"$out" \
        || fail "expected push with $run_status dispatch: expected the dispatch ID and the failed push ID: $out"
    if [[ "$run_status" == in_progress ]]; then
        [[ "$(cat "$recovery_calls_dir/calls_713")" -eq 2 ]] \
            || fail "expected push with in-progress dispatch: expected two status polls: $out"
    fi

    JOBS_JSON_713="$(jobs_json "$REQUIRED_JOB:skipped" 'apply dev database patches:success')"
    export RUN_STATUS_SEQUENCE_711='completed:cancelled'
    status=0
    out="$(run_script 2>&1)" || status=$?
    [[ "$status" -eq 1 ]] || fail "cancelled push with wrong-target dispatch: expected exit 1, got $status: $out"
    grep -Fq '::error::Database Patches run 711 concluded cancelled' <<<"$out" \
        || fail "cancelled push with wrong-target dispatch: expected the push failure: $out"
done

# Also cover a failed required job when its own workflow concluded success.
# A later push can repair it, even if the later workflow conclusion differs
# from its required job's conclusion.
RUNS_PRIMARY='711 completed success'
export RUN_STATUS_SEQUENCE_711='completed:success'
export JOBS_JSON_711
JOBS_JSON_711="$(jobs_json "$REQUIRED_JOB:failure")"
JOBS_JSON_713="$(jobs_json "$REQUIRED_JOB:success")"
PREVIOUS_RUNS_JSON="$(/usr/bin/jq '
    (.workflow_runs[] | select(.id == 713)) |= (. + {
        event: "push", head_sha: "later", status: "completed", conclusion: "failure"
    })
' <<<"$PREVIOUS_RUNS_JSON")"
out="$(run_script 2>&1)" || fail "failed job repaired by later push: expected exit 0: $out"
grep -Fq 'cleared run 711' <<<"$out" \
    || fail "failed job repaired by later push: expected confirmation of the recovery: $out"

# Recovery must keep looking when the newest run has no verifiable success.
reset_scenario_env
REF_NAME=main
export REQUIRED_JOB_NAME="$REQUIRED_JOB"
CHANGED_FILES='backend/prisma/migrations/20260903_x/migration.sql'
RUNS_PRIMARY='721 completed success'
export RUN_CREATED_AT_721='2026-09-05T12:00:00Z'
export JOBS_JSON_721 JOBS_JSON_722 JOBS_JSON_723
JOBS_JSON_721="$(jobs_json "$REQUIRED_JOB:failure")"
JOBS_JSON_722="$(jobs_json "$REQUIRED_JOB:success")"
JOBS_JSON_723="$(jobs_json "$REQUIRED_JOB:failure")"
export PREVIOUS_RUNS_JSON='{"workflow_runs":[
    {"id":723,"created_at":"2026-09-07T12:00:00Z","head_branch":"main","head_sha":"newest","event":"push","status":"completed","conclusion":"failure"},
    {"id":722,"created_at":"2026-09-06T12:00:00Z","head_branch":"main","head_sha":"newer","event":"push","status":"completed","conclusion":"success"}
]}'
expected_recovery="Database Patches run 722 (https://github.com/acme/widgets/actions/runs/722) cleared run 721: job '$REQUIRED_JOB' succeeded."

out="$(run_script 2>&1)" || fail "newest recovery job failed: expected exit 0: $out"
grep -Fxq "$expected_recovery" <<<"$out" \
    || fail "newest recovery job failed: expected run 722 to clear run 721: $out"

export JOBS_FAIL_ALWAYS_723=1
out="$(run_script 2>&1)" || fail "newest recovery jobs unreadable: expected exit 0: $out"
grep -Fxq "$expected_recovery" <<<"$out" \
    || fail "newest recovery jobs unreadable: expected run 722 to clear run 721: $out"

echo "wait-database-patches unit tests passed"
