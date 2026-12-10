#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPOSITORY_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
WORKFLOW="$REPOSITORY_ROOT/.github/workflows/backend-ci.yml"
OPERATIONS_WORKFLOW="$REPOSITORY_ROOT/.github/workflows/lightsail-operations.yml"
INFRASTRUCTURE_TEMPLATE="$SCRIPT_DIR/github-oidc-ssm.yaml"
INSTALLER="$SCRIPT_DIR/install-ci-operator.sh"
ROLLBACK_SCRIPT="$SCRIPT_DIR/rollback.sh"
DEPLOY_SCRIPT="$SCRIPT_DIR/deploy.sh"
EDGE_SCRIPT="$SCRIPT_DIR/deploy-edge.sh"
CI_OPERATOR="$SCRIPT_DIR/ci-operator.sh"
PREVIEW_OPERATOR="$SCRIPT_DIR/operator-preview.sh"

fail() {
    echo "FAIL: $*" >&2
    exit 1
}

assert_contains() {
    local file="$1"
    local pattern="$2"
    local description="$3"

    grep -Eq -- "$pattern" "$file" || fail "$description"
}

assert_not_contains() {
    local file="$1"
    local pattern="$2"
    local description="$3"

    if grep -Eq -- "$pattern" "$file"; then
        fail "$description"
    fi
}

assert_ordered_contains() {
    local file="$1"
    local first_pattern="$2"
    local second_pattern="$3"
    local description="$4"
    local first_line
    local second_line

    first_line="$(grep -n -m1 -E -- "$first_pattern" "$file" | cut -d: -f1 || true)"
    second_line="$(grep -n -m1 -E -- "$second_pattern" "$file" | cut -d: -f1 || true)"
    [[ -n "$first_line" && -n "$second_line" && "$first_line" -lt "$second_line" ]] \
        || fail "$description"
}

assert_text_contains() {
    local text="$1"
    local pattern="$2"
    local description="$3"

    grep -Eq -- "$pattern" <<<"$text" || fail "$description"
}

assert_text_not_contains() {
    local text="$1"
    local pattern="$2"
    local description="$3"

    if grep -Eq -- "$pattern" <<<"$text"; then
        fail "$description"
    fi
}

yaml_block() {
    local file="$1"
    local header="$2"

    awk -v header="$header" '
        $0 == header && !in_block {
            indentation = match($0, /[^ ]/)
            in_block = 1
            print
            next
        }
        in_block && NF && match($0, /[^ ]/) <= indentation { exit }
        in_block { print }
    ' "$file"
}

assert_workflow_step_block() {
    local name="$1"

    cmp -s - <(yaml_block "$OPERATIONS_WORKFLOW" "      - name: $name") \
        || fail "workflow step ($name) must match the pinned block"
}

extract_workflow_step_run() {
    local name="$1"
    local body

    body="$(yaml_block "$OPERATIONS_WORKFLOW" "      - name: $name" | awk '
        /^        run: \|$/ { in_run = 1; next }
        in_run && NF && !/^          / { exit }
        in_run { print substr($0, 11) }
    ')"
    [[ "$body" =~ [^[:space:]] ]] || fail "workflow step ($name) must have a non-empty run body"
    printf '%s\n' "$body"
}

# Called from a probe's temporary directory. Each run replaces its captured streams.
run_workflow_step() {
    local body="$1" label="$2" expected="$3" operation="$4" environment="$5" scope="$6"
    shift 6
    local ref=preview status=0
    if [[ "$environment" == production ]]; then
        ref=main
    fi

    env -i OPERATION="$operation" DEPLOY_ENVIRONMENT="$environment" HEALTH_SCOPE="$scope" \
        GITHUB_REF_NAME="$ref" LIGHTSAIL_SSM_TARGET_TAG=fixture-target "$@" \
        /bin/bash --noprofile --norc -eo pipefail -c "$body" >step.stdout 2>step.stderr || status=$?
    case "$expected:$status" in
        pass:0 | fail:[1-9]*) ;;
        *) fail "$label must $expected, got exit $status. stderr: $(<step.stderr)" ;;
    esac
}

assert_document_selection() (
    local body="$1" sha="$2"
    local probe_root operation environment scope variable document label
    local -a validation_env documents=() empty_documents=()
    local rows='operator-upgrade production public AWS_OPERATOR_UPGRADE_DOCUMENT_NAME doc-operator-upgrade
standby production public AWS_HOST_STANDBY_DOCUMENT_NAME doc-host-standby
deploy production self AWS_PRODUCTION_SELF_DEPLOY_DOCUMENT_NAME doc-production-self-deploy
deploy production public AWS_PRODUCTION_DEPLOY_DOCUMENT_NAME doc-production-deploy
deploy preview public AWS_PREVIEW_DEPLOY_DOCUMENT_NAME doc-preview-deploy
status production self AWS_PRODUCTION_SELF_STATUS_DOCUMENT_NAME doc-production-self-status
status production public AWS_PRODUCTION_STATUS_DOCUMENT_NAME doc-production-status
status preview public AWS_PREVIEW_STATUS_DOCUMENT_NAME doc-preview-status'

    probe_root="$(mktemp -d)"
    trap 'rm -rf "$probe_root"' EXIT
    cd "$probe_root"
    validation_env=(PATH= GITHUB_ENV="$PWD/github-env" GITHUB_SHA="$sha"
        REQUEST_ID=123e4567-e89b-42d3-a456-426614174000
        AWS_OPERATION_ROLE_ARN=arn:aws:iam::123456789012:role/fixture-role)

    while read -r operation environment scope variable document; do
        documents+=("$variable=$document")
        empty_documents+=("$variable=")
    done <<<"$rows"

    while read -r operation environment scope variable document; do
        label="document selection ($operation/$environment/$scope)"
        : >github-env
        run_workflow_step "$body" "$label" pass "$operation" "$environment" "$scope" \
            "${validation_env[@]}" "${documents[@]}"
        # Preserve the trailing newline so an extra blank line is detected too.
        [[ "$(cat github-env; printf '.')" == "AWS_OPERATION_DOCUMENT_NAME=$document"$'\n.' ]] \
            || fail "$label must write exactly AWS_OPERATION_DOCUMENT_NAME=$document, got: $(<github-env)"

        : >github-env
        run_workflow_step "$body" "$label with $variable empty" fail "$operation" "$environment" "$scope" \
            "${validation_env[@]}" "${documents[@]}" "$variable="
        grep -Fq -- "GitHub variable $variable is not set." step.stderr \
            || fail "$label must name the missing variable $variable"
        [[ ! -s github-env ]] || fail "$label with $variable empty must leave GITHUB_ENV empty"
    done <<<"$rows"

    for environment in production preview; do
        : >github-env
        run_workflow_step "$body" "document selection (node-status/$environment/public)" \
            pass node-status "$environment" public "${validation_env[@]}" "${empty_documents[@]}"
        [[ ! -s github-env ]] || fail "node-status/$environment must leave GITHUB_ENV empty"
    done

    while read -r operation environment scope; do
        label="document selection ($operation/$environment/$scope)"
        : >github-env
        run_workflow_step "$body" "$label" fail "$operation" "$environment" "$scope" \
            "${validation_env[@]}" "${documents[@]}"
        [[ ! -s github-env ]] || fail "$label must leave GITHUB_ENV empty"
    done <<'EOF'
standby preview public
standby production self
operator-upgrade preview public
operator-upgrade production self
status preview self
deploy preview self
node-status production self
unknown production public
status unknown public
status production bogus
status production
EOF

    : >github-env
    run_workflow_step "$body" "document selection with an invalid name" fail status production self \
        "${validation_env[@]}" "${documents[@]}" 'AWS_PRODUCTION_SELF_STATUS_DOCUMENT_NAME=doc with spaces'
    [[ ! -s github-env ]] || fail "invalid document names must leave GITHUB_ENV empty"
)

assert_ssm_results() (
    local body="$1" sha="$2"
    local probe_root node second_node private_values line label expected operation scope warnings fixture document
    local image_digest warning_count
    local public_old public_new self_output self_tls_failed standby_production standby_preview
    local digest=sha256:abababababababababababababababababababababababababababababababab
    local wrong_sha=fedcba9876543210fedcba9876543210fedcba98
    local wrong_digest=sha256:cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd
    local -a ssm_env
    local -A node_lists host_outputs

    probe_root="$(mktemp -d)"
    trap 'rm -rf "$probe_root"' EXIT
    cd "$probe_root"
    cat >aws <<'EOF'
#!/bin/bash
set -euo pipefail
jq -cn --args '$ARGS.positional' -- "$@" >>aws-calls
case "${1:-} ${2:-}" in
    'ssm describe-instance-information') cat nodes.json ;;
    'ssm send-command') printf '%s\n' '11111111-2222-3333-4444-555555555555' ;;
    'ssm list-command-invocations')
        jq -c --arg status "$INVOCATION_STATUS" \
            '{CommandInvocations: [{InstanceId: .InstanceInformationList[0].InstanceId, Status: $status}]}' nodes.json
        ;;
    'ssm get-command-invocation') cat host.stdout ;;
    *) exit 64 ;;
esac
EOF
    printf '%s\n' '#!/bin/bash' 'exit 0' >sleep
    chmod 0755 aws sleep
    ssm_env=(PATH="$PWD:/usr/bin:/bin" GITHUB_SHA="$sha" GITHUB_REPOSITORY=fixture/repository
        EXPECTED_SCHEDULERS_ENABLED=true AWS_REGION=ap-northeast-2)

    node='{"InstanceId":"mi-fixture-one","IPAddress":"192.0.2.77","ComputerName":"fixture-one.example",
        "Name":"fixture-node-one","SourceId":"i-fixture-one","PingStatus":"Online",
        "LastPingDateTime":"2026-11-28T00:00:00Z","AgentVersion":"3.3.0.0"}'
    second_node='{"InstanceId":"mi-fixture-two","IPAddress":"192.0.2.78","ComputerName":"fixture-two.example",
        "Name":"fixture-node-two","SourceId":"i-fixture-two","PingStatus":"Online",
        "LastPingDateTime":"2026-11-28T00:01:00Z","AgentVersion":"3.3.0.0"}'
    node_lists=(
        [online]="[$node]"
        [empty]='[]'
        [offline]="[${node/Online/ConnectionLost}]"
        [multiple]="[$node,$second_node]"
    )

    while read -r fixture expected; do
        label="node-status ($fixture)"
        printf '{"InstanceInformationList":%s}\n' "${node_lists[$fixture]}" >nodes.json
        : >aws-calls
        run_workflow_step "$body" "$label" "$expected" node-status production public \
            "${ssm_env[@]}" AWS_OPERATION_DOCUMENT_NAME= IMAGE_DIGEST= INVOCATION_STATUS=Success
        jq -se 'length == 1 and .[0][0:2] == ["ssm", "describe-instance-information"]' aws-calls >/dev/null \
            || fail "$label must only call describe-instance-information once"
        private_values="$(jq -r '.InstanceInformationList[] | .InstanceId, .IPAddress, .ComputerName, .Name, .SourceId' nodes.json)"
        if [[ -n "$private_values" ]] && grep -Fq -f <(printf '%s\n' "$private_values") step.stdout step.stderr; then
            fail "$label must not print node identifiers or addresses"
        fi
        if [[ "$expected" == pass ]]; then
            for line in managed_nodes=1 online_nodes=1 ping_status=Online \
                last_ping=2026-11-28T00:00:00Z agent_version=3.3.0.0; do
                grep -Fxq -- "$line" step.stdout || fail "$label must print $line"
            done
        else
            grep -Fxq 'The Lightsail host is not registered exactly once and online.' step.stderr \
                || fail "$label must explain the missing or invalid registration"
        fi
    done <<'EOF'
online pass
empty fail
offline fail
multiple fail
EOF

    printf '{"InstanceInformationList":[%s]}\n' "$node" >nodes.json
    public_old="$(printf '%s\n' environment=production "current_tag=$sha" "current_digest=$digest" \
        db_route=shared runtime_route=shared db_readiness=ok container_health=healthy \
        restart_count=0 schedulers_enabled=true public_health=ok)"
    public_new="$public_old"$'\nhealth_scope=public'
    self_output="${public_old/public_health=ok/public_health=skipped}"$'\nhealth_scope=self\nedge_route=ok\nedge_tls=ok'
    self_tls_failed="${self_output/edge_tls=ok/edge_tls=failed}"
    standby_production=$'environment=production\nstandby=ok\napi_stopped=1'
    standby_preview=$'environment=preview\nstandby=ok\napi_stopped=0'
    host_outputs=(
        [standby-both]="$standby_production"$'\n'"$standby_preview"
        [standby-production-only]="$standby_production"
        [standby-one-marker]="$standby_production"$'\n'"${standby_preview/$'standby=ok\n'/}"
        [standby-three-markers]="$standby_production"$'\n'"$standby_preview"$'\nstandby=ok'
        [standby-preview-twice]="$standby_preview"$'\n'"$standby_preview"
        [public-old]="$public_old"
        [public-ok]="$public_new"
        [public-health-skipped]="${public_new/public_health=ok/public_health=skipped}"
        [self-ok]="$self_output"
        [self-tls-failed]="$self_tls_failed"
        [self-both-edges-failed]="${self_tls_failed/edge_route=ok/edge_route=failed}"
        [self-public-health-ok]="${self_output/public_health=skipped/public_health=ok}"
        [self-no-scope]="${self_output/$'\nhealth_scope=self'/}"
        [self-public-scope]="${self_output/health_scope=self/health_scope=public}"
        [self-bad-container]="${self_output/container_health=healthy/container_health=unhealthy}"
        [self-restarted]="${self_output/restart_count=0/restart_count=1}"
        [self-db-unready]="${self_output/db_readiness=ok/db_readiness=failed}"
        [self-schedulers-off]="${self_output/schedulers_enabled=true/schedulers_enabled=false}"
        [public-wrong-tag]="${public_new/current_tag=$sha/current_tag=$wrong_sha}"
        [public-wrong-digest]="${public_new/current_digest=$digest/current_digest=$wrong_digest}"
        [self-wrong-tag]="${self_output/current_tag=$sha/current_tag=$wrong_sha}"
        [self-wrong-digest]="${self_output/current_digest=$digest/current_digest=$wrong_digest}"
    )

    while read -r operation scope fixture expected warnings; do
        label="SSM $operation/$scope ($fixture)"
        document="doc-$operation-$scope"
        image_digest=
        if [[ "$operation" == deploy ]]; then
            image_digest="$digest"
        fi
        printf '%s\n' "${host_outputs[$fixture]}" >host.stdout
        : >aws-calls
        run_workflow_step "$body" "$label" "$expected" "$operation" production "$scope" \
            "${ssm_env[@]}" AWS_OPERATION_DOCUMENT_NAME="$document" IMAGE_DIGEST="$image_digest" INVOCATION_STATUS=Success
        jq -se '.[-1][0:2] == ["ssm", "get-command-invocation"]' aws-calls >/dev/null \
            || fail "$label must reach the host output checks"
        if [[ "$expected" == pass ]]; then
            warning_count="$(awk '/^::warning::/ { count++ } END { print count + 0 }' step.stdout step.stderr)"
            [[ "$warning_count" == "$warnings" ]] \
                || fail "$label must emit $warnings warning annotations"
            jq -se --arg doc "$document" --arg operation "$operation" --arg sha "$sha" --arg digest "$digest" '
                def argument($flag): index($flag) as $i | if $i == null then null else .[$i + 1] end;
                map(select(.[0:2] == ["ssm", "send-command"]))
                | length == 1 and (.[0] |
                    argument("--document-name") == $doc and
                    (argument("--parameters") | fromjson) ==
                        (if $operation == "deploy" then {CommitSha: [$sha], ImageDigest: [$digest]} else {} end))
            ' aws-calls >/dev/null || fail "$label must send the selected document with its expected parameters"
        fi
    done <<'EOF'
