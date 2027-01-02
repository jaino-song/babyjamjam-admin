import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyPaths } from "./impact.mjs";
import { checkoutRetriesAtBase } from "./impact-checkout-projection.mjs";

const WORKSPACE_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const BABY_CASE_KEYS_MIGRATION_NAME = "20261126010000_baby_case_keys";
const MANUAL_BABY_CASE_KEYS_MIGRATION = `prisma/migrations/${BABY_CASE_KEYS_MIGRATION_NAME}/migration.sql`;
const SERVICE_RECORD_REPLAY = "./scripts/replay-service-record-patch.sh";
const LEGACY_SCHEDULE_REPAIRS = new Set([
    "prisma/migrations/20260902000000_repair_replacement_schedule_start_date/migration.sql",
    "prisma/migrations/20260903000000_add_employee_schedule_terminated_at/migration.sql",
]);

async function readWorkflow(fileName) {
    return readFile(resolve(WORKSPACE_ROOT, ".github/workflows", fileName), "utf8");
}

async function workflowFiles() {
    const names = await readdir(resolve(WORKSPACE_ROOT, ".github/workflows"));
    return names.filter((name) => name.endsWith(".yml") || name.endsWith(".yaml")).sort();
}

function externalActionReferences(workflow, fileName) {
    return workflow.split("\n").flatMap((line, index) => {
        const match = line.match(/^\s*(?:-\s+)?uses:\s+([^\s#]+)(?:\s+#\s*(.*))?$/);
        if (!match || match[1].startsWith("./")) {
            return [];
        }

        return [{ fileName, line: index + 1, reference: match[1], comment: match[2]?.trim() ?? "" }];
    });
}

function externalServiceImages(workflow, fileName) {
    const lines = workflow.split("\n");
    const checks = fileName === "backend-ci.yml" ? jobBlock(workflow, "checks", fileName) : [];
    const services = checks.indexOf("    services:");
    const conditionalImageLine = services >= 0 && checks[services + 1] === "      postgres:"
        ? lines.indexOf("  checks:") + services + 2
        : -1;

    return lines.flatMap((line, index) => {
        const match = line.match(/^\s*image:\s*([^#]*?)(?:\s+#\s*(.*))?$/);
        const image = match?.[1].trim();
        if (!match || image.startsWith("./")) {
            return [];
        }

        const conditionalPin = index === conditionalImageLine
            ? image.match(/^\$\{\{ matrix\.lane == 'integration' && '(postgres@sha256:[0-9a-f]{64})' \|\| '' \}\}$/)?.[1]
            : undefined;
        return [{ fileName, line: index + 1, reference: conditionalPin ?? image, comment: match[2]?.trim() ?? "" }];
    });
}

function jobBlock(workflow, jobId, fileName) {
    const lines = workflow.split("\n");
    const start = lines.findIndex((line) => line === `  ${jobId}:`);
    assert.notEqual(start, -1, `${fileName} must define the ${jobId} job`);

    const end = lines.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:/.test(line));
    return lines.slice(start, end === -1 ? lines.length : end);
}

function stepBlocks(job, jobId, fileName) {
    const stepsStart = job.findIndex((line) => line === "    steps:");
    assert.notEqual(stepsStart, -1, `${fileName} ${jobId} must define steps`);

    const steps = [];
    let current = null;
    for (const line of job.slice(stepsStart + 1)) {
        if (/^      - /.test(line)) {
            if (current) {
                steps.push(current);
            }
            current = [line];
            continue;
        }

        if (current) {
            current.push(line);
        }
    }

    if (current) {
        steps.push(current);
    }

    assert.ok(steps.length > 0, `${fileName} ${jobId} must contain steps`);
    return steps;
}

function stepName(step) {
    const namedStep = step[0].match(/^      - name: (.+)$/);
    return namedStep ? namedStep[1] : "unnamed step";
}

function secretNames(step) {
    return [...step.join("\n").matchAll(/secrets\.([A-Z0-9_]+)/g)].map((match) => match[1]);
}

function stepHasSecretEnv(step, key, expression) {
    const expectedLine = "          " + key + ": ${{ " + expression + " }}";
    return step.includes(expectedLine);
}

function assertNoJobLevelEnvWithSecrets(workflow, jobId, fileName) {
    const job = jobBlock(workflow, jobId, fileName);
    const jobEnvStart = job.findIndex((line) => line === "    env:");
    if (jobEnvStart === -1) {
        return;
    }

    const jobEnv = job.slice(jobEnvStart + 1).filter((line) => /^      [A-Z0-9_]+:/.test(line));
    assert.equal(jobEnv.filter((line) => /secrets\./.test(line)).length, 0, `${fileName} ${jobId} must not expose database secrets at job scope`);
}

function assertNoWorkflowLevelEnvWithSecrets(workflow, fileName) {
    const lines = workflow.split("\n");
    const envStart = lines.findIndex((line) => line === "env:");
    if (envStart === -1) {
        return;
    }

    const envEnd = lines.findIndex((line, index) => index > envStart && line !== "" && !line.startsWith(" "));
    const envBlock = lines.slice(envStart, envEnd === -1 ? lines.length : envEnd).join("\n");
    assert.doesNotMatch(envBlock, /secrets\./, `${fileName} must not expose database secrets at workflow scope`);
}

function triggerBlock(workflow, trigger, fileName) {
    const match = workflow.match(new RegExp(`\\n  ${trigger}:[\\s\\S]*?(?=\\n  [A-Za-z][^\\n]*:|$)`));
    assert.ok(match, `${fileName} must define a ${trigger} trigger`);
    return match[0];
}

function assertHasPath(workflow, path, fileName) {
    const escapedPath = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const trigger of ["push", "pull_request"]) {
        assert.match(triggerBlock(workflow, trigger, fileName), new RegExp(`- '${escapedPath}'`), `${fileName} ${trigger} must select ${path}`);
    }
}

function assertUsesPinnedActions(workflow, fileName) {
    const actionLines = workflow.split("\n").filter((line) => line.includes(" uses:") || line.trimStart().startsWith("uses:"));
    assert.ok(actionLines.length > 0, `${fileName} must use setup actions`);
    for (const line of actionLines) {
        assert.match(line, /@[0-9a-f]{40}(?:\s|$)/, `${fileName} action must be pinned to a commit SHA: ${line}`);
    }
}

test("designated CI jobs require the exact bounded checkout pair", async () => {
    for (const fileName of [
        "backend-ci.yml", "frontend-ci.yml", "mobile-ci.yml", "ci-impact.yml",
        "backend-full-flow-ci.yml", "shared-contracts-ci.yml", "mobile-unit-ci.yml", "playwright.yml",
    ]) {
        const workflow = await readWorkflow(fileName);
        assert.ok(checkoutRetriesAtBase(workflow, fileName) !== workflow, `${fileName} must project the bounded checkout pair`);
    }
});

test("sparse checkout inputs are validated on both attempts before projection", async (t) => {
    for (const [fileName, jobId] of [
        ["backend-ci.yml", "verify"],
        ["frontend-ci.yml", "verify"],
        ["mobile-ci.yml", "verify"],
        ["ci-impact.yml", "classify"],
    ]) {
        await t.test(`${fileName} ${jobId}`, async () => {
            const workflow = await readWorkflow(fileName);
            const job = jobBlock(workflow, jobId, fileName);
            const jobText = job.join("\n");
            const projected = checkoutRetriesAtBase(workflow, fileName);
            assert.doesNotMatch(jobBlock(projected, jobId, fileName).join("\n"), /sparse-checkout:/);

            const attempts = stepBlocks(job, jobId, fileName).slice(0, 2);
            for (const [index, lines] of attempts.entries()) {
                const attempt = lines.join("\n");
                const sparse = lines.find((line) => line.startsWith("          sparse-checkout: "));
                assert.ok(sparse, "the checkout attempt has an explicit sparse input");
                const error = index === 0 ? /exact first checkout/ : /exact immediate checkout retry/;
                const wrongScope = jobId === "classify"
                    ? sparse.replace("'frontend'", "'frontend-auth-lifecycle'")
                    : "          sparse-checkout: scripts";
                for (const [label, replacement] of [
                    ["missing sparse input", ""],
                    ["wrong sparse scope", wrongScope],
                    ["duplicate sparse input", sparse + "\n" + sparse],
                    ["non-cone sparse mode", sparse + "\n          sparse-checkout-cone-mode: false"],
                    ["filter override", sparse + "\n          filter: tree:0"],
                    ["disabled workspace cleanup", sparse + "\n          clean: false"],
                ]) {
                    const changed = attempt.replace(sparse, () => replacement);
                    assert.notEqual(changed, attempt, label);
                    const mutant = workflow.replace(jobText, () => jobText.replace(attempt, () => changed));
                    assert.throws(() => checkoutRetriesAtBase(mutant, fileName), error, label);
                }
            }
        });
    }
});

test("checkout contract rejects unsafe or ineffective retries", async (t) => {
    const fileName = "backend-ci.yml";
    const workflow = await readWorkflow(fileName);
    const condition = "        if: steps.checkout.outcome != 'success'";
    const retry = workflow.match(/^      - uses: actions\/checkout@[^\n]+\n        if: steps\.checkout\.outcome != 'success'\n        timeout-minutes: 2\n        with:\n          fetch-depth: 0\n          persist-credentials: false\n/m)?.[0];
    assert.ok(retry, "backend checks define the retry fixture");

    for (const [label, replacement] of [
        ["missing retry", ""],
        ["step inserted before retry", "      - run: pnpm install\n" + retry],
        ["duplicate retry", retry + retry],
        ["skipped retry", retry.replace(condition, "        if: false")],
        ["runs even on cancellation", retry.replace(condition, `${condition} && always()`)],
        ["uses masked conclusion", retry.replace(".outcome", ".conclusion")],
        ["ignores final failure", retry.replace("        with:", "        continue-on-error: true\n        with:")],
        ["wider retry timeout", retry.replace("timeout-minutes: 2", "timeout-minutes: 3")],
        ["changed credential persistence", retry.replace("persist-credentials: false", "persist-credentials: true")],
        ["changed revision", retry.replace("          fetch-depth: 0", "          ref: main\n          fetch-depth: 0")],
        ["extra authentication input", retry.replace("          fetch-depth: 0", "          ssh-key: unapproved\n          fetch-depth: 0")],
        ["changed fetch depth", retry.replace("fetch-depth: 0", "fetch-depth: 1")],
        ["disabled workspace cleanup", retry.replace("          fetch-depth: 0", "          clean: false\n          fetch-depth: 0")],
        ["sparse application checkout", retry.replace("          fetch-depth: 0", "          sparse-checkout: scripts/ci\n          fetch-depth: 0")],
        ["changed pin", retry.replace(/@[0-9a-f]{40}/, "@v4")],
    ]) {
        await t.test(label, () => {
            assert.notEqual(replacement, retry);
            assert.throws(() => checkoutRetriesAtBase(workflow.replace(retry, () => replacement), fileName),
                /backend-ci.yml checks: (exact immediate checkout retry|only two checkout attempts)/);
        });
    }

    assert.throws(() => checkoutRetriesAtBase(workflow.replace("timeout-minutes: 1\n", "timeout-minutes: 2\n"), fileName),
        /backend-ci.yml checks: exact first checkout/);

    const mobile = await readWorkflow("mobile-ci.yml");
    const unguardedUpload = mobile.replace(/^        if: always\(\) && \(steps\.checkout[^\n]+$/m, "        if: always()");
    assert.notEqual(unguardedUpload, mobile);
    assert.throws(() => checkoutRetriesAtBase(unguardedUpload, "mobile-ci.yml"), /requires a successful checkout/);
});

test("Playwright rejects always-running uploads after failed checkout", async () => {
    const fileName = "playwright.yml";
    const workflow = await readWorkflow(fileName);
    const uploads = stepBlocks(jobBlock(workflow, "test", fileName), "test", fileName)
        .filter((step) => step[0].includes("uses: actions/upload-artifact@"));
    assert.equal(uploads.length, 6, "all Playwright reports and the backend log must be covered");

    for (const upload of uploads) {
        const guarded = upload.join("\n");
        const unguarded = guarded.replace(/^        if: always\(\) && \(steps\.checkout[^\n]+$/m, "        if: always()");
        assert.notEqual(unguarded, guarded, "the raw upload must have a checkout guard");
        assert.throws(() => checkoutRetriesAtBase(workflow.replace(guarded, () => unguarded), fileName),
            /playwright.yml test: .* requires a successful checkout/);
    }
});

test("mobile unit gate selects source and configuration changes but not docs-only paths", async () => {
    const workflow = await readWorkflow("mobile-unit-ci.yml");

    for (const path of [
        "mobile/src/**",
        "mobile/tests/**",
        "mobile/scripts/**",
        "mobile/*.config.*",
        "mobile/*config*",
        "mobile/*.json",
        "mobile/package.json",
        "mobile/next-env.d.ts",
        "packages/shared/**",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "scripts/ci/**",
        ".github/workflows/mobile-unit-ci.yml",
    ]) {
        assertHasPath(workflow, path, "mobile-unit-ci.yml");
    }

    assert.match(workflow, /jobs:\n  mobile-unit:/);
    assert.match(workflow, /run: pnpm --filter \.\/mobile test/);
    assert.doesNotMatch(workflow, /- 'mobile\/\*\*'/, "a broad mobile glob would select docs-only changes");
    assert.doesNotMatch(workflow, /- 'mobile\/docs\/\*\*'/, "docs-only mobile changes must stay out of the unit gate");
    assert.doesNotMatch(checkoutRetriesAtBase(workflow, "mobile-unit-ci.yml"), /continue-on-error:/,
        "a skipped or failing unit gate must not be hidden");
    assertUsesPinnedActions(workflow, "mobile-unit-ci.yml");
});

function mobileUnitJob(workflow) {
    return jobBlock(workflow, "mobile-unit", "mobile-unit-ci.yml");
}

function assertUnconditionalStep(step, description) {
    assert.ok(step, description);
    assert.doesNotMatch(step.join("\n"), /^\s*(?:-\s+)?if:/m, description);
}

test("standalone mobile Jest delegates dev, preview and fix PRs and exact dev pushes", async (t) => {
    const fileName = "mobile-unit-ci.yml";
    const steps = stepBlocks(mobileUnitJob(await readWorkflow(fileName)), "mobile-unit", fileName);
    const route = steps.find((step) => step.includes("        id: jest-owner"));
    assertUnconditionalStep(route, "Jest ownership must be resolved on every event");
    const routeText = route.join("\n");
    assert.ok(route.includes("          PR_BASE_REF: ${{ github.base_ref }}"), "use the PR base ref");
    assert.doesNotMatch(routeText, /github\.(?:head_ref|ref(?:_name)?)\b/);

    const scriptStart = route.indexOf("          node --input-type=module <<'NODE'");
    const scriptEnd = route.indexOf("          NODE");
    assert.ok(scriptStart !== -1 && scriptEnd > scriptStart, "ownership must use the installed Node");
    assert.deepEqual(route.slice(0, scriptStart), [
        "      - name: Resolve mobile Jest ownership",
        "        id: jest-owner",
        "        env:",
        "          PR_BASE_REF: ${{ github.base_ref }}",
        "        run: |",
    ], "run the resolver directly with the PR base supplied through env");
    assert.deepEqual(route.slice(scriptEnd).filter(Boolean), ["          NODE"], "leave the resolver exit status intact");
    const script = route.slice(scriptStart + 1, scriptEnd).map((line) => line.slice(10)).join("\n");
    assert.doesNotMatch(script, /\$\{\{/, "pass expressions through env, outside the script");
    const directory = await mkdtemp(resolve(tmpdir(), "mobile-jest-owner-"));
    t.after(() => rm(directory, { recursive: true, force: true }));

    const devRef = "refs/heads/dev";
    for (const [label, event, base, head, ref, owner] of [
        ["dev PR", "pull_request", "dev", "feature/mobile", "refs/pull/42/merge", "mobile-ci"],
        ["main PR from a dev head", "pull_request", "main", "dev", "refs/pull/42/merge", "standalone"],
        ["preview PR", "pull_request", "preview", "feature/mobile", "refs/pull/42/merge", "mobile-ci"],
        ["feature PR", "pull_request", "feature/mobile", "dev", "refs/pull/42/merge", "standalone"],
        ["fix PR", "pull_request", "fix/mobile", "dev", "refs/pull/42/merge", "mobile-ci"],
        ["nested fix PR", "pull_request", "fix/mobile/jest", "dev", "refs/pull/42/merge", "mobile-ci"],
        ["CI PR", "pull_request", "ci/mobile", "dev", "refs/pull/42/merge", "standalone"],
        ["case-variant base", "pull_request", "Dev", "dev", "refs/pull/42/merge", "standalone"],
        ["case-variant preview base", "pull_request", "Preview", "dev", "refs/pull/42/merge", "standalone"],
        ["case-variant fix prefix", "pull_request", "Fix/mobile", "dev", "refs/pull/42/merge", "standalone"],
        ["prefixed dev base", "pull_request", devRef, "dev", "refs/pull/42/merge", "standalone"],
        ["prefixed preview base", "pull_request", "refs/heads/preview", "dev", "refs/pull/42/merge", "standalone"],
        ["prefixed fix base", "pull_request", "refs/heads/fix/mobile", "dev", "refs/pull/42/merge", "standalone"],
        ["preview lookalike", "pull_request", "preview/mobile", "dev", "refs/pull/42/merge", "standalone"],
        ["fix lookalike", "pull_request", "fixes/mobile", "dev", "refs/pull/42/merge", "standalone"],
        ["bare fix", "pull_request", "fix", "dev", "refs/pull/42/merge", "standalone"],
        ["empty fix suffix", "pull_request", "fix/", "dev", "refs/pull/42/merge", "standalone"],
        ["empty fix path segment", "pull_request", "fix//mobile", "dev", "refs/pull/42/merge", "standalone"],
        ["invalid fix ref", "pull_request", "fix/mobile.lock", "dev", "refs/pull/42/merge", "standalone"],
        ["empty base", "pull_request", "", "dev", devRef, "standalone"],
        ["missing base", "pull_request", undefined, "dev", devRef, "standalone"],
        ["dev push", "push", undefined, "", devRef, "mobile-ci"],
        ["main push", "push", "dev", "dev", "refs/heads/main", "standalone"],
        ["preview push", "push", "preview", "dev", "refs/heads/preview", "standalone"],
        ["fix push", "push", "fix/mobile", "dev", "refs/heads/fix/mobile", "standalone"],
        ["case-variant branch", "push", "dev", "dev", "refs/heads/Dev", "standalone"],
        ["case-variant ref prefix", "push", "dev", "dev", "refs/Heads/dev", "standalone"],
        ["branch under dev", "push", "dev", "dev", "refs/heads/dev/mobile", "standalone"],
        ["unqualified dev ref", "push", "dev", "dev", "dev", "standalone"],
        ["dev tag", "push", "dev", "dev", "refs/tags/dev", "standalone"],
        ["empty ref", "push", "dev", "dev", "", "standalone"],
        ["missing ref", "push", "dev", "dev", undefined, "standalone"],
        ["case-variant push event", "Push", "dev", "dev", devRef, "standalone"],
        ["case-variant PR event", "Pull_Request", "dev", "dev", devRef, "standalone"],
        ["merge group", "merge_group", "dev", "dev", devRef, "standalone"],
        ["dispatch", "workflow_dispatch", "dev", "dev", devRef, "standalone"],
        ["related PR event", "pull_request_target", "dev", "dev", devRef, "standalone"],
        ["unknown event", "future_event", "dev", "dev", devRef, "standalone"],
        ["empty event", "", "dev", "dev", devRef, "standalone"],
        ["missing event", undefined, "dev", "dev", devRef, "standalone"],
    ]) {
        const output = resolve(directory, "output");
        await writeFile(output, "");
        const env = { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_HEAD_REF: head };
        if (event !== undefined) env.GITHUB_EVENT_NAME = event;
        if (base !== undefined) env.PR_BASE_REF = base;
        if (ref !== undefined) env.GITHUB_REF = ref;
        execFileSync(process.execPath, ["--input-type=module", "-e", script], { env });
        assert.equal(await readFile(output, "utf8"), "owner=" + owner + "\n", label);
    }

    assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: devRef },
        stdio: "pipe",
    }), { status: 1 }, "the resolver must fail if it cannot publish ownership");
});

test("standalone mobile contracts run with checkout and Node 20 before pnpm", async () => {
    const fileName = "mobile-unit-ci.yml";
    const workflow = await readWorkflow(fileName);
    const job = mobileUnitJob(checkoutRetriesAtBase(workflow, fileName));
    const steps = stepBlocks(job, "mobile-unit", fileName);
    assert.match(workflow, /^permissions:\n  contents: read$/m);
    assert.doesNotMatch(workflow, /^ {2,}[A-Za-z-]+: write$/m);
    assert.match(workflow, /^  pull_request:\n    branches: \[ main, dev, preview, "feature\/\*\*", "fix\/\*\*", "ci\/\*\*" \]$/m);
    assert.match(workflow, /^  workflow_dispatch:$/m);
    assert.match(workflow, /^  merge_group:$/m);
    assert.ok(job.includes("    name: mobile unit tests"));
    assert.ok(job.includes("    timeout-minutes: 20"));
    assert.doesNotMatch(job.join("\n"), /^    if:/m);

    const [checkout, node, contracts] = steps;
    assertUnconditionalStep(checkout, "checkout must run on every event");
    assert.match(checkout.join("\n"), /^      - uses: actions\/checkout@[0-9a-f]{40}\b/m);
    assert.ok(checkout.includes("          persist-credentials: false"));
    assert.doesNotMatch(checkout.join("\n"), /^\s+ref:/m, "checkout the event revision");

    assertUnconditionalStep(node, "Node setup must run on every event");
    assert.match(node.join("\n"), /^        uses: actions\/setup-node@[0-9a-f]{40}\b/m);
    assert.ok(node.includes("          node-version: '20'"));
    assert.doesNotMatch(node.join("\n"), /pnpm|cache:/);

    assertUnconditionalStep(contracts, "workflow contracts must run on every event");
    assert.deepEqual(contracts.filter(Boolean), [
        "      - name: Workflow contract tests",
        "        run: node --test scripts/ci/workflow-contract.test.mjs scripts/ci/aggregate-gate.test.mjs scripts/ci/migration-idempotency.test.mjs",
    ]);
});

function assertMobileUnitFallback(workflow) {
    const fileName = "mobile-unit-ci.yml";
    const steps = stepBlocks(mobileUnitJob(checkoutRetriesAtBase(workflow, fileName)), "mobile-unit", fileName);
    const pnpm = steps.find((step) => stepName(step) === "Setup pnpm");
    const cachedNode = steps.find((step) => step.includes("          cache: 'pnpm'"));
    const install = steps.find((step) => stepName(step) === "Install dependencies");
    const jest = steps.find((step) => stepName(step) === "Unit tests");
    const route = steps.find((step) => step.includes("        id: jest-owner"));
    let previousIndex = steps.indexOf(route);
    assert.notEqual(previousIndex, -1, "ownership resolver must exist");
    const prerequisites = [
        ["pnpm", pnpm, "(steps.jest-owner.outcome == 'failure' || (success() && steps.jest-owner.outputs.owner != 'mobile-ci'))", "fallback-pnpm"],
        ["cache", cachedNode, "steps.fallback-pnpm.outcome == 'success'", "fallback-cache"],
        ["install", install, "steps.fallback-cache.outcome == 'success'", "fallback-install"],
        ["Jest", jest, "steps.fallback-install.outcome == 'success'"],
    ];
    for (const [name, step, prerequisite, id] of prerequisites) {
        assert.ok(step?.includes(`        if: \${{ !cancelled() && ${prerequisite} }}`), name + " must preserve standalone fallback routing");
        if (id) assert.ok(step.includes(`        id: ${id}`), name + " must provide its outcome to the next step");
        assert.ok(steps.indexOf(step) > previousIndex, name + " must run in order after ownership resolution");
        previousIndex = steps.indexOf(step);
    }
    assert.match(pnpm.join("\n"), /^        uses: pnpm\/action-setup@[0-9a-f]{40}\b/m);
    assert.ok(pnpm.includes("          run_install: false"));
    assert.match(cachedNode.join("\n"), /^        uses: actions\/setup-node@[0-9a-f]{40}\b/m);
    assert.ok(cachedNode.includes("          node-version: '20'"));
    assert.ok(cachedNode.includes("          cache-dependency-path: pnpm-lock.yaml"));
    assert.ok(install.includes("        run: pnpm install --frozen-lockfile"));
    assert.match(jest.join("\n"), /^        run: pnpm --filter \.\/mobile test\n        env:\n          CI: true$/m);

    const report = steps.find((step) => stepName(step) === "Report Mobile CI Jest ownership");
    assert.deepEqual(report?.filter(Boolean), [
        "      - name: Report Mobile CI Jest ownership",
        "        if: ${{ steps.jest-owner.outcome == 'success' && steps.jest-owner.outputs.owner == 'mobile-ci' }}",
        `        run: echo 'Mobile CI owns all mobile Jest shards for this event.' >> "$GITHUB_STEP_SUMMARY"`,
    ], "report ownership only after successful delegation");
}

test("standalone mobile fallback keeps frozen install, cache, and mandatory CI Jest", async () => {
    assertMobileUnitFallback(await readWorkflow("mobile-unit-ci.yml"));
});

test("standalone mobile contract rejects weakening ownership and fallback checks", async (t) => {
    const fileName = "mobile-unit-ci.yml";
    const workflow = await readWorkflow(fileName);
    const steps = stepBlocks(mobileUnitJob(workflow), "mobile-unit", fileName);
    const route = steps.find((step) => step.includes("        id: jest-owner")).join("\n");
    for (const [label, mutated, failure] of [
        ["ignore resolver failure", workflow.replace("        id: jest-owner", "        id: jest-owner\n        continue-on-error: true"), /only the first checkout may continue on error/],
        ["drop resolver", workflow.replace(route, ""), /ownership resolver must exist/],
        ["skip fallback with missing output", workflow.replace("owner != 'mobile-ci'", "owner == 'standalone'"), /pnpm must preserve standalone fallback routing/],
        ["skip fallback on resolver failure", workflow.replace("steps.jest-owner.outcome == 'failure' || ", ""), /pnpm must preserve standalone fallback routing/],
        ["run Jest after failed install", workflow.replace("steps.fallback-install.outcome == 'success'", "true"), /Jest must preserve standalone fallback routing/],
        ["report ownership with a failed resolver", workflow.replace("steps.jest-owner.outcome == 'success' && ", ""), /report ownership only after successful delegation/],
    ]) {
        await t.test(label, () => {
            assert.notEqual(mutated, workflow);
            assert.throws(() => assertMobileUnitFallback(mutated), failure);
        });
    }
});

test("Mobile CI runs all three Jest shards on their assigned lanes when selected", async () => {
    const fileName = "mobile-ci.yml";
    const workflow = checkoutRetriesAtBase(await readWorkflow(fileName), fileName);
    const impact = jobBlock(workflow, "impact", fileName).join("\n");
    assert.match(impact, /^    uses: \.\/\.github\/workflows\/ci-impact\.yml$/m);
    assert.match(impact, /^      component: mobile$/m);
    const checks = jobBlock(workflow, "checks", fileName);
    assert.ok(checks.includes("    needs: impact"));
    assert.ok(checks.includes("    if: needs.impact.outputs.mobile == 'true'"));
    assert.doesNotMatch(checks.join("\n"), /\bcontinue-on-error['"]?\s*:/, "Mobile CI checks must fail on errors");

    const steps = stepBlocks(checks, "checks", fileName);
    const contentLines = (lines) => lines.filter((line) => line.trim() && !line.trimStart().startsWith("#"));
    const strategyStart = checks.indexOf("    strategy:");
    assert.notEqual(strategyStart, -1, "Mobile CI must define the checks matrix strategy");
    assert.deepEqual(contentLines(checks.slice(strategyStart, checks.indexOf("    steps:"))), [
        "    strategy:",
        "      fail-fast: false",
        "      matrix:",
        "        lane: [jest, static, build]",
    ], "Mobile CI must run the exact matrix without exclusions or fail-fast");

    const staticGateNames = ["Type check", "Type check shared package", "Lint", "data-component re-entry guard",
        "UI architecture gate", "e2e copy drift gate"];
    assert.deepEqual(steps.map(stepName), [
        "unnamed step", "Setup pnpm", "Setup Node.js", "Install dependencies", ...staticGateNames,
        "Unit tests (1/3)", "Unit tests (3/3)", "Unit tests (2/3)", "Build",
    ], "Mobile CI must set up each lane once and run its checks in order");

    const checkout = steps.find((step) => step.some((line) => line.includes("actions/checkout@")));
    assertUnconditionalStep(checkout, "Mobile CI must checkout the event revision");
    assert.doesNotMatch(checkout.join("\n"), /^\s+ref:/m);
    const pnpm = steps.find((step) => stepName(step) === "Setup pnpm");
    assertUnconditionalStep(pnpm, "Mobile CI must set up pnpm");
    const node = steps.find((step) => step.some((line) => line.includes("actions/setup-node@")));
    assertUnconditionalStep(node, "Mobile CI must set up Node 20");
    assert.ok(node.includes("          node-version: '20'"));
    const installs = steps.filter((step) => stepName(step) === "Install dependencies");
    assert.equal(installs.length, 1, "Mobile CI must have exactly one dependency install step");
    const [install] = installs;
    assertUnconditionalStep(install, "Mobile CI must install dependencies unconditionally");
    assert.deepEqual(contentLines(install), [
        "      - name: Install dependencies",
        "        id: install",
        "        run: pnpm install --frozen-lockfile",
    ], "Mobile CI must install dependencies with the frozen lockfile");

    for (const gate of steps.filter((step) => staticGateNames.includes(stepName(step)))) {
        assert.ok(gate.includes("        if: matrix.lane == 'static'"), `${stepName(gate)} must use the static lane`);
    }
    const afterInstall = (lane) => `        if: \${{ !cancelled() && steps.install.outcome == 'success' && matrix.lane == '${lane}' }}`;
    const shards = steps.filter((step) => stepName(step).startsWith("Unit tests"));
    assert.equal(shards.length, 3, "Mobile CI must define exactly three Jest shards");
    for (const [step, shard, condition] of [
        [shards[0], 1, "        if: matrix.lane == 'jest'"],
        [shards[1], 3, afterInstall("static")],
        [shards[2], 2, "        if: matrix.lane == 'build'"],
    ]) {
        assert.deepEqual(contentLines(step), [
            `      - name: Unit tests (${shard}/3)`,
            condition,
            `        run: pnpm --filter ./mobile test --shard=${shard}/3`,
            "        env:",
            "          CI: true",
        ], `Mobile CI Jest shard ${shard}/3 must use its exact predicate, command, and CI env`);
    }
    const build = steps.find((step) => stepName(step) === "Build");
    assert.deepEqual(contentLines(build), [
        "      - name: Build",
        afterInstall("build"),
        "        env:",
        "          NEXT_PUBLIC_API_BASE_URL: https://ci-build.invalid",
        "        run: pnpm --filter ./mobile run build",
    ], "Mobile CI must build after Jest shard 2/3, including after a test failure");

    const verify = jobBlock(workflow, "verify", fileName);
    assert.ok(verify.includes("    name: type-check · lint · test · build"));
    assert.ok(verify.includes("    needs: [impact, checks]"));
    assert.ok(verify.includes("    if: ${{ always() }}"));
    assert.ok(verify.includes("          CHECKS_RESULT: ${{ needs.checks.result }}"));
});

function mobilePrBranches(workflow, fileName) {
    const [, branches, ...filters] = triggerBlock(workflow, "pull_request", fileName)
        .split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("#"));
    const branchList = branches?.match(/^    branches: \[([^\n]+)\]$/);
    assert.ok(branchList, `${fileName} must define a PR branch list`);
    if (fileName === "mobile-ci.yml") {
        assert.deepEqual(filters, [], "Mobile CI must listen on every PR event and path for its branches");
    }
    return branchList[1].split(",").map((pattern) => {
        const branch = pattern.trim().replace(/^(["'])(.*)\1$/, "$2");
        assert.match(branch, /^[\w/-]+(?:\/\*\*)?$/, `${fileName} must use positive PR branch filters`);
        return branch;
    });
}

function assertMobilePrCoverage(unitWorkflow, ownerWorkflow) {
    for (const [fileName, workflow] of [["mobile-unit-ci.yml", unitWorkflow], ["mobile-ci.yml", ownerWorkflow]]) {
        const branches = mobilePrBranches(workflow, fileName);
        for (const branch of ["dev", "preview", "fix/**"]) {
            assert.ok(branches.includes(branch), `${fileName} must listen on the delegated PR base ${branch}`);
        }
    }
}

test("Mobile CI and Mobile Unit CI listen on every delegated PR base", async (t) => {
    const [unitWorkflow, ownerWorkflow] = await Promise.all([readWorkflow("mobile-unit-ci.yml"), readWorkflow("mobile-ci.yml")]);
    assertMobilePrCoverage(unitWorkflow, ownerWorkflow);

    const trigger = "  pull_request:\n    branches: [ main, dev, preview, \"feature/**\", \"fix/**\" ]";
    for (const [label, replacement, failure] of [
        ["drop dev", trigger.replace("dev, ", ""), /delegated PR base dev/],
        ["drop preview", trigger.replace("preview, ", ""), /delegated PR base preview/],
        ["limit fix to one level", trigger.replace("fix/**", "fix/*"), /positive PR branch filters/],
        ["change fix case", trigger.replace("fix/**", "Fix/**"), /delegated PR base fix/],
        ["exclude some fix bases", trigger.replace('"fix/**"', '"fix/**", "!fix/private/**"'), /positive PR branch filters/],
        ["filter paths", trigger + "\n    paths: [ 'mobile/src/**' ]", /listen on every PR event and path/],
        ["filter activities", trigger + "\n    types: [ opened ]", /listen on every PR event and path/],
    ]) {
        await t.test(label, () => {
            const mutated = ownerWorkflow.replace(trigger, replacement);
            assert.notEqual(mutated, ownerWorkflow);
            assert.throws(() => assertMobilePrCoverage(unitWorkflow, mutated), failure);
        });
    }
});

test("mobile impact selects every standalone unit trigger path family", async () => {
    const fileName = "mobile-unit-ci.yml";
    const workflow = await readWorkflow(fileName);
    const pathFamilies = new Map([
        ["mobile/src/**", ["mobile/src/app/page.tsx", "mobile/src/AGENTS.md", "mobile/src/README.md"]],
        ["mobile/tests/**", ["mobile/tests/example.spec.ts", "mobile/tests/README.md"]],
        ["mobile/scripts/**", ["mobile/scripts/check.mjs", "mobile/scripts/README.md"]],
        ["mobile/*.config.*", ["mobile/jest.config.js", "mobile/next.config.mjs"]],
        ["mobile/*config*", ["mobile/tsconfig.json", "mobile/.editorconfig"]],
        ["mobile/*.json", ["mobile/app.json"]],
        ["mobile/package.json", ["mobile/package.json"]],
        ["mobile/next-env.d.ts", ["mobile/next-env.d.ts"]],
        ["packages/shared/**", ["packages/shared/src/index.ts", "packages/shared/policies/test.md"]],
        ["packages/service-record-ui/**", ["packages/service-record-ui/src/index.tsx"]],
        ["package.json", ["package.json"]],
        ["pnpm-lock.yaml", ["pnpm-lock.yaml"]],
        ["pnpm-workspace.yaml", ["pnpm-workspace.yaml"]],
        ["scripts/ci/**", ["scripts/ci/workflow-contract.test.mjs", "scripts/ci/policies/gates.md"]],
        [".github/workflows/mobile-unit-ci.yml", [".github/workflows/mobile-unit-ci.yml"]],
    ]);
    for (const trigger of ["push", "pull_request"]) {
        const block = triggerBlock(workflow, trigger, fileName);
        const globs = [...block.matchAll(/^      - '([^']+)'$/gm)].map((match) => match[1]);
        assert.deepEqual(globs.sort(), [...pathFamilies.keys()].sort(), trigger + " path families");
    }
    for (const paths of pathFamilies.values()) {
        for (const path of paths) {
            assert.equal(classifyPaths([path]).selected.mobile, true, path);
        }
    }
    assert.equal(classifyPaths(["docs/guide.md", "mobile/docs/guide.md"]).selected.mobile, false);
});

function mobilePushPaths(workflow, fileName) {
    const [trigger, branches, paths, ...patterns] = triggerBlock(workflow, "push", fileName)
        .split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("#"));
    assert.deepEqual([trigger, branches, paths], ["  push:", "    branches: [ main, dev, preview ]", "    paths:"],
        `${fileName} must listen on dev pushes with a paths filter`);
    assert.ok(patterns.length > 0, `${fileName} must define push paths`);
    return patterns.map((line) => {
        const match = line.match(/^      - '([^!'][^']*)'$/);
        assert.ok(match, `${fileName} must use positive push path filters`);
        return match[1];
    });
}

function assertMobilePushCoverage(unitWorkflow, ownerWorkflow) {
    const standalonePaths = mobilePushPaths(unitWorkflow, "mobile-unit-ci.yml");
    const ownerPaths = mobilePushPaths(ownerWorkflow, "mobile-ci.yml");
    for (const pattern of standalonePaths) {
        // An identical pattern covers the same paths. The owner glob also covers all mobile/ descendants.
        assert.ok(ownerPaths.includes(pattern) || (pattern.startsWith("mobile/") && ownerPaths.includes("mobile/**")),
            `Mobile CI must cover standalone push path ${pattern}`);
    }
}

test("Mobile CI owns every standalone dev push path, including a unit workflow-only change", async (t) => {
    const [unitWorkflow, ownerWorkflow] = await Promise.all([readWorkflow("mobile-unit-ci.yml"), readWorkflow("mobile-ci.yml")]);
    assertMobilePushCoverage(unitWorkflow, ownerWorkflow);

    for (const [label, mutated, failure] of [
        ["drop the standalone workflow path", ownerWorkflow.replace("      - '.github/workflows/mobile-unit-ci.yml'\n", ""), /must cover standalone push path \.github\/workflows\/mobile-unit-ci\.yml/],
        ["drop the mobile subtree", ownerWorkflow.replace("      - 'mobile/**'\n", ""), /must cover standalone push path mobile\/src/],
        ["exclude a covered path", ownerWorkflow.replace("      - 'mobile/**'\n", "      - 'mobile/**'\n      - '!mobile/src/**'\n"), /positive push path filters/],
        ["drop the dev branch", ownerWorkflow.replace("branches: [ main, dev, preview ]", "branches: [ main, preview ]"), /must listen on dev pushes/],
    ]) {
        await t.test(label, () => {
            assert.notEqual(mutated, ownerWorkflow);
            assert.throws(() => assertMobilePushCoverage(unitWorkflow, mutated), failure);
        });
    }
});

test("shared contract gate covers the package and all three consumers", async () => {
    const workflow = await readWorkflow("shared-contracts-ci.yml");

    for (const path of [
        "packages/shared/**",
        "frontend/**",
        "mobile/**",
        "backend/**",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "scripts/ci/**",
        ".github/workflows/shared-contracts-ci.yml",
    ]) {
        assertHasPath(workflow, path, "shared-contracts-ci.yml");
    }

    assert.match(workflow, /jobs:\n  shared-contracts:/);
    assert.match(workflow, /run: pnpm --filter @babyjamjam\/shared run type-check/);
    assert.match(workflow, /run: pnpm --filter @babyjamjam\/shared test/);
    assert.doesNotMatch(checkoutRetriesAtBase(workflow, "shared-contracts-ci.yml"), /continue-on-error:/,
        "shared tests must remain a truthful gate");
    assertUsesPinnedActions(workflow, "shared-contracts-ci.yml");
});

test("full-flow gate invokes only the local stubbed harness with bounded runtime", async () => {
    const workflow = await readWorkflow("backend-full-flow-ci.yml");

    for (const path of [
        "backend/**",
        "packages/shared/**",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "scripts/ci/**",
        ".github/workflows/backend-full-flow-ci.yml",
    ]) {
        assertHasPath(workflow, path, "backend-full-flow-ci.yml");
    }

    assert.match(workflow, /jobs:\n  full-flow:/);
    assert.match(workflow, /timeout-minutes: 30/);
    assert.match(workflow, /run: pnpm --filter \.\/backend run e2e:full-flow/);
    assert.match(
        jobBlock(workflow, "full-flow", "backend-full-flow-ci.yml").join("\n"),
        /^        run: pnpm --filter \.\/backend run e2e:full-flow\n        env:\n          NODE_OPTIONS: --max-old-space-size=4096$/m,
        "full-flow E2E step must set the Node heap limit to 4096 MB",
    );
    assert.match(workflow, /E2E_VENDOR_STUBS:\s*['"]1['"]/);
    assert.match(workflow, /EFORMSIGN_SERVICE_RECORD_TEMPLATE_ID:\s*tpl-test/);
    assert.match(workflow, /services:\n      postgres:/);
    assert.doesNotMatch(workflow, /secrets\./, "stubbed full-flow CI must not require provider secrets");
    assert.doesNotMatch(checkoutRetriesAtBase(workflow, "backend-full-flow-ci.yml"), /continue-on-error:/,
        "full-flow failures must remain visible");
    assertUsesPinnedActions(workflow, "backend-full-flow-ci.yml");
});

function assertFullFlowScheduling(workflow, fileName) {
    const fullFlow = jobBlock(workflow, "full-flow", fileName).join("\n");
    assert.doesNotMatch(fullFlow, /^    (?:needs|if):/m, "full-flow starts in the first wave");

    for (const jobId of ["message-automation-cron", "call-inbox", "baby-record-message-groups"]) {
        const job = jobBlock(workflow, jobId, fileName);
        assert.deepEqual(job.filter((line) => /^    needs:/.test(line)), ["    needs: full-flow"],
            `${jobId} waits only for full-flow`);
        assert.equal(jobCondition(job), "    if: always() && !cancelled()",
            `${jobId} runs after full-flow failure and skips workflow cancellation`);
    }

    const matrixJob = jobBlock(workflow, "baby-record-message-groups", fileName).join("\n");
    const strategy = matrixJob.match(/^    strategy:\n(?:^ {6,}.*\n)*/m)?.[0];
    assert.equal(strategy, [
        "    strategy:",
        "      fail-fast: false",
        "      matrix:",
        "        include:",
        "          - database: throwaway_baby_send_work",
        "          - database: throwaway_baby_bound_expiry",
        "",
    ].join("\n"), "baby-record message groups require both matrix entries with fail-fast disabled");
}

test("four delayed full-flow jobs wait for the harness and still run after its failure", async () => {
    const fileName = "backend-full-flow-ci.yml";
    const workflow = await readWorkflow(fileName);
    assertFullFlowScheduling(workflow, fileName);
    for (const [jobId, change, error] of [
        ["message-automation-cron", (job) => job.replace("    needs: full-flow\n", ""), /waits only for full-flow/],
        ["call-inbox", (job) => job.replace("    needs: full-flow", "    needs: message-automation-cron"), /waits only for full-flow/],
        ["call-inbox", (job) => job.replace("always() && !cancelled()", "success()"), /runs after full-flow failure/],
        ["message-automation-cron", (job) => job.replace("always() && !cancelled()", "always()"), /skips workflow cancellation/],
        ["full-flow", (job) => job.replace("\n    name:", "\n    if: false\n    name:"), /starts in the first wave/],
        ["baby-record-message-groups", (job) => job.replace("    needs: full-flow\n", ""), /waits only for full-flow/],
        ["baby-record-message-groups", (job) => job.replace("needs: full-flow", "needs: [full-flow, call-inbox]"), /waits only for full-flow/],
        ["baby-record-message-groups", (job) => job.replace("always() && !cancelled()", "success()"), /runs after full-flow failure/],
        ["baby-record-message-groups", (job) => job.replace("always() && !cancelled()", "always()"), /skips workflow cancellation/],
        ["baby-record-message-groups", (job) => job.replace("fail-fast: false", "fail-fast: true"), /both matrix entries with fail-fast disabled/],
        ["baby-record-message-groups", (job) => job.replace("          - database: throwaway_baby_bound_expiry\n", ""), /both matrix entries with fail-fast disabled/],
    ]) {
        const original = jobBlock(workflow, jobId, fileName).join("\n");
        const changed = change(original);
        assert.notEqual(changed, original, `${jobId} mutation must change the job`);
        assert.throws(() => assertFullFlowScheduling(workflow.replace(original, changed), fileName), error);
    }
});

test("mobile pull-request E2E uses only a run-scoped dummy JWT", async () => {
    const fileName = "mobile-ci.yml";
    const workflow = await readWorkflow(fileName);
    const job = jobBlock(workflow, "e2e", fileName);
    const jobText = job.join("\n");

    assert.match(jobText, /github\.event_name == 'pull_request'/);
    assert.match(
        jobText,
        /JWT_SECRET:\s+e2e-dummy-jwt-signing-key-at-least-32-\$\{\{\s*github\.run_id\s*\}\}/,
        `${fileName} pull-request E2E must use a per-run dummy JWT`,
    );
    assert.doesNotMatch(
        jobText,
        /secrets\.JWT_SECRET/,
        `${fileName} pull-request E2E must not expose the repository JWT secret`,
    );
});

test("backend pull requests and merge queues cannot receive the protected cutover manifest", async () => {
    const fileName = "backend-ci.yml";
    const workflow = await readWorkflow(fileName);
    const job = jobBlock(workflow, "checks", fileName);
    const steps = stepBlocks(job, "checks", fileName);
    const cutoverSteps = steps.filter((step) => step.join("\n").includes("agent:cutover:guard"));

    assert.equal(cutoverSteps.length, 2, `${fileName} must retain trusted and PR-safe cutover guard steps`);
    const manifestSecretSteps = steps.filter((step) => step.join("\n").includes("secrets.AGENT_CUTOVER_MANIFEST_JSON"));
    assert.equal(manifestSecretSteps.length, 1, `${fileName} must expose the protected manifest in exactly one trusted step`);
    const trustedCutoverStep = manifestSecretSteps[0];
    const untrustedCutoverStep = cutoverSteps.find((step) => !step.join("\n").includes("secrets.AGENT_CUTOVER_MANIFEST_JSON"));
    assert.ok(trustedCutoverStep, `${fileName} must retain a protected-evidence cutover guard`);
    assert.ok(untrustedCutoverStep, `${fileName} must retain a secret-free pull-request and merge-queue cutover guard`);
    assert.match(trustedCutoverStep.join("\n"), /^        if: matrix\.lane == 'static' && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch' \|\| github\.event_name == 'schedule'\)$/m);
    assert.match(untrustedCutoverStep.join("\n"), /^        if: matrix\.lane == 'static' && \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\)$/m);
    assert.match(trustedCutoverStep.join("\n"), /secrets\.AGENT_CUTOVER_MANIFEST_JSON/);
    assert.match(untrustedCutoverStep.join("\n"), /AGENT_RELEASE_CANDIDATE_SHA:\s+\$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
    assert.doesNotMatch(untrustedCutoverStep.join("\n"), /secrets\./);
    assert.doesNotMatch(
        job.join("\n"),
        /^      [A-Z0-9_]+:.*secrets\.AGENT_CUTOVER_MANIFEST_JSON/m,
        `${fileName} must not expose the cutover manifest at job scope`,
    );
    for (const name of ["Install rclone for static raster mirror contracts", "Run static raster mirror contracts"]) {
        const matching = steps.filter((step) => stepName(step) === name);
        assert.equal(matching.length, 1, `${fileName} must define exactly one ${name} step`);
        assert.deepEqual(secretNames(matching[0]), [], `${name} must run without repository secrets`);
    }
});

test("only environment branches trigger push CI and the backend nightly cannot deploy", async () => {
    for (const fileName of [
        "backend-ci.yml", "backend-full-flow-ci.yml", "frontend-ci.yml",
        "mobile-ci.yml", "mobile-unit-ci.yml", "shared-contracts-ci.yml",
    ]) {
        const workflow = await readWorkflow(fileName);
        assert.match(workflow, /^  push:\n    branches: \[ main, dev, preview \]$/m, fileName);
    }

    const fileName = "backend-ci.yml";
    const workflow = await readWorkflow(fileName);
    assert.match(workflow, /^  schedule:\n    - cron: '17 18 \* \* \*'/m);
    assert.match(workflow, /^  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
    assert.match(workflow, /^  group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}-\$\{\{ github\.event_name == 'pull_request' && 'pr' \|\| github\.run_id \}\}$/m);
    for (const jobId of ["build-lightsail-image", "wait-database-patches", "resolve-backend-deploy-target", "deploy-cloudrun", "deploy-lightnode"]) {
        const condition = jobCondition(jobBlock(workflow, jobId, fileName));
        assert.match(condition, /github\.event_name == 'push' &&/, jobId);
        assert.match(condition, jobId === "deploy-lightnode" ? /github\.ref_name == 'main'/ : /github\.ref_name == 'preview'/, jobId);
        assert.doesNotMatch(condition, /github\.event_name == 'schedule'/, jobId);
    }
});

test("PR-controlled frontend and mobile lanes use explicit read-only permissions and no persisted checkout token", async () => {
    const lanes = [
        ["mobile-ci.yml", "verify"],
        ["mobile-ci.yml", "checks"],
        ["frontend-ci.yml", "verify"],
        ["frontend-ci.yml", "checks"],
        ["playwright.yml", "test"],
    ];

    for (const [fileName, jobId] of lanes) {
        const workflow = await readWorkflow(fileName);
        const job = jobBlock(workflow, jobId, fileName);
        const checkoutStep = stepBlocks(job, jobId, fileName).find((step) => step.some((line) => line.includes("actions/checkout@")));

        assert.match(workflow, /^permissions:\n  contents: read\n/m, `${fileName} must default the workflow token to read-only contents access`);
        assert.doesNotMatch(workflow, /^ {2,}[A-Za-z-]+: write$/m, `${fileName} must not grant a writable workflow token`);
        assert.ok(checkoutStep, `${fileName} ${jobId} must checkout the repository`);
        assert.match(checkoutStep.join("\n"), /persist-credentials: false/, `${fileName} ${jobId} checkout must not persist the workflow token`);
    }

    const mobileWorkflow = await readWorkflow("mobile-ci.yml");
    const verifyJob = jobBlock(mobileWorkflow, "verify", "mobile-ci.yml").join("\n");
    const e2eJob = jobBlock(mobileWorkflow, "e2e", "mobile-ci.yml");
    const e2eText = e2eJob.join("\n");

    assert.doesNotMatch(verifyJob, /pull-requests:\s+/, "mobile verify must not receive an unnecessary pull-requests token scope");

    // The scope and the call that needs it must appear together. The job used to read
    // the PR's changed files to pick which specs to run; it now runs the whole suite,
    // so it must no longer carry a token scope it does not use. Stating the invariant
    // as an equivalence keeps it true in both directions if that ever comes back.
    const readsPrFileList = /repos\/\$\{\{ github\.repository \}\}\/pulls\/\$\{\{ github\.event\.pull_request\.number \}\}\/files/.test(e2eText);
    const holdsPrScope = /^ {6}pull-requests: read$/m.test(e2eText);
    assert.equal(
        holdsPrScope,
        readsPrFileList,
        readsPrFileList
            ? "mobile E2E must scope PR file-list access to its own job"
            : "mobile E2E no longer reads the PR file list, so it must not hold pull-requests: read",
    );
    assert.match(e2eText, /^    permissions:\n      contents: read$/m, "mobile E2E must explicitly declare read-only permissions");
});

test("database failover validation has no OIDC token while deploy jobs retain OIDC", async () => {
    const fileName = "db-failover-infra.yml";
    const workflow = await readWorkflow(fileName);
    const validationJob = jobBlock(workflow, "validate-build-package", fileName).join("\n");

    assert.doesNotMatch(validationJob, /id-token:\s*write/);
    for (const environment of ["preview", "production"]) {
        const deployJob = jobBlock(workflow, `deploy-${environment}`, fileName).join("\n");
        assert.match(deployJob, /id-token:\s*write/, `${fileName} ${environment} deploy must retain OIDC`);
    }
});

test("AI capability impact report is read-only and publishes a job summary", async () => {
    const fileName = "ai-capability-impact.yml";
    const workflow = await readWorkflow(fileName);
    const job = jobBlock(workflow, "report", fileName);
    const jobText = job.join("\n");
    const steps = stepBlocks(job, "report", fileName);
    const checkoutStep = steps.find((step) => step.some((line) => line.includes("actions/checkout@")));
    const reportStep = steps.find((step) => step.some((line) => line.includes("impact-report.ts")));

    assert.match(workflow, /^permissions:\n  contents: read\n/m, `${fileName} must default the workflow token to read-only contents access`);
    assert.match(jobText, /^    permissions:\n      contents: read$/m, `${fileName} report must explicitly retain only read-only contents access`);
    assert.doesNotMatch(workflow, /pull-requests:\s+write/, `${fileName} must not grant a pull-requests write token`);
    assert.doesNotMatch(workflow, /^ {4,}(?:actions|checks|contents|deployments|id-token|issues|packages|pull-requests|security-events|statuses): write$/m, `${fileName} must not grant a writable job token`);
    assert.ok(checkoutStep, `${fileName} report must checkout the repository`);
    assert.match(checkoutStep.join("\n"), /persist-credentials: false/, `${fileName} checkout must not persist the workflow token`);
    assert.ok(reportStep, `${fileName} report must run the capability impact generator`);
    assert.match(reportStep.join("\n"), /GITHUB_STEP_SUMMARY/, `${fileName} must publish the Markdown report to the job summary`);
    assert.match(reportStep.join("\n"), /set -o pipefail/, `${fileName} must preserve report-generation failures through the summary pipe`);
    assert.doesNotMatch(reportStep.join("\n"), /GITHUB_OUTPUT/, `${fileName} must not stage report content for a privileged comment action`);
    assert.doesNotMatch(workflow, /sticky-pull-request-comment/, `${fileName} must not post PR comments from PR-controlled execution`);
    assert.doesNotMatch(workflow, /secrets\.GITHUB_TOKEN/, `${fileName} must not pass a write-capable token to PR-controlled steps`);
    assertUsesPinnedActions(workflow, fileName);
});

test("all external workflow actions and service images use immutable references with release labels", async () => {
    const files = await workflowFiles();
    const workflows = await Promise.all(files.map(async (fileName) => ({
        fileName,
        content: await readWorkflow(fileName),
    })));
    const actions = workflows.flatMap(({ fileName, content }) => externalActionReferences(content, fileName));
    const images = workflows.flatMap(({ fileName, content }) => externalServiceImages(content, fileName));

    assert.ok(actions.length > 0, "workflow inventory must contain external actions");
    for (const action of actions) {
        const atIndex = action.reference.lastIndexOf("@");
        assert.ok(atIndex > 0, `${action.fileName}:${action.line} action must pin a ref: ${action.reference}`);
        assert.match(action.reference.slice(atIndex + 1), /^[0-9a-f]{40}$/, `${action.fileName}:${action.line} action ref must be a full commit SHA`);
        assert.match(action.comment, /^v?[0-9]+(?:\.[0-9]+)+(?:[-+][A-Za-z0-9.-]+)?$/, `${action.fileName}:${action.line} action SHA must retain its human-readable release tag comment`);
    }

    assert.ok(images.length > 0, "workflow inventory must contain service images");
    for (const image of images) {
        assert.match(image.reference, /^[^@\s]+@sha256:[0-9a-f]{64}$/, `${image.fileName}:${image.line} service image must pin a full digest`);
        assert.match(image.comment, /^[A-Za-z0-9._/-]+:[A-Za-z0-9._-]+$/, `${image.fileName}:${image.line} image digest must retain its human-readable release tag comment`);
    }
});

test("database patch credentials are step-scoped and never reach setup or installation", async () => {
    const fileName = "database-patches.yml";
    const workflow = await readWorkflow(fileName);
    const jobs = [
        {
            id: "apply-dev",
            database: "secrets.DEV_DATABASE_URL || secrets.DEVELOPMENT_DATABASE_URL",
            direct: "secrets.DEV_DIRECT_URL || secrets.DEVELOPMENT_DIRECT_URL || secrets.DEV_DATABASE_URL || secrets.DEVELOPMENT_DATABASE_URL",
        },
        {
            id: "apply-preview",
            database: "secrets.PREVIEW_DATABASE_URL",
            direct: "secrets.PREVIEW_DIRECT_URL || secrets.PREVIEW_DATABASE_URL",
        },
        {
            id: "apply-production",
            database: "secrets.PRODUCTION_DATABASE_URL || secrets.PROD_DATABASE_URL",
            direct: "secrets.PRODUCTION_DIRECT_URL || secrets.PROD_DIRECT_URL || secrets.PRODUCTION_DATABASE_URL || secrets.PROD_DATABASE_URL",
        },
    ];

    assert.match(workflow, /^permissions:\n  contents: read\n/m, `${fileName} must default the workflow token to read-only contents access`);
    assertNoWorkflowLevelEnvWithSecrets(workflow, fileName);
    assert.doesNotMatch(workflow, /^  pull_request_target:/m, `${fileName} must not run privileged work from pull_request_target`);
    assert.doesNotMatch(workflow, /^  pull_request:/m, `${fileName} must not expose database jobs to untrusted pull requests`);
    assert.doesNotMatch(workflow, /^  [A-Za-z0-9_-]+: write$/m, `${fileName} must not grant a writable workflow token`);
    assert.doesNotMatch(workflow, /^ {4,}(?:actions|checks|contents|deployments|id-token|issues|packages|pull-requests|security-events|statuses): write$/m, `${fileName} must not grant writable token permissions to a job`);

    for (const jobDefinition of jobs) {
        assertNoJobLevelEnvWithSecrets(workflow, jobDefinition.id, fileName);
        const steps = stepBlocks(jobBlock(workflow, jobDefinition.id, fileName), jobDefinition.id, fileName);
        const databaseSteps = steps.filter((step) => /(?:prisma db execute|run-prisma-db-execute\.sh|replay-service-record-patch\.sh)/.test(step.join("\n")));
        assert.ok(databaseSteps.length > 0, `${fileName} ${jobDefinition.id} must contain database operation steps`);

        const expectedSecrets = new Set([
            jobDefinition.database.match(/secrets\.([A-Z0-9_]+)/g)?.map((name) => name.slice("secrets.".length)) ?? [],
            jobDefinition.direct.match(/secrets\.([A-Z0-9_]+)/g)?.map((name) => name.slice("secrets.".length)) ?? [],
        ].flat());

        const secretSteps = steps.filter((step) => secretNames(step).length > 0);
        const checkStep = steps.find((step) => stepName(step) === "Check database secrets");
        assert.ok(checkStep, `${fileName} ${jobDefinition.id} must check database secrets explicitly`);
        assert.ok(stepHasSecretEnv(checkStep, "DATABASE_URL", jobDefinition.database), `${fileName} ${jobDefinition.id} secret check must receive only its database URL expression`);
        assert.ok(stepHasSecretEnv(checkStep, "DIRECT_URL", jobDefinition.direct), `${fileName} ${jobDefinition.id} secret check must receive only its direct URL expression`);

        assert.equal(secretSteps.length, databaseSteps.length + 1, `${fileName} ${jobDefinition.id} must scope credentials to every database step and its check`);
        for (const step of secretSteps) {
            const names = secretNames(step);
            assert.ok(names.every((name) => expectedSecrets.has(name)), `${fileName} ${jobDefinition.id} ${stepName(step)} must not receive another environment's secret`);
            assert.ok(stepHasSecretEnv(step, "DATABASE_URL", jobDefinition.database), `${fileName} ${jobDefinition.id} ${stepName(step)} must receive DATABASE_URL at step scope`);
            assert.ok(stepHasSecretEnv(step, "DIRECT_URL", jobDefinition.direct), `${fileName} ${jobDefinition.id} ${stepName(step)} must receive DIRECT_URL at step scope`);
            assert.doesNotMatch(step.join("\n"), /pnpm install/, `${fileName} ${jobDefinition.id} ${stepName(step)} must not install dependencies with database credentials`);
        }

        for (const step of steps.filter((step) => /(?:actions\/checkout|Setup pnpm|Setup Node\.js|Install dependencies)/.test(stepName(step) + step.join("\n")))) {
            assert.equal(secretNames(step).length, 0, `${fileName} ${jobDefinition.id} ${stepName(step)} must not receive database credentials`);
        }

        const checkoutStep = steps.find((step) => step.some((line) => line.includes("actions/checkout@")));
        assert.ok(checkoutStep, `${fileName} ${jobDefinition.id} must checkout the repository`);
        assert.match(checkoutStep.join("\n"), /persist-credentials: false/, `${fileName} ${jobDefinition.id} checkout must not persist the workflow token`);
        assert.doesNotMatch(checkoutStep.join("\n"), /^\s+ref:/m, `${fileName} ${jobDefinition.id} must not checkout an attacker-controlled ref`);
    }
});

test("database patch jobs apply the call-processing claim lease migration after its prerequisite through the safe runner", async () => {
    const fileName = "database-patches.yml";
    const workflow = await readWorkflow(fileName);
    const prerequisitePath = "prisma/migrations/20260810000000_add_message_trigger_job_canceled_by_user/migration.sql";
    const migrationPath = "prisma/migrations/20260827090000_add_call_processing_claim_lease/migration.sql";

    for (const jobId of ["apply-dev", "apply-preview", "apply-production"]) {
        const job = jobBlock(workflow, jobId, fileName);
        const steps = stepBlocks(job, jobId, fileName);
        const prerequisiteSteps = steps.filter((step) => step.join("\n").includes(prerequisitePath));
        const migrationSteps = steps.filter((step) => step.join("\n").includes(migrationPath));

        assert.equal(prerequisiteSteps.length, 1, `${fileName} ${jobId} must retain exactly one prerequisite patch step`);
        assert.equal(migrationSteps.length, 1, `${fileName} ${jobId} must apply the call-processing claim lease migration exactly once`);

        const prerequisiteIndex = steps.indexOf(prerequisiteSteps[0]);
        const migrationIndex = steps.indexOf(migrationSteps[0]);
        assert.ok(migrationIndex > prerequisiteIndex, `${fileName} ${jobId} must apply the lease migration after the prerequisite patch`);

        const migrationStep = migrationSteps[0];
        const migrationText = migrationStep.join("\n");
        assert.match(migrationText, /working-directory: backend/);
        assert.match(
            migrationText,
            new RegExp(`run: \\.\\/scripts\\/run-prisma-db-execute\\.sh --schema prisma\\/schema\\.prisma --file ${migrationPath.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}`),
            `${fileName} ${jobId} must execute the lease migration through the failover-safe runner`,
        );
        assert.doesNotMatch(migrationText, /pnpm exec prisma db execute/);
    }
});

test("manual baby case keys stay outside automatic database patches", async () => {
    const migration = await stat(resolve(WORKSPACE_ROOT, "backend", MANUAL_BABY_CASE_KEYS_MIGRATION));
    assert.ok(migration.isFile(), "the canonical baby case keys migration must exist");

    for (const fileName of await workflowFiles()) {
        const workflow = await readWorkflow(fileName);
        for (const manualScript of [BABY_CASE_KEYS_MIGRATION_NAME, "stage-baby-case-keys.sql"]) {
            assert.ok(!workflow.includes(manualScript), `${fileName} must not invoke ${manualScript}`);
        }
    }
});

test("all database patch jobs guard service-record replay and verification", async () => {
    const fileName = "database-patches.yml";
    const workflow = await readWorkflow(fileName);

    for (const jobId of ["apply-dev", "apply-preview", "apply-production"]) {
        const job = jobBlock(workflow, jobId, fileName).join("\n");
        assert.doesNotMatch(job, /20260629000000|20260713000000|verify-service-record-cases\.sql|verify-replacement-schedule-start-date\.sql/);
        for (const operation of ["cases", "verify-schedules"]) {
            const command = `run: ${SERVICE_RECORD_REPLAY} ${operation}`;
            assert.equal(job.split("\n").filter((line) => line.trim() === command).length, 1, `${jobId} ${operation}`);
        }
    }
});

test("database patch jobs apply every schema migration after the pre-applied baseline", async () => {
    const fileName = "database-patches.yml";
    const workflow = await readWorkflow(fileName);
    const baselinePath = "prisma/migrations/20260813000000_add_eformsign_document_jobs/migration.sql";
    const migrationRoot = resolve(WORKSPACE_ROOT, "backend/prisma/migrations");
    const migrationEntries = await readdir(migrationRoot, { withFileTypes: true });
    const migrationNames = migrationEntries
        .filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    const baselineName = "20260813000000_add_eformsign_document_jobs";
    const baselineNameIndex = migrationNames.indexOf(baselineName);
    assert.notEqual(baselineNameIndex, -1, `${fileName} must retain the pre-applied baseline migration directory`);
    const postBaselineMigrations = migrationNames
        .slice(baselineNameIndex + 1)
        .map((name) => `prisma/migrations/${name}/migration.sql`)
        .filter((migrationPath) => migrationPath !== MANUAL_BABY_CASE_KEYS_MIGRATION);
    assert.ok(postBaselineMigrations.length > 0, `${fileName} must have post-baseline migrations to verify`);

    for (const jobId of ["apply-dev", "apply-preview", "apply-production"]) {
        const job = jobBlock(workflow, jobId, fileName);
        const steps = stepBlocks(job, jobId, fileName);
        const baselineIndex = steps.findIndex((step) => step.join("\n").includes(baselinePath));
        assert.notEqual(baselineIndex, -1, `${fileName} ${jobId} must apply the pre-applied baseline before post-baseline migrations`);
        const jobText = job.join("\n");
        let previousMigrationOffset = jobText.indexOf(baselinePath);

        for (const migrationPath of postBaselineMigrations) {
            const migrationSteps = steps.filter((step) => step.join("\n").includes(migrationPath));
            assert.equal(migrationSteps.length, 1, `${fileName} ${jobId} must apply ${migrationPath} exactly once`);
            const migrationIndex = steps.indexOf(migrationSteps[0]);
            assert.ok(migrationIndex > baselineIndex, `${fileName} ${jobId} must apply ${migrationPath} after the pre-applied baseline`);
            const migrationOffset = jobText.indexOf(migrationPath);
            assert.equal(jobText.lastIndexOf(migrationPath), migrationOffset, `${fileName} ${jobId} must reference ${migrationPath} exactly once`);
            assert.ok(migrationOffset > previousMigrationOffset, `${fileName} ${jobId} must apply ${migrationPath} in chronological migration order`);
            previousMigrationOffset = migrationOffset;
            const migrationStep = migrationSteps[0];
            const migrationText = migrationStep.join("\n");
            const command = LEGACY_SCHEDULE_REPAIRS.has(migrationPath)
                ? `${SERVICE_RECORD_REPLAY} ${migrationPath}`
                : `./scripts/run-prisma-db-execute.sh --schema prisma/schema.prisma --file ${migrationPath}`;
            assert.match(migrationText, /working-directory: backend/);
            assert.match(migrationText, /run:\s*(?:\||\.\/scripts\/run-prisma-db-execute\.sh)/);
            assert.ok(
                migrationStep.some((line) => line.trim() === command || line.trim() === `run: ${command}`),
                `${fileName} ${jobId} must execute ${migrationPath} through the safe runner`,
            );
        }
    }
});

function jobCondition(job) {
    const start = job.findIndex((line) => /^    if:/.test(line));
    assert.notEqual(start, -1, "job must define an if: condition");
    const lines = [job[start]];
    for (const line of job.slice(start + 1)) {
        if (/^    [A-Za-z0-9_-]+:/.test(line)) {
            break;
        }
        lines.push(line);
    }
    return lines.join("\n");
}

function jobDisplayName(job) {
    const nameLine = job.find((line) => /^    name:/.test(line));
    assert.ok(nameLine, "job must define a name");
    return nameLine.replace(/^    name:\s*/, "").trim();
}

test("preview and main pushes patch their backend databases and the deploy gate checks the matching job", async () => {
    const patchesFile = "database-patches.yml";
    const patches = await readWorkflow(patchesFile);
    const dev = jobBlock(patches, "apply-dev", patchesFile);
    const production = jobBlock(patches, "apply-production", patchesFile);
    const preview = jobBlock(patches, "apply-preview", patchesFile);
    const devPush = "(github.event_name == 'push' && (github.ref_name == 'dev' || github.ref_name == 'preview'))";
    const dispatch = (target) => `github.event_name == 'workflow_dispatch' && inputs.target == '${target}'`;
    const normalize = (value) => value.trim().replace(/\s+/g, " ");

    assert.equal(normalize(jobCondition(dev)), `if: >- ${devPush} || (${dispatch("dev")})`);
    assert.equal(
        normalize(jobCondition(production)),
        `if: >- always() && ( (github.event_name == 'push' && github.ref_name == 'main') || (${dispatch("production")}) )`,
        "production must keep always() so a skipped apply-preview does not skip it",
    );
    assert.equal(normalize(jobCondition(preview)), `if: ${dispatch("preview")}`);

    const devJobName = jobDisplayName(dev);
    const productionJobName = jobDisplayName(production);
    assert.equal(devJobName, "apply dev database patches");
    assert.equal(productionJobName, "apply production database patches");

    const concurrencyMatch = patches.match(/^concurrency:\n([\s\S]*?)^jobs:/m);
    assert.ok(concurrencyMatch, `${patchesFile} must define a top-level concurrency block`);
    const concurrency = concurrencyMatch[1]
        .split("\n")
        .filter((line) => !/^\s*#/.test(line))
        .join("\n");
    assert.equal(
        normalize(concurrency),
        `group: >- \${{ (${devPush} || inputs.target == 'dev') && 'database-patches-dev' || (inputs.target == 'preview' && 'database-patches-preview-db') || 'database-patches-production' }} cancel-in-progress: false`,
        "each push and manual dispatch must use the concurrency group of the database it writes",
    );

    const ciFile = "backend-ci.yml";
    const ci = await readWorkflow(ciFile);
    const waitJob = jobBlock(ci, "wait-database-patches", ciFile);
    const waitStep = stepBlocks(waitJob, "wait-database-patches", ciFile).find((step) => stepName(step) === "Wait for the Database Patches run of this commit");
    assert.ok(waitStep, `${ciFile} wait-database-patches must have the wait step`);
    assert.ok(
        waitStep.includes(`          REQUIRED_JOB_NAME: \${{ github.ref_name == 'preview' && '${devJobName}' || '${productionJobName}' }}`),
        `${ciFile} wait step must use the dev patch job for preview and the production patch job for main`,
    );

    const cloudRunJob = jobBlock(ci, "deploy-cloudrun", ciFile);
    const smokeStep = stepBlocks(cloudRunJob, "deploy-cloudrun", ciFile).find((step) => stepName(step) === "Smoke the service health endpoints");
    assert.ok(smokeStep, `${ciFile} deploy-cloudrun must have the smoke step`);
    const smokeText = smokeStep.join("\n");
    assert.match(smokeText, /\/health\/schema/, "the Cloud Run smoke step must check /health/schema");
    assert.ok(smokeText.includes(".status == \"ok\""), "the Cloud Run smoke step must require status ok from /health/schema");
    assert.match(smokeText, /run Database Patches with target=dev/);
});
