#!/usr/bin/env bash

set -euo pipefail

readonly SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
readonly REPOSITORY_ROOT="$(git -C "$SCRIPT_ROOT" rev-parse --show-toplevel)"
readonly WORKFLOW="$REPOSITORY_ROOT/.github/workflows/backend-ci.yml"

fail() {
    echo "FAIL: $*" >&2
    exit 1
}

assert_contains() {
    grep -Eq -- "$2" "$1" || fail "$3"
}

assert_text_contains() {
    grep -Eq -- "$2" <<<"$1" || fail "$3"
}

assert_contains "$WORKFLOW" '^  resolve-backend-deploy-target:' \
    "backend CI must resolve exactly one production deployment target"
assert_contains "$WORKFLOW" '^  wait-database-patches:' \
    "backend CI must wait for the same-commit Database Patches run before resolving a deploy target"
assert_contains "$WORKFLOW" 'run: bash backend/deploy/ci/wait-database-patches.sh' \
    "the wait job must run the wait-database-patches script"

# Extract one top-level job's block from the given workflow file: from its
# header line up to (but not including) the next top-level job header —
# generic over whichever job happens to follow next in the file, so
# reordering jobs doesn't silently widen or narrow the range.
extract_job() {
    local header_pattern="$1"
    local workflow_file="$2"
    awk -v header="$header_pattern" '
        found && /^ ? ?[^[:space:]#]/ { exit }
        $0 ~ header { found=1; print; next }
        found { print }
    ' "$workflow_file"
}

wait_job="$(extract_job '^  wait-database-patches:' "$WORKFLOW")"
assert_text_contains "$wait_job" 'group:[[:space:]]*backend-deploy-wait-' \
    "the wait job must use a backend-deploy-wait- concurrency group so a newer push cancels an older run's wait"
assert_text_contains "$wait_job" 'cancel-in-progress:[[:space:]]*true' \
    "the wait job's concurrency group must cancel an in-progress (stale) wait, not queue behind it"

resolve_target_job="$(extract_job '^  resolve-backend-deploy-target:' "$WORKFLOW")"
assert_text_contains "$resolve_target_job" 'needs:[[:space:]]*\[build-lightsail-image,[[:space:]]*wait-database-patches\]' \
    "target resolution must depend on the Database Patches wait job"
assert_text_contains "$resolve_target_job" "needs\.wait-database-patches\.result == 'success'" \
    "target resolution must require the Database Patches wait job to succeed"
# The joined (newline-folded) form catches a weakened `&&` -> `||` between
# the two build/wait success checks, which the two separate substring
# assertions above would not: each half would still be present verbatim.
resolve_target_job_joined="$(tr '\n' ' ' <<<"$resolve_target_job")"
assert_text_contains "$resolve_target_job_joined" \
    "needs\.build-lightsail-image\.result == 'success' &&[[:space:]]+needs\.wait-database-patches\.result == 'success'" \
    "target resolution must require BOTH the build and the Database Patches wait job to succeed (not just either)"
assert_contains "$WORKFLOW" 'resolve-deploy-target\.mjs' \
    "backend CI must use the fail-closed target resolver"
assert_contains "$WORKFLOW" '^  lightnode-connection-smoke:' \
    "backend CI must expose a read-only LightNode connection smoke"
assert_contains "$WORKFLOW" "inputs.operation == 'lightnode-status'" \
    "LightNode connection smoke must require an explicit manual operation"
assert_contains "$WORKFLOW" "'status'" \
    "LightNode deployment must invoke only the forced status command"
assert_contains "$WORKFLOW" '"replace \$GITHUB_SHA \$IMAGE_DIGEST"' \
    "LightNode deployment must invoke only the forced replacement command"
assert_contains "$WORKFLOW" 'StrictHostKeyChecking=yes' \
    "LightNode SSH must fail closed on host-key mismatch"
assert_contains "$WORKFLOW" 'count == 1 && value != ""' \
    "LightNode status reader must reject missing or duplicated status keys"
assert_contains "$WORKFLOW" '::error::LightNode status' \
    "LightNode status assertions must fail with a visible reason"
assert_contains "$WORKFLOW" 'expect_status lease_mode required' \
    "LightNode replacement must confirm the deployed runtime contests the scheduler lease (ADR-010)"

assert_deploy_lightnode_contract() {
    local workflow_file="$1"
    if grep -Eq '^  (deploy-lightsail|deploy-lightnode-standby):' "$workflow_file"; then
        fail "backend CI must omit the Lightsail and LightNode standby deploy jobs"
    fi
    if grep -Eq "needs\.resolve-backend-deploy-target\.outputs\.target[[:space:]]*(==|!=)[[:space:]]*'lightsail'" "$workflow_file"; then
        fail "backend CI must not compare the resolved target with Lightsail"
    fi

    local lightnode_job lightnode_if expected_if resolver_job
    lightnode_job="$(extract_job '^  deploy-lightnode:' "$workflow_file")"
    [[ -n "$lightnode_job" ]] || fail "backend CI must define the LightNode deploy job"
    [[ "$(grep -E '^    needs:' <<<"$lightnode_job")" == '    needs: [build-lightsail-image, resolve-backend-deploy-target]' ]] \
        || fail "the LightNode deploy job must keep its exact build and target-resolution dependencies"

    lightnode_if="$(awk '
        /^    if:/ { inside=1; print; next }
        inside && /^      / { print; next }
        { inside=0 }
    ' <<<"$lightnode_job")"
    expected_if="$(cat <<'EOF'
    if: >-
      always() &&
      github.event_name == 'push' &&
      github.ref_name == 'main' &&
      needs.build-lightsail-image.result == 'success' &&
      needs.resolve-backend-deploy-target.result == 'success' &&
      needs.resolve-backend-deploy-target.outputs.target == 'lightnode'
EOF
)"
    [[ "$lightnode_if" == "$expected_if" ]] \
        || fail "the LightNode deploy job must keep its exact main push condition"

    resolver_job="$(extract_job '^  resolve-backend-deploy-target:' "$workflow_file")"
    assert_text_contains "$resolver_job" '^      FALLBACK_DNS_SHA256: \$\{\{ secrets\.FALLBACK_DNS_SHA256 \}\}$' \
        "target resolution must receive the protected LightNode DNS hash"
    assert_text_contains "$resolver_job" '^      LIGHTSAIL_DNS_SHA256: \$\{\{ secrets\.LIGHTSAIL_DNS_SHA256 \}\}$' \
        "target resolution must receive the protected Lightsail DNS hash"
}
assert_deploy_lightnode_contract "$WORKFLOW"

