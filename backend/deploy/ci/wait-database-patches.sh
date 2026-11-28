#!/usr/bin/env bash

# Waits for the "Database Patches" workflow run of the same commit before the
# caller proceeds (typically before resolving/deploying the backend). This
# closes the ordering gap that let PR #616 (2026-09-03) deploy code that read
# columns/tables a still-pending patch run had not yet created.
#
# Inputs (env):
#   GH_TOKEN                    GitHub token used by the `gh` CLI (consumed
#                                by `gh` itself; not read directly here).
#   GITHUB_REPOSITORY           "<owner>/<repo>"                     (required)
#   HEAD_SHA                    commit SHA being gated                (required)
#   REF_NAME                    branch name (fallback lookup)         (required)
#   BEFORE_SHA                  github.event.before; may be all zeros (required)
#   POLL_SECONDS                seconds between polls               (default 30)
#   APPEAR_TIMEOUT_SECONDS      seconds to wait for a run to appear (default 600)
#   COMPLETE_TIMEOUT_SECONDS    seconds to wait for the run to finish (default 7200)
#   GH_BIN                      `gh` binary to invoke (default "gh"; override in tests)
#   REQUIRED_JOB_NAME           optional; exact name of a job that must have
#                                concluded "success" in every same-commit run
#                                found, or in a newer run that repairs a failed
#                                patch. When no run is expected, check prior
#                                branch runs from newest to oldest, waiting
#                                for unfinished runs and skipping successful
#                                runs with a missing or skipped target job.
#                                Unset or empty keeps the run-level check only.
#                                Backend CI supplies the dev job on preview and
#                                the production job on main.

set -euo pipefail

readonly GH_BIN="${GH_BIN:-gh}"
readonly POLL_SECONDS="${POLL_SECONDS:-30}"
readonly APPEAR_TIMEOUT_SECONDS="${APPEAR_TIMEOUT_SECONDS:-600}"
readonly COMPLETE_TIMEOUT_SECONDS="${COMPLETE_TIMEOUT_SECONDS:-7200}"
readonly REQUIRED_JOB_NAME="${REQUIRED_JOB_NAME:-}"
readonly LOOKUP_ATTEMPTS=5

: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${HEAD_SHA:?HEAD_SHA is required}"
: "${REF_NAME:?REF_NAME is required}"
: "${BEFORE_SHA:?BEFORE_SHA is required}"

error() {
    echo "::error::$*" >&2
}

warning() {
    echo "::warning::$*"
}

run_url() {
    printf 'https://github.com/%s/actions/runs/%s' "$GITHUB_REPOSITORY" "$1"
}

is_zero_sha() {
    [[ "$1" =~ ^0+$ ]]
}

# Prints "yes", "no", or "unknown" — whether a Database Patches run is
# expected for this push, based on which files changed since BEFORE_SHA.
determine_expected() {
    if is_zero_sha "$BEFORE_SHA"; then
        echo unknown
        return
    fi

    local changed_files
    if ! changed_files="$("$GH_BIN" api \
        "repos/$GITHUB_REPOSITORY/compare/$BEFORE_SHA...$HEAD_SHA" \
        --paginate --jq '.files[].filename' 2>/dev/null)"; then
        echo unknown
        return
    fi

    # Keep these paths in sync with the Database Patches push trigger.
    if grep -Eq '^backend/prisma/|^backend/scripts/replay-service-record-patch\.sh$|^\.github/workflows/database-patches\.yml$' <<<"$changed_files"; then
        echo yes
    else
        echo no
    fi
}

# Prints zero or more lines "<id> <status> <conclusion>" for HEAD_SHA.
lookup_runs() {
    local out
    out="$("$GH_BIN" api \
        "repos/$GITHUB_REPOSITORY/actions/workflows/database-patches.yml/runs?head_sha=$HEAD_SHA&branch=$REF_NAME&event=push&per_page=20" \
        --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion // "-")"' 2>/dev/null || true)"

    if [[ -z "$out" ]]; then
        out="$("$GH_BIN" run list --repo "$GITHUB_REPOSITORY" --workflow "Database Patches" \
            --branch "$REF_NAME" --event push --limit 30 \
            --json databaseId,headSha,status,conclusion \
            --jq '.[] | select(.headSha=="'"$HEAD_SHA"'") | "\(.databaseId) \(.status) \(.conclusion // "-")"' \
            2>/dev/null || true)"
    fi

    printf '%s' "$out"
}