standby public standby-both pass 0
standby public standby-production-only fail
standby public standby-one-marker fail
standby public standby-three-markers fail
standby public standby-preview-twice fail
standby public public-ok fail
status self self-ok pass 0
status self self-tls-failed pass 1
status self self-both-edges-failed pass 2
status self self-public-health-ok fail
status self self-no-scope fail
status self self-public-scope fail
status self self-bad-container fail
status self self-restarted fail
status self self-db-unready fail
status self self-schedulers-off fail
status public public-old pass 0
status public public-ok pass 0
status public public-health-skipped fail
deploy public public-ok pass 0
deploy public public-wrong-tag fail
deploy public public-wrong-digest fail
deploy self self-ok pass 0
deploy self self-wrong-tag fail
deploy self self-wrong-digest fail
EOF

    : >aws-calls
    run_workflow_step "$body" "failed SSM invocation" fail status production public \
        "${ssm_env[@]}" AWS_OPERATION_DOCUMENT_NAME=doc-status-public IMAGE_DIGEST= INVOCATION_STATUS=Failed
    grep -Fxq 'Systems Manager operation failed with status: Failed' step.stderr \
        || fail "a failed SSM invocation must report its status"
)

assert_dns_guard() (
    local body="$1" resolver_path="$2" refusal="$3"
    local node_stdout="$4" node_status="$5" expected="$6" label="$7"
    local probe_root
    local guard_status=0

    probe_root="$(mktemp -d)"
    trap 'rm -rf "$probe_root"' EXIT
    cd "$probe_root"
    cat >node <<'EOF'
#!/bin/bash
set -euo pipefail
printf '%s\n' "${1:-}" >>node-calls
printf '%s' "$FAKE_NODE_STDOUT"
exit "$FAKE_NODE_STATUS"
EOF
    chmod 0755 node
    printf '%s\n' "$body" >guard.sh

    env -i PATH="$probe_root" \
        FAKE_NODE_STDOUT="$node_stdout" FAKE_NODE_STATUS="$node_status" \
        /bin/bash --noprofile --norc -eo pipefail guard.sh >guard.stdout 2>guard.stderr || guard_status=$?

    [[ -f node-calls && "$(<node-calls)" == "$resolver_path" ]] \
        || fail "DNS guard ($label) must call node with $resolver_path as the first argument"
    if [[ "$expected" == allow ]]; then
        [[ "$guard_status" -eq 0 ]] || fail "DNS guard ($label) must exit 0, got $guard_status"
        if grep -Fq -- "$refusal" guard.stdout guard.stderr; then
            fail "DNS guard ($label) must not print the refusal"
        fi
    else
        [[ "$guard_status" -ne 0 ]] || fail "DNS guard ($label) must exit non-zero"
        grep -Fxq -- "$refusal" guard.stderr || fail "DNS guard ($label) must print the refusal on stderr"
    fi
)

assert_document_command() {
    local block="$1"
    local command="$2"

    assert_text_contains "$block" '^      UpdateMethod: NewVersion$' "document must update as a new version: $command"
    grep -Fxq -- "                - '$command'" <<<"$block" || fail "missing fixed document command: $command"
}

assert_document_output() {
    local document="$1"
    local variable="$2"
    local block

    block="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" "  ${document}Name:")"
    grep -Fxq "    Value: !Ref $document" <<<"$block" || fail "output must reference $document"
    grep -Fxq "    Description: Set as the $variable GitHub repository variable." <<<"$block" \
        || fail "output must identify GitHub variable $variable"
}

assert_compose_env_isolation() {
    local file="$1"
    local description="$2"
    local compose_calls

    compose_calls="$(grep -E '(^|/usr/bin/)docker compose' "$file" || true)"
    [[ -n "$compose_calls" ]] || fail "$description: no Compose calls found"
    if grep -Ev -- '--env-file "\$(PROTECTED_COMPOSE_ENV_FILE|ROOT_COMPOSE_ENV_FILE)"' \
        <<<"$compose_calls" >/dev/null; then
        fail "$description: a Compose call can load an inherited working-directory .env"
    fi
}

[[ -r "$INFRASTRUCTURE_TEMPLATE" ]] || fail "missing OIDC/SSM template"
[[ -r "$INSTALLER" ]] || fail "missing CI operator installer"

assert_contains "$INSTALLER" '^#!/bin/bash$' "installer must use the fixed root Bash interpreter"

assert_contains "$WORKFLOW" 'packages:[[:space:]]*write' "workflow must publish the immutable image"
assert_contains "$WORKFLOW" 'id-token:[[:space:]]*write' "deploy job must use GitHub OIDC"
assert_contains "$WORKFLOW" 'docker/build-push-action@[0-9a-f]{40}' "Docker build action must be commit-pinned"
assert_contains "$OPERATIONS_WORKFLOW" 'aws-actions/configure-aws-credentials@[0-9a-f]{40}' "AWS credential action must be commit-pinned"
assert_contains "$WORKFLOW" 'persist-credentials:[[:space:]]*false' "checkout credentials must not persist"
assert_contains "$WORKFLOW" 'cache-to:[[:space:]]*type=gha' "workflow must cache Docker layers"
assert_contains "$OPERATIONS_WORKFLOW" 'aws ssm send-command' "Lightsail operations must deploy through SSM"
assert_contains "$OPERATIONS_WORKFLOW" 'aws ssm describe-instance-information' "Lightsail operations must preflight a unique online SSM node"
assert_contains "$OPERATIONS_WORKFLOW" 'max-concurrency[[:space:]]+1' "SSM must execute on at most one target at a time"
assert_contains "$OPERATIONS_WORKFLOW" 'schedulers_enabled' "deployment verification must check scheduler ownership"
assert_not_contains "$WORKFLOW" '^  approve-lightsail-production:' "backend CI must omit the Lightsail production approval job"
assert_contains "$OPERATIONS_WORKFLOW" 'AWS_PREVIEW_DEPLOY_ROLE_ARN' "preview must use a branch-scoped repository variable"
assert_contains "$OPERATIONS_WORKFLOW" 'AWS_PRODUCTION_DEPLOY_ROLE_ARN' "production must use a branch-scoped repository variable"
assert_contains "$WORKFLOW" 'cancel-in-progress:[[:space:]]*true' "superseded image builds must be cancelled"
assert_contains "$WORKFLOW" 'cancel-in-progress:[[:space:]]*false' "active deployments must not be cancelled"
assert_not_contains "$WORKFLOW" 'AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY' "workflow must not use long-lived AWS keys"
assert_not_contains "$WORKFLOW" 'aws ssm|aws-actions/configure-aws-credentials|AWS_PREVIEW_|AWS_PRODUCTION_|LIGHTSAIL_SSM_TARGET_TAG' \
    "backend CI must omit Lightsail deployment commands and credentials"
assert_not_contains "$WORKFLOW" '^  deploy-lightsail:' "backend CI must omit the Lightsail deploy job"
assert_not_contains "$OPERATIONS_WORKFLOW" 'AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY' "Lightsail operations must not use long-lived AWS keys"

operation_input="$(sed -n '/^      operation:$/,/^      [a-z_-]*:$/p' "$OPERATIONS_WORKFLOW")"
assert_text_contains "$operation_input" '^          - deploy$' "Lightsail operations must offer the deploy choice"