# LightNode must prove the deployed runtime adopted the DNS-resolved owner.
assert_production_provider_contract() {
    local workflow_file="$1" active_job provider_step
    active_job="$(extract_job '^  deploy-lightnode:' "$workflow_file")"
    assert_text_contains "$active_job" 'uses: actions/checkout@' \
        "deploy-lightnode must check out the shared local verifier"
    assert_text_contains "$active_job" 'persist-credentials: false' \
        "deploy-lightnode checkout must not retain credentials"
    assert_text_contains "$active_job" 'RESOLVED_DEPLOY_TARGET: \$\{\{ needs\.resolve-backend-deploy-target\.outputs\.target \}\}' \
        "deploy-lightnode must pass the DNS-resolved target to the verifier"
    assert_text_contains "$active_job" '^        run: node backend/deploy/ci/verify-production-provider\.mjs "\$RESOLVED_DEPLOY_TARGET"$' \
        "deploy-lightnode must require the public production provider verifier"
    # Inspect the whole verifier step: an if-clause before or after run
    # can bypass verification even when the required command is present.
    provider_step="$(awk '
        /^      - / {
            if (verifier) printf "%s", step
            step=""
            verifier=0
        }
        { step=step $0 ORS }
        /^        run: node backend\/deploy\/ci\/verify-production-provider/ { verifier=1 }
        END { if (verifier) printf "%s", step }
    ' <<<"$active_job")"
    if grep -Eq '^(      - |        )if:' <<<"$provider_step"; then
        fail "deploy-lightnode provider verification must not have a step-level condition"
    fi
    if grep -Eq 'continue-on-error:|verify-production-provider.*(\|\||&&|;)' <<<"$active_job"; then
        fail "deploy-lightnode must not ignore provider verification failure"
    fi
}
assert_production_provider_contract "$WORKFLOW"