# Prints "<status> <conclusion>" for one run id.
refresh_run_status() {
    local id="$1"
    "$GH_BIN" api "repos/$GITHUB_REPOSITORY/actions/runs/$id" \
        --jq '"\(.status) \(.conclusion // "-")"'
}

# Retry transient API failures, with the same delay as the run polls.
lookup_api_with_retries() {
    local attempt out
    for ((attempt = 1; attempt <= LOOKUP_ATTEMPTS; attempt++)); do
        if out="$("$GH_BIN" api "$@" 2>/dev/null)"; then
            printf '%s' "$out"
            return 0
        fi
        if [[ "$attempt" -lt "$LOOKUP_ATTEMPTS" ]]; then
            sleep "$POLL_SECONDS"
        fi
    done
    return 1
}

# Prints one line "<job name><TAB><conclusion>" per job of run $1.
lookup_jobs() {
    local id="$1"
    lookup_api_with_retries "repos/$GITHUB_REPOSITORY/actions/runs/$id/jobs?per_page=100" \
        --jq '.jobs[] | "\(.name)\t\(.conclusion // "-")"'
}

patch_recovery_steps() {
    local recovery="Re-run this Database Patches run"
    case "$REF_NAME" in
        main) recovery+=" or dispatch Database Patches on main with target=production" ;;
        preview) recovery+=" or dispatch Database Patches on preview with target=dev" ;;
    esac
    printf '%s. After the patch succeeds, re-run the failed jobs of the Backend CI workflow or push again.' "$recovery"
}

# Exits 1 unless run $1 has a job named REQUIRED_JOB_NAME that concluded
# "success". A skipped job is a failure: the run-level conclusion is "success"
# even when the job that patches this backend's database never ran.
require_job_succeeded() {
    local id="$1"
    local jobs name conclusion observed="missing"

    if ! jobs="$(lookup_jobs "$id")"; then
        error "could not read jobs of run $id ($(run_url "$id")) after $LOOKUP_ATTEMPTS attempts; cannot confirm job '$REQUIRED_JOB_NAME' succeeded. Re-run the failed jobs of the Backend CI workflow."
        exit 1
    fi

    while IFS=$'\t' read -r name conclusion; do
        [[ "$name" == "$REQUIRED_JOB_NAME" ]] || continue
        if [[ "$conclusion" == success ]]; then
            return 0
        fi
        observed="$conclusion"
    done <<<"$jobs"

    if check_recovery_patch_job "$id"; then
        return
    fi

    error "Database Patches run $id ($(run_url "$id")): job '$REQUIRED_JOB_NAME' is $observed, not success. The run did not patch the database this backend uses. $(patch_recovery_steps)"
    exit 1
}

lookup_branch_runs() {
    lookup_api_with_retries "repos/$GITHUB_REPOSITORY/actions/workflows/database-patches.yml/runs" \
        --method GET -f "branch=$REF_NAME" -f "created=$1" -f per_page=100 --paginate \
        --jq '.workflow_runs[] | "\(.created_at) \(.id) \(.head_sha) \(.event) \(.status) \(.conclusion // "-")"'
}