# Compare job headers and direct keys in order. Keep unexpected shallow lines so
# quoted keys and flow mappings cannot disappear from the comparison.
cmp -s - <(awk '
    /^[[:space:]]*(#|$)/ { next }
    /^jobs:$/ { in_jobs = 1; print; next }
    /^[^ ]/ { in_jobs = 0 }
    !in_jobs || match($0, /[^ ]/) > 5 { next }
    /^    [a-z][a-z0-9-]*:([[:blank:]]|$)/ { sub(/:.*/, ":") }
    { print }
' "$OPERATIONS_WORKFLOW") <<'EOF' || fail "Lightsail operations must match the pinned block-style jobs and job-level keys"
jobs:
  approve-production:
    name:
    if:
    runs-on:
    timeout-minutes:
    environment:
    steps:
  operate:
    name:
    needs:
    if:
    runs-on:
    timeout-minutes:
    permissions:
    concurrency:
    env:
    steps:
EOF

approval_job="$(sed -n '/^  approve-production:$/,/^  [a-z_-]*:$/p' "$OPERATIONS_WORKFLOW")"
assert_text_contains "$approval_job" '^    environment: production$' "Lightsail operations must gate production on approval"
assert_text_contains "$approval_job" "^    if: inputs\.environment == 'production'$" \
    "Lightsail operations must require approval only for production"

operate_job="$(yaml_block "$OPERATIONS_WORKFLOW" '  operate:')"
cmp -s - <(awk '
    /^    [^ ]/ { in_gate = /^    (needs|if)[[:blank:]]*:/ }
    in_gate { print }
' <<<"$operate_job") <<'EOF' || fail "operate job must match the pinned production approval dependency and condition"
    needs: approve-production
    if: >-
      always() &&
      (inputs.environment == 'preview' || needs.approve-production.result == 'success')
EOF

operate_steps="$(yaml_block /dev/stdin '    steps:' <<<"$operate_job")"
# Require the block layout used by the step field scans below.
awk '
    /^      -([[:blank:]]|$)/ && !/^      - (name|uses):([[:blank:]]|$)/ { exit 1 }
    /^        [^ #]/ && !/^        [a-z][a-z0-9-]*:([[:blank:]]|$)/ { exit 1 }
' <<<"$operate_steps" || fail "operate job steps must start with name or uses in block style and have unquoted keys"

for step_name in \
    'Set up Docker Buildx for immutable image lookup' \
    'Resolve published image digest' \
    'Authenticate with short-lived GitHub OIDC credentials' \
    'Run fixed Systems Manager operation'; do
    assert_text_contains "$operate_steps" "^      - name: $step_name$" "operate job must retain the step ($step_name)"
done
assert_text_not_contains "$operate_steps" "^      (- |  )[\"']?continue-on-error[\"']?[[:space:]]*:" \
    "operate job steps must not set continue-on-error"

# Read continuation lines only for step-level if fields, including folded scalars.
operate_step_conditions="$(awk '
    /^      (- |  )["\047]?if["\047]?[[:space:]]*:/ {
        printf "\n%s", tolower($0)
        in_condition = 1
        next
    }
    /^[[:space:]]*(#|$)/ { next }
    in_condition && /^          / { printf " %s", tolower($0); next }
    { in_condition = 0 }
    END { print "" }
' <<<"$operate_steps")"
assert_text_not_contains "$operate_step_conditions" '(^|[^[:alnum:]_])(always|failure|cancelled|success)[[:space:]]*\(' \
    "operate job step conditions must rely on the default success check"

assert_not_contains "$OPERATIONS_WORKFLOW" '^[[:space:]]+AWS_[A-Z_]+DOCUMENT_NAME:.*(&&|\|\|)' \
    "workflow must not use a chained expression to choose a document"

workflow_fixture_sha=0123456789abcdef0123456789abcdef01234567
validation_run="$(extract_workflow_step_run 'Validate fixed operation boundary')"
operation_run="$(extract_workflow_step_run 'Run fixed Systems Manager operation')"
assert_document_selection "$validation_run" "$workflow_fixture_sha"
assert_ssm_results "$operation_run" "$workflow_fixture_sha"

validation_step="$(yaml_block "$OPERATIONS_WORKFLOW" '      - name: Validate fixed operation boundary')"
assert_text_contains "$validation_step" 'GitHub variable %s is not set\. Update the CloudFormation stack' \
    "validation must identify a missing document variable and report how to set it"
operations_step="$(yaml_block "$OPERATIONS_WORKFLOW" '      - name: Run fixed Systems Manager operation')"
node_preflight="$(sed '/^          case "\$OPERATION" in/,$d' <<<"$operations_step")"
assert_text_contains "$node_preflight" 'printf .*managed_nodes=%s.*online_nodes=%s' \
    "node preflight must print managed and online counts"
assert_text_contains "$node_preflight" 'jq -r .*\.InstanceInformationList\[\] \|' \
    "node-status must report metadata for each node"
assert_text_contains "$node_preflight" '"ping_status=\\\(\.PingStatus\)"' "node-status must report ping status"
assert_text_contains "$node_preflight" '"last_ping=\\\(\.LastPingDateTime\)"' "node-status must report the last ping"
assert_text_contains "$node_preflight" '"agent_version=\\\(\.AgentVersion\)"' "node-status must report the agent version"
assert_text_not_contains "$node_preflight" 'InstanceId|IPAddress|ComputerName|\.Name|SourceId|(echo|printf).*\$nodes' \
    "node preflight must not log node identifiers, addresses, or the raw response"

operations_checkout="$(yaml_block "$OPERATIONS_WORKFLOW" '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0')"
standby_guard_name='Verify production DNS is on LightNode before standby'
standby_dns_guard="$(yaml_block "$OPERATIONS_WORKFLOW" "      - name: $standby_guard_name")"
standby_dns_probe=(
    "$(extract_workflow_step_run "$standby_guard_name")"
    'backend/deploy/fallback-server/ci/resolve-deploy-target.mjs'
    'Production DNS is not on LightNode. Refusing to put the Lightsail host in standby.'
)
assert_dns_guard "${standby_dns_probe[@]}" $'target=lightnode\n' 0 allow 'standby: LightNode target'
assert_dns_guard "${standby_dns_probe[@]}" '' 1 refuse 'standby: resolver failure'
assert_dns_guard "${standby_dns_probe[@]}" $'target=cloudrun\n' 0 refuse 'standby: Cloud Run target'
assert_dns_guard "${standby_dns_probe[@]}" '' 0 refuse 'standby: empty target'

production_guard_name='Verify production DNS is on Lightsail before a public-scope production deploy'
production_dns_probe=(
    "$(extract_workflow_step_run "$production_guard_name")"
    'backend/deploy/fallback-server/ci/resolve-production-route.mjs'
    'Production DNS is not on Lightsail. Refusing a public-scope production deploy to the Lightsail host. Before DNS cutover, deploy with the self health scope (--self).'
)
assert_dns_guard "${production_dns_probe[@]}" $'route=lightsail\n' 0 allow 'production deploy: Lightsail route'
assert_dns_guard "${production_dns_probe[@]}" $'route=lightnode\n' 0 refuse 'production deploy: LightNode route'
assert_dns_guard "${production_dns_probe[@]}" '' 1 refuse 'production deploy: resolver failure'
assert_dns_guard "${production_dns_probe[@]}" '' 0 refuse 'production deploy: empty route'
assert_dns_guard "${production_dns_probe[@]}" $'route=lightsail\n' 1 refuse 'production deploy: Lightsail route with resolver failure'

assert_workflow_step_block "$standby_guard_name" <<'EOF'
      - name: Verify production DNS is on LightNode before standby
        if: inputs.operation == 'standby'
        env:
          DEPLOY_REF_NAME: main
          FALLBACK_DNS_SHA256: ${{ secrets.FALLBACK_DNS_SHA256 }}
          LIGHTSAIL_DNS_SHA256: ${{ secrets.LIGHTSAIL_DNS_SHA256 }}
        run: |
          set -euo pipefail
          if ! target="$(node backend/deploy/fallback-server/ci/resolve-deploy-target.mjs)" ||
             [[ "$target" != "target=lightnode" ]]; then
            echo "Production DNS is not on LightNode. Refusing to put the Lightsail host in standby." >&2
            exit 1
          fi

EOF

assert_workflow_step_block "$production_guard_name" <<'EOF'
      - name: Verify production DNS is on Lightsail before a public-scope production deploy
        if: inputs.operation == 'deploy' && inputs.environment == 'production' && inputs.health_scope != 'self'
        env:
          FALLBACK_DNS_SHA256: ${{ secrets.FALLBACK_DNS_SHA256 }}
          LIGHTSAIL_DNS_SHA256: ${{ secrets.LIGHTSAIL_DNS_SHA256 }}
        run: |
          set -euo pipefail
          if ! route="$(node backend/deploy/fallback-server/ci/resolve-production-route.mjs)" ||
             [[ "$route" != "route=lightsail" ]]; then
            echo "Production DNS is not on Lightsail. Refusing a public-scope production deploy to the Lightsail host. Before DNS cutover, deploy with the self health scope (--self)." >&2
            exit 1
          fi

EOF

grep -Fxq -- "        if: inputs.operation == 'standby' || (inputs.operation == 'deploy' && inputs.environment == 'production' && inputs.health_scope != 'self')" <<<"$operations_checkout" \
    || fail "checkout must run for standby and public-scope production deploys"
assert_text_contains "$operations_checkout" '^          persist-credentials: false$' "operations checkout must not persist credentials"
assert_text_contains "$standby_dns_guard" "^        if: inputs.operation == 'standby'$" "DNS guard must run only for standby"
assert_text_contains "$standby_dns_guard" 'node backend/deploy/fallback-server/ci/resolve-deploy-target\.mjs' \
    "standby must use the production routing resolver"
assert_text_contains "$standby_dns_guard" '"\$target" != "target=lightnode"' "standby must require LightNode routing"
assert_text_contains "$standby_dns_guard" 'Production DNS is not on LightNode\. Refusing to put the Lightsail host in standby\.' \
    "standby must explain why other DNS routes are refused"
assert_ordered_contains "$OPERATIONS_WORKFLOW" 'uses: actions/checkout@' "name: $standby_guard_name$" \
    "standby must check out the resolver before running it"
assert_ordered_contains "$OPERATIONS_WORKFLOW" "name: $standby_guard_name$" 'uses: aws-actions/configure-aws-credentials@' \
    "standby DNS must be verified before AWS authentication"
assert_ordered_contains "$OPERATIONS_WORKFLOW" "name: $standby_guard_name$" "name: $production_guard_name$" \
    "the production deploy DNS guard must run after checkout and the standby DNS guard"
assert_ordered_contains "$OPERATIONS_WORKFLOW" "name: $production_guard_name$" 'name: Set up Docker Buildx for immutable image lookup$' \
    "the production deploy DNS guard must run before image lookup"
assert_ordered_contains "$OPERATIONS_WORKFLOW" "name: $production_guard_name$" 'uses: aws-actions/configure-aws-credentials@' \
    "the production deploy DNS guard must run before AWS authentication"
assert_not_contains "$OPERATIONS_WORKFLOW" 'DEPLOY_DNS_RECORDS|PUBLIC_API_HOST' \
    "Lightsail operations must not configure DNS resolver overrides"

self_result="$(yaml_block "$OPERATIONS_WORKFLOW" '          if [[ "$HEALTH_SCOPE" == "self" ]]; then')"
assert_text_contains "$self_result" '"\$\(read_value public_health\)" == "skipped"' "self scope must report skipped public health"
assert_text_contains "$self_result" '"\$\(read_value health_scope\)" == "self"' "self scope must verify the host health scope"
for edge_check in edge_route edge_tls; do
    edge_result="$(yaml_block "$OPERATIONS_WORKFLOW" '            if [[ "$(read_value '"$edge_check"')" != "ok" ]]; then')"
    assert_text_contains "$edge_result" 'echo "::warning::' "self scope must warn when $edge_check fails"
done

runtime_probe_root="$(mktemp -d)"
trap 'rm -rf "$runtime_probe_root"' EXIT
# Guard this template's SSM documents so they run only fixed operator calls or
# the reviewed upgrade script. This text check cannot see CloudFormation macros,
# AWS::Include, nested stacks, or edits to this test.
# The runtime probe's EXIT trap also removes this scratch directory.
ssm_shell_check_root="$runtime_probe_root/ssm-shell-check"
mkdir "$ssm_shell_check_root"
python3 - "$INFRASTRUCTURE_TEMPLATE" "$ssm_shell_check_root" <<'SSM_SHELL_CHECK' \
    || fail "SSM runShellScript commands must match the allowlist"
import difflib
import re
import subprocess
import sys
from pathlib import Path

SHELL_ACTION = "- action: aws:runShellScript"
SSM_DOCUMENT_TYPE = "    Type: AWS::SSM::Document"
UPGRADE_DOCUMENT = "OperatorUpgradeDocument"
LITERAL_ITEM = "                - |"
UPGRADE_DELIMITER = "BJJ_OPERATOR_UPGRADE"
UPGRADE_OPENER = f"/bin/bash -euo pipefail /dev/fd/3 3<<'{UPGRADE_DELIMITER}'"
# PR #908 reviewed this script for truncation safety. Any change needs that review again.
PINNED_UPGRADE_SCRIPT = r"""# aws:runShellScript runs this with /bin/sh (dash): hand the bash body to bash on file
# descriptor 3 through a quoted heredoc. The body is one function called on its last line, so
# a truncated body never runs a partial upgrade.
/bin/bash -euo pipefail /dev/fd/3 3<<'BJJ_OPERATOR_UPGRADE'
upgrade_shared_operator() {
  readonly repository_url="https://github.com/jaino-song/babyjamjam-admin.git"
  readonly expected_sha="{{ CommitSha }}"
  upgrade_root="$(/usr/bin/mktemp -d /var/tmp/babyjamjam-operator-upgrade.XXXXXX)"
  trap '/bin/rm -rf "$upgrade_root"' EXIT
  /usr/bin/git init --quiet "$upgrade_root/repository"
  /usr/bin/git -C "$upgrade_root/repository" remote add origin "$repository_url"
  /usr/bin/git -C "$upgrade_root/repository" -c protocol.file.allow=never \
    fetch --quiet --depth 1 origin refs/heads/main
  fetched_sha="$(/usr/bin/git -C "$upgrade_root/repository" rev-parse FETCH_HEAD)"
  [[ "$fetched_sha" == "$expected_sha" ]] || {
    echo "origin/main mismatch; refusing operator replacement." >&2
    exit 1
  }
  /usr/bin/git -C "$upgrade_root/repository" checkout --quiet --detach "$fetched_sha"
  "$upgrade_root/repository/backend/deploy/lightsail/install-ci-operator.sh" install --replace
  "$upgrade_root/repository/backend/deploy/lightsail/install-ci-operator.sh" check
  printf '%s\n' 'operator_upgrade=ok'
}
upgrade_shared_operator
BJJ_OPERATOR_UPGRADE"""
OPERATOR_CALL = (
    r"/usr/local/sbin/babyjamjam-ci-operator (?:status|deploy|diagnostics|standby|db-reconcile)"
    r' (?:preview|production)(?: "\{\{ [A-Za-z]+ \}\}")*(?: self)?'
)
OPERATOR_ITEM = re.compile(rf"- '{OPERATOR_CALL}(?: && {OPERATOR_CALL})?'")
PARAMETER_PATTERNS = {
    "CommitSha": "^[0-9a-f]{40}$",
    "ImageDigest": "^sha256:[0-9a-f]{64}$",
    "RequestId": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
}
TEMPLATE_SECTIONS = ("Parameters:", "Rules:", "Resources:", "Outputs:")
SECTION_KEY = re.compile(r"  ([A-Za-z0-9]+):")
YAML_SCALAR_KEYS = {"y", "yes", "n", "no", "true", "false", "on", "off", "null"}
TAG = r"![A-Za-z][A-Za-z0-9:]*"
PLAIN_KEY = r"[A-Za-z][A-Za-z0-9_.:/-]*"
QUOTED_VALUE = re.compile(
    rf''' *(?:- )?(?:{PLAIN_KEY}: )?(?:{TAG} )?(?:"[^"]*"|'[^']*')'''
)
QUOTED_VALUE_START = re.compile(rf''' *(?:- +)?(?:{PLAIN_KEY}: +)?(?:{TAG} +)?(?P<quote>["'])''')
QUOTED_KEY = re.compile(r''' *(?:- )?"[^"]*": (?P<value>[^"']*)''')
NESTED_ITEM_START = re.compile(r" *- +(?P<second_item>-)(?= )")
VALUE_PREFIX = re.compile(r" *(?:- +)*")
VALUE_SEPARATOR = re.compile(r":(?: +|$)")
VALUE_TAG = re.compile(rf"{TAG}(?: +|$)")
FLAT_FLOW = re.compile(r"\[[^\[\]{}#]*\]|\{[^\[\]{}#]*\}")
TOP_LEVEL_KEYS = (
    ('AWSTemplateFormatVersion: "2010-09-09"', r'AWSTemplateFormatVersion: "2010-09-09"'),
    ("Description: <plain, single-line text>", r"Description: [A-Za-z][A-Za-z0-9 ,.()/-]*"),
    *((section, section) for section in TEMPLATE_SECTIONS),
)
OIDC_PARAMETER = "GitHubOidcProviderArn"
OIDC_ALLOWED_PATTERN = (
    r'    AllowedPattern: "^arn:[a-z0-9-]+:iam::[0-9]{12}:oidc-provider/token\\.actions\\.githubusercontent\\.com$"'
)
ALLOWLIST_HINT = (
    "; this contract test pins the SSM documents — if the change is intended, "
    "update the allowlist in this test in the same change"
)

class AllowlistError(Exception):
    def __init__(self, guard, message):
        super().__init__(message)
        self.guard = guard

def diagnostic(lines, index, resource, rule, *, allowlist=False, details="", show_whitespace=False):
    found = lines[index] if index < len(lines) else "<end of template>"
    if show_whitespace:
        found = repr(found)
    hint = ALLOWLIST_HINT if allowlist else ""
    return f"{resource or 'template'}: line {index + 1}: {rule}; found: {found}{hint}{details}"

def reject(guard, lines, index, resource, rule, **context):
    raise AllowlistError(guard, diagnostic(lines, index, resource, rule, **context))

def template_lines(data):
    invalid = re.search(rb"[^\n -~]", data)
    if invalid:
        offset = invalid.start()
        line = data.count(b"\n", 0, offset) + 1
        column = offset - data.rfind(b"\n", 0, offset)
        raise AllowlistError("F1.Charset", f"template: line {line}: byte offset {column}: "
                             f"unexpected byte 0x{data[offset]:02x}; "
                             "the SSM contract test accepts printable ASCII and LF only")
    return data.decode("ascii").split("\n")

def check_top_level(lines):
    keys = iter(TOP_LEVEL_KEYS)
    expected = next(keys)
    for index, line in enumerate(lines):
        if not is_yaml_content(line) or line.startswith(" "):
            continue
        label, pattern = expected or ("<no more top-level keys>", r"(?!)")
        if not re.fullmatch(pattern, line):
            check_line_delimiters(lines, index, None)
            reject("F2.TopLevelKey", lines, index, None, f"expected top-level key {label!r}", allowlist=True)
        expected = next(keys, None)
    if expected:
        reject("F2.MissingTopLevelKey", lines, len(lines), None,
               f"expected top-level key {expected[0]!r}", allowlist=True)

def check_trailing_space(lines, index, resource):
    line = lines[index]
    if line.endswith(" "):
        column = len(line.rstrip(" ")) + 1
        reject("G1.TrailingSpace", lines, index, resource,
               f"column {column}: trailing whitespace; remove it", show_whitespace=True)

def quoted_tail_error(line, opener):
    closer = line.find(line[opener], opener + 1)
    if closer == -1:
        return opener, "this quote is not closed on the same line"
    tail_start = closer + 1
    tail = line[tail_start:]
    if tail.startswith(line[opener]):
        return tail_start, "a doubled quote is not accepted; reword the text or use the other kind of quote"
    if re.match(r" *#", tail):
        return tail_start, "a comment may not follow a quoted value; put it on its own line"
    return tail_start, None

def quote_form_error(line, quote):
    nested_item = NESTED_ITEM_START.match(line)
    if nested_item:
        return nested_item.start("second_item"), (
            "a quote is not accepted in a nested item (- - …); use a single-level item or text without quotes"
        )

    offender = quote.start()
    plain_start = 0
    value = QUOTED_VALUE_START.match(line)
    if value:
        opener = value.start("quote")
        indent = indentation(line)
        gap = re.search(r" {2,}", line[indent:opener])
        if gap:
            return indent + gap.start() + 1, "exactly one space is accepted here"
        offender, message = quoted_tail_error(line, opener)
        if message:
            return offender, message
        if opener != VALUE_PREFIX.match(line).end():
            return offender, "text follows the closing quote; quote the whole value or reword it"

        tail = line[offender:]
        item_message = "text follows the closing quote; reword it so that the whole item is one quoted text"
        if not re.match(r" *:", tail):
            return offender, item_message
        if line[opener] == "'":
            return opener, 'a key may only be quoted with double quotes ("key": value)'
        if re.fullmatch(r" *:", tail):
            return offender, 'a quoted key needs a value on the same line ("key": value)'
        if not tail.startswith(": "):
            return offender, 'a quoted key must be followed directly by a colon and one space ("key": value)'

        # The quoted key is the only quoted text that can precede a generic value error.
        plain_start = offender
        separator_end = offender + 2
        value_start = len(line) - len(line[separator_end:].lstrip(" "))
        value_quote = quote.re.search(line, value_start)
        if value_quote is None:
            return offender, item_message
        offender = value_quote.start()
        if offender == value_start and value_start > separator_end:
            return separator_end, "exactly one space is accepted here"
        tag = VALUE_TAG.match(line, value_start)
        if tag:
            gap = tag[0].find("  ")
            if gap != -1 and offender == tag.end():
                return value_start + gap + 1, "exactly one space is accepted here"
            value_start = tag.end()
        if offender == value_start:
            tail_offender, message = quoted_tail_error(line, offender)
            if message:
                return tail_offender, message
            if tail_offender < len(line):
                return tail_offender, (
                    'text follows the closing quote; a quoted key takes one unquoted value ("key": value), '
                    'so reword the value without quotes'
                )
            key = line[opener + 1:plain_start - 1]
            can_unquote_key = re.fullmatch(PLAIN_KEY, key) and key.lower() not in YAML_SCALAR_KEYS
            remedy = "use an unquoted key" if can_unquote_key else "reword the value (this key must stay quoted)"
            return offender, (
                'a quoted key takes an unquoted value ("key": value); '
                f'remove the quotes if the value reads the same without them, otherwise {remedy}'
            )
    if " #" in line[plain_start:offender]:
        return offender, """comments may not contain ' or "; remove it"""
    return offender, (
        f"{line[offender]} is only accepted as one whole quoted value ending the line "
        '''(key: "text", - 'text', or "key": value); reword the text or quote the whole value'''
    )

def check_line_delimiters(lines, index, resource):
    line = lines[index]
    quote = re.search(r'''["']''', line)
    if line.lstrip().startswith("#"):
        if quote:
            reject("G1.CommentQuote", lines, index, resource,
                   f"column {quote.start() + 1}: comments may not contain ' or \"; remove it")
        return

    if quote:
        if QUOTED_VALUE.fullmatch(line):
            return
        key = QUOTED_KEY.fullmatch(line)
        if key is None:
            offender, message = quote_form_error(line, quote)
            # Only add the pinned-form message if both versions of the line are refused.
            if (refusal := pinned_form_error(line)) and pinned_form_error(line.replace('"', "").replace("'", "")):
                message += f"; fixing the quotes will not be enough: {refusal[1]}"
            reject("G1.QuoteForm", lines, index, resource, f"column {offender + 1}: {message}")
            return
        value_start = key.start("value")
    else:
        value_start = 0

    content_start = VALUE_PREFIX.match(line, value_start).end()
    separator = VALUE_SEPARATOR.search(line, content_start)
    check_value_delimiters(lines, index, resource, content_start)
    if separator:
        check_value_delimiters(lines, index, resource, separator.end())

def check_value_delimiters(lines, index, resource, start):
    line = lines[index]
    tag = VALUE_TAG.match(line, start)
    if tag:
        start = tag.end()
    value = line[start:]
    if not value:
        return
    char = value[0]
    if char in "[{" and not FLAT_FLOW.fullmatch(value):
        reject("G1.FlowForm", lines, index, resource,
               f"column {start + 1}: a [ or {{ at the start of a value must be a flat collection closed "
               "on the same line; use block style instead")
    if char in "|>" and not re.fullmatch(r"[|>][+-]?", value):
        reject("G1.BlockScalarForm", lines, index, resource,
               f"column {start + 1}: {char} must be a block scalar indicator with only an optional + or -; "
               "put the block text on deeper-indented lines")
    if char in "?&*%@`!":
        reject("G1.Indicator", lines, index, resource,
               f"column {start + 1}: {char} is not accepted at the start of a value")

def pinned_form_error(line):
    content = line.strip()
    if "AWS::SSM::" in line and line != SSM_DOCUMENT_TYPE:
        return "R1.Type", f"this line contains AWS::SSM::, so it must be exactly {SSM_DOCUMENT_TYPE!r}"
    exact_forms = (
        ("R1.RunShellScript", "runShellScript", SHELL_ACTION),
        ("R1.RunCommand", "runCommand", "runCommand:"),
        ("R1.MainSteps", "mainSteps", "mainSteps:"),
    )
    for guard, keyword, required in exact_forms:
        if keyword in line and content != required:
            return guard, f"this line contains {keyword}, so it must be exactly {required!r}"
    if re.match(r"""^(-\s+)?["']?action["']?\s*:""", content) and content != SHELL_ACTION:
        return "R1.Action", f"this line begins with action and a colon, so it must be exactly {SHELL_ACTION!r}"

def check_template_line(lines, index, resource, section="Resources:"):
    line = lines[index]
    if "\\" in line:
        where = ("Resources outside the upgrade script" if section == "Resources:"
                 else "the template outside the upgrade script and pinned Parameters line")
        reject("F3.Backslash", lines, index, resource, f"expected no backslash in {where}", allowlist=True)
    if refusal := pinned_form_error(line):
        guard, message = refusal
        reject(guard, lines, index, resource, message, allowlist=True)

def is_yaml_content(line):
    return bool(line.strip()) and not line.lstrip().startswith("#")

def indentation(line):
    return len(line) - len(line.lstrip(" "))

def literal_body(lines, index, end, item_indent):
    body, body_indent = [], None
    while index < end:
        line = lines[index]
        if line.strip():
            if body_indent is None:
                body_indent = indentation(line)
            if body_indent <= item_indent or indentation(line) < body_indent:
                break
        body.append(line[body_indent:] if body_indent is not None else "")
        index += 1
    return body, index

def template_yaml_spans(lines, sections):
    for start, end, resource, _ in sections:
        if resource == UPGRADE_DOCUMENT and SSM_DOCUMENT_TYPE in lines[start:end]:
            marker = next((i for i in range(start, end) if lines[i] == LITERAL_ITEM), end)
            if marker < end:
                # The document shape and pin check validate this literal separately.
                yield start, marker + 1, resource
                _, start = literal_body(lines, marker + 1, end, indentation(lines[marker]))
        yield start, end, resource

def check_upgrade_heredoc(lines, source, body_start):
    def reject_body(guard, index, rule):
        reject(guard, source, body_start + index, UPGRADE_DOCUMENT, rule)

    start = 0
    while start < len(lines) and lines[start].startswith("#"):
        if "<<" in lines[start]:
            reject_body("S3.HeredocComment", start, "comments before Bash must not contain <<")
        start += 1
    if lines[start:start + 1] != [UPGRADE_OPENER]:
        reject_body("S3.HeredocOpener", start, f"expected Bash heredoc opener: {UPGRADE_OPENER}")

    definition = lines[start + 1] if start + 1 < len(lines) else ""
    if not re.fullmatch(r"[a-z_][a-z0-9_]*\(\) \{", definition):
        reject_body("S3.HeredocDefinition", start + 1, "expected a NAME() { function definition")
    name = definition.partition("(")[0]
    for end in range(start + 2, len(lines)):
        if lines[end] == UPGRADE_DELIMITER:
            reject_body("S3.HeredocEarlyTerminator", end, "heredoc terminator appears in the function body")
        if not lines[end].startswith("}"):
            continue
        if lines[end] != "}":
            reject_body("S3.HeredocClosingBrace", end, "function closing brace must be exactly } at column 0")
        if lines[end + 1:end + 2] != [name]:
            reject_body("S3.HeredocCall", end + 1, f"function must be followed by the matching call: {name}")
        if lines[end + 2:end + 3] != [UPGRADE_DELIMITER]:
            reject_body("S3.HeredocTerminator", end + 2,
                        f"expected heredoc terminator immediately after the call: {UPGRADE_DELIMITER}")
        for index in range(end + 3, len(lines)):
            if lines[index].strip():
                reject_body("S3.HeredocTrailingContent", index, "unexpected content after the heredoc terminator")
        return start, "\n".join(lines[start + 1:end + 2]) + "\n"
    reject_body("S3.HeredocMissingBrace", len(lines), "missing function closing brace")

def check_upgrade_bash(lines, body_start, opener_offset, parse):
    if parse.returncode:
        error_line = re.search(r"^/bin/bash: line ([0-9]+):", parse.stderr, re.MULTILINE)
        index = body_start + opener_offset + (int(error_line[1]) if error_line else 1)
        reject("S3.BashSyntax", lines, index, UPGRADE_DOCUMENT, "heredoc body does not parse under bash",
               details="\n" + parse.stderr.rstrip())

def extract_item(lines, index, end, resource):
    key_index = index
    key_indent = indentation(lines[index])
    item_index, script = key_index, ""
    index += 1
    while index < end:
        line = lines[index]
        content = line.strip()
        if not content or content.startswith("#"):
            index += 1
            continue
        indent = indentation(line)
        list_item = re.match(r"-(?:\s|$)", content)
        if indent < key_indent or (indent == key_indent and not list_item):
            break
        check_template_line(lines, index, resource)
        if script:
            reject("R3.SingleItem", lines, index, resource, "R3 runCommand expected the block to end after its single item",
                   allowlist=True)
        item_indent = key_indent + 2
        if not line.startswith(" " * item_indent + "- "):
            reject("R3.ItemIndent", lines, index, resource,
                   f"R3 mainSteps shape expected one runCommand item at indent {item_indent}", allowlist=True)

        item_index = index
        index += 1
        if content == "- |":
            if resource != UPGRADE_DOCUMENT:
                reject("R4.LiteralPlacement", lines, item_index, resource,
                       f"runCommand literal item is allowed only in {UPGRADE_DOCUMENT}")
            body, index = literal_body(lines, index, end, indent)
            while body and not body[-1].strip():
                body.pop()
            if "\n".join(body) != PINNED_UPGRADE_SCRIPT:
                diff = difflib.unified_diff(PINNED_UPGRADE_SCRIPT.split("\n"), body,
                                            fromfile="pinned", tofile="found", lineterm="")
                reject("S3.UpgradePin", lines, item_index + 1, resource,
                       "upgrade script differs from the pinned copy; expected the pinned literal body starting here",
                       details="\nReview the change and update the pin in this test.\n" + "\n".join(diff))
            script = "\n".join(body) + "\n"
        else:
            if not OPERATOR_ITEM.fullmatch(content):
                reject("R4.OperatorCall", lines, item_index, resource, "runCommand item is not an allowed operator call")
            if resource == UPGRADE_DOCUMENT:
                reject("R4.UpgradeLiteral", lines, item_index, resource, "runCommand item must be a literal Bash heredoc (- |)")
            script = content.removeprefix("- '").removesuffix("'") + "\n"
    if not script:
        reject("R3.ZeroItems", lines, key_index if index == end else index, resource,
               "runCommand block has zero items; expected one runCommand item")
    return script, item_index, index

def template_sections(lines):
    start, resource, section = 0, None, None
    for index, line in enumerate(lines):
        top_level = line in TEMPLATE_SECTIONS
        header = SECTION_KEY.fullmatch(line) if section == "Resources:" else None
        if top_level or header:
            yield start, index, resource, section
            start = index
            if top_level:
                section = line
            resource = header[1] if header else None
    yield start, len(lines), resource, section

def check_section_keys(lines):
    headers = {}
    section = None
    entry = None
    first = False
    for index, line in enumerate(lines):
        if line in TEMPLATE_SECTIONS:
            section = line
            headers[section] = {}
            entry = None
        elif section and is_yaml_content(line):
            indent = indentation(line)
            if indent > 2:
                if entry is not None and first and indent != 4:
                    reject("G2.EntryIndent", lines, index, entry,
                           "expected the first line under a section key at indentation 4")
                if indent == 3:
                    reject("G2.OddIndent", lines, index, entry,
                           "indentation 3 is not accepted inside a section; use 4")
                first = False
                continue
            match = SECTION_KEY.fullmatch(line)
            if match is None:
                reject("G2.SectionKey", lines, index, None, "expected a section key of the form '  Name:'")
                continue
            name = match[1]
            if name[0].isdigit() or name.lower() in YAML_SCALAR_KEYS:
                if name[0].isdigit():
                    message = "a section key must start with a letter; rename it"
                elif name.lower() == "null":
                    message = f"{name} is the YAML null word, refused in any letter case; rename it"
                else:
                    message = f"{name} is a YAML boolean word, refused in any letter case; rename it"
                reject("G2.ScalarKey", lines, index, name, message)
            if name in headers[section]:
                if section == "Resources:":
                    reject("G2.DuplicateResource", lines, index, name, "expected a unique Resources logical id")
                elif section == "Parameters:":
                    reject("G2.DuplicateParameter", lines, index, name, "expected a unique Parameters key")
                else:
                    reject("G2.DuplicateSectionKey", lines, index, name, f"expected a unique {section[:-1]} key")
            headers[section][name] = index
            entry = name
            first = True
    return headers

def check_oidc_pattern(lines, parameters):
    patterns = [i for i, line in enumerate(lines) if line == OIDC_ALLOWED_PATTERN]
    start = parameters.get(OIDC_PARAMETER)
    if start is not None and len(patterns) == 1:
        pin = patterns[0]
        end = next((i for i in parameters.values() if i > start), lines.index("Rules:"))
        if not start < pin < end:
            reject("G4.OidcPlacement", lines, pin, OIDC_PARAMETER,
                   "expected the pinned OIDC AllowedPattern inside GitHubOidcProviderArn")
        for i in range(start + 1, end):
            if i != pin and "AllowedPattern" in lines[i]:
                reject("G4.OidcExtraAllowedPattern", lines, i, OIDC_PARAMETER,
                       "GitHubOidcProviderArn may contain only the pinned AllowedPattern line")
        return pin
    index = start if start is not None else lines.index("Parameters:")
    if len(patterns) > 1:
        index = patterns[1]
    reject("G4.OidcPattern", lines, index, OIDC_PARAMETER,
           "expected GitHubOidcProviderArn in Parameters and its pinned OIDC AllowedPattern exactly once in the template")

def require_line(guard, lines, index, end, resource, expected, rule, *, pattern=None):
    pattern = re.escape(expected) if pattern is None else pattern
    if index == end or not re.fullmatch(pattern, lines[index]):
        reject(guard, lines, index, resource, f"{rule} expected {expected!r}", allowlist=True)

def check_document_shape(lines, type_index, end, resource):
    remaining = (i for i in range(type_index + 1, end) if is_yaml_content(lines[i]))
    index = next(remaining, end)

    def expect(guard, expected, rule="S1 document shape", *, pattern=None):
        nonlocal index
        require_line(guard, lines, index, end, resource, expected, rule, pattern=pattern)
        index = next(remaining, end)

    expect("S1.Properties", "    Properties:")
    if index < end and lines[index].startswith("      Name:"):
        expect("S1.Name", "      Name: <lowercase letters, digits or hyphens>", pattern=r"      Name: [a-z0-9-]+")
    for guard, required in (
        ("S1.DocumentType", "      DocumentType: Command"),
        ("S1.DocumentFormat", "      DocumentFormat: YAML"),
        ("S1.UpdateMethod", "      UpdateMethod: NewVersion"),
        ("S1.Content", "      Content:"),
        ("S1.SchemaVersion", '        schemaVersion: "2.2"'),
    ):
        expect(guard, required)
    expect("S1.Description", "        description: <plain, single-line text>",
           pattern=r"        description: [A-Za-z][A-Za-z0-9 ,.()/-]*")

    declared = {}
    if index < end and lines[index] == "        parameters:":
        parameter_rule = "S2 parameters expected a unique CommitSha, ImageDigest or RequestId declaration at indent 10"
        index = next(remaining, end)
        while True:
            match = re.fullmatch(r"          ([A-Za-z0-9]+):", lines[index]) if index < end else None
            name = match[1] if match else ""
            pattern = PARAMETER_PATTERNS.get(name)
            if pattern is None:
                reject("S2.ParameterName", lines, index, resource, parameter_rule, allowlist=True)
            if name in declared:
                reject("S2.UniqueParameter", lines, index, resource, parameter_rule, allowlist=True)
            declared[name] = index
            index = next(remaining, end)
            expect("S2.ParameterType", "            type: String", f"S2 {name}")
            expect("S2.ParameterPattern", f'            allowedPattern: "{pattern}"', f"S2 {name}")
            if index == end or lines[index] == "        mainSteps:":
                break

    require_line("S1.MainSteps", lines, index, end, resource, "        mainSteps:", "S1 document shape")
    return index, declared

def check_parameter_uses(lines, item, resource, script, declared):
    used = set()
    first_script_line = item + (resource == UPGRADE_DOCUMENT)
    for index, line in enumerate(script.splitlines(), start=first_script_line):
        for name in re.findall(r"\{\{ ([A-Za-z]+) \}\}", line):
            if name not in declared:
                reject("S2.UndeclaredUse", lines, index, resource, f"S2 parameters expected a declaration for {{{{ {name} }}}}",
                       allowlist=True)
            used.add(name)

    for name, index in declared.items():
        if name not in used:
            reject("S2.UnusedDeclaration", lines, index, resource, f"S2 parameters expected {{{{ {name} }}}} in the runCommand item",
                   allowlist=True)

def check_step_shape(lines, step, end, resource):
    indent = indentation(lines[step])
    expected = (
        ("R3.Action", 2, SHELL_ACTION),
        ("R3.Name", 4, r"name: [A-Za-z][A-Za-z0-9]*"),
        ("R3.Inputs", 4, "inputs:"),
        ("R3.TimeoutSeconds", 6, r'timeoutSeconds: "[0-9]+"'),
        ("R3.RunCommand", 6, "runCommand:"),
    )
    remaining = (i for i in range(step + 1, end) if is_yaml_content(lines[i]))
    for guard, offset, pattern in expected:
        index = next(remaining, end)
        required_indent = indent + offset
        if index == end or not re.fullmatch(" " * required_indent + pattern, lines[index]):
            reject(guard, lines, index, resource, f"R3 mainSteps shape expected {pattern!r} at indent {required_indent}",
                   allowlist=True)
    return index

def check_template(lines):
    sections = list(template_sections(lines))
    yaml_spans = list(template_yaml_spans(lines, sections))
    for start, end, resource in yaml_spans:
        for index in range(start, end):
            check_trailing_space(lines, index, resource)
    check_top_level(lines)
    headers = check_section_keys(lines)
    for start, end, resource in yaml_spans:
        for index in range(start, end):
            check_line_delimiters(lines, index, resource)
    oidc_pin = check_oidc_pattern(lines, headers["Parameters:"])
    scripts, upgrade_body_start = [], None
    resources_line = 0
    for start, end, resource, section in sections:
        if start < end and lines[start] == "Resources:":
            resources_line = start

        types = [i for i in range(start, end) if lines[i] == SSM_DOCUMENT_TYPE]
        if resource and types:
            first = next(i for i in range(start + 1, end) if is_yaml_content(lines[i]))
            for index in types:
                if index != first:
                    reject("S1.Type", lines, index, resource, "expected a resource header directly above",
                           allowlist=True)
            step, declared = check_document_shape(lines, types[0], end, resource)
            command = check_step_shape(lines, step, end, resource)
            for index in range(start, command + 1):
                if is_yaml_content(lines[index]):
                    check_template_line(lines, index, resource)

            script, item, block_end = extract_item(lines, command, end, resource)
            extra = next((i for i in range(block_end, end) if is_yaml_content(lines[i])), end)
            if extra != end:
                reject("R3.ResourceEnd", lines, extra, resource,
                       "R3 mainSteps shape expected the resource to end after the runCommand item",
                       allowlist=True)
            check_parameter_uses(lines, item, resource, script, declared)
            if resource == UPGRADE_DOCUMENT:
                upgrade_body_start = item + 1
            scripts.append(script)
            continue

        for index in range(start, end):
            line = lines[index]
            if not is_yaml_content(line):
                continue
            if index == oidc_pin:
                continue
            check_template_line(lines, index, resource, section)
            content = line.strip()
            if line == SSM_DOCUMENT_TYPE:
                reject("S1.ResourceHeader", lines, index, resource,
                       "expected a resource header directly above",
                       allowlist=True)
            if content == "mainSteps:":
                reject("R2.MainStepsPlacement", lines, index, resource,
                       "expected mainSteps only within an AWS::SSM::Document resource",
                       allowlist=True)
            if content == SHELL_ACTION:
                reject("R5.ExtraAction", lines, index, resource,
                       "expected aws:runShellScript actions only within AWS::SSM::Document resources", allowlist=True)
            if content == "runCommand:":
                reject("R5.ExtraRunCommand", lines, index, resource,
                       "expected runCommand blocks only within AWS::SSM::Document resources", allowlist=True)
    if upgrade_body_start is None:
        reject("S3.UpgradeRequired", lines, resources_line, UPGRADE_DOCUMENT,
               "expected exactly one runCommand item in the upgrade document")
    return scripts, upgrade_body_start

def check_rejected(name, guard, check, *args, expected_diagnostic=None):
    try:
        check(*args)
    except AllowlistError as error:
        if error.guard != guard:
            sys.exit(f"SSM allowlist self-test: {name} was rejected by {error.guard}, expected {guard}")
        if expected_diagnostic is not None and str(error) != expected_diagnostic:
            sys.exit(f"SSM allowlist self-test: {name} expected {expected_diagnostic!r}, got {error}")
    else:
        sys.exit(f"SSM allowlist self-test: {name} ({guard}) was not rejected")

def check_template_bytes(data):
    return check_template(template_lines(data))

def check_mutations(lines):
    def find(fixture, what, candidates):
        match = next(candidates, None)
        if match is None:
            sys.exit(f"SSM allowlist self-test: fixture {fixture} could not find {what}")
        return match

    def line_index(fixture, text, start=0, end=None):
        end = len(lines) if end is None else end
        return find(fixture, repr(text), (i for i in range(start, end) if lines[i] == text))

    def before(index, *replacement):
        return slice(index, index), replacement

    def replace(index, *replacement):
        return slice(index, index + 1), replacement

    parameters = line_index("duplicate-oidc-pattern", "Parameters:")
    template_description = find("invalid-template-description", "the top-level Description line",
                                (i for i in range(parameters) if lines[i].startswith("Description: ")))
    rules = line_index("duplicate-oidc-pattern", "Rules:")
    resources = line_index("duplicate-resources", "Resources:")
    outputs = line_index("extra-top-level-key", "Outputs:")
    oidc = line_index("duplicate-oidc-pattern", OIDC_ALLOWED_PATTERN, parameters + 1, rules)

    headers = {match[1] for line in lines if (match := SECTION_KEY.fullmatch(line))}

    def free_logical_id(stem):
        name = stem
        suffix = 1
        while name in headers:
            name = f"{stem}{suffix}"
            suffix += 1
        return name

    operator_document = free_logical_id("SsmContractFixtureDocument")
    iam_role = free_logical_id("SsmContractFixtureRole")
    indent_fixture = free_logical_id("SsmContractIndentFixture")
    document_fixture = [
        f"  {operator_document}:",
        SSM_DOCUMENT_TYPE,
        "    Properties:",
        "      Name: ssm-contract-fixture",
        "      DocumentType: Command",
        "      DocumentFormat: YAML",
        "      UpdateMethod: NewVersion",
        "      Content:",
        '        schemaVersion: "2.2"',
        "        description: Contract fixture",
        "        mainSteps:",
        "          " + SHELL_ACTION,
        "            name: contractFixture",
        "            inputs:",
        '              timeoutSeconds: "60"',
        "              runCommand:",
        "                - '/usr/local/sbin/babyjamjam-ci-operator status preview'",
    ]
    role_fixture = [f"  {iam_role}:", "    Type: AWS::IAM::Role", "    Properties:"]
    (start, ssm_type, properties, named, doc_type, doc_format, update, content, schema, description,
     step, action, name, inputs, timeout, command, item) = range(outputs, outputs + len(document_fixture))
    end = iam_start = item + 1
    iam_end = iam_start + len(role_fixture)
    lines = lines[:outputs] + document_fixture + role_fixture + lines[outputs:]
    outputs = iam_end
    try:
        check_template(lines)
    except AllowlistError as error:
        sys.exit(f"SSM allowlist self-test: fixture base was rejected by {error.guard}: {error}")

    upgrade_start, upgrade_end, _, _ = find(
        "upgrade-body-one-char", UPGRADE_DOCUMENT,
        (entry for entry in template_sections(lines) if entry[2] == UPGRADE_DOCUMENT),
    )
    upgrade_item = line_index("upgrade-body-one-char", LITERAL_ITEM, upgrade_start, upgrade_end)
    parameters_key = "        parameters:"
    commit_declaration = ("          CommitSha:", "            type: String",
                          f'            allowedPattern: "{PARAMETER_PATTERNS["CommitSha"]}"')
    commit_use = '                - \'/usr/local/sbin/babyjamjam-ci-operator deploy preview "{{ CommitSha }}"\''
    unknown_use = '                - \'/usr/local/sbin/babyjamjam-ci-operator diagnostics preview "{{ Other }}"\''

    def document_parameters(*declarations, call=commit_use):
        return slice(step, item + 1), (parameters_key, *declarations, *lines[step:item], call)

    # Each tuple makes one splice against the fixture base. Fixture contents are never executed.
    fixtures = (
        ("tab-in-comment", "F1.Charset", before(resources, "# reviewed\tcomment")),
        ("nel-in-comment", "F1.Charset", before(resources, "# reviewed\x85comment")),
        ("cr-in-comment", "F1.Charset", before(resources, "# reviewed\r")),
        ("invalid-template-description", "F2.TopLevelKey", replace(template_description, 'Description: "Fixture"')),
        ("extra-top-level-key", "F2.TopLevelKey", before(outputs, "Notes: here")),
        ("duplicate-resources", "F2.TopLevelKey", before(resources, "Resources:")),
        ("reordered-top-level-keys", "F2.TopLevelKey",
         (slice(parameters, resources), lines[rules:resources] + lines[parameters:rules])),
        ("missing-outputs", "F2.MissingTopLevelKey", (slice(outputs, None), ())),
        ("outputs-backslash", "F3.Backslash", before(outputs + 1, f"  {iam_role}:", r'    Value: "a\b"')),
        ("non-ssm-backslash", "F3.Backslash", before(iam_start + 1, r'    Metadata: "a\b"')),
        ("oidc-pattern-outside-parameters", "F3.Backslash", before(iam_start + 2, "  " + OIDC_ALLOWED_PATTERN)),
        ("unclosed-double-quote", "G1.QuoteForm", before(iam_start + 1, '    Metadata: "fixture')),
        ("unclosed-single-quote", "G1.QuoteForm", before(iam_start + 1, "    Metadata: 'fixture")),
        ("quote-in-plain-key", "G1.QuoteForm", before(iam_start + 1, '    Note"x: "open')),
        ("apostrophe-in-description", "G1.QuoteForm", before(iam_start + 1, "    Description: The node's agent")),
        ("quote-in-comment", "G1.CommentQuote", before(properties + 1, '    # "fixture"')),
        ("trailing-space", "G1.TrailingSpace", before(iam_start + 1, "    DeletionPolicy: Retain ")),
        ("unclosed-square-bracket", "G1.FlowForm", before(iam_start + 1, "    Metadata: [fixture")),
        ("unclosed-brace", "G1.FlowForm", before(iam_start + 1, "    Metadata: {fixture")),
        ("bracket-in-plain-key", "G1.FlowForm", before(iam_start + 1, "    Note]x: [open")),
        ("block-scalar-indent-indicator", "G1.BlockScalarForm", before(iam_start + 1, "    Metadata: |2")),
        ("anchor-in-value", "G1.Indicator", before(iam_start + 1, "    Metadata: &fixture []")),
        ("padded-section-key", "G2.SectionKey", before(iam_end, f"  {iam_role} :")),
        ("quoted-section-key", "G2.SectionKey", before(iam_end, f'  "{iam_role}": {{}}')),
        ("section-entry-indent-six", "G2.EntryIndent",
         before(iam_end, f"  {indent_fixture}:", "      Type: AWS::CloudFormation::WaitConditionHandle")),
        ("indent-three-after-entry-start", "G2.OddIndent",
         before(iam_end, f"  {indent_fixture}:", "    Type: AWS::CloudFormation::WaitConditionHandle",
                "   DeletionPolicy: Retain")),
        ("duplicate-ssm-resource", "G2.DuplicateResource", before(end, *lines[start:end])),
        ("duplicate-iam-resource", "G2.DuplicateResource", before(iam_end, *lines[iam_start:iam_end])),
        ("duplicate-parameters-key", "G2.DuplicateParameter", before(rules, f"  {iam_role}:", f"  {iam_role}:")),
        ("duplicate-rules-key", "G2.DuplicateSectionKey", before(resources, f"  {iam_role}:", f"  {iam_role}:")),
        ("duplicate-outputs-key", "G2.DuplicateSectionKey", before(outputs + 1, f"  {iam_role}:", f"  {iam_role}:")),
        ("missing-oidc-pattern", "G4.OidcPattern", replace(oidc)),
        ("duplicate-oidc-pattern", "G4.OidcPattern", before(oidc + 1, OIDC_ALLOWED_PATTERN)),
        ("duplicate-oidc-pattern-outside-parameter", "G4.OidcPattern", before(iam_start + 1, OIDC_ALLOWED_PATTERN)),
        ("oidc-pattern-outside-parameter", "G4.OidcPlacement",
         replace(oidc, f"  {iam_role}:", "    Type: String", OIDC_ALLOWED_PATTERN)),
        ("oidc-extra-allowed-pattern", "G4.OidcExtraAllowedPattern", before(oidc + 1, '    AllowedPattern: ".*"')),
        ("quoted-run-command-key", "R1.RunCommand", before(iam_start + 1, '    "runCommand": fixture')),
        ("main-steps-outside-document", "R2.MainStepsPlacement", before(iam_start + 1, "    mainSteps:")),
        ("ssm-type-without-resource", "S1.ResourceHeader", before(resources + 1, lines[ssm_type])),
        ("misplaced-type", "S1.Type", before(start + 1, "    Metadata: {}")),
        ("resource-metadata", "S1.Properties", replace(properties, "    Metadata:")),
        ("invalid-document-name", "S1.Name", replace(named, '      Name: "operator"')),
        ("session-document-type", "S1.DocumentType", replace(doc_type, "      DocumentType: Session")),
        ("document-format-json", "S1.DocumentFormat", replace(doc_format, "      DocumentFormat: JSON")),
        ("document-update-method", "S1.UpdateMethod", replace(update, "      UpdateMethod: Replace")),
        ("document-content-key", "S1.Content", replace(content, "      Body:")),
        ("extra-properties-key", "S1.Content", before(content, "      Tags: []")),
        ("document-schema-version", "S1.SchemaVersion", replace(schema, '        schemaVersion: "2.0"')),
        ("quoted-description", "S1.Description", replace(description, '        description: "Reviewed description"')),
        ("missing-main-steps", "S1.MainSteps", replace(step, "        steps:")),
        ("missing-step-action", "R3.Action", replace(action, "          - note: fixture")),
        ("invalid-step-name", "R3.Name", replace(name, "            name: invalid-name")),
        ("missing-inputs-key", "R3.Inputs", replace(inputs, "            arguments:")),
        ("unquoted-timeout", "R3.TimeoutSeconds", replace(timeout, lines[timeout].replace('"', ""))),
        ("missing-run-command-key", "R3.RunCommand", replace(command, "              commands:")),
        ("extra-input-key", "R3.RunCommand", before(command, "              label: fixture")),
        ("second-step", "R3.ResourceEnd", before(item + 1, *lines[action:item + 1])),
        ("run-item-indent", "R3.ItemIndent", replace(item, "  " + lines[item])),
        ("second-run-item", "R3.SingleItem", before(item + 1, lines[item])),
        ("zero-run-items", "R3.ZeroItems", replace(item)),
        ("operator-call-suffix", "R4.OperatorCall", replace(item, lines[item][:-1] + "; id'")),
        ("operator-call-in-upgrade", "R4.UpgradeLiteral", (slice(upgrade_item, upgrade_end), (commit_use,))),
        ("loose-commit-sha-pattern", "S2.ParameterPattern",
         document_parameters(*commit_declaration[:2], '            allowedPattern: "^.*$"')),
        ("parameter-string-list", "S2.ParameterType",
         document_parameters(commit_declaration[0], "            type: StringList", commit_declaration[2])),
        # An unknown name has no mapped pattern. Match the pattern check's interpolation of None
        # and reference the name in a valid call so only the name guard can reject this fixture.
        ("unknown-parameter", "S2.ParameterName",
         document_parameters("          Other:", commit_declaration[1], '            allowedPattern: "None"',
                             call=unknown_use)),
        ("duplicate-parameter", "S2.UniqueParameter", document_parameters(*commit_declaration, *commit_declaration)),
        ("undeclared-parameter", "S2.UndeclaredUse", replace(item, unknown_use)),
        ("unused-parameter", "S2.UnusedDeclaration",
         before(step, parameters_key, *commit_declaration)),
        ("upgrade-body-one-char", "S3.UpgradePin", replace(upgrade_item + 1, lines[upgrade_item + 1] + ".")),
        ("missing-upgrade-document", "S3.UpgradeRequired", (slice(upgrade_start, upgrade_end), ())),
        ("non-ssm-action", "R5.ExtraAction", before(iam_start + 1, "    Metadata:", "      " + SHELL_ACTION)),
        ("non-ssm-run-command", "R5.ExtraRunCommand",
         before(iam_start + 1, "    Metadata:", "      runCommand:", "        - fixture")),
    )
    for name, want, (location, replacement) in fixtures:
        mutated = lines.copy()
        mutated[location] = replacement
        check_rejected(name, want, check_template_bytes, "\n".join(mutated).encode("utf-8"))

    # Keep the expected wording, found line, and hint independent of the checker.
    pinned_diagnostics = (
        ("quoted-ssm-type", "R1.Type", '    Type: "AWS::SSM::Document"',
         "this line contains AWS::SSM::, so it must be exactly '    Type: AWS::SSM::Document'"
         '; found:     Type: "AWS::SSM::Document"'
         "; this contract test pins the SSM documents — if the change is intended, "
         "update the allowlist in this test in the same change"),
        ("run-document-action", "R1.Action", "    - action: aws:runDocument",
         "this line begins with action and a colon, so it must be exactly '- action: aws:runShellScript'"
         "; found:     - action: aws:runDocument"
         "; this contract test pins the SSM documents — if the change is intended, "
         "update the allowlist in this test in the same change"),
        ("quoted-action-scalar", "R1.Action", '    - "action: restart the service"',
         "this line begins with action and a colon, so it must be exactly '- action: aws:runShellScript'"
         '; found:     - "action: restart the service"'
         "; this contract test pins the SSM documents — if the change is intended, "
         "update the allowlist in this test in the same change"),
        ("plain-action-scalar", "R1.Action", "    - action:x",
         "this line begins with action and a colon, so it must be exactly '- action: aws:runShellScript'"
         "; found:     - action:x"
         "; this contract test pins the SSM documents — if the change is intended, "
         "update the allowlist in this test in the same change"),
        ("note", "R1.RunShellScript", "    note: aws:runShellScript",
         "this line contains runShellScript, so it must be exactly '- action: aws:runShellScript'"
         "; found:     note: aws:runShellScript"
         "; this contract test pins the SSM documents — if the change is intended, "
         "update the allowlist in this test in the same change"),
        ("run-command-in-comment", "R1.RunCommand", "    Key: x # runCommand",
         "this line contains runCommand, so it must be exactly 'runCommand:'"
         "; found:     Key: x # runCommand"
         "; this contract test pins the SSM documents — if the change is intended, "
         "update the allowlist in this test in the same change"),
        ("quoted-main-steps-key", "R1.MainSteps", '    "mainSteps": fixture',
         "this line contains mainSteps, so it must be exactly 'mainSteps:'"
         '; found:     "mainSteps": fixture'
         "; this contract test pins the SSM documents — if the change is intended, "
         "update the allowlist in this test in the same change"),
    )
    pinned_index = iam_start + 1
    for name, guard, line, expected_text in pinned_diagnostics:
        mutated = lines[:pinned_index] + [line] + lines[pinned_index:]
        expected = f"{iam_role}: line {pinned_index + 1}: {expected_text}"
        check_rejected(name, guard, check_template, mutated, expected_diagnostic=expected)

    generic = (
        "is only accepted as one whole quoted value ending the line "
        '''(key: "text", - 'text', or "key": value); reword the text or quote the whole value'''
    )
    comment = "a comment may not follow a quoted value; put it on its own line"
    comment_quote = """comments may not contain ' or "; remove it"""
    doubled = "a doubled quote is not accepted; reword the text or use the other kind of quote"
    value_tail = "text follows the closing quote; quote the whole value or reword it"
    quoted_key_value_tail = (
        'text follows the closing quote; a quoted key takes one unquoted value ("key": value), '
        'so reword the value without quotes'
    )
    item_tail = "text follows the closing quote; reword it so that the whole item is one quoted text"
    key_separator = 'a quoted key must be followed directly by a colon and one space ("key": value)'
    key_quote = 'a key may only be quoted with double quotes ("key": value)'
    key_needs_value = 'a quoted key needs a value on the same line ("key": value)'
    unquoted_value = (
        'a quoted key takes an unquoted value ("key": value); '
        'remove the quotes if the value reads the same without them, otherwise use an unquoted key'
    )
    quoted_key_required = (
        'a quoted key takes an unquoted value ("key": value); '
        'remove the quotes if the value reads the same without them, otherwise reword the value (this key must stay quoted)'
    )
    nested_item = "a quote is not accepted in a nested item (- - …); use a single-level item or text without quotes"
    unclosed = "this quote is not closed on the same line"
    one_space = "exactly one space is accepted here"
    pinned_form = "; fixing the quotes will not be enough: "
    quote_diagnostics = (
        ("nested-quoted-item", '    - - "x"', 7, nested_item),
        ("nested-item-marker-boundaries", '    -  - "x"', 8, nested_item),
        ("near-nested-item-marker", '    - -prefix "value"', 15, f'" {generic}'),
        ("nested-item-with-quote-tail", "    - - 'x' y", 7, nested_item),
        ("nested-quoted-key", '    - - "x": y', 7, nested_item),
        ("nested-item-with-quoted-value", "        - - Key: 'v'", 11, nested_item),
        ("nested-item-with-quote-in-plain-text", '    - - text "x"', 7, nested_item),
        ("three-leading-items", '    - - - "x"', 7, nested_item),
        ("plain-key-quote-column", '      Note"x: "open', 11, f'" {generic}'),
        ("plain-description-quote-column", "      Description: Lets the node's agent talk", 33, f"' {generic}"),
        ("comment-after-quoted-value", '    Key: "a" # c', 13, comment),
        ("padded-comment-after-quoted-value", '    Key: "a"  # c', 13, comment),
        ("space-only-after-comment-marker", '    Key: "a"# c', 13, comment),
        ("space-only-before-comment-marker", '    Key: "a" #c', 13, comment),
        ("unspaced-comment-after-quoted-value", '    Key: "a"#c', 13, comment),
        ("comment-after-quoted-item", '    - "a" # c', 10, comment),
        ("unspaced-comment-after-quoted-item", '    - "x"#c', 10, comment),
        ("doubled-single-quote", "    Key: 'it''s'", 14, doubled),
        ("doubled-double-quote", '    Key: "a""b"', 13, doubled),
        ("different-quote-after-quoted-value", '''    Key: "a"'b''', 13, value_tail),
        ("text-after-quoted-value", '      Description: "Fast" deploy role for the node', 26, value_tail),
        ("text-after-tagged-quoted-value", '    Key: !Sub "a" b', 18, value_tail),
        ("space-before-quoted-value", '    Key:  "a"', 10, one_space),
        ("spacing-before-comment-order", '    Description:  "Fixture"# note', 18, one_space),
        ("bare-quoted-key", '    "a":', 8, key_needs_value),
        ("padded-bare-quoted-key", '    "a" :', 8, key_needs_value),
        ("twice-padded-bare-quoted-key", '    "a"  :', 8, key_needs_value),
        ("padded-bare-quoted-item-key", '    - "a" :', 10, key_needs_value),
        ("padded-quoted-key-with-value", '    "a" : b', 8, key_separator),
        ("space-after-quoted-key", '    "Key" : value', 10, key_separator),
        ("two-spaces-after-quoted-key", '    "k"  : value', 8, key_separator),
        ("no-space-after-colon", '    "Key":value', 10, key_separator),
        ("quoted-key-and-value", '      "a:b": "c"', 14, unquoted_value),
        ("quoted-key-and-string-boolean", '    "k": "true"', 10, unquoted_value),
        ("quoted-key-and-tagged-quoted-value",
         '                "aws:SourceArn": !Sub "arn:${AWS::Partition}:ssm:x"', 39, unquoted_value),
        ("quoted-key-and-ref-quoted-value", '    "k": !Ref "v"', 15, unquoted_value),
        ("quoted-key-and-padded-value", '    "k":  "v"', 10, one_space),
        ("quoted-key-and-padded-tagged-value", '    "k": !Sub  "v"', 15, one_space),
        ("quoted-value-tail-order", '    "k": prefix "v" # comment', 17, f'" {generic}'),
        ("quoted-key-and-unclosed-value", '    "k": "abc', 10, unclosed),
        ("quoted-key-and-doubled-quote", "    \"k\": 'it''s'", 14, doubled),
        ("quoted-key-and-doubled-double-quote", '    "k": "v""w"', 13, doubled),
        ("quoted-key-and-unspaced-comment", '    "k": "v"#c', 13, comment),
        ("quoted-key-and-spaced-comment", '    "k": "v" # c', 13, comment),
        ("quoted-key-and-value-tail", "    \"k\": 'v'tail", 13, quoted_key_value_tail),
        ("quoted-key-and-punctuation-after-value", "    \"k\": 'v'?&On", 13, quoted_key_value_tail),
        ("quoted-key-and-space-after-value", '    "k": "v" x', 13, quoted_key_value_tail),
        ("quoted-key-and-tagged-value-tail", '    "k": !Sub "v"x', 18, quoted_key_value_tail),
        ("tag-inside-plain-value", '    "k": x !Sub "v"', 17, f'" {generic}'),
        ("text-after-single-quoted-item", "    - 'x' y", 10, item_tail),
        ("text-after-double-quoted-item", '    - "x" y', 10, item_tail),
        ("colon-after-quoted-item-tail", '    "x" y: z', 8, item_tail),
        ("single-quoted-key", "    'Key': value", 5, key_quote),
        ("bare-single-quoted-key-order", "    'Key':", 5, key_quote),
        ("padded-single-quoted-key", "    'Key' : value", 5, key_quote),
        ("double-quote-in-trailing-comment", '    Key: a #"x', 13, comment_quote),
        ("apostrophe-in-trailing-comment", "    Key: a # it's", 16, comment_quote),
        ("quote-after-unspaced-hash", '    Key: a#"x', 12, f'" {generic}'),
        ("quote-in-flow-value", '    Key: [a, "b"]', 14, f'" {generic}'),
        ("unclosed-quote-column", '    Key: "abc', 10, unclosed),
        ("hash-inside-quoted-key", '      "Support #1": Contact "Ops"', 29, f'" {generic}'),
        ("comment-after-quoted-key", '      "Support Team": Ops # "primary"', 29, comment_quote),
        ("quoted-boolean-key-and-value", '    "On": "x"', 11, quoted_key_required),
        ("quoted-uppercase-boolean-key-and-value", '    "TRUE": "x"', 13, quoted_key_required),
        ("quoted-leading-space-boolean-key-and-value", '    " On": "x"', 12, quoted_key_required),
        ("quoted-trailing-space-boolean-key-and-value", '    "On ": "x"', 12, quoted_key_required),
        ("quoted-leading-space-key-and-value", '    " a": "x"', 11, quoted_key_required),
        ("quoted-near-scalar-key-and-value", '    "Online": "x"', 15, unquoted_value),
        ("quoted-tag-like-key-and-value", '    "!a": "x"', 11, quoted_key_required),
        ("quoted-digit-key-and-value", '    "1": "x"', 10, quoted_key_required),
        ("quoted-tilde-key-and-value", '    "~": "x"', 10, quoted_key_required),
        ("quoted-key-with-internal-space-and-value", '    "a b": "x"', 12, quoted_key_required),
        ("quoted-empty-key-and-value", '    "": "x"', 9, quoted_key_required),
        ("quoted-plain-punctuation-key-and-value", '    "a/b-c.d_e": "x"', 18, unquoted_value),
        ("quoted-key-and-padded-plain-value-with-comment", "    \"k\":  value # it's", 21, comment_quote),
        ("quoted-key-and-padded-comment", '    "k":  # "c"', 13, comment_quote),
        ("quoted-key-and-padded-tagged-plain-value", '    "k": !Sub  x "y"', 18, f'" {generic}'),
        ("quoted-action-and-value", '    "action": "x"', 15,
         unquoted_value + pinned_form +
         "this line begins with action and a colon, so it must be exactly '- action: aws:runShellScript'"),
        ("quoted-run-command-and-value", '    "runCommand": "x"', 19,
         unquoted_value + pinned_form + "this line contains runCommand, so it must be exactly 'runCommand:'"),
        ("quoted-main-steps-and-value", '    "mainSteps": "x"', 18,
         unquoted_value + pinned_form + "this line contains mainSteps, so it must be exactly 'mainSteps:'"),
        ("quoted-ssm-type-and-value", '    "AWS::SSM::Document": "x"', 27,
         unquoted_value + pinned_form +
         "this line contains AWS::SSM::, so it must be exactly '    Type: AWS::SSM::Document'"),
        ("quoted-run-shell-script-with-tail", '    Key: "runShellScript" tail', 26,
         value_tail + pinned_form +
         "this line contains runShellScript, so it must be exactly '- action: aws:runShellScript'"),
        ("plain-quoted-value-with-tail", '    Key: "x" tail', 13, value_tail),
        ("quoted-pinned-type", '    "Type": "AWS::SSM::Document"', 13, unquoted_value),
        ("quoted-pinned-main-steps", '        "mainSteps":', 20, key_needs_value),
        ("quoted-pinned-action", '          - "action": "aws:runShellScript"', 23, unquoted_value),
        ("single-quoted-pinned-type-key", "    'Type': AWS::SSM::Document", 5, key_quote),
        ("quoted-padded-pinned-type", '    "Type":  "AWS::SSM::Document"', 13,
         one_space + pinned_form +
         "this line contains AWS::SSM::, so it must be exactly '    Type: AWS::SSM::Document'"),
        ("action-with-split-main-steps", "    - action: the first mainStep's", 33,
         f"' {generic}" + pinned_form +
         "this line begins with action and a colon, so it must be exactly '- action: aws:runShellScript'"),
        ("padded-quoted-action-scalar", '    -  "action: x"', 7,
         one_space + pinned_form +
         "this line begins with action and a colon, so it must be exactly '- action: aws:runShellScript'"),
        ("quote-splits-main-steps", "      Description: Runs the first mainStep's command", 43, f"' {generic}"),
        ("quote-splits-run-command", '    Key: run"Command" x', 13, f'" {generic}'),
    )
    quote_index = iam_start + 2
    for name, line, column, message in quote_diagnostics:
        mutated = lines[:quote_index] + [line] + lines[quote_index:]
        expected = f"{iam_role}: line {quote_index + 1}: column {column}: {message}; found: {line}"
        check_rejected(name, "G1.QuoteForm", check_template, mutated, expected_diagnostic=expected)

    scalar_key_diagnostics = (
        ("digit-section-key", "1Ghost", "a section key must start with a letter; rename it"),
        ("yaml-boolean-section-key", "On", "On is a YAML boolean word, refused in any letter case; rename it"),
        ("mixed-case-boolean-section-key", "yEs", "yEs is a YAML boolean word, refused in any letter case; rename it"),
        ("yaml-null-section-key", "Null", "Null is the YAML null word, refused in any letter case; rename it"),
        ("mixed-case-null-section-key", "nULL", "nULL is the YAML null word, refused in any letter case; rename it"),
    )
    for name, key, message in scalar_key_diagnostics:
        entry = [f"  {key}:", "    Type: AWS::CloudFormation::WaitConditionHandle"]
        mutated = lines[:iam_end] + entry + lines[iam_end:]
        expected = f"{key}: line {iam_end + 1}: {message}; found: {entry[0]}"
        check_rejected(name, "G2.ScalarKey", check_template, mutated, expected_diagnostic=expected)

    # Exercise placement with the exact body so the pin accepts it when placement is unchecked.
    literal = [lines[command], *lines[upgrade_item:upgrade_end]]
    check_rejected("literal-outside-upgrade", "R4.LiteralPlacement", extract_item,
                   literal, 0, len(literal), operator_document)

def check_upgrade_mutations():
    body = ["# fixture", UPGRADE_OPENER, "upgrade_fixture() {", "  :", "}", "upgrade_fixture", UPGRADE_DELIMITER]
    fixtures = (
        ("heredoc-comment", "S3.HeredocComment", ["# << fixture", *body[1:]]),
        ("heredoc-opener", "S3.HeredocOpener", [body[0], "fixture", *body[2:]]),
        ("heredoc-definition", "S3.HeredocDefinition", [*body[:2], "upgrade_fixture(){", *body[3:]]),
        ("heredoc-early-terminator", "S3.HeredocEarlyTerminator", [*body[:3], UPGRADE_DELIMITER, *body[3:]]),
        ("heredoc-missing-brace", "S3.HeredocMissingBrace", body[:4]),
        ("heredoc-closing-brace", "S3.HeredocClosingBrace", [*body[:4], "} # fixture", *body[5:]]),
        ("heredoc-function-call", "S3.HeredocCall", [*body[:5], "other_fixture", body[6]]),
        ("heredoc-terminator", "S3.HeredocTerminator", body[:-1]),
        ("heredoc-trailing-content", "S3.HeredocTrailingContent", [*body, "fixture"]),
    )
    for name, guard, mutated in fixtures:
        check_rejected(name, guard, check_upgrade_heredoc, mutated, mutated, 0)
    parse = subprocess.CompletedProcess(["/bin/bash", "-n"], 2, stderr="/bin/bash: line 2: fixture syntax error\n")
    check_rejected("bash-syntax", "S3.BashSyntax", check_upgrade_bash, body, 0, 1, parse)

template, out_dir = map(Path, sys.argv[1:])
try:
    lines = template_lines(template.read_bytes())
    scripts, upgrade_body_start = check_template(lines)
    check_mutations(lines)
    check_upgrade_mutations()
    # Only the exact pinned script reaches these syntax checks.
    opener_offset, bash_body = check_upgrade_heredoc(PINNED_UPGRADE_SCRIPT.split("\n"), lines, upgrade_body_start)
    parse = subprocess.run(["/bin/bash", "-n"], input=bash_body, text=True, env={}, stderr=subprocess.PIPE)
    check_upgrade_bash(lines, upgrade_body_start, opener_offset, parse)
except AllowlistError as error:
    sys.exit(str(error))

for number, script in enumerate(scripts, start=1):
    (out_dir / f"{number}.sh").write_text(script)
SSM_SHELL_CHECK
if command -v dash >/dev/null 2>&1; then
    ssm_shell=dash
elif [[ "$(readlink -f /bin/sh)" == */dash ]]; then
    ssm_shell=/bin/sh
else
    fail "dash is required for the SSM runShellScript parse check"
fi
for ssm_script in "$ssm_shell_check_root"/*.sh; do
    "$ssm_shell" -n "$ssm_script" || fail "SSM runShellScript command does not parse under dash: $(basename "$ssm_script")"
done

assert_contains "$INFRASTRUCTURE_TEMPLATE" 'token.actions.githubusercontent.com:aud' "OIDC trust must pin the AWS audience"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'SeoulRegionOnly:' "Lightsail IAM/SSM stack must enforce the Seoul region"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'Assert: !Equals' "Lightsail IAM/SSM stack must reject deployment outside Seoul"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '!Ref AWS::Region' "Lightsail IAM/SSM stack must compare the deployment region"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ap-northeast-2' "Lightsail IAM/SSM stack must pin Seoul as the deployment region"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'UpdateMethod:[[:space:]]*NewVersion' "SSM document names must remain stable across updates"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'repo:jaino-song/babyjamjam-admin:ref:refs/heads/preview' "preview trust must pin the preview branch"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'repo:jaino-song/babyjamjam-admin:ref:refs/heads/main' "production trust must pin the main branch"
assert_not_contains "$INFRASTRUCTURE_TEMPLATE" 'repo:jaino-song/babyjamjam-admin:environment:' "deploy roles must not trust every workflow using an environment"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ssm:SendCommand' "deploy roles must only submit SSM commands"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ssm:DescribeInstanceInformation' "deploy roles must preflight SSM target uniqueness"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ssm:resourceTag/DeploymentTarget' "SSM target must be tag-scoped"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'allowedPattern:[[:space:]]*"\^\[0-9a-f\]\{40\}\$"' "SSM document must validate commit SHA"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'allowedPattern:[[:space:]]*"\^sha256:\[0-9a-f\]\{64\}\$"' "SSM document must validate image digest"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '/usr/local/sbin/babyjamjam-ci-operator deploy preview' "preview document must fix the target environment"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '/usr/local/sbin/babyjamjam-ci-operator deploy production' "production document must fix the target environment"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '^  PreviewDiagnosticsDocument:' "preview diagnostics document must be account-owned"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '^  ProductionDiagnosticsDocument:' "production diagnostics document must be account-owned"
assert_contains "$INFRASTRUCTURE_TEMPLATE" "/usr/local/sbin/babyjamjam-ci-operator diagnostics preview'" "preview diagnostics document must fix the target environment"
assert_contains "$INFRASTRUCTURE_TEMPLATE" "/usr/local/sbin/babyjamjam-ci-operator diagnostics production'" "production diagnostics document must fix the target environment"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '^  AgentLightsailDiagnosticsPolicy:' "diagnostics IAM policy must be version-controlled in the stack"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'Type:[[:space:]]*AWS::IAM::ManagedPolicy' "diagnostics IAM policy must be a managed policy"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ManagedPolicyName:[[:space:]]*AgentLightsailOperatorDiagnostics' "diagnostics IAM policy must have a stable source-of-truth name"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'PreviewDiagnosticsDocumentArn:' "preview diagnostics document ARN must be exported"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ProductionDiagnosticsDocumentArn:' "production diagnostics document ARN must be exported"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'AgentLightsailDiagnosticsPolicyArn:' "diagnostics policy ARN must be exported for explicit attachment"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ssm:ListCommands' "diagnostics policy must retain the fourth SSM read action"
preview_diagnostics_document_section="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" '  PreviewDiagnosticsDocument:')"
production_diagnostics_document_section="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" '  ProductionDiagnosticsDocument:')"
assert_text_not_contains "$preview_diagnostics_document_section" 'parameters:' "preview diagnostics document must not accept parameters"
assert_text_not_contains "$production_diagnostics_document_section" 'parameters:' "production diagnostics document must not accept parameters"
assert_text_not_contains "$preview_diagnostics_document_section" 'CommitSha|ImageDigest|RequestId' "preview diagnostics document must not accept deployment or arbitrary parameters"
assert_text_not_contains "$production_diagnostics_document_section" 'CommitSha|ImageDigest|RequestId' "production diagnostics document must not accept deployment or arbitrary parameters"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'PreviewDbReconcileDocument:' "preview reconcile document must be defined"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ProductionDbReconcileDocument:' "production reconcile document must be defined"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'Name:[[:space:]]*babyjamjam-preview-db-failover' "preview reconcile document name must be fixed for the worker"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'Name:[[:space:]]*babyjamjam-production-db-failover' "production reconcile document name must be fixed for the worker"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'PreviewDbReconcileDocumentArn:' "preview reconcile document ARN must be exported"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'ProductionDbReconcileDocumentArn:' "production reconcile document ARN must be exported"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'Value:[[:space:]]*!Sub arn:\$\{AWS::Partition\}:ssm:\$\{AWS::Region\}:\$\{AWS::AccountId\}:document/\$\{PreviewDbReconcileDocument\}' "preview reconcile document ARN must be partition-aware and Ref-based"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'Value:[[:space:]]*!Sub arn:\$\{AWS::Partition\}:ssm:\$\{AWS::Region\}:\$\{AWS::AccountId\}:document/\$\{ProductionDbReconcileDocument\}' "production reconcile document ARN must be partition-aware and Ref-based"
assert_not_contains "$INFRASTRUCTURE_TEMPLATE" 'GetAtt[[:space:]]+(Preview|Production)DbReconcileDocument\.Arn' "SSM documents must not use an unsupported Arn GetAtt"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '/usr/local/sbin/babyjamjam-ci-operator db-reconcile preview "{{ RequestId }}"' "preview reconcile document must pass only its fixed environment and UUID"
assert_contains "$INFRASTRUCTURE_TEMPLATE" '/usr/local/sbin/babyjamjam-ci-operator db-reconcile production "{{ RequestId }}"' "production reconcile document must pass only its fixed environment and UUID"
assert_contains "$INFRASTRUCTURE_TEMPLATE" 'allowedPattern:[[:space:]]*"\^\[0-9a-fA-F\]\{8\}-' "reconcile document must validate UUID request IDs"
assert_not_contains "$INFRASTRUCTURE_TEMPLATE" 'db-reconcile.*CommitSha\|db-reconcile.*ImageDigest' "reconcile documents must not accept deployment parameters"
preview_deploy_role_section="$(sed -n '/^  PreviewDeployRole:/,/^  ProductionDeployRole:/p' "$INFRASTRUCTURE_TEMPLATE")"
production_deploy_role_section="$(sed -n '/^  ProductionDeployRole:/,/^  AgentLightsailDiagnosticsPolicy:/p' "$INFRASTRUCTURE_TEMPLATE")"
assert_text_not_contains "$preview_deploy_role_section" 'DbReconcileDocument' "preview deploy role must not gain failover document access"
assert_text_not_contains "$production_deploy_role_section" 'DbReconcileDocument' "production deploy role must not gain failover document access"
assert_text_not_contains "$preview_deploy_role_section" 'DiagnosticsDocument' "preview deploy role must not gain diagnostics document access"
assert_text_not_contains "$production_deploy_role_section" 'DiagnosticsDocument' "production deploy role must not gain diagnostics document access"
diagnostics_policy_section="$(sed -n '/^  AgentLightsailDiagnosticsPolicy:/,/^Outputs:/p' "$INFRASTRUCTURE_TEMPLATE")"
assert_text_contains "$diagnostics_policy_section" 'UseFixedDiagnosticsDocuments' "diagnostics policy must name the fixed document statement"
assert_text_contains "$diagnostics_policy_section" 'TargetTaggedManagedNode' "diagnostics policy must split target authorization from document authorization"
assert_text_contains "$diagnostics_policy_section" 'ssm:resourceTag/DeploymentTarget' "diagnostics target must be tag-scoped"
assert_text_contains "$diagnostics_policy_section" 'aws:RequestedRegion:[[:space:]]*ap-northeast-2' "diagnostics policy must be Seoul-region scoped"
assert_text_contains "$diagnostics_policy_section" 'ssm:DescribeInstanceInformation' "diagnostics policy must retain instance-information reads"
assert_text_contains "$diagnostics_policy_section" 'ssm:GetCommandInvocation' "diagnostics policy must retain invocation-output reads"
assert_text_contains "$diagnostics_policy_section" 'ssm:ListCommandInvocations' "diagnostics policy must retain invocation-list reads"
assert_text_contains "$diagnostics_policy_section" 'ssm:ListCommands' "diagnostics policy must retain command-list reads"
assert_text_not_contains "$diagnostics_policy_section" 'AWS-RunShellScript|StartSession|PreviewDeployDocument|ProductionDeployDocument' "diagnostics policy must not grant deployment or session access"
assert_text_not_contains "$diagnostics_policy_section" 'Users:|Groups:|Roles:' "diagnostics policy must remain unattached until explicitly approved"

self_status_document="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" '  ProductionSelfStatusDocument:')"
self_deploy_document="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" '  ProductionSelfDeployDocument:')"
standby_document="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" '  HostStandbyDocument:')"
operator_path='/usr/local/sbin/babyjamjam-ci-operator'
assert_document_command "$self_status_document" "$operator_path status production self"
assert_document_command "$self_deploy_document" "$operator_path deploy production \"{{ CommitSha }}\" \"{{ ImageDigest }}\" self"
assert_document_command "$standby_document" "$operator_path standby production && $operator_path standby preview"
assert_text_not_contains "$self_status_document" 'parameters:' "self status must not accept parameters"
assert_text_not_contains "$standby_document" 'parameters:' "host standby must not accept parameters"

production_document_statement="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" '              - Sid: UseProductionDocument')"
template_resources="$(yaml_block "$INFRASTRUCTURE_TEMPLATE" 'Resources:')"
for document in ProductionSelfStatusDocument ProductionSelfDeployDocument HostStandbyDocument; do
    grep -Fxq '                  - !Sub arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:document/${'"$document"'}' \
        <<<"$production_document_statement" || fail "production role must allow $document"
    assert_text_not_contains "$preview_deploy_role_section" "$document" "preview role must not refer to $document"
    assert_text_not_contains "$diagnostics_policy_section" "$document" "diagnostics policy must not refer to $document"
    referrers="$(awk -v document="$document" '
        /^  [A-Za-z][A-Za-z0-9]*:$/ { resource = $1; next }
        index($0, document) { print resource }
    ' <<<"$template_resources")"
    [[ "$referrers" == "ProductionDeployRole:" ]] || fail "only the production role may refer to $document"
done
assert_document_output ProductionSelfStatusDocument AWS_PRODUCTION_SELF_STATUS_DOCUMENT_NAME
assert_document_output ProductionSelfDeployDocument AWS_PRODUCTION_SELF_DEPLOY_DOCUMENT_NAME
assert_document_output HostStandbyDocument AWS_HOST_STANDBY_DOCUMENT_NAME

assert_contains "$INSTALLER" 'root:root' "CI operator must remain root-owned"
assert_contains "$INSTALLER" '0750' "CI operator must not be executable by unprivileged users"
assert_contains "$INSTALLER" 'root:root:600' "shared deployment locks must remain root-only"
assert_contains "$CI_OPERATOR" 'acquire_lock' "deploy and reconcile must use the shared operator lock"
assert_contains "$CI_OPERATOR" 'db_reconcile()' "reconcile must be implemented by the CI operator"
assert_contains "$CI_OPERATOR" 'up -d --no-build --no-deps --force-recreate api' "route changes must recreate only the API service without a protected-path build"
assert_contains "$CI_OPERATOR" 'EXPECTED_SCHEDULERS_ENABLED' "route verification must enforce scheduler ownership"
assert_contains "$CI_OPERATOR" 'SCHEDULER_LEASE_HOLDER_ID' \
    "status must enforce the scheduler lease identity on the scheduler-owning host (ADR-010)"
assert_contains "$CI_OPERATOR" 'run_public_liveness_check' "route verification must preserve the public liveness check"
assert_contains "$CI_OPERATOR" 'sharedOk' "reconcile output must expose only safe shared probe status"
assert_contains "$CI_OPERATOR" 'directOk' "reconcile output must expose only safe direct probe status"
assert_not_contains "$CI_OPERATOR" 'docker[[:space:]]+restart' "route changes must not use docker restart"
assert_not_contains "$CI_OPERATOR" 'docker[[:space:]]+compose[[:space:]]+run' "probes must not create a second Compose API instance"
assert_not_contains "$CI_OPERATOR" 'postgres(ql)?://' "operator source must not contain database URLs"
assert_not_contains "$CI_OPERATOR" '{{range \.Config\.Env}}{{println \.}}{{end}}' "operator must not print the full container environment"
assert_contains "$PREVIEW_OPERATOR" 'legacy preview operator is retired' "legacy preview operator must fail closed"
assert_not_contains "$PREVIEW_OPERATOR" 'docker|compose|BACKEND_ENV_FILE|DATABASE_CONNECTION_MODE|deploy\.sh|rollback\.sh' "legacy preview operator must not retain an unsafe alternate path"
assert_contains "$CI_OPERATOR" 'run_as_root' "fixed Docker/Compose operations must run from the root operator"
assert_contains "$CI_OPERATOR" 'id -nG ubuntu' "operator must inspect ubuntu Docker membership before automation"
assert_contains "$CI_OPERATOR" 'ubuntu must not belong to the docker group' "operator must fail closed on ubuntu Docker membership"
assert_contains "$CI_OPERATOR" 'root:root:600' "root operator must require an exact root-owned environment file"
assert_contains "$CI_OPERATOR" 'db_route=' "status must expose the authoritative database route"
assert_contains "$CI_OPERATOR" 'runtime_route=' "status must expose the verified runtime route"
assert_contains "$CI_OPERATOR" 'db_readiness=ok' "status must expose database readiness"
assert_contains "$CI_OPERATOR" 'verify_api_runtime "\$ROUTE_STATE_ACTIVE_ROUTE"' "status must verify the persisted route"
assert_contains "$CI_OPERATOR" 'run_internal_ready_check' "runtime invariant must include internal readiness"
assert_contains "$CI_OPERATOR" 'run_public_ready_check' "runtime invariant must include public readiness"
assert_contains "$CI_OPERATOR" 'run_public_liveness_check' "runtime invariant must include public liveness"
assert_contains "$CI_OPERATOR" '&& status_output="\$\(status_environment' "deploy success must require the full status invariant"
assert_contains "$CI_OPERATOR" '&& status_environment >>' "rollback recovery must require the full status invariant"
assert_not_contains "$CI_OPERATOR" 'run_as_deployer /usr/bin/docker' "Docker must not run as the ubuntu deployer"
assert_not_contains "$CI_OPERATOR" 'run_as_deployer /usr/bin/docker compose' "Compose must not run as the ubuntu deployer"
assert_contains "$DEPLOY_SCRIPT" 'DATABASE_CONNECTION_MODE' "deploy script must accept the persisted route mode"
assert_contains "$ROLLBACK_SCRIPT" 'DATABASE_CONNECTION_MODE' "rollback script must accept the persisted route mode"
assert_contains "$DEPLOY_SCRIPT" '^#!/bin/bash$' "deployment must use the fixed root Bash interpreter"
assert_contains "$ROLLBACK_SCRIPT" '^#!/bin/bash$' "rollback must use the fixed root Bash interpreter"
assert_contains "$DEPLOY_SCRIPT" 'group/world accessible' "deploy script must reject exposed backend environment files"
assert_contains "$ROLLBACK_SCRIPT" 'group/world accessible' "rollback script must reject exposed backend environment files"
assert_contains "$DEPLOY_SCRIPT" 'root:root mode 0600' "deploy script must require root-owned 0600 environment files"
assert_contains "$ROLLBACK_SCRIPT" 'root:root mode 0600' "rollback script must require root-owned 0600 environment files"
assert_contains "$DEPLOY_SCRIPT" 'must run as root' "manual deployment script must not expose an ubuntu Docker path"
assert_contains "$ROLLBACK_SCRIPT" 'must run as root' "manual rollback script must not expose an ubuntu Docker path"
assert_contains "$DEPLOY_SCRIPT" 'PROTECTED_ARTIFACT_DIRECTORY="/usr/local/libexec/babyjamjam-ci-operator"' "deployment must pin the protected runtime bundle"
assert_contains "$ROLLBACK_SCRIPT" 'PROTECTED_ARTIFACT_DIRECTORY="/usr/local/libexec/babyjamjam-ci-operator"' "rollback must pin the protected runtime bundle"
assert_contains "$DEPLOY_SCRIPT" 'PROTECTED_OPERATOR_PATH="/usr/local/sbin/babyjamjam-ci-operator"' "deployment must validate the installed operator entrypoint"
assert_contains "$ROLLBACK_SCRIPT" 'PROTECTED_OPERATOR_PATH="/usr/local/sbin/babyjamjam-ci-operator"' "rollback must validate the installed operator entrypoint"
assert_contains "$DEPLOY_SCRIPT" 'validate_protected_bundle_paths' "deployment must reject mixed or stale bundle paths"
assert_contains "$ROLLBACK_SCRIPT" 'validate_protected_bundle_paths' "rollback must reject mixed or stale bundle paths"
assert_contains "$DEPLOY_SCRIPT" 'readonly SAFE_PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"' "deployment must declare the fixed operator PATH"
assert_contains "$ROLLBACK_SCRIPT" 'readonly SAFE_PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"' "rollback must declare the fixed operator PATH"
assert_contains "$DEPLOY_SCRIPT" 'export PATH="\$SAFE_PATH"' "deployment must discard inherited PATH entries"
assert_contains "$ROLLBACK_SCRIPT" 'export PATH="\$SAFE_PATH"' "rollback must discard inherited PATH entries"
assert_contains "$DEPLOY_SCRIPT" 'repository deployment helper is retired' "repository deployment entrypoint must fail closed"
assert_contains "$ROLLBACK_SCRIPT" 'repository rollback helper is retired' "repository rollback entrypoint must fail closed"
assert_contains "$EDGE_SCRIPT" '^#!/bin/bash$' "retired edge helper must use the fixed root Bash interpreter"
assert_contains "$EDGE_SCRIPT" 'repository edge deployment helper is retired' "repository edge deployment must fail closed"
assert_not_contains "$EDGE_SCRIPT" 'docker|compose|Caddyfile|REPOSITORY_ROOT|git -C' "retired edge helper must not retain a root runtime path"
assert_not_contains "$DEPLOY_SCRIPT" 'REPOSITORY_ROOT' "deployment must not derive a Compose file from the repository"
assert_not_contains "$ROLLBACK_SCRIPT" 'REPOSITORY_ROOT' "rollback must not derive a Compose file from the repository"
assert_not_contains "$DEPLOY_SCRIPT" 'compose[^[:space:]]*[[:space:]].*build' "protected deployment must not build from a relative Compose context"
assert_ordered_contains "$DEPLOY_SCRIPT" 'up -d --no-build --remove-orphans' 'up -d --no-build --no-deps --force-recreate api' "protected deployment must start dependencies before recreating the API service"
assert_ordered_contains "$ROLLBACK_SCRIPT" 'up -d --no-build --remove-orphans' 'up -d --no-build --no-deps --force-recreate api' "protected rollback must start dependencies before recreating the API service"
assert_contains "$DEPLOY_SCRIPT" 'up -d --no-build --no-deps --force-recreate api' "protected deployment retries must recreate only the API service"
assert_contains "$ROLLBACK_SCRIPT" 'up -d --no-build --no-deps --force-recreate api' "protected rollback must recreate only the API service"
assert_contains "$DEPLOY_SCRIPT" 'requires BACKEND_BUILD_IMAGE=false and a preloaded image' "protected deployment must require a preloaded image"
assert_contains "$DEPLOY_SCRIPT" 'PROTECTED_COMPOSE_ENV_FILE="/dev/null"' "protected deployment must use a fixed empty interpolation environment"
assert_contains "$ROLLBACK_SCRIPT" 'PROTECTED_COMPOSE_ENV_FILE="/dev/null"' "protected rollback must use a fixed empty interpolation environment"
assert_contains "$CI_OPERATOR" 'ROOT_COMPOSE_ENV_FILE="/dev/null"' "root operator must use a fixed empty interpolation environment"
assert_contains "$DEPLOY_SCRIPT" 'cd "\$PROTECTED_ARTIFACT_DIRECTORY"' "protected deployment must enter the validated artifact directory"
assert_contains "$ROLLBACK_SCRIPT" 'cd "\$PROTECTED_ARTIFACT_DIRECTORY"' "protected rollback must enter the validated artifact directory"
assert_contains "$CI_OPERATOR" 'cd "\$ROOT_ARTIFACT_DIRECTORY"' "root operator must enter the validated artifact directory"
assert_contains "$DEPLOY_SCRIPT" '--project-directory "\$PROTECTED_ARTIFACT_DIRECTORY"' "protected deployment must pin the Compose project directory"
assert_contains "$ROLLBACK_SCRIPT" '--project-directory "\$PROTECTED_ARTIFACT_DIRECTORY"' "protected rollback must pin the Compose project directory"
assert_contains "$CI_OPERATOR" '--project-directory "\$ROOT_ARTIFACT_DIRECTORY"' "root operator must pin the Compose project directory"
assert_compose_env_isolation "$DEPLOY_SCRIPT" "protected deployment Compose isolation"
assert_compose_env_isolation "$ROLLBACK_SCRIPT" "protected rollback Compose isolation"
assert_compose_env_isolation "$CI_OPERATOR" "root operator Compose isolation"
assert_contains "$INSTALLER" 'must not belong to the docker group' "installer must fail closed on ubuntu Docker membership"
assert_not_contains "$INSTALLER" 'must belong to the docker group' "installer must not require ubuntu Docker membership"
assert_not_contains "$INSTALLER" 'sudoers' "CI operator must not grant a new sudo path"
assert_contains "$CI_OPERATOR" 'ROOT_ARTIFACT_DIRECTORY="/usr/local/libexec/babyjamjam-ci-operator"' "root operations must use a protected artifact bundle"
assert_contains "$CI_OPERATOR" 'validate_root_artifacts' "operator must validate the protected artifact bundle on every invocation"
assert_contains "$INSTALLER" 'INSTALLED_DEPLOY_ARTIFACT' "installer must own the protected deploy helper"
assert_contains "$INSTALLER" 'INSTALLED_ROLLBACK_ARTIFACT' "installer must own the protected rollback helper"
assert_contains "$INSTALLER" 'INSTALLED_COMPOSE_ARTIFACT' "installer must own the protected Compose definition"
assert_contains "$INSTALLER" 'INSTALLED_MANIFEST' "installer must own the versioned bundle manifest"
assert_contains "$INSTALLER" 'write_bundle_manifest' "installer must generate the bundle manifest from staged artifacts"
assert_contains "$INSTALLER" 'manifest_stage' "bundle manifest replacement must use an atomic staging path"
assert_contains "$INSTALLER" 'capture_install_snapshot "\$INSTALLED_COMPOSE_ARTIFACT"' "protected artifacts must join the compensating install transaction"
assert_contains "$CI_OPERATOR" 'ROOT_BUNDLE_MANIFEST' "root operator must validate the installed bundle manifest"
assert_contains "$CI_OPERATOR" 'diagnostics_environment' "root operator must expose fixed-environment diagnostics"
assert_contains "$CI_OPERATOR" 'redact_diagnostic_line' "diagnostics must redact sensitive log content"
assert_contains "$CI_OPERATOR" 'DIAGNOSTICS_MAX_OUTPUT_BYTES' "diagnostics must enforce an output byte cap"
assert_contains "$ROLLBACK_SCRIPT" 'PRESERVE_PREVIOUS_TAG.*==.*false.*current_tag' "automatic recovery must be able to preserve known-good tag history"
assert_contains "$CI_OPERATOR" 'restore_state_value.*previous-image-tag.*previous_tag' "automatic recovery must restore the rollback tag captured before deployment"
assert_not_contains "$INFRASTRUCTURE_TEMPLATE" 'Action:[[:space:]]*[\"]?[*]' "IAM actions must not use wildcards"
assert_not_contains "$INFRASTRUCTURE_TEMPLATE" 'Principal:[[:space:]]*[\"]?[*]' "IAM trust must not use a wildcard principal"

protected_runtime_functions="$(
    /usr/bin/awk '
        /^(recreate_api_for_route|run_release_migrations|run_deploy_script|run_rollback_script)\(\)/ { capture = 1 }
        capture { print }
        capture && /^}/ { capture = 0 }
    ' "$CI_OPERATOR"
)"
if printf '%s\n' "$protected_runtime_functions" | /usr/bin/grep -Eq 'DEPLOY_WORKTREE|REPOSITORY_ROOT'; then
    fail "root Docker/Compose paths must not read or execute ubuntu-owned repository/worktree files"
fi
[[ "$protected_runtime_functions" == *ROOT_COMPOSE_ARTIFACT* ]] \
    || fail "root runtime functions must use the protected Compose artifact"
[[ "$protected_runtime_functions" == *ROOT_DEPLOY_ARTIFACT* ]] \
    || fail "root deployment must execute the protected deploy artifact"
[[ "$protected_runtime_functions" == *ROOT_ROLLBACK_ARTIFACT* ]] \
    || fail "root recovery must execute the protected rollback artifact"

# A hostile repository helper and Compose override must be inert when invoked
# as root. The repository entrypoints fail before Docker/Compose is resolved;
# the installed operator is the only path that can reach the protected bundle.
runtime_probe_marker="$runtime_probe_root/docker-called"
runtime_probe_docker="$runtime_probe_root/docker"
printf '%s\n' '#!/usr/bin/env bash' "printf '%s\\n' called > '$runtime_probe_marker'" >"$runtime_probe_docker"
chmod 0755 "$runtime_probe_docker"
printf '%s\n' 'malicious-compose' >"$runtime_probe_root/compose.lightsail.yml"
if PATH="$runtime_probe_root:$PATH" BACKEND_COMPOSE_FILE="$runtime_probe_root/compose.lightsail.yml" \
    "$DEPLOY_SCRIPT" preview >/dev/null 2>&1; then
    fail "repository deployment helper unexpectedly executed"
fi
if PATH="$runtime_probe_root:$PATH" BACKEND_COMPOSE_FILE="$runtime_probe_root/compose.lightsail.yml" \
    "$ROLLBACK_SCRIPT" preview deadbeef >/dev/null 2>&1; then
    fail "repository rollback helper unexpectedly executed"
fi
if PATH="$runtime_probe_root:$PATH" "$EDGE_SCRIPT" >/dev/null 2>&1; then
    fail "repository edge helper unexpectedly executed"
fi
[[ ! -e "$runtime_probe_marker" ]] || fail "repository mutation reached Docker"

migration_line="$(grep -n 'if ! run_release_migrations' "$CI_OPERATOR" | cut -d: -f1)"
activation_line="$(grep -n 'if run_deploy_script' "$CI_OPERATOR" | cut -d: -f1)"
[[ -n "$migration_line" && -n "$activation_line" && "$migration_line" -lt "$activation_line" ]] \
    || fail "release migrations must run before image activation"

echo "ci-automation contract tests passed"