assert_production_verifier_test_contract() {
    local workflow_file="$1"
    local checks_job integration_step expected_step
    checks_job="$(extract_job '^  checks:$' "$workflow_file")"
    integration_step="$(awk '
        /^    [^[:space:]#]/ { in_steps=($0 == "    steps:"); in_step=0 }
        in_steps && /^      - / {
            in_step=($0 == "      - name: Run deployment contracts and PostgreSQL gates in parallel")
            count+=in_step
        }
        in_step { print }
        END { if (count != 1) exit 1 }
    ' <<<"$checks_job")" || fail "required backend checks must define exactly one parallel integration step"

    # Pin the whole step so the partition cannot be skipped, overwritten, or
    # run with its failure ignored. The verifier is part of the deployment
    # glob and the only exclusion belongs to the static lane.
    expected_step="$(cat <<'EOF'
      - name: Run deployment contracts and PostgreSQL gates in parallel
        if: matrix.lane == 'integration'
        shell: bash
        run: |
          set -euo pipefail
          # Give each branch its own process group for runner cancellation.
          set -m
          cancel() {
            trap '' INT TERM
            local pid
            while IFS= read -r pid; do
              kill -TERM -- "-$pid" 2>/dev/null || true
            done < <(jobs -p)
            wait -f || true
            exit "$1"
          }
          trap 'cancel 130' INT
          trap 'cancel 143' TERM

          # Contracts use stubbed services and scratch fixtures. Replay and
          # authority use separate disposable clusters and read the checkout.
          (
            trap 'exit 143' TERM # Let the foreground test finish its cleanup.
            trap 'printf "::error::Deployment automation contract failed: %s\n" "$BASH_COMMAND" >&2' ERR
            echo 'Running backend deployment automation contracts'
            backend/deploy/lightsail/ci-automation-contract.test.sh
            backend/deploy/lightsail/lightsail-cli.test.sh
            backend/deploy/fallback-server/contract.test.sh
            backend/deploy/fallback-server/production-db-identity.test.sh
            bash backend/deploy/fallback-server/controller/contract.test.sh
            bash backend/deploy/fallback-server/controller/test-all.sh
            backend/deploy/fallback-server/ci/workflow-contract.test.sh
            backend/deploy/fallback-server/ci/ci-deployer-contract.test.sh
            bash backend/deploy/fallback-server/ci/ci-deployer.behavior.test.sh
            backend/deploy/ci/wait-database-patches.test.sh
            # The static lane owns exactly one file from the deployment glob.
            shopt -s failglob
            deployment_tests=()
            for test_file in backend/deploy/ci/*.test.mjs; do
              if [[ "$test_file" != backend/deploy/ci/eformsign-backup-raster-mirror-static.test.mjs ]]; then
                deployment_tests+=("$test_file")
              fi
            done
            if (( ${#deployment_tests[@]} == 0 )); then
              echo '::error::No integration deployment tests found in backend/deploy/ci'
              exit 1
            fi
            node --test "${deployment_tests[@]}" backend/deploy/fallback-server/ci/*.test.mjs backend/deploy/cloudrun/*.test.mjs
          ) &
          contracts_pid=$!

          (
            trap 'exit 143' TERM # Let the foreground harness stop its cluster.
            echo 'Running service-record patch replay on disposable PostgreSQL'
            PG_BIN=/usr/lib/postgresql/16/bin backend/scripts/replay-service-record-patch.test.sh
            echo 'Running Eformsign authority and retention PostgreSQL gate'
            node backend/scripts/run-eformsign-contract-authority-pg.mjs
          ) &
          database_pid=$!

          # Handle failures at wait, so errexit stays active inside both branches.
          contracts_status=0
          database_status=0
          wait -f "$contracts_pid" || contracts_status=$?
          wait -f "$database_pid" || database_status=$?
          printf 'Integration exit codes: deployment contracts=%s, PostgreSQL gates=%s\n' "$contracts_status" "$database_status"
          if (( contracts_status != 0 )); then
            exit "$contracts_status"
          fi
          exit "$database_status"
EOF
)"
    [[ "$integration_step" == "$expected_step" ]] \
        || fail "required backend checks must run the exact deployment test partition, including the production verifier"
    [[ -f "$REPOSITORY_ROOT/backend/deploy/ci/verify-production-provider.test.mjs" ]] \
        || fail "the production verifier test must exist in the deployment test glob"
}
assert_production_verifier_test_contract "$WORKFLOW"

lightnode_mutation="$(mktemp)"
trap 'rm -f "$lightnode_mutation"' EXIT
for mutation in \
    '$a\  deploy-lightsail:' \
    "/^      needs\.resolve-backend-deploy-target\.outputs\.target == 'cloudrun'$/a\      || needs.resolve-backend-deploy-target.outputs.target == 'lightsail'" \
    '/^  deploy-lightnode:/,$ { /github\.ref_name == .main. &&/d; }'; do
    sed "$mutation" "$WORKFLOW" > "$lightnode_mutation"
    if cmp -s "$WORKFLOW" "$lightnode_mutation"; then
        fail "LightNode contract self-check mutation did not change the workflow: $mutation"
    fi
    if ( assert_deploy_lightnode_contract "$lightnode_mutation" ) >/dev/null 2>&1; then
        fail "the deploy-lightnode contract self-check must fail for mutation: $mutation"
    fi
done

for mutation in \
    '/verify-production-provider\.mjs/d' \
    '/verify-production-provider\.mjs/i\        if: false' \
    's/RESOLVED_DEPLOY_TARGET: \${{ needs\.resolve-backend-deploy-target\.outputs\.target }}/RESOLVED_DEPLOY_TARGET: lightnode/'; do
    sed "/^  deploy-lightnode:/,\$ { $mutation
}" "$WORKFLOW" > "$lightnode_mutation"
    if cmp -s "$WORKFLOW" "$lightnode_mutation"; then
        fail "provider verification self-check mutation did not change deploy-lightnode: $mutation"
    fi
    if ( assert_production_provider_contract "$lightnode_mutation" ) >/dev/null 2>&1; then
        fail "the deploy-lightnode provider verification self-check must fail for mutation: $mutation"
    fi
done

for mutation in \
    's/^  checks:$/  unrelated-checks:/' \
    '/^      - name: Run deployment contracts and PostgreSQL gates in parallel$/ { n; s/integration/static/; }' \
    '/^      - name: Run deployment contracts and PostgreSQL gates in parallel$/a\        continue-on-error: true' \
    '/^          exit "\$database_status"$/a\    # Step metadata\n        continue-on-error: true' \
    's|for test_file in backend/deploy/ci/\*\.test\.mjs; do|for test_file in backend/deploy/ci/eformsign*.test.mjs; do|' \
    's|eformsign-backup-raster-mirror-static\.test\.mjs \]\]; then|eformsign-backup-raster-mirror*.test.mjs ]]; then|' \
    's|eformsign-backup-raster-mirror-static\.test\.mjs \]\]; then|eformsign-backup-raster-mirror-static.test.mjs \&\& "$test_file" != backend/deploy/ci/verify-production-provider.test.mjs ]]; then|' \
    's/deployment_tests+=("\$test_file")/deployment_tests=("$test_file")/' \
    '/^            node --test "\${deployment_tests\[@\]}"/i\            deployment_tests=()' \
    '/^            node --test "\${deployment_tests\[@\]}"/i\            exit 0' \
    's|node --test "\${deployment_tests\[@\]}"|node --test backend/deploy/ci/*.test.mjs|' \
    's~^            node --test "\${deployment_tests\[@\]}".*$~& || true~' \
    's/exit "\$contracts_status"/exit 0/'; do
    sed "$mutation" "$WORKFLOW" > "$lightnode_mutation"
    if cmp -s "$WORKFLOW" "$lightnode_mutation"; then
        fail "production verifier test self-check mutation did not change backend checks: $mutation"
    fi
    if ( assert_production_verifier_test_contract "$lightnode_mutation" ) >/dev/null 2>&1; then
        fail "the production verifier test contract self-check must fail for mutation: $mutation"
    fi
done
rm -f "$lightnode_mutation"
trap - EXIT

# The Cloud Run preview deploy job contract (BJJ-341). Takes the workflow
# path as an argument so the mutation self-check below can re-run the exact
# same assertions against a mutated copy.
assert_deploy_cloudrun_contract() {
    local workflow_file="$1"
    local cloudrun_job
    cloudrun_job="$(extract_job '^  deploy-cloudrun:' "$workflow_file")"
    [[ -n "$cloudrun_job" ]] \
        || fail "backend CI must define the Cloud Run preview deploy job"

    # Gating: every `if:` clause must be present, AND-ed together (the
    # joined form catches a relaxed `&&` -> `||` that per-clause
    # assertions would not).
    local cloudrun_if
    cloudrun_if="$(awk '/^    if:/{f=1} f{print} /^    needs:/{exit}' <<<"$cloudrun_job")"
    local cloudrun_if_joined
    cloudrun_if_joined="$(tr '\n' ' ' <<<"$cloudrun_if")"
    assert_text_contains "$cloudrun_if_joined" "github\.event_name == 'push'" \
        "the Cloud Run deploy job must run only on push events"
    assert_text_contains "$cloudrun_if_joined" "github\.ref_name == 'preview'" \
        "the Cloud Run deploy job must run only on the preview branch"
    assert_text_contains "$cloudrun_if_joined" "needs\.build-lightsail-image\.result == 'success'" \
        "the Cloud Run deploy job must require the image build to succeed"
    assert_text_contains "$cloudrun_if_joined" "needs\.wait-database-patches\.result == 'success'" \
        "the Cloud Run deploy job must require the Database Patches wait job to succeed"
    assert_text_contains "$cloudrun_if_joined" "needs\.resolve-backend-deploy-target\.result == 'success'" \
        "the Cloud Run deploy job must require target resolution to succeed"
    assert_text_contains "$cloudrun_if_joined" "needs\.resolve-backend-deploy-target\.outputs\.target == 'cloudrun'" \
        "the Cloud Run deploy job must run only when the resolved target is cloudrun"
    assert_text_contains "$cloudrun_if_joined" \
        "always\(\) &&[[:space:]]+github\.event_name == 'push' &&[[:space:]]+github\.ref_name == 'preview' &&[[:space:]]+needs\.build-lightsail-image\.result == 'success' &&[[:space:]]+needs\.wait-database-patches\.result == 'success' &&[[:space:]]+needs\.resolve-backend-deploy-target\.result == 'success' &&[[:space:]]+needs\.resolve-backend-deploy-target\.outputs\.target == 'cloudrun'" \
        "the Cloud Run deploy job must keep every if-clause AND-ed, not relaxed to ||"

    assert_text_contains "$cloudrun_job" \
        'needs:[[:space:]]*\[build-lightsail-image,[[:space:]]*wait-database-patches,[[:space:]]*resolve-backend-deploy-target\]' \
        "the Cloud Run deploy job must depend on the build, wait, and target-resolution jobs"

    # Permissions: exactly the minimal three — nothing broader.
    local cloudrun_permissions
    cloudrun_permissions="$(awk '/^    permissions:/{f=1; next} f && /^      /{print; next} f{exit}' <<<"$cloudrun_job")"
    [[ "$(grep -c . <<<"$cloudrun_permissions")" -eq 3 ]] \
        || fail "the Cloud Run deploy job must declare exactly three permission entries"
    assert_text_contains "$cloudrun_permissions" '^      contents:[[:space:]]*read$' \
        "the Cloud Run deploy job must grant only read on contents"
    assert_text_contains "$cloudrun_permissions" '^      id-token:[[:space:]]*write$' \
        "the Cloud Run deploy job must request write on id-token for GCP OIDC"
    assert_text_contains "$cloudrun_permissions" '^      packages:[[:space:]]*read$' \
        "the Cloud Run deploy job must grant only read on packages"

    # No GitHub environment gate on the preview deploy.
    if grep -Eq '^    environment:' <<<"$cloudrun_job"; then
        fail "the Cloud Run deploy job must not declare a GitHub environment"
    fi

    # Digest pinning: the input digest must be shape-validated and the
    # copied Artifact Registry digest must be compared with the built one.
    assert_text_contains "$cloudrun_job" '\^sha256:\[0-9a-f\]\{64\}\$' \
        "the Cloud Run deploy job must validate the IMAGE_DIGEST shape before deploying"
    assert_text_contains "$cloudrun_job" '\$ar_digest" != "\$IMAGE_DIGEST" \]\]' \
        "the Cloud Run deploy job must compare the Artifact Registry digest with IMAGE_DIGEST"
    assert_text_contains "$cloudrun_job" '::error::Artifact Registry digest mismatch' \
        "the Cloud Run deploy job must fail visibly on an Artifact Registry digest mismatch"

    # Post-deploy invariants: single instance, schedulers off, lease mode
    # off, and Aligo disabled as a plain empty value (omitted counts as
    # empty — the Cloud Run API omits empty-string fields; never a secret
    # ref, never a missing entry).
    assert_text_contains "$cloudrun_job" 'autoscaling\.knative\.dev/maxScale' \
        "the Cloud Run deploy job must read the maxScale annotation"
    assert_text_contains "$cloudrun_job" 'max_scale" == "1"' \
        "the Cloud Run deploy job must require maxScale to be exactly 1"
    assert_text_contains "$cloudrun_job" 'plain_env_value SCHEDULERS_ENABLED' \
        "the Cloud Run deploy job must check the SCHEDULERS_ENABLED env value"
    assert_text_contains "$cloudrun_job" 'schedulers_enabled" == "false"' \
        "the Cloud Run deploy job must require SCHEDULERS_ENABLED to be plain 'false'"
    assert_text_contains "$cloudrun_job" 'plain_env_value SCHEDULER_LEASE_MODE' \
        "the Cloud Run deploy job must check the SCHEDULER_LEASE_MODE env value"
    assert_text_contains "$cloudrun_job" 'lease_mode_env" == "off"' \
        "the Cloud Run deploy job must require SCHEDULER_LEASE_MODE to be plain 'off'"
    assert_text_contains "$cloudrun_job" '\-\-arg name "ALIGO_API_KEY"' \
        "the Cloud Run deploy job must check the ALIGO_API_KEY env entry"
    assert_text_contains "$cloudrun_job" '\(\.value // ""\) == ""' \
        "the ALIGO_API_KEY check must treat an omitted Cloud Run env value as empty"
    assert_text_contains "$cloudrun_job" 'aligo_state" == "<plain-empty>"' \
        "the Cloud Run deploy job must require ALIGO_API_KEY to be plain empty (Aligo disabled on preview)"
}

assert_deploy_cloudrun_contract "$WORKFLOW"

# Self-check: the contract must actually bite. Remove the
# wait-database-patches success clause from a temp copy and require the
# exact same assertions to FAIL on it.
cloudrun_mutation="$(mktemp)"
trap 'rm -f "$cloudrun_mutation"' EXIT
sed '/needs\.wait-database-patches\.result/d' "$WORKFLOW" > "$cloudrun_mutation"
if ( assert_deploy_cloudrun_contract "$cloudrun_mutation" ) >/dev/null 2>&1; then
    rm -f "$cloudrun_mutation"
    trap - EXIT
    fail "the deploy-cloudrun contract self-check must fail when the wait-database-patches clause is removed"
fi
rm -f "$cloudrun_mutation"
trap - EXIT

echo "Fallback deployment workflow contract tests passed"