# Print the first relevant run ID and job conclusion. With a failed run's
# timestamp, look for a verified success strictly after that run was created.
find_patch_job() {
    local runs="$1" failed_at="${2:-}"
    local created_at id head_sha event run_status run_conclusion completed_run
    local jobs name conclusion job_conclusion

    while read -r created_at id head_sha event run_status run_conclusion; do
        [[ -n "$id" ]] || continue
        if [[ -n "$failed_at" ]]; then
            [[ "$created_at" > "$failed_at" ]] || continue
        elif [[ "$event" == push && "$head_sha" == "$HEAD_SHA" ]]; then
            continue
        fi
        if [[ "$run_status" != completed ]]; then
            completed_run="$(wait_for_runs_to_complete "$id")" || return 1
            read -r _ _ run_conclusion <<<"$completed_run"
        fi

        if ! jobs="$(lookup_jobs "$id")"; then
            [[ -z "$failed_at" ]] || continue
            printf '%s unreadable\n' "$id"
            return
        fi

        job_conclusion=missing
        while IFS=$'\t' read -r name conclusion; do
            [[ "$name" == "$REQUIRED_JOB_NAME" ]] || continue
            job_conclusion="$conclusion"
            [[ "$job_conclusion" == skipped ]] || break
        done <<<"$jobs"

        [[ -z "$failed_at" || "$job_conclusion" == success ]] || continue
        if [[ "$job_conclusion" == missing || "$job_conclusion" == skipped ]]; then
            [[ "$run_conclusion" == success ]] && continue
            job_conclusion+=" (run concluded $run_conclusion)"
        fi

        printf '%s %s\n' "$id" "$job_conclusion"
        return
    done <<<"$(LC_ALL=C sort -k1,1r -k2,2nr <<<"$runs")"
    return 0
}

# On a push without patch-trigger changes, a previous patch job failure can
# still leave the schema behind the commit being deployed.
check_previous_patch_job() {
    local lookup_started_at="$1"
    local runs result id job_conclusion

    if ! runs="$(lookup_branch_runs "<$lookup_started_at")"; then
        warning "could not list Database Patches runs on $REF_NAME after $LOOKUP_ATTEMPTS attempts. Proceeding without confirmation."
        return
    fi

    result="$(find_patch_job "$runs")" || exit 1
    read -r id job_conclusion <<<"$result"
    case "$job_conclusion" in
        "")
            warning "No Database Patches run on $REF_NAME had a non-skipped job '$REQUIRED_JOB_NAME'. Proceeding without confirmation."
            ;;
        unreadable)
            warning "could not read jobs of previous Database Patches run $id ($(run_url "$id")) after $LOOKUP_ATTEMPTS attempts. Proceeding without confirmation."
            ;;
        success)
            echo "Previous Database Patches run $id confirmed '$REQUIRED_JOB_NAME' succeeded."
            ;;
        *)
            error "Previous Database Patches run $id ($(run_url "$id")): job '$REQUIRED_JOB_NAME' is $job_conclusion. $(patch_recovery_steps)"
            exit 1
            ;;
    esac
}

# A rerun keeps its original creation time. Use that time to distinguish
# a repair from a successful patch that preceded the failed push.
check_recovery_patch_job() {
    local failed_id="$1"
    local failed_at runs result id job_conclusion

    [[ -n "$REQUIRED_JOB_NAME" ]] || return 1
    failed_at="$(lookup_api_with_retries "repos/$GITHUB_REPOSITORY/actions/runs/$failed_id" \
        --jq '.created_at // empty')" || return 1
    [[ -n "$failed_at" ]] || return 1
    runs="$(lookup_branch_runs ">$failed_at")" || return 1
    result="$(find_patch_job "$runs" "$failed_at")" || return 1
    read -r id job_conclusion <<<"$result"
    [[ "$job_conclusion" == success ]] || return 1

    echo "Database Patches run $id ($(run_url "$id")) cleared run $failed_id: job '$REQUIRED_JOB_NAME' succeeded."
}

# Polls the run IDs (first field of each line in $1). Prints the completed
# runs as "<id> <status> <conclusion>" lines, or exits 1 on timeout.
wait_for_runs_to_complete() {
    local runs_output="$1"
    local -a ids=()
    local id status conclusion line entry

    while read -r id status conclusion; do
        [[ -n "$id" ]] && ids+=("$id")
    done <<<"$runs_output"

    local elapsed=0
    local -a final_statuses=()
    while true; do
        final_statuses=()
        local all_complete=true
        local -a urls=()

        for id in "${ids[@]}"; do
            # A transient API failure must not fail the gate: treat the run as
            # not yet completed and poll again.
            line="$(refresh_run_status "$id" 2>/dev/null || echo "unknown -")"
            status="${line%% *}"
            conclusion="${line#* }"
            final_statuses+=("$id $status $conclusion")
            urls+=("$(run_url "$id")")
            if [[ "$status" != completed ]]; then
                all_complete=false
            fi
        done

        if [[ "$all_complete" == true ]]; then
            break
        fi

        if [[ "$elapsed" -ge "$COMPLETE_TIMEOUT_SECONDS" ]]; then
            for entry in "${final_statuses[@]}"; do
                read -r id status conclusion <<<"$entry"
                if [[ "$status" != completed ]]; then
                    error "Database Patches run $id timed out waiting; fix or approve the Database Patches run, then re-run the failed jobs of the Backend CI workflow."
                fi
            done
            exit 1
        fi

        echo "Waiting for Database Patches run(s) to complete: ${urls[*]}" >&2
        sleep "$POLL_SECONDS" || exit 1
        elapsed=$(( elapsed + (POLL_SECONDS > 0 ? POLL_SECONDS : 1) ))
    done

    printf '%s\n' "${final_statuses[@]}"
}

require_runs_succeeded() {
    local completed_runs="$1"
    local id conclusion failed=false
    local -a ids=()

    while read -r id _ conclusion; do
        [[ -n "$id" ]] || continue
        if [[ "$conclusion" == success ]]; then
            ids+=("$id")
        elif ! check_recovery_patch_job "$id"; then
            if [[ -n "$REQUIRED_JOB_NAME" ]]; then
                error "Database Patches run $id concluded $conclusion ($(run_url "$id")). $(patch_recovery_steps)"
            else
                error "Database Patches run $id concluded $conclusion; fix or approve the Database Patches run, then re-run the failed jobs of the Backend CI workflow."
            fi
            failed=true
        fi
    done <<<"$completed_runs"

    [[ "$failed" == false ]] || exit 1

    if [[ -n "$REQUIRED_JOB_NAME" ]]; then
        for id in "${ids[@]}"; do
            require_job_succeeded "$id"
        done
    fi

    echo "Database Patches run(s) succeeded or were repaired for $HEAD_SHA."
}

main() {
    local expected
    expected="$(determine_expected)"

    local runs_output lookup_started_at
    lookup_started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    runs_output="$(lookup_runs)"

    if [[ -z "$runs_output" ]]; then
        if [[ "$expected" == no ]]; then
            if [[ -n "$REQUIRED_JOB_NAME" ]]; then
                check_previous_patch_job "$lookup_started_at"
            fi
            echo "No Database Patches run for $HEAD_SHA (no patch trigger paths changed); proceeding."
            exit 0
        fi

        local elapsed=0
        while [[ -z "$runs_output" && "$elapsed" -lt "$APPEAR_TIMEOUT_SECONDS" ]]; do
            sleep "$POLL_SECONDS"
            elapsed=$(( elapsed + (POLL_SECONDS > 0 ? POLL_SECONDS : 1) ))
            runs_output="$(lookup_runs)"
        done

        if [[ -z "$runs_output" ]]; then
            if [[ "$expected" == unknown ]]; then
                warning "No Database Patches run found for $HEAD_SHA within ${APPEAR_TIMEOUT_SECONDS}s, and changed files could not be determined (comparing against BEFORE_SHA=$BEFORE_SHA failed or is unset). Proceeding without confirmation."
                exit 0
            fi

            error "A Database Patches run is required for $HEAD_SHA (patch trigger paths changed) but none appeared within ${APPEAR_TIMEOUT_SECONDS}s."
            exit 1
        fi
    fi

    local completed_runs
    completed_runs="$(wait_for_runs_to_complete "$runs_output")" || exit 1
    require_runs_succeeded "$completed_runs"
}

main "$@"
