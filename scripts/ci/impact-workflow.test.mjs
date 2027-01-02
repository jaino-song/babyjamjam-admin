import './isolate-git-env.mjs';

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { classifyPaths, complete } from './impact.mjs';
import { checkoutRetriesAtBase } from './impact-checkout-projection.mjs';
const root = resolve(import.meta.dirname, '../..');
const base = 'e92aca0a18b14b072a2b70f54a557a67673f63a8';
function parse(text) {
  const parsed = JSON.parse(execFileSync('ruby',['-ryaml','-rjson','-e','puts JSON.generate(YAML.safe_load(STDIN.read))'],{input:text,encoding:'utf8'}));
  parsed.on ??= parsed.true;
  return parsed;
}
const readRaw = name => readFileSync(resolve(root,'.github/workflows',name),'utf8');
const read = name => checkoutRetriesAtBase(readRaw(name),name);
const old = name => execFileSync('git',['show',`${base}:.github/workflows/${name}`],{cwd:root,encoding:'utf8'});
const backendNodeJobs = {
  'backend-ci.yml': ['checks', 'unit', 'real-database', 'auth-e2e'],
  'backend-full-flow-ci.yml': ['full-flow', 'message-automation-cron', 'call-inbox', 'baby-record-message-groups'],
  'playwright.yml': ['test'],
  'mobile-ci.yml': ['e2e'],
  'agent-evals.yml': ['release-a', 'jev-fixture', 'jev-live'],
  'ai-capability-impact.yml': ['report'],
  'database-patches.yml': ['apply-dev', 'apply-preview', 'apply-production'],
};
const isSetupNode = step => step.uses?.startsWith('actions/setup-node@');
function assertNode24Setup(steps, label) {
  const setup = steps.filter(isSetupNode);
  assert.equal(setup.length, 1, `${label}: exactly one setup-node action`);
  assert.equal(setup[0].with?.['node-version'], '24', `${label}: setup-node must explicitly pin Node 24`);
}
// Check the current pin before projecting only that input back to the historical version.
function stepsWithHistoricalNodePin(steps, label) {
  assertNode24Setup(steps, label);
  return steps.map(step => isSetupNode(step) ? {
    ...step,
    with: {...step.with, 'node-version': '20'},
  } : step);
}
test('backend development runtime targets Node 24', () => {
  assert.equal(readFileSync(resolve(root, '.nvmrc'), 'utf8').trim(), '24');
  const backend = JSON.parse(readFileSync(resolve(root, 'backend/package.json'), 'utf8'));
  assert.equal(backend.engines?.node, '>=24');
});
test('both Lightsail stages use Node 24 Bookworm Slim', () => {
  const dockerfile = readFileSync(resolve(root, 'backend/Dockerfile.lightsail'), 'utf8');
  assert.deepEqual(dockerfile.match(/^FROM .+$/gm), [
    'FROM node:24-bookworm-slim AS build',
    'FROM node:24-bookworm-slim AS runtime',
  ]);
});
for (const [file, jobIds] of Object.entries(backendNodeJobs)) {
  test(`${file}: backend jobs pin Node 24 and reject a return to Node 20`, () => {
    const {jobs} = parse(read(file));
    for (const id of jobIds) {
      const label = `${file} / ${id}`;
      const steps = jobs[id].steps;
      assertNode24Setup(steps, label);
      const regressed = structuredClone(steps);
      regressed.find(isSetupNode).with['node-version'] = '20';
      assert.throws(() => stepsWithHistoricalNodePin(regressed, label), /setup-node must explicitly pin Node 24/);
    }
  });
}
function withStateIntegrityRealDatabaseStep(steps) {
  const name = 'Real-database specs (holiday calendar and review)';
  assert.equal(steps.filter(step => step.name === name).length, 1);
  return steps.map(step => step.name !== name ? step : {
    ...step,
    name: 'Real-database specs (holiday calendar, review, and receipts)',
    run: "psql -h localhost -U postgres -c 'CREATE DATABASE throwaway_ci'\n" +
      'pnpm --filter ./backend exec prisma migrate deploy\n' +
      'pnpm --filter ./backend test --runInBand test/prisma/ test/integrity/\n',
    env: {...step.env, STATE_INTEGRITY_REAL_DB: '1', STANDALONE_RECEIPT_REAL_DB: '1'},
  });
}
const needs = job => typeof job.needs === 'string' ? [job.needs] : job.needs ?? [];
const jobText = (text,id) => text.match(new RegExp(`^  ${id}:\\n[\\s\\S]*?(?=^  [a-zA-Z0-9_-]+:|$(?![\\s\\S]))`,'m'))?.[0];

test('lane and mobile Playwright checkout depths are exact on both attempts', () => {
  const laneDepth = "          fetch-depth: ${{ matrix.lane == 'static' && '0' || '1' }}";
  for (const [file, id, input, replacements] of [
    ...['frontend-ci.yml', 'mobile-ci.yml'].map(file => [file, 'checks', laneDepth, [
      '          fetch-depth: 0',
      '          fetch-depth: 1',
      laneDepth.replace("'0'", '0'),
      laneDepth.replace('==', '!='),
    ]]),
    ['mobile-ci.yml', 'e2e', "          GIT_HTTP_LOW_SPEED_TIME: '20'\n        with:", [
      '        with:',
      "          GIT_HTTP_LOW_SPEED_TIME: '20'\n        with:\n          fetch-depth: 0",
    ]],
  ]) {
    const workflow = readRaw(file);
    const job = jobText(workflow, id);
    const [prefix, first, retry, ...remaining] = job.split(/(?=^      - )/m);
    assert.ok(first.includes(input) && retry.includes(input), `${file} ${id}: expected input on both attempts`);
    checkoutRetriesAtBase(workflow, file, id);
    for (const replacement of replacements) {
      const withFirstChanged = [prefix, first.replace(input, replacement), retry, ...remaining].join('');
      const withRetryChanged = [prefix, first, retry.replace(input, replacement), ...remaining].join('');
      assert.throws(() => checkoutRetriesAtBase(workflow.replace(job, () => withFirstChanged), file, id),
        /exact first checkout/);
      assert.throws(() => checkoutRetriesAtBase(workflow.replace(job, () => withRetryChanged), file, id),
        /exact immediate checkout retry/);
    }
  }
});
function assertBackendChecksRunner(job) {
  assert.equal(job['runs-on'],'ubuntu-24.04','backend checks require the installed PG16 runner image');
}
const apps=['backend','frontend','mobile'];
// e3929e6b3 made backend `start` run `node dist/main` (no compile), so every job that
// starts the backend must build it first. Same command as backend-ci.yml and Dockerfile.lightsail.
const backendBuildStep = {name:'Build backend',run:'pnpm --filter ./backend run build'};
// Asserts the build step sits immediately before 'Start backend' and returns the job's
// steps without it, so the caller can still compare every remaining step exactly.
function stepsWithoutBackendBuild(job,label) {
  const start=job.steps.findIndex(s=>s.name==='Start backend');
  assert.ok(start>0,`${label}: Start backend step exists`);
  assert.deepEqual(job.steps[start-1],backendBuildStep,`${label}: backend is built immediately before it starts`);
  assert.equal(job.steps.filter(s=>s.name===backendBuildStep.name).length,1,`${label}: exactly one backend build step`);
  return job.steps.filter((_,index)=>index!==start-1);
}
const playwrightReportUpload = (app,folder) => ({
  uses:'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',if:'always()',
  with:{name:`${app}-${folder}`,path:`${app}/${folder}/`,'retention-days':30},
});
// Project only after each affected block matches, including its unchanged neighbours.
function mobileE2EStepsAtBase(steps,baseSteps) {
  const setupStart=baseSteps.findIndex(step=>step.name==='Apply database migrations');
  assert.ok(setupStart>0,'mobile e2e: setup exists in the base');
  const baseSetup=baseSteps.slice(setupStart,setupStart+6);
  const [migrate,seed,startBackend,waitForBackend,mobileBuild,browsers]=baseSetup;
  const setup={
    name:'Prepare backend, mobile build, and Chromium',
    shell:'bash',
    run:[
      'set -euo pipefail',
      '',
      '(',
      ...[migrate.run,...seed.run.trimEnd().split('\n'),backendBuildStep.run].map(command=>'  '+command),
      ') &',
      'backend_pid=$!',
      '',
      browsers.run+' &',
      'chromium_pid=$!',
      '',
      'NODE_ENV='+mobileBuild.env.NODE_ENV+' NEXT_PUBLIC_E2E_TEST='+mobileBuild.env.NEXT_PUBLIC_E2E_TEST+' '+mobileBuild.run+' &',
      'mobile_pid=$!',
      '',
      '# Reap every child even if one fails, so no partial setup can start the backend.',
      'status=0',
      'wait "$backend_pid" || {',
      '  status=$?',
      '  echo "::error::Backend preparation failed (exit $status)" >&2',
      '}',
      'wait "$chromium_pid" || {',
      '  status=$?',
      '  echo "::error::Chromium install failed (exit $status)" >&2',
      '}',
      'wait "$mobile_pid" || {',
      '  status=$?',
      '  echo "::error::Mobile build failed (exit $status)" >&2',
      '}',
      'exit "$status"',
      '',
    ].join('\n'),
  };
  assert.equal(steps.filter(step=>step.name===setup.name).length,1,'mobile e2e: exactly one combined setup step');
  assert.deepEqual(steps.slice(setupStart-1,setupStart+4),[
    baseSteps[setupStart-1],setup,startBackend,waitForBackend,baseSteps[setupStart+6],
  ],'mobile e2e: exact parallel setup and backend readiness block');
  steps=[...steps.slice(0,setupStart),...baseSetup,...steps.slice(setupStart+3)];

  const start=baseSteps.findIndex(step=>step.name==='Rebuild mobile app with operational copilot shell');
  assert.ok(start>=0,'mobile e2e: copilot rebuild exists in the base');
  const baseBlock=baseSteps.slice(start,start+4);
  const [rebuild,copilot,report,backendLog]=baseBlock;
  const folder='playwright-report-agent-real';
  const upload={name:'Upload operational copilot Playwright report',...playwrightReportUpload('mobile',folder)};
  assert.equal(steps.filter(step=>step.name===copilot.name).length,1,'mobile e2e: exactly one copilot run');
  assert.equal(steps.filter(step=>step.name===upload.name || step.with?.name===upload.with.name).length,1,'mobile e2e: exactly one copilot report upload');
  const approved=[rebuild,{...copilot,env:{...copilot.env,PLAYWRIGHT_HTML_OUTPUT_DIR:folder}},report,upload,backendLog];
  assert.deepEqual(steps.slice(start,start+approved.length),approved,'mobile e2e: exact copilot run and report upload block');
  return [...steps.slice(0,start),...baseBlock,...steps.slice(start+approved.length)];
}
function frontendPlaywrightStepsAtBase(steps,baseSteps) {
  const start=baseSteps.findIndex(step=>step.name==='Install Playwright');
  assert.ok(start>=0,'frontend Playwright: Playwright install exists in the base');
  const baseBlock=baseSteps.slice(start,start+7);
  const [install,run,legacy,shell,real,report,backendLog]=baseBlock;
  const releaseSteps=[legacy,shell,real];
  const folders=['legacy','shell','real'].map(lane=>`playwright-report-release-a-${lane}`);
  const uploads=folders.map(folder=>playwrightReportUpload('frontend',folder));
  const clientCreationFolder='playwright-report-client-creation';
  const clientCreationRun={
    name:'Run client creation Playwright spec',
    run:'pnpm --filter ./frontend exec playwright test tests/client-creation.spec.ts --workers=1',
    env:{RUN_AGENT_E2E:'1',PLAYWRIGHT_HTML_OUTPUT_DIR:clientCreationFolder},
  };
  const clientCreationUpload=playwrightReportUpload('frontend',clientCreationFolder);
  for(const {name} of [run,...releaseSteps,clientCreationRun]) {
    assert.equal(steps.filter(step=>step.name===name).length,1,`frontend Playwright: exactly one ${name}`);
  }
  for(const {with:{name}} of [...uploads,clientCreationUpload]) {
    assert.equal(steps.filter(step=>step.with?.name===name).length,1,`frontend Playwright: exactly one ${name} upload`);
  }
  const approved=[
    install,{...run,run:'pnpm --filter ./frontend exec playwright test tests/auth-lifecycle.spec.ts tests/dashboard-activities.spec.ts tests/service-record-form-download.spec.ts'},
    ...releaseSteps.map((step,index)=>({...step,env:{...step.env,PLAYWRIGHT_HTML_OUTPUT_DIR:folders[index]}})),
    clientCreationRun,report,...uploads,clientCreationUpload,backendLog,
  ];
  assert.deepEqual(steps.slice(start,start+approved.length),approved,'frontend Playwright: exact dashboard command and Release A report block');
  return [...steps.slice(0,start),...baseBlock,...steps.slice(start+approved.length)];
}
// Admit only these two required gates, then keep both pinned whole-step comparisons.
const authorityPgSteps = [
  {name:'Eformsign authority PostgreSQL harness self-tests',run:'node --test backend/scripts/run-eformsign-contract-authority-pg.test.mjs'},
  {name:'Eformsign authority and retention PostgreSQL gate',run:'node backend/scripts/run-eformsign-contract-authority-pg.mjs'},
];
function stepsWithoutAuthorityPgGates(steps,label) {
  const install=steps.findIndex(step=>step.name==='Install dependencies');
  assert.ok(install>=0,`${label}: dependency install must exist`);
  const approvedIndexes=authorityPgSteps.map(expected=>{
    const matches=steps.map((step,index)=>({step,index})).filter(({step})=>step.name===expected.name || step.run===expected.run);
    assert.equal(matches.length,1,`${label}: exactly one ${expected.name}`);
    const {step,index}=matches[0];
    assert.deepEqual(step,expected,`${label}: required authority step must run exactly, without skip or continue-on-error`);
    assert.ok(index>install,`${label}: authority gates must follow dependency install`);
    return index;
  });
  assert.ok(approvedIndexes[0]<approvedIndexes[1],`${label}: harness self-tests precede real PostgreSQL`);
  return steps.filter((_,index)=>!approvedIndexes.includes(index));
}
const replayPgStep = {
  name:'Service-record patch replay on disposable PostgreSQL',
  run:'PG_BIN=/usr/lib/postgresql/16/bin backend/scripts/replay-service-record-patch.test.sh',
};
function stepsWithoutReplayPgGate(steps,label) {
  const anchor=steps.findIndex(step=>step.name==='Migration idempotency gate');
  assert.ok(anchor>=0,`${label}: migration idempotency gate exists`);
  assert.deepEqual(steps[anchor+1],replayPgStep,`${label}: the required replay test runs on PG16 immediately after migration idempotency`);
  assert.equal(steps.filter(step=>step.name===replayPgStep.name || step.run===replayPgStep.run).length,1,`${label}: exactly one replay test step`);
  return steps.filter((_,index)=>index!==anchor+1);
}
// Guard the CI project and heap before comparing the required step against the pinned base.
const backendTypeCheckCommand = 'pnpm --filter ./backend run type-check';
function backendTypeCheckAtBase(steps, label) {
  const matches = steps.filter(step => step.name === 'Type check');
  assert.equal(matches.length, 1, `${label}: exactly one Type check step`);
  const [step] = matches;
  const {env, run, ...otherFields} = step;
  assert.deepEqual(env, {NODE_OPTIONS: '--max-old-space-size=4096'}, `${label}: Type check raises the Node heap`);
  assert.equal(run, `${backendTypeCheckCommand} --project tsconfig.ci.json`, `${label}: Type check uses the additive CI project`);
  return steps.map(candidate => candidate === step ? {...otherFields, run: backendTypeCheckCommand} : candidate);
}
// Preview Cloud Run concurrency was raised from 8 to 16: two admin tabs' long-lived realtime
// requests filled 8 slots on the single instance and starved every other request (QA
// 2026-11-01). Asserts the exact new verify check once, then maps it back to the pinned base
// text so every other byte of the deploy job is still compared exactly.
const previewConcurrencyCheck = {
  after: '[[ "$container_concurrency" == "16" ]] \\\n            || fail_check "containerConcurrency must be 16"',
  before: '[[ "$container_concurrency" == "8" ]] \\\n            || fail_check "containerConcurrency must be 8"',
};
function withPreviewConcurrencyAtBase(text,label) {
  assert.equal(text.split(previewConcurrencyCheck.after).length-1,1,`${label}: preview containerConcurrency must be verified as exactly 16, once`);
  assert.equal(text.includes(previewConcurrencyCheck.before),false,`${label}: the old concurrency 8 check is gone`);
  return text.replace(previewConcurrencyCheck.after,previewConcurrencyCheck.before);
}
// Project the approved LightNode provider verifier out of the exact job comparison.
const providerVerifierStep = [
  '      - name: Verify public production provider eligibility',
  '        env:',
  '          RESOLVED_DEPLOY_TARGET: ${{ needs.resolve-backend-deploy-target.outputs.target }}',
  '        run: node backend/deploy/ci/verify-production-provider.mjs "$RESOLVED_DEPLOY_TARGET"',
  '', '',
].join('\n');
const lightnodeLeaseComment = {
  before: [
    '          # ADR-010: a temporary-active fallback contests the lease. Only asserted',
    '          # after replace (the pre-replace release may predate /health/lease), and',
    '          # only the mode: lease_held may legitimately be false while Lightsail holds it.',
  ].join('\n'),
  after: [
    '          # ADR-010: this post-replace CI check requires lease mode required.',
    '          # Persistent LightNode independently requires required AND held=true in',
    '          # ci-deployer validated_status before status/replace and after replace.',
    '          # The enabled temporary-expiry lifecycle has a separate legacy contract.',
  ].join('\n'),
};
// Normalize exactly the approved comment once; executable bytes stay frozen.
function withApprovedLightnodeLeaseCommentAtBase(text,label) {
  const block=jobText(text,'deploy-lightnode');
  assert.ok(block,`${label}: deploy-lightnode exists`);
  assert.equal(text.split(lightnodeLeaseComment.after).length-1,1,`${label}: approved LightNode lease comment occurs exactly once`);
  assert.equal(block.includes(lightnodeLeaseComment.after),true,`${label}: approved lease comment belongs to deploy-lightnode`);
  assert.equal(text.includes(lightnodeLeaseComment.before),false,`${label}: old LightNode lease comment is gone`);
  return text.replace(lightnodeLeaseComment.after,lightnodeLeaseComment.before);
}
function withApprovedDeployAdditionsAtBase(text,label) {
  const block=jobText(text,'deploy-lightnode');
  assert.ok(block,`${label}: deploy-lightnode exists`);
  const verifier=text.endsWith(block)?providerVerifierStep.slice(0,-1):providerVerifierStep;
  assert.equal(block.split(verifier).length-1,1,`${label}: deploy-lightnode has exactly the approved unconditional provider verifier`);
  assert.ok(block.endsWith(verifier),`${label}: the provider verifier ends deploy-lightnode`);
  return withApprovedLightnodeLeaseCommentAtBase(text.replace(block,block.slice(0,-verifier.length)),label);
}
// BJJ-599 routes preview patches and Cloud Run drift recovery to the dev database.
const cloudRunSchemaDriftMessage = '            echo "::error::/health/schema reports schema drift — the database this backend uses is missing columns the code expects (BJJ-484). Check Cloud Run logs for the missing columns, then run Database Patches with target=';
const stagingPatchEdits = [
  {
    job: 'wait-database-patches',
    before: [
      '          # BJJ-484: preview and main backends both use the production database,',
      '          # so the production patch job must have succeeded on either branch.',
      '          REQUIRED_JOB_NAME: apply production database patches',
      '',
    ].join('\n'),
    after: [
      "          # Wait for the job that patches the deployed backend's database.",
      "          REQUIRED_JOB_NAME: ${{ github.ref_name == 'preview' && 'apply dev database patches' || 'apply production database patches' }}",
      '',
    ].join('\n'),
  },
  {
    job: 'deploy-cloudrun',
    before: `${cloudRunSchemaDriftMessage}production."\n`,
    after: `${cloudRunSchemaDriftMessage}dev."\n`,
  },
];
function withApprovedStagingPatchRoutingAtBase(text, label) {
  for (const {job, before, after} of stagingPatchEdits) {
    const block = jobText(text, job);
    assert.ok(block, `${label}: ${job} exists`);
    assert.equal(text.split(after).length - 1, 1, `${label}: approved ${job} edit occurs exactly once`);
    assert.ok(block.includes(after), `${label}: approved edit belongs to ${job}`);
    assert.equal(text.includes(before), false, `${label}: old ${job} text is gone`);
    text = text.replace(after, before);
  }
  return text;
}
function backendWorkflowAtBase(text, label) {
  const deploy = withApprovedDeployAdditionsAtBase(text, label);
  const concurrency = withPreviewConcurrencyAtBase(deploy, label);
  return withApprovedStagingPatchRoutingAtBase(concurrency, label);
}
// Keep the deployer behavior test directly after the deployer contract command.
// Project it out so the rest of the step is still compared exactly.
const standbyContractStep = 'Verify backend deployment automation contracts';
const standbyContractAnchor = 'backend/deploy/fallback-server/ci/ci-deployer-contract.test.sh';
const standbyContractAdditions = [
  'bash backend/deploy/fallback-server/ci/ci-deployer.behavior.test.sh',
];
const contractGlobBase = 'node --test backend/deploy/fallback-server/ci/*.test.mjs backend/deploy/cloudrun/*.test.mjs';
const contractGlobApproved = 'node --test backend/deploy/ci/*.test.mjs backend/deploy/fallback-server/ci/*.test.mjs backend/deploy/cloudrun/*.test.mjs';
function stepsWithoutStandbyContractTests(steps,label) {
  const index=steps.findIndex(s=>s.name===standbyContractStep);
  assert.ok(index>=0,`${label}: ${standbyContractStep} step exists`);
  const lines=steps[index].run.split('\n');
  const anchor=lines.indexOf(standbyContractAnchor);
  assert.ok(anchor>=0,`${label}: ci-deployer contract line exists`);
  assert.deepEqual(lines.slice(anchor+1,anchor+1+standbyContractAdditions.length),standbyContractAdditions,`${label}: standby contract tests directly follow the ci-deployer contract`);
  for(const added of standbyContractAdditions) assert.equal(lines.filter(line=>line===added).length,1,`${label}: ${added} occurs exactly once`);
  assert.equal(lines.filter(line=>line===contractGlobApproved).length,1,`${label}: production provider verifier tests run exactly once`);
  const copy=structuredClone(steps);
  copy[index].run=[...lines.slice(0,anchor+1),...lines.slice(anchor+1+standbyContractAdditions.length)].map(line=>line===contractGlobApproved?contractGlobBase:line).join('\n');
  return copy;
}
// Older pinned revisions may also need to allow the original CI impact routing jobs.
function assertBackendJobChanges(before,after,label,routingJobs=[]) {
  const added=Object.keys(after).filter(id=>!(id in before));
  const removed=Object.keys(before).filter(id=>!(id in after));
  assert.deepEqual(added,routingJobs,`${label}: only the routing jobs may be added`);
  assert.deepEqual(removed,['deploy-lightsail'],`${label}: deploy-lightsail is the only removed job`);
}
const backendChecksBase = () => execFileSync('git', ['show', '114637ec385695ea5ad2dd810477d6bc7f9e8bb1:.github/workflows/backend-ci.yml'], {cwd: root, encoding: 'utf8'});
const backendIntegrationSteps = new Set([
  authorityPgSteps[0].name,
  'Migration idempotency gate',
  'Migrations drift guard',
]);
const backendAuthorityClientStep = {
  name: 'Generate Prisma Client for PostgreSQL authority tests',
  if: "matrix.lane == 'integration'",
  run: 'pnpm --filter ./backend exec prisma generate',
};
const parallelIntegrationStep = 'Run deployment contracts and PostgreSQL gates in parallel';
const deploymentContractToolsStep = {
  name: 'Install PDF and archive tools for deployment contracts',
  if: "matrix.lane == 'integration'",
  shell: 'bash',
  run: [
    'sudo apt-get update',
    'sudo apt-get install -y --no-install-recommends ghostscript qpdf rclone',
    '/usr/bin/qpdf --version',
    '/usr/bin/rclone version',
    'gs --version',
    'gs -h | grep -w pdfimage24',
    '',
  ].join('\n'),
};
const staticRasterMirrorPath = 'backend/deploy/ci/eformsign-backup-raster-mirror-static.test.mjs';
const staticRasterMirrorToolsStep = {
  name: 'Install rclone for static raster mirror contracts',
  if: "matrix.lane == 'static'",
  shell: 'bash',
  run: [
    'sudo apt-get update',
    'sudo apt-get install -y --no-install-recommends rclone',
    '/usr/bin/rclone version',
    '',
  ].join('\n'),
};
const staticRasterMirrorStep = {
  name: 'Run static raster mirror contracts',
  if: "matrix.lane == 'static'",
  run: `node --test ${staticRasterMirrorPath}`,
};
const integrationNodeCommand = 'node --test "${deployment_tests[@]}" backend/deploy/fallback-server/ci/*.test.mjs backend/deploy/cloudrun/*.test.mjs';
const unitRedisStep = {
  name: 'Install Redis for unit tests',
  shell: 'bash',
  run: [
    'sudo apt-get update',
    'sudo apt-get install -y --no-install-recommends redis-server',
    'redis-server --version',
    '',
  ].join('\n'),
};

function expectedParallelIntegrationStep(deployment, replay, authority) {
  const baseCommands = deployment.run.trimEnd().split('\n');
  assert.equal(baseCommands.pop(), contractGlobApproved, 'pinned deployment step ends with all Node contract globs');
  const contractCommands = [
    ...baseCommands,
    '# The static lane owns exactly one file from the deployment glob.',
    'shopt -s failglob',
    'deployment_tests=()',
    'for test_file in backend/deploy/ci/*.test.mjs; do',
    `  if [[ "$test_file" != ${staticRasterMirrorPath} ]]; then`,
    '    deployment_tests+=("$test_file")',
    '  fi',
    'done',
    'if (( ${#deployment_tests[@]} == 0 )); then',
    "  echo '::error::No integration deployment tests found in backend/deploy/ci'",
    '  exit 1',
    'fi',
    integrationNodeCommand,
  ];
  return {
    name: parallelIntegrationStep,
    if: "matrix.lane == 'integration'",
    shell: 'bash',
    run: String.raw`set -euo pipefail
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
${contractCommands.map(line => `  ${line}`).join('\n')}
) &
contracts_pid=$!

(
  trap 'exit 143' TERM # Let the foreground harness stop its cluster.
  echo 'Running service-record patch replay on disposable PostgreSQL'
  ${replay.run}
  echo 'Running Eformsign authority and retention PostgreSQL gate'
  ${authority.run}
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
`,
  };
}

function backendChecksAtBase(job, before) {
  const {steps, ...controls} = job;
  const {steps: baseSteps, ...baseControls} = before;
  assert.deepEqual(controls, {
    ...baseControls,
    name: 'backend application checks · ${{ matrix.lane }}',
    strategy: {'fail-fast': false, matrix: {lane: ['static', 'integration']}},
    services: {
      ...baseControls.services,
      postgres: {
        ...baseControls.services.postgres,
        image: "${{ matrix.lane == 'integration' && '" + baseControls.services.postgres.image + "' || '' }}",
      },
    },
  }, 'backend checks: exact job settings, lane matrix, and services');

  const deployment = baseSteps.find(step => step.name === standbyContractStep);
  const replay = baseSteps.find(step => step.name === replayPgStep.name);
  const authority = baseSteps.find(step => step.name === authorityPgSteps[1].name);
  const install = baseSteps.findIndex(step => step.name === 'Install dependencies');
  const expected = baseSteps.flatMap((step, index) => {
    if (index <= install) return step;
    if (step === deployment || step === authority) return [];
    if (step === replay) {
      return [backendAuthorityClientStep, deploymentContractToolsStep, expectedParallelIntegrationStep(deployment, replay, authority)];
    }
    const lane = backendIntegrationSteps.has(step.name) ? 'integration' : 'static';
    const laneCondition = `matrix.lane == '${lane}'`;
    return {...step, if: step.if ? `${laneCondition} && (${step.if})` : laneCondition};
  });
  expected.push(staticRasterMirrorToolsStep, staticRasterMirrorStep);
  assert.deepEqual(stepsWithHistoricalNodePin(steps, 'backend checks'), expected,
    'backend checks: exact shared setup, step order, commands, env and predicates');

  // Keep the older whole-step comparisons after validating the exact matrix changes.
  return baseSteps;
}

function backendChecksBeforeMatrix() {
  return parse(checkoutRetriesAtBase(backendChecksBase(), 'backend-ci.yml', 'checks')).jobs.checks;
}

function backendStepsAtBase(jobs, previousSteps) {
  const beforeChecks = backendChecksBeforeMatrix();
  const steps = structuredClone(backendChecksAtBase(jobs.checks, beforeChecks));
  const contracts = steps.findIndex(step => step.name === 'CI impact routing contracts');
  assert.deepEqual(steps[contracts], {
    name: 'CI impact routing contracts',
    run: 'node --test scripts/ci/impact*.test.mjs scripts/ci/backend-test-scope.test.mjs',
  });
  assert.ok(contracts > steps.findIndex(step => step.name === 'Install dependencies'));
  steps.splice(contracts, 1);
  const trustedGuard = steps.find(step => step.env?.AGENT_CUTOVER_MANIFEST_JSON);
  const pushAndManual = "github.event_name == 'push' || github.event_name == 'workflow_dispatch'";
  assert.equal(trustedGuard.if, `${pushAndManual} || github.event_name == 'schedule'`);
  trustedGuard.if = pushAndManual;

  const oldUnit = previousSteps.find(step => step.name === 'Unit tests');
  const unit = jobs.unit.steps.at(-1);
  assert.equal(unit.name, oldUnit.name);
  assert.equal(unit.env.CI, oldUnit.env.CI);
  assert.equal(unit.if, undefined);
  assert.equal(unit['continue-on-error'], undefined);
  const unitOptions = /--testPathIgnorePatterns=[^\s'`]+/g;
  assert.deepEqual(unit.run.match(unitOptions), oldUnit.run.replaceAll("'", '').match(unitOptions), 'both Jest modes retain every original exclusion');
  const authority = steps.findIndex(step => step.name === authorityPgSteps[1].name);
  steps.splice(authority, 0, oldUnit);

  const database = jobs['real-database'];
  for (const id of ['unit', 'real-database']) {
    const job = jobs[id];
    assert.deepEqual(needs(job), ['impact']);
    assert.equal(job['continue-on-error'], undefined);
    const setup = structuredClone(steps.slice(0, 4));
    setup[0] = {...setup[0], with: {'persist-credentials': false}, env: backendCheckoutEnv};
    if (id === 'unit') setup.push(unitRedisStep);
    assert.deepEqual(stepsWithHistoricalNodePin(job.steps.slice(0, -1), `backend ${id}`), setup,
      'dedicated jobs use the same dependency setup');
  }
  assert.deepEqual(database.services, beforeChecks.services, 'real-database keeps the historical ephemeral PostgreSQL service');
  const databaseStep = database.steps.at(-1);
  const { SHARD, ...databaseEnv } = databaseStep.env;
  assert.equal(SHARD, '${{ matrix.shard }}');
  const shardOption = ' --filter=../scripts/ci/backend-database-shard.cjs';
  const shardCommand = `pnpm --filter ./backend test --runInBand${shardOption} test/prisma/ test/integrity/`;
  assert.equal(databaseStep.run.split(shardCommand).length, 2, 'exactly one sharded real-database Jest command');
  steps.push({...databaseStep, run: databaseStep.run.replace(shardCommand, shardCommand.replace(shardOption, '')), env: databaseEnv});
  return steps;
}
const reusable = parse(read('ci-impact.yml'));
const loader = reusable.jobs.classify.steps.find(s=>s.id==='impact').run;
const expectedNames={backend:'backend · type-check · lint · test',frontend:'frontend · type-check · lint · test · build',mobile:'type-check · lint · test · build'};
function frontendStepsAtBase(checks, previousSteps) {
  const {steps, strategy, ...job} = checks;
  assert.deepEqual(strategy, {
    'fail-fast': false,
    'max-parallel': 3,
    matrix: {lane: ['jest-1', 'jest-2', 'static']},
  }, 'frontend checks require the exact three-lane matrix');
  assert.deepEqual(job, {
    name: 'frontend application checks (${{ matrix.lane }})',
    needs: 'impact',
    if: "needs.impact.outputs.frontend == 'true'",
    'timeout-minutes': 30,
    'runs-on': 'ubuntu-latest',
  }, 'frontend checks preserve the job condition, dependency, runner, and failure behavior');

  const laneCondition = lane => `matrix.lane == '${lane}'`;
  const unitTests = previousSteps.find(step => step.name === 'Unit tests');
  const firstShard = steps.findIndex(step => step.name === 'Unit tests (1/2)');
  assert.ok(firstShard >= 0, 'frontend checks require the first Jest shard');
  for (const shard of [1, 2]) {
    assert.deepEqual(steps[firstShard + shard - 1], {
      ...unitTests,
      name: `Unit tests (${shard}/2)`,
      if: laneCondition(`jest-${shard}`),
      run: `${unitTests.run} --shard=${shard}/2`,
    }, `frontend checks require Jest shard ${shard}/2 with its exact command and condition`);
  }

  const staticSteps = ['Type check', 'Lint', 'data-component re-entry guard', 'UI architecture gate', 'e2e copy drift gate'];
  const buildCommand = previousSteps.find(step => step.name === 'Build').run;
  // Validate each scheduling change before projecting back to the pinned steps.
  return [...steps.slice(0, firstShard), unitTests, ...steps.slice(firstShard + 2)].map(step => {
    if (step.name === 'Install dependencies') {
      const {id, ...historicalStep} = step;
      assert.equal(id, 'install', 'frontend Build requires the frozen install outcome');
      return historicalStep;
    }
    if (step.name === 'Build') {
      const {if: condition, run, ...historicalStep} = step;
      assert.equal(condition, "${{ !cancelled() && steps.install.outcome == 'success' && matrix.lane == 'static' }}",
        'frontend Build requires the static lane, successful install, and no cancellation');
      assert.equal(run, `rm -f -- frontend/tsconfig.tsbuildinfo\n${buildCommand}\n`,
        'frontend Build clears only the type-check cache before running the pinned build command');
      return {...historicalStep, run: buildCommand};
    }
    if (!staticSteps.includes(step.name)) return step;
    const {if: condition, ...historicalStep} = step;
    assert.equal(condition, laneCondition('static'), `frontend ${step.name} must run in the static lane`);
    return historicalStep;
  });
}
function enabled(job,selected,event='pull_request',operation='ci') {
  // Execute authored job predicates, including GitHub's implicit success(needs).
  let expression=(job.if ?? 'true').replace(/^\$\{\{\s*|\s*\}\}$/g,'');
  expression=expression.replaceAll('always()', 'true').replaceAll('github.event_name',JSON.stringify(event)).replaceAll('inputs.operation',JSON.stringify(operation)).replaceAll('github.ref',JSON.stringify('refs/heads/dev'));
  expression=expression.replace(/needs\.impact\.outputs\.(backend|frontend|mobile)/g,(_,app)=>JSON.stringify(String(selected[app])));
  assert.doesNotMatch(expression,/\$\{|needs\.|github\.|inputs\./,'unrecognized graph predicate');
  return Function(`"use strict"; return (${expression});`)();
}
for(const app of apps) test(`${app}: parsed executable graph and stable gate`,()=>{
  const file=`${app}-ci.yml`,text=read(file),w=parse(text),j=w.jobs;
  if(app==='mobile') j.checks.steps=mobileChecksStepsAtBase(j.checks,parse(old(file)).jobs.verify.steps);
  if(app==='backend') assertBackendChecksRunner(j.checks);
  assert.equal(j.verify.name,expectedNames[app]);assert.equal(j.impact.uses,'./.github/workflows/ci-impact.yml');assert.equal(j.impact.with.component,app);
  assert.deepEqual(needs(j.checks),['impact']);assert.deepEqual(needs(j.verify),app==='backend'?['impact','checks','unit','real-database']:['impact','checks']);assert.match(j.verify.if,/always\(\)/);
  assert.equal(w.permissions.contents,'read');assert.equal(w.on.pull_request.paths,undefined);assert.equal(w.on.merge_group?.paths,undefined);
  assert.equal(j.verify.services,undefined);assert.equal(j.verify.steps.find(s=>s.run)?.run,loader,'completion executes identical workflow-owned trusted loader');
  const gate=j.verify.steps.find(s=>s.env?.IMPACT_MODE==='gate');assert.equal(gate.env.COMPONENT,app);assert.equal(gate.env.REPORTED_SELECTION,`\${{ needs.impact.outputs.${app} }}`);assert.equal(gate.env.IMPACT_RESULT,'${{ needs.impact.result }}');assert.equal(gate.env.CHECKS_RESULT,'${{ needs.checks.result }}');
  for(const id of ['verify','checks']) {
    const checkout=j[id].steps.find(s=>s.uses?.startsWith('actions/checkout@'));assert.equal(checkout.with['persist-credentials'],false);
    if(id==='verify') assert.equal(checkout.with['fetch-depth'],0);
  }
  const previousSteps = parse(old(file)).jobs.verify.steps;
  const appSteps = (app==='frontend'?frontendStepsAtBase(j.checks,previousSteps)
    :app==='backend'?backendStepsAtBase(j,previousSteps):j.checks.steps.filter(step=>step.name!=='CI impact routing contracts')).map(step=> {
    if(app==='backend' && step.uses?.startsWith('actions/checkout@')) {const copy=structuredClone(step);delete copy.with['fetch-depth'];return copy;}
    return step;
  });
  assert.deepEqual(app==='backend'?backendTypeCheckAtBase(stepsWithoutStandbyContractTests(stepsWithoutAuthorityPgGates(stepsWithoutReplayPgGate(appSteps,file),file),file),file):appSteps,app==='backend'?withStateIntegrityRealDatabaseStep(previousSteps):previousSteps,'preserve all existing application checks');
  if(app==='backend') {assertBackendJobChanges(parse(old(file)).jobs,j,file,['impact','checks','unit','real-database']);assert.equal(j.checks.steps[0].with['fetch-depth'],0);}
  const visited=new Set(),active=new Set();
  function visit(id) {assert.ok(j[id],`missing dependency ${id}`);assert.equal(active.has(id),false,`cycle at ${id}`);if(visited.has(id))return;active.add(id);for(const parent of needs(j[id]))visit(parent);active.delete(id);visited.add(id);}
  Object.keys(j).forEach(visit);
  for(const paths of [[],['docs/nested/help.md'],['backend/src/user-flow.ts'],['frontend/src/page.tsx'],['mobile/src/page.tsx'],['packages/shared/src/index.ts'],['packages/service-record-ui/src/index.tsx']]) {
    const r=classifyPaths(paths);assert.equal(enabled(j.checks,r.selected),r.selected[app]);assert.equal(enabled(j.verify,r.selected),true);
    assert.equal(complete(r,app,'success',r.selected[app]?'success':'skipped',String(r.selected[app])),true);
    if(app==='backend') assert.equal(enabled(j['auth-e2e'],r.selected),r.selected.backend);
    if(app==='mobile') assert.equal(enabled(j.e2e,r.selected),r.selected.mobile);
  }
  if(app==='backend') {assert.equal(enabled(j.impact,{backend:true},'workflow_dispatch','lightnode-status'),false);assert.equal(enabled(j.verify,{backend:true},'workflow_dispatch','lightnode-status'),false);}
});
test('frontend checks reject matrix, shard, setup and gate regressions', async t => {
  const file = 'frontend-ci.yml';
  const checks = parse(read(file)).jobs.checks;
  const previousSteps = parse(old(file)).jobs.verify.steps;
  const assertFrontendChecks = job => assert.deepEqual(frontendStepsAtBase(job, previousSteps), previousSteps,
    'preserve all existing frontend application checks');
  assertFrontendChecks(checks);
  const cases = [
    ['missing matrix lane', job => job.strategy.matrix.lane.pop(), /exact three-lane matrix/],
    ['excluded matrix lane', job => { job.strategy.matrix.exclude = [{lane: 'jest-2'}]; }, /exact three-lane matrix/],
    ['fail-fast enabled', job => { job.strategy['fail-fast'] = true; }, /exact three-lane matrix/],
    ['missing parallel limit', job => { delete job.strategy['max-parallel']; }, /exact three-lane matrix/],
    ['four simultaneous lanes', job => { job.strategy['max-parallel'] = 4; }, /exact three-lane matrix/],
    ['standalone build lane restored', job => job.strategy.matrix.lane.push('build'), /exact three-lane matrix/],
    ['static offered before Jest', job => { job.strategy.matrix.lane = ['static', 'jest-1', 'jest-2']; }, /exact three-lane matrix/],
    ['job continue-on-error', job => { job['continue-on-error'] = true; }, /failure behavior/],
    ['missing first Jest shard', job => { job.steps = job.steps.filter(step => step.name !== 'Unit tests (1/2)'); }, /first Jest shard/],
    ['missing second Jest shard', job => { job.steps = job.steps.filter(step => step.name !== 'Unit tests (2/2)'); }, /require Jest shard 2\/2/],
    ['duplicate shard command', (_, step) => { step('Unit tests (2/2)').run = step('Unit tests (1/2)').run; }, /require Jest shard 2\/2/],
    ['misrouted Jest shard', (_, step) => { step('Unit tests (2/2)').if = step('Unit tests (1/2)').if; }, /require Jest shard 2\/2/],
    ['shard continue-on-error', (_, step) => { step('Unit tests (1/2)')['continue-on-error'] = true; }, /require Jest shard 1\/2/],
    ['conditional install', (_, step) => { step('Install dependencies').if = "matrix.lane == 'static'"; }, /preserve all existing frontend application checks/],
    ['missing install outcome ID', (_, step) => { delete step('Install dependencies').id; }, /requires the frozen install outcome/],
    ['install failure ignored', (_, step) => { step('Install dependencies')['continue-on-error'] = true; }, /preserve all existing frontend application checks/],
    ['shallow checkout', job => { job.steps[0].with['fetch-depth'] = 1; }, /preserve all existing frontend application checks/],
    ['missing DOM guard', job => { job.steps = job.steps.filter(step => step.name !== 'data-component re-entry guard'); }, /preserve all existing frontend application checks/],
    ['changed copy drift gate', (_, step) => { step('e2e copy drift gate').run += ' || true'; }, /preserve all existing frontend application checks/],
    ['skipped UI architecture gate', (_, step) => { step('UI architecture gate').if = false; }, /must run in the static lane/],
    ['wrong build lane', (_, step) => { step('Build').if = step('Build').if.replace("'static'", "'jest-1'"); }, /Build requires the static lane/],
    ['build skipped after static failure', (_, step) => { step('Build').if = "matrix.lane == 'static'"; }, /Build requires the static lane/],
    ['build runs after failed setup', (_, step) => { step('Build').if = step('Build').if.replace("steps.install.outcome == 'success' && ", ''); }, /Build requires the static lane/],
    ['build uses install conclusion instead of outcome', (_, step) => { step('Build').if = step('Build').if.replace('outcome', 'conclusion'); }, /Build requires the static lane/],
    ['build runs after cancellation', (_, step) => { step('Build').if = step('Build').if.replace('!cancelled()', 'always()'); }, /Build requires the static lane/],
    ['build runs before static checks', job => {
      const firstStatic = job.steps.findIndex(step => step.name === 'Type check');
      job.steps.splice(firstStatic, 0, job.steps.pop());
    }, /preserve all existing frontend application checks/],
    ['build cache cleanup omitted', (_, step) => { step('Build').run = step('Build').run.split('\n').slice(1).join('\n'); }, /clears only the type-check cache/],
    ['build cleanup can remove other files', (_, step) => { step('Build').run = step('Build').run.replace('rm -f -- frontend/tsconfig.tsbuildinfo', 'git clean -fdx'); }, /clears only the type-check cache/],
    ['build failure ignored', (_, step) => { step('Build')['continue-on-error'] = true; }, /preserve all existing frontend application checks/],
    ['step continue-on-error', (_, step) => { step('Lint')['continue-on-error'] = true; }, /preserve all existing frontend application checks/],
  ];
  for (const [label, mutate, error] of cases) {
    await t.test(label, () => {
      const copy = structuredClone(checks);
      mutate(copy, name => copy.steps.find(step => step.name === name));
      assert.throws(() => assertFrontendChecks(copy), error);
    });
  }
});
test('frontend Build can follow a static failure and verify still requires matrix success', () => {
  const file = 'frontend-ci.yml';
  const {checks} = parse(read(file)).jobs;
  const previousSteps = parse(old(file)).jobs.verify.steps;
  assert.deepEqual(frontendStepsAtBase(checks, previousSteps), previousSteps);
  const predicate = checks.steps.find(step => step.name === 'Build').if.slice(3, -2).trim();
  // Explicit status functions suppress GitHub's implicit success() guard.
  const hasStatusFunction = /\b(?:always|cancelled|failure|success)\(/.test(predicate);
  const buildCondition = Function('matrix', 'steps', 'cancelled', `return (${predicate});`);
  const scenarios = [
    ['static checks succeed', 'static', 'success', 'success', false, true],
    ['a static check fails', 'static', 'success', 'failure', false, true],
    ['checkout or setup fails', 'static', 'skipped', 'failure', false, false],
    ['install fails', 'static', 'failure', 'failure', false, false],
    ['install is cancelled', 'static', 'cancelled', 'cancelled', true, false],
    ['cancelled after install', 'static', 'success', 'cancelled', true, false],
    ['first Jest lane', 'jest-1', 'success', 'success', false, false],
    ['second Jest lane', 'jest-2', 'success', 'success', false, false],
  ];
  for (const [label, lane, outcome, status, cancelled, expected] of scenarios) {
    const allowedByStatus = hasStatusFunction || status === 'success';
    assert.equal(allowedByStatus && buildCondition({lane}, {install: {outcome}}, () => cancelled), expected, label);
  }

  const routing = classifyPaths(['frontend/src/page.tsx']);
  assert.equal(complete(routing, 'frontend', 'success', 'success', 'true'), true);
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.throws(() => complete(routing, 'frontend', 'success', result, 'true'), /Checks did not complete as selected/);
  }
});
const shallowCheckoutBase = '57725af847aae0f88fb68b966eb905ebf98d3d5b';
const shallowCheckout = [
  '    steps:',
  '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0',
  '        with:',
  '          persist-credentials: false',
  '',
].join('\n');
const slowCheckoutEnv = "        env:\n          GIT_HTTP_LOW_SPEED_LIMIT: '1024'\n          GIT_HTTP_LOW_SPEED_TIME: '20'\n";
const checkoutWithSlowEnv = shallowCheckout.replace('        with:', `${slowCheckoutEnv}        with:`);
const boundedFirstCheckout = checkoutWithSlowEnv.replace(slowCheckoutEnv,
  '        id: checkout\n        timeout-minutes: 1\n        continue-on-error: true\n' + slowCheckoutEnv);

// Project only the exact checkout prefix within the named job before comparing snapshots.
function shallowCheckoutAtBase(text, id) {
  const job = jobText(text, id);
  assert.ok(job?.includes(checkoutWithSlowEnv), `${id}: exact step-scoped shallow checkout`);
  return text.replace(job, () => job.replace(checkoutWithSlowEnv, shallowCheckout));
}

// Check the exact replacement in the auth job before comparing the historical pins.
const parallelAuthE2E = String.raw`      - name: Run auth and agent E2E in parallel
        shell: bash
        run: |
          set -Eeuo pipefail
          stage='Auth and agent E2E orchestration'
          trap 'status=$?; echo "::error::$stage failed (exit $status)" >&2; exit "$status"' ERR

          (
            stage='Real auth and tenant E2E'
            pnpm --filter ./backend run test:auth-e2e

            stage='Deterministic agent runtime E2E'
            AGENT_E2E=1 AGENT_ENABLED=true AGENT_READ_ENABLED=true AGENT_RATE_LIMIT_PER_MINUTE=100 \
              pnpm --filter ./backend run test:agent-e2e \
              --testPathIgnorePatterns='test/agent-e2e/runtime/agent-task-.*\.e2e\.spec\.ts$'
          ) &
          primary_pid=$!

          (
            stage='Isolated conversation task migrations'
            DATABASE_URL=postgresql://bjj_test@127.0.0.1:55433/bjj_conversation_test \
            DIRECT_URL=postgresql://bjj_test@127.0.0.1:55433/bjj_conversation_test \
              pnpm --filter ./backend run db:migrate:deploy

            # Match the exclusion above and isolate live Valkey keys and Jest caches.
            stage='Isolated conversation task E2E'
            DATABASE_URL=postgresql://bjj_test@127.0.0.1:55433/bjj_conversation_test \
            DIRECT_URL=postgresql://bjj_test@127.0.0.1:55433/bjj_conversation_test \
            VALKEY_URL=redis://localhost:6379/1 AGENT_E2E=1 \
              pnpm --filter ./backend run test:agent-e2e \
              --testPathPatterns='test/agent-e2e/runtime/agent-task-.*\.e2e\.spec\.ts$' \
              --cacheDirectory='<rootDir>/node_modules/.cache/jest-agent-task-e2e'
          ) &
          conversation_pid=$!

          # Collect both results even if a chain fails. Each chain retains errexit.
          status=0
          wait "$primary_pid" || status=$?
          wait "$conversation_pid" || status=$?
          exit "$status"

`;
function authE2EAtBase(text, before) {
  const job = jobText(text, 'auth-e2e');
  const baseJob = jobText(before, 'auth-e2e');
  assert.ok(job && baseJob, 'auth-e2e: expected current and historical jobs');
  const start = job.indexOf('      - name: Run auth and agent E2E in parallel\n');
  const baseStart = baseJob.indexOf('      - name: Run real auth and tenant E2E\n');
  assert.ok(start >= 0 && baseStart >= 0, 'auth-e2e: expected parallel step and historical auth steps');
  assert.equal(job.slice(start), parallelAuthE2E, 'auth-e2e: exact parallel step');
  return text.replace(job, () => job.slice(0, start) + baseJob.slice(baseStart));
}

test('backend auth E2E projection rejects changes to the parallel step', () => {
  const current = readRaw('backend-ci.yml'), before = old('backend-ci.yml');
  for (const [expected, mutated] of [
    ['VALKEY_URL=redis://localhost:6379/1', 'VALKEY_URL=redis://localhost:6379'],
    ['--testPathIgnorePatterns=', '--testPathPatterns='],
    ['wait "$conversation_pid" || status=$?', 'wait "$conversation_pid" || true'],
    ["        shell: bash\n        run: |\n          set -Eeuo pipefail",
      "        continue-on-error: true\n        shell: bash\n        run: |\n          set -Eeuo pipefail"],
  ]) {
    assert.ok(parallelAuthE2E.includes(expected), 'auth-e2e: mutation target exists');
    const mutatedStep = parallelAuthE2E.replace(expected, mutated);
    assert.throws(() => authE2EAtBase(current.replace(parallelAuthE2E, () => mutatedStep), before), /exact parallel step/);
  }
  assert.throws(() => authE2EAtBase(current.replace(parallelAuthE2E, () => parallelAuthE2E.repeat(2)), before), /exact parallel step/);
});

function mobileUnitOwnershipAtBase(text) {
  const job = jobText(text, 'mobile-unit');
  assert.ok(job, 'mobile-unit: expected job');
  const historicalFallback = "        if: ${{ steps.jest-owner.outputs.owner != 'mobile-ci' }}";
  const changes = [
    ['Jest resolver imports', [
      "          import { spawnSync } from 'node:child_process';",
      "          import { appendFileSync } from 'node:fs';",
    ], ["          import { appendFileSync } from 'node:fs';"]],
    ['Jest owner decision', [
      '          const base = process.env.PR_BASE_REF;',
      "          const shardedPullRequest = process.env.GITHUB_EVENT_NAME === 'pull_request' &&",
      "            (base === 'dev' || base === 'preview' || (base?.startsWith('fix/') &&",
      "              spawnSync('git', ['check-ref-format', 'refs/heads/' + base], { stdio: 'ignore' }).status === 0));",
      "          const devPush = process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/dev';",
      "          const owner = shardedPullRequest || devPush ? 'mobile-ci' : 'standalone';",
    ], [
      "          const owner = process.env.GITHUB_EVENT_NAME === 'pull_request' && process.env.PR_BASE_REF === 'dev'",
      "            ? 'mobile-ci'",
      "            : 'standalone';",
    ]],
    ['Jest owner report', [
      '      - name: Report Mobile CI Jest ownership',
      "        if: ${{ steps.jest-owner.outcome == 'success' && steps.jest-owner.outputs.owner == 'mobile-ci' }}",
      `        run: echo 'Mobile CI owns both mobile Jest shards for this event.' >> "$GITHUB_STEP_SUMMARY"`,
    ], [
      '      - name: Report Jest coverage by required Mobile CI',
      "        if: ${{ steps.jest-owner.outputs.owner == 'mobile-ci' }}",
      `        run: echo 'The required Mobile CI runs mobile Jest for dev pull requests.' >> "$GITHUB_STEP_SUMMARY"`,
    ]],
    ...[
      ['Setup pnpm',
        '        # Run fallback even on resolver failure, which still fails this job.',
        "        if: ${{ !cancelled() && (steps.jest-owner.outcome == 'failure' || (success() && steps.jest-owner.outputs.owner != 'mobile-ci')) }}",
        '        id: fallback-pnpm'],
      ['Set up pnpm cache', "        if: ${{ !cancelled() && steps.fallback-pnpm.outcome == 'success' }}", '        id: fallback-cache'],
      ['Install dependencies', "        if: ${{ !cancelled() && steps.fallback-cache.outcome == 'success' }}", '        id: fallback-install'],
      ['Unit tests', "        if: ${{ !cancelled() && steps.fallback-install.outcome == 'success' }}"],
    ].map(([name, ...conditions]) => {
      const step = `      - name: ${name}`;
      return [name, [step, ...conditions], [step, historicalFallback]];
    }),
  ];
  const projected = changes.reduce((workflowJob, [label, current, historical]) => {
    const fragment = [...current, ''].join('\n');
    assert.equal(workflowJob.split(fragment).length, 2, `mobile-unit: exactly one expected ${label} change`);
    return workflowJob.replace(fragment, () => [...historical, ''].join('\n'));
  }, job);
  return text.replace(job, () => projected);
}

function fullFlowPostgresAtBase(text, id) {
  const job = jobText(text, id);
  assert.ok(job, `${id}: expected job`);
  const target = id === 'baby-record-message-groups'
    ? '-U bjj_revision_test -d ${{ matrix.database }}'
    : '-U postgres';
  const options = (host, interval, retries) => [
    '        options: >-',
    `          --health-cmd "pg_isready ${host}${target}"`,
    `          --health-interval ${interval}`,
    '          --health-timeout 5s',
    `          --health-retries ${retries}`,
    '',
  ].join('\n');
  const current = options('-h 127.0.0.1 ', '1s', 50);
  assert.equal(job.split(current).length, 2, `${id}: exactly one expected PostgreSQL health options block`);
  return text.replace(job, () => job.replace(current, () => options('', '5s', 10)));
}

for (const [file, ids] of Object.entries({
  'shared-contracts-ci.yml': ['shared-contracts'],
  'backend-ci.yml': ['auth-e2e'],
  'backend-full-flow-ci.yml': ['full-flow', 'message-automation-cron', 'call-inbox', 'baby-record-message-groups'],
  'playwright.yml': ['test'],
  'mobile-unit-ci.yml': ['mobile-unit'],
})) test(`${file}: bounded retries change only the designated shallow checkouts and their upload guards`, () => {
  const current = readRaw(file);
  const before = execFileSync('git', ['show', `${shallowCheckoutBase}:.github/workflows/${file}`], {cwd: root, encoding: 'utf8'});
  const fullFlow = file === 'backend-full-flow-ci.yml';
  const expected = fullFlow
    ? before.replace('  baby-record-message-groups:\n',
      '  baby-record-message-groups:\n    needs: full-flow\n    if: always() && !cancelled()\n')
    : before;
  const node24Ids = {
    'backend-ci.yml': ['auth-e2e'],
    'backend-full-flow-ci.yml': ['full-flow', 'message-automation-cron', 'call-inbox', 'baby-record-message-groups'],
    'playwright.yml': ['test'],
  }[file] ?? [];
  const node24Pin = /^ {10}node-version: '24'$/gm;
  const historicalNodePin = "          node-version: '20'";
  const assertSnapshot = text => {
    const checkoutProjected = ids.reduce(shallowCheckoutAtBase, checkoutRetriesAtBase(text, file));
    const projected = node24Ids.reduce((workflow, id) => {
      const job = jobText(workflow, id);
      assert.ok(job, `${file} / ${id}: job must exist`);
      assert.equal(job.match(node24Pin)?.length ?? 0, 1, `${file} / ${id}: exactly one Node 24 pin line`);
      return workflow.replace(job, () => job.replace(node24Pin, historicalNodePin));
    }, checkoutProjected);
    if (file === 'backend-ci.yml') {
      assert.equal(jobText(authE2EAtBase(projected, before), 'auth-e2e'), jobText(before, 'auth-e2e'), 'auth-e2e snapshot');
      // The shard jobs have their own snapshots. Reject any additional settings outside auth-e2e.
      for (const key of ['GIT_HTTP_LOW_SPEED_LIMIT', 'GIT_HTTP_LOW_SPEED_TIME']) {
        assert.equal(projected.split(key).length, before.split(key).length, `${key} outside auth-e2e`);
      }
    } else {
      const historical = fullFlow
        ? ids.reduce(fullFlowPostgresAtBase, projected)
        : file === 'mobile-unit-ci.yml' ? mobileUnitOwnershipAtBase(projected) : projected;
      assert.equal(historical, expected, `${file} workflow snapshot`);
    }
  };
  assertSnapshot(current);
  if (fullFlow) {
    for (const id of ids) {
      const job = jobText(current, id);
      const mutations = [
        ['pg_isready -h 127.0.0.1', 'pg_isready -h localhost'],
        ['pg_isready -h 127.0.0.1', 'pg_isready'],
        ['--health-interval 1s', '--health-interval 5s'],
        ['--health-timeout 5s', '--health-timeout 1s'],
        ['--health-retries 50', '--health-retries 10'],
      ];
      if (id === 'baby-record-message-groups') {
        mutations.push(
          [' -d ${{ matrix.database }}', ' -d throwaway_baby_send_work'],
          [' -d ${{ matrix.database }}', ''],
        );
      }
      for (const [original, replacement] of mutations) {
        assert.equal(job.split(original).length, 2, `${id}: one mutation target for ${original}`);
        const changed = current.replace(job, () => job.replace(original, () => replacement));
        assert.throws(() => assertSnapshot(changed), /expected PostgreSQL health options block/,
          `${id}: reject replacing ${original} with ${JSON.stringify(replacement)}`);
      }
    }
  }
  if (file === 'mobile-unit-ci.yml') {
    for (const [line, replacement, error] of [
      ["process.env.GITHUB_REF === 'refs/heads/dev'", "process.env.GITHUB_REF === 'refs/heads/Dev'", /expected Jest owner decision change/],
      ["base === 'preview'", "base?.startsWith('preview')", /expected Jest owner decision change/],
      ["base?.startsWith('fix/')", "base?.toLowerCase().startsWith('fix/')", /expected Jest owner decision change/],
      ["spawnSync('git', ['check-ref-format', 'refs/heads/' + base], { stdio: 'ignore' }).status === 0", 'true', /expected Jest owner decision change/],
      ['Mobile CI owns both mobile Jest shards', 'Mobile CI passed both mobile Jest shards', /expected Jest owner report change/],
      ["steps.jest-owner.outcome == 'failure' || ", '', /expected Setup pnpm change/],
      ['      - name: Workflow contract tests\n', '      - name: Workflow contract tests\n        if: false\n', /workflow snapshot/],
      ['run: pnpm --filter ./mobile test\n', 'run: pnpm --filter ./mobile test --shard=1/2\n', /workflow snapshot/],
    ]) {
      const changed = current.replace(line, () => replacement);
      assert.notEqual(changed, current, `mobile-unit: mutation target ${line}`);
      assert.throws(() => assertSnapshot(changed), error);
    }
  }
  const workflowEnv = slowCheckoutEnv.replace(/^ {8}/gm, '');
  assert.throws(() => assertSnapshot(workflowEnv + current), /snapshot|GIT_HTTP_LOW_SPEED_LIMIT outside auth-e2e/);
  for (const id of node24Ids) {
    const job = jobText(current, id);
    const changed = job.replace(node24Pin, historicalNodePin);
    assert.notEqual(changed, job, `${id}: Node 20 mutation must change the job`);
    assert.throws(() => assertSnapshot(current.replace(job, () => changed)), /exactly one Node 24 pin line/);
  }
  const jobEnv = slowCheckoutEnv.replace(/^ {4}/gm, '');
  for (const id of ids) {
    const job = jobText(current, id);
    assert.equal(job.split(boundedFirstCheckout).length, 2, `${id}: one raw first checkout mutation target`);
    for (const [replacement, error] of [
      [boundedFirstCheckout.replace(slowCheckoutEnv, ''), /exact first checkout/],
      [boundedFirstCheckout.replace("'20'", '20'), /exact first checkout/],
      [boundedFirstCheckout.replace("'1024'", "'2048'"), /exact first checkout/],
      [boundedFirstCheckout.replace('        with:', '          UNAPPROVED: true\n        with:'), /exact first checkout/],
      [boundedFirstCheckout.replace('persist-credentials: false', 'persist-credentials: true'), /exact first checkout/],
      [boundedFirstCheckout.replace(/@[0-9a-f]{40}/, '@v4'), /exact first checkout/],
      [boundedFirstCheckout + '          fetch-depth: 0\n', /exact first checkout/],
      [boundedFirstCheckout + '        if: false\n', /exact first checkout/],
      [boundedFirstCheckout + boundedFirstCheckout.replace('    steps:\n', ''), /exact immediate checkout retry/],
      [jobEnv + boundedFirstCheckout.replace(slowCheckoutEnv, ''), /exact first checkout/],
      [jobEnv + boundedFirstCheckout, /snapshot/],
    ]) {
      const changed = job.replace(boundedFirstCheckout, () => replacement);
      assert.notEqual(changed, job, `${id}: first checkout mutation must change the job`);
      assert.throws(() => assertSnapshot(current.replace(job, () => changed)), error);
    }

    const retryStart = job.indexOf(boundedFirstCheckout) + boundedFirstCheckout.length;
    const retry = job.slice(retryStart).split(/(?=^      - )/m)[0];
    assert.match(retry, /^      - uses: actions\/checkout@/);
    const changedRetry = retry.replace(slowCheckoutEnv, '');
    assert.notEqual(changedRetry, retry, `${id}: retry mutation must remove the step-scoped environment`);
    const changed = job.slice(0, retryStart) + changedRetry + job.slice(retryStart + retry.length);
    assert.throws(() => assertSnapshot(current.replace(job, () => changed)), /exact immediate checkout retry/);
  }
});

test('backend checks runner pin rejects latest, 26.04, missing and array values',()=>{
  const text=read('backend-ci.yml'),block=jobText(text,'checks');
  const runner='    runs-on: ubuntu-24.04\n';
  assert.equal(block.split(runner).length-1,1,'exactly one backend checks runner mutation target');
  assertBackendChecksRunner(parse(text).jobs.checks);
  for(const replacement of ['    runs-on: ubuntu-latest\n','    runs-on: ubuntu-26.04\n','',
    '    runs-on: [ubuntu-24.04]\n']) {
    const mutant=parse(text.replace(block,block.replace(runner,replacement)));
    assert.throws(()=>assertBackendChecksRunner(mutant.jobs.checks),/backend checks require the installed PG16 runner image/);
  }
});
test('backend checks start only the pinned PostgreSQL image on the integration lane', async t => {
  const before = backendChecksBeforeMatrix();
  const job = parse(read('backend-ci.yml')).jobs.checks;
  backendChecksAtBase(job, before);

  const pin = before.services.postgres.image;
  for (const [label, image] of [
    ['unconditional image', pin],
    ['inverted lane', "${{ matrix.lane == 'static' && '" + pin + "' || '' }}"],
    ['disabled integration', "${{ matrix.lane == 'integration' && '' || '' }}"],
    ['changed digest', "${{ matrix.lane == 'integration' && 'postgres@sha256:" + '0'.repeat(64) + "' || '' }}"],
  ]) {
    await t.test(label, () => {
      const mutant = structuredClone(job);
      mutant.services.postgres.image = image;
      assert.throws(() => backendChecksAtBase(mutant, before), /exact job settings, lane matrix, and services/);
    });
  }
});

test('backend application checks retain their historical contract across both lanes', async t => {
  const file = 'backend-ci.yml';
  const before = backendChecksBeforeMatrix();
  const job = parse(read(file)).jobs.checks;
  backendChecksAtBase(job, before);
  const historicalInputs = '          fetch-depth: 0\n          persist-credentials: false\n';
  const expectedVerify = jobText(backendChecksBase(), 'verify')
    .replaceAll(historicalInputs, historicalInputs + '          sparse-checkout: scripts/ci\n');
  assert.equal(jobText(readRaw(file), 'verify'), expectedVerify, 'required verify job adds only sparse inputs to both attempts');

  const step = (job, name) => job.steps.find(step => step.name === name);
  const removeStep = (job, name) => job.steps.splice(job.steps.findIndex(step => step.name === name), 1);
  const cutover = job => job.steps.find(step => step.env?.AGENT_CUTOVER_MANIFEST_JSON);
  for (const [label, mutate] of [
    ['missing lane', job => job.strategy.matrix.lane.pop()],
    ['excluded lane', job => {job.strategy.matrix.exclude = [{lane: 'integration'}];}],
    ['fail-fast', job => {job.strategy['fail-fast'] = true;}],
    ['job continue-on-error', job => {job['continue-on-error'] = true;}],
    ['conditional install', job => {step(job, 'Install dependencies').if = "matrix.lane == 'static'";}],
    ['missing step', job => removeStep(job, parallelIntegrationStep)],
    ['missing deployment tools', job => removeStep(job, deploymentContractToolsStep.name)],
    ['deployment tools in the wrong lane', job => {step(job, deploymentContractToolsStep.name).if = "matrix.lane == 'static'";}],
    ['deployment tools after their consumer', job => {
      const [tools] = removeStep(job, deploymentContractToolsStep.name);
      job.steps.splice(job.steps.indexOf(step(job, parallelIntegrationStep)) + 1, 0, tools);
    }],
    ['missing static rclone installation', job => removeStep(job, staticRasterMirrorToolsStep.name)],
    ['missing static rclone verification', job => {
      const tools = step(job, staticRasterMirrorToolsStep.name);
      tools.run = tools.run.replace('/usr/bin/rclone version\n', '');
    }],
    ['static test before its tools', job => {
      const [tools] = removeStep(job, staticRasterMirrorToolsStep.name);
      job.steps.push(tools);
    }],
    ['static tests before existing checks', job => {
      const [tools] = removeStep(job, staticRasterMirrorToolsStep.name);
      const [tests] = removeStep(job, staticRasterMirrorStep.name);
      job.steps.splice(job.steps.indexOf(step(job, 'Lint')), 0, tools, tests);
    }],
    ['missing static tests', job => removeStep(job, staticRasterMirrorStep.name)],
    ['static tests in the integration lane', job => {step(job, staticRasterMirrorStep.name).if = "matrix.lane == 'integration'";}],
    ['static tests run the integration file', job => {step(job, staticRasterMirrorStep.name).run = staticRasterMirrorStep.run.replace('-static.test.mjs', '.test.mjs');}],
    ['static tests receive protected evidence', job => {step(job, staticRasterMirrorStep.name).env = cutover(job).env;}],
    ['duplicated step', job => job.steps.push(structuredClone(step(job, 'Lint')))],
    ['disabled check', job => {step(job, 'Lint').if = false;}],
    ['check moved to the wrong lane', job => {step(job, parallelIntegrationStep).if = "matrix.lane == 'static'";}],
    ['step continue-on-error', job => {step(job, parallelIntegrationStep)['continue-on-error'] = true;}],
    ['missing generated Prisma Client', job => removeStep(job, backendAuthorityClientStep.name)],
    ['Prisma Client generated after the authority gate', job => {
      const [generate] = removeStep(job, backendAuthorityClientStep.name);
      job.steps.splice(job.steps.indexOf(step(job, parallelIntegrationStep)) + 1, 0, generate);
    }],
    ['ungrouped protected events', job => {cutover(job).if = cutover(job).if.replace(/[()]/g, '');}],
    ['protected event leakage', job => {cutover(job).if = cutover(job).if.replace("'schedule'", "'merge_group'");}],
    ['PR-safe event leakage', job => {
      const guard = job.steps.find(step => step.name?.startsWith('Protect legacy surfaces without protected evidence'));
      guard.if = guard.if.replace("'merge_group'", "'push'");
    }],
  ]) {
    await t.test(label, () => {
      const mutant = structuredClone(job);
      mutate(mutant);
      assert.throws(() => backendChecksAtBase(mutant, before), {code: 'ERR_ASSERTION'});
    });
  }
  for (const [label, original, replacement] of [
    ['missing deployment command', standbyContractAnchor, ':'],
    ['masked deployment failure', integrationNodeCommand, `${integrationNodeCommand} || true`],
    ['unpartitioned integration glob', integrationNodeCommand, contractGlobApproved],
    ['integration excludes the wrong file', staticRasterMirrorPath, staticRasterMirrorPath.replace('-static.test.mjs', '.test.mjs')],
    ['integration excludes files by wildcard', staticRasterMirrorPath, 'backend/deploy/ci/eformsign-backup-raster-mirror*.test.mjs'],
    ['integration allows an unmatched glob', 'shopt -s failglob', 'shopt -s nullglob'],
    ['integration allows an empty partition', '${#deployment_tests[@]} == 0', '${#deployment_tests[@]} < 0'],
    ['changed replay command', replayPgStep.run, 'backend/scripts/replay-service-record-patch.test.sh'],
    ['changed authority command', authorityPgSteps[1].run, 'true'],
    ['missing database wait', 'wait -f "$database_pid" || database_status=$?', ':'],
    ['missing cancellation wait', 'wait -f || true', ':'],
  ]) {
    await t.test(label, () => {
      const mutant = structuredClone(job);
      const integration = step(mutant, parallelIntegrationStep);
      assert.ok(integration.run.includes(original), 'mutation target exists');
      integration.run = integration.run.replace(original, replacement);
      assert.throws(() => backendChecksAtBase(mutant, before), {code: 'ERR_ASSERTION'});
    });
  }
});

test('parallel integration overlaps the branches, waits for both, and propagates failures', async t => {
  const {checks} = parse(read('backend-ci.yml')).jobs;
  const {run} = checks.steps.find(step => step.name === parallelIntegrationStep);
  const deployment = backendChecksBeforeMatrix().steps.find(step => step.name === standbyContractStep);
  const shellContracts = deployment.run.trimEnd().split('\n').slice(0, -1).map(line => line.replace(/^bash /, ''));
  const contracts = [...shellContracts, 'deployment-node'];
  const primaryTests = [
    'backend/deploy/ci/eformsign-backup-raster-mirror-static-extra.test.mjs',
    'backend/deploy/ci/eformsign-backup-raster-mirror.test.mjs',
    'backend/deploy/ci/future deployment.test.mjs',
  ];
  const fallbackTest = 'backend/deploy/fallback-server/ci/future-fallback.test.mjs';
  const cloudRunTest = 'backend/deploy/cloudrun/future-cloudrun.test.mjs';

  for (const [label, failure] of [
    ['success', ''],
    ['first deployment command fails', contracts[0]],
    ['intermediate deployment command fails', contracts[4]],
    ['empty integration partition fails', 'empty-partition'],
    ['unmatched deployment glob fails', 'unmatched-glob'],
    ['replay fails before authority', 'replay'],
    ['authority fails after replay', 'authority'],
    ['runner interrupts both process groups', 'SIGINT'],
    ['runner terminates both process groups', 'SIGTERM'],
  ]) {
    await t.test(label, async t => {
      const dir = mkdtempSync(resolve(tmpdir(), 'backend-integration-'));
      t.after(() => rmSync(dir, {recursive: true, force: true}));
      const writeExecutable = (path, body) => {
        const file = resolve(dir, path);
        mkdirSync(resolve(file, '..'), {recursive: true});
        writeFileSync(file, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, {mode: 0o755});
      };
      for (const contract of shellContracts) {
        writeExecutable(contract, 'exec ./record contracts "$0"');
      }
      writeExecutable(staticRasterMirrorPath, 'exit 99');
      for (const file of [
        ...(failure === 'empty-partition' ? [] : primaryTests),
        ...(failure === 'unmatched-glob' ? [] : [fallbackTest]),
        cloudRunTest,
      ]) {
        writeExecutable(file, 'exit 99');
      }
      writeExecutable('backend/scripts/replay-service-record-patch.test.sh', [
        '[[ "$PG_BIN" == /usr/lib/postgresql/16/bin ]]',
        'exec ./record database replay',
      ].join('\n'));
      writeExecutable('node', String.raw`
        case "$1" in
          --test)
            shift
            printf '%s\n' "$@" > deployment-node-args
            exec ./record contracts deployment-node
            ;;
          backend/scripts/run-eformsign-contract-authority-pg.mjs) exec ./record database authority ;;
          *) exit 99 ;;
        esac`);
      writeExecutable('record', String.raw`
        lane=$1
        command=$2
        printf '%s\n' "$command" >> "$lane"
        case "$command" in
          backend/deploy/lightsail/ci-automation-contract.test.sh|replay)
            if [[ -n "$CANCEL" ]]; then
              trap 'sleep 0.1; echo cleaned >> "$lane"; exit 143' TERM
              echo "ready: $lane"
            fi
            # The first commands rendezvous, so serial execution cannot pass.
            for ((attempt=0; attempt<100; attempt++)); do
              if [[ -z "$CANCEL" && -s contracts && -s database ]]; then
                break
              fi
              sleep 0.05
            done
            (( attempt < 100 )) || exit 98
            ;;
        esac
        [[ "$command" != "$FAIL_COMMAND" ]] || exit 29
      `);
      const cancel = failure.startsWith('SIG');
      const child = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run], {
        cwd: dir,
        env: {PATH: `${dir}:${process.env.PATH}`, FAIL_COMMAND: failure, CANCEL: cancel ? '1' : ''},
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let cleanedAtExit = false;
      if (cancel) {
        child.once('exit', () => {
          cleanedAtExit = ['contracts', 'database'].every(lane => {
            const path = resolve(dir, lane);
            return existsSync(path) && readFileSync(path, 'utf8').endsWith('cleaned\n');
          });
        });
      }
      let stdout = '', stderr = '', signalled = false;
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk;
        if (cancel && !signalled && stdout.includes('ready: contracts') && stdout.includes('ready: database')) {
          signalled = child.kill(failure);
        }
      });
      child.stderr.setEncoding('utf8').on('data', chunk => {stderr += chunk;});
      const [exitCode, signal] = await once(child, 'close');
      assert.equal(signal, null, stderr);
      const trace = lane => readFileSync(resolve(dir, lane), 'utf8').trim().split('\n');
      if (cancel) {
        assert.ok(signalled, stdout);
        assert.equal(exitCode, failure === 'SIGINT' ? 130 : 143, stderr);
        assert.ok(cleanedAtExit, 'the runner shell waits for both branch cleanups before exiting');
        assert.deepEqual(trace('contracts'), [contracts[0], 'cleaned']);
        assert.deepEqual(trace('database'), ['replay', 'cleaned']);
        return;
      }
      const failedContract = contracts.indexOf(failure);
      const discoveryFailed = ['empty-partition', 'unmatched-glob'].includes(failure);
      const contractsStatus = discoveryFailed ? 1 : failedContract < 0 ? 0 : 29;
      assert.equal(exitCode, discoveryFailed ? 1 : failure ? 29 : 0, `${stdout}\n${stderr}`);
      assert.deepEqual(trace('contracts'), discoveryFailed ? shellContracts :
        failedContract < 0 ? contracts : contracts.slice(0, failedContract + 1));
      assert.deepEqual(trace('database'), failure === 'replay' ? ['replay'] : ['replay', 'authority']);
      assert.match(stdout, new RegExp(`deployment contracts=${contractsStatus}, PostgreSQL gates=${['replay', 'authority'].includes(failure) ? 29 : 0}`));
      if (contractsStatus === 0) {
        assert.deepEqual(trace('deployment-node-args'), [...primaryTests, fallbackTest, cloudRunTest]);
      } else {
        assert.equal(existsSync(resolve(dir, 'deployment-node-args')), false);
      }
    });
  }
});

const backendCheckoutEnv = {GIT_HTTP_LOW_SPEED_LIMIT: '1024', GIT_HTTP_LOW_SPEED_TIME: '20'};
const backendSelected = "(github.event_name != 'pull_request' || needs.impact.outputs.backend == 'true')";
const scopeSucceeded = "needs.impact.outputs.scope-result == 'success'";
const dbSelected = "needs.impact.outputs.scope-real-database == 'true'";
function assertBackendShardRouting(jobs) {
  assert.equal(jobs['test-scope'], undefined, 'backend scope reuses the classifier runner');
  assert.equal(jobs.unit.if, `${backendSelected} && ${scopeSucceeded}`, 'unit requires selected backend with successful scope');
  assert.equal(jobs['real-database'].if, `${backendSelected} && ${scopeSucceeded} && ${dbSelected}`,
    'database requires selected backend with successful scope and explicit database selection');
}

test('backend unit setup requires unconditional Redis immediately before Jest', () => {
  const jobs = parse(read('backend-ci.yml')).jobs;
  const history = parse(old('backend-ci.yml')).jobs.verify.steps;
  backendStepsAtBase(jobs, history);
  for (const mutate of [
    steps => steps.splice(-2, 1),
    steps => { steps.at(-2).if = "matrix.shard == 0"; },
    steps => { steps.splice(-3, 0, ...steps.splice(-2, 1)); },
    steps => { steps.at(-2).run = steps.at(-2).run.replace('redis-server --version\n', ''); },
  ]) {
    const mutant = structuredClone(jobs);
    mutate(mutant.unit.steps);
    assert.throws(() => backendStepsAtBase(mutant, history), /same dependency setup/);
  }
});

test('backend shard checkout stays shallow and retries slow HTTP only within the checkout step', () => {
  const jobs = parse(read('backend-ci.yml')).jobs;
  const history = parse(old('backend-ci.yml')).jobs.verify.steps;
  for (const id of ['unit', 'real-database']) {
    const assertStepOnly = candidate => {
      for (const key of Object.keys(backendCheckoutEnv)) {
        assert.equal(candidate[id].env?.[key], undefined, 'slow HTTP settings are scoped to checkout');
      }
      backendStepsAtBase(candidate, history);
    };
    assertStepOnly(jobs);
    for (const [change, error] of [
      [job => { job.steps[0].with['fetch-depth'] = 0; }, /same dependency setup/],
      [job => { job.steps[0].with['persist-credentials'] = true; }, /same dependency setup/],
      [job => { job.steps[0].env.GIT_HTTP_LOW_SPEED_TIME = '60'; }, /same dependency setup/],
      [job => { job.env = job.steps[0].env; }, /scoped to checkout/],
      [job => { job.steps[1].env = job.steps[0].env; }, /same dependency setup/],
    ]) {
      const mutant = structuredClone(jobs);
      change(mutant[id]);
      assert.throws(() => assertStepOnly(mutant), error);
    }
  }
});

test('backend full events select every suite and PR-only skips require a valid scope', () => {
  const jobs = parse(read('backend-ci.yml')).jobs;
  for (const id of ['checks', 'auth-e2e']) {
    assert.deepEqual(needs(jobs[id]), ['impact']);
    assert.equal(jobs[id]['timeout-minutes'], 15);
    assert.equal(jobs[id]['continue-on-error'], undefined);
    for (const event of ['push', 'merge_group', 'schedule', 'workflow_dispatch']) {
      assert.equal(enabled(jobs[id], {backend:false}, event), true, `${event}: ${id} must run`);
    }
    assert.equal(enabled(jobs[id], {backend:false}), false);
    assert.equal(enabled(jobs[id], {backend:true}), true);
  }
  for (const id of ['unit', 'real-database']) assert.equal(jobs[id]['timeout-minutes'], 15);
  assert.deepEqual(jobs.unit.strategy, {
    'fail-fast': false,
    matrix: {shard: "${{ fromJSON(needs.impact.outputs.scope-mode == 'related' && '[0]' || '[1,2]') }}"},
  });
  assert.equal(jobs.unit.name, "backend unit tests · ${{ matrix.shard == 0 && 'related' || format('shard {0}/2', matrix.shard) }}");
  assert.deepEqual(jobs['real-database'].strategy, {
    'fail-fast': false,
    matrix: {shard: [1, 2]},
  });
  assert.equal(jobs['real-database'].name, 'backend real-database specs · shard ${{ matrix.shard }}/2');
  assertBackendShardRouting(jobs);
  for (const [id, condition] of [
    ['unit', jobs.unit.if.replace(backendSelected + ' && ', '')],
    ['unit', jobs.unit.if.replace(scopeSucceeded, 'true')],
    ['unit', `always() && ${jobs.unit.if}`],
    ['real-database', jobs['real-database'].if.replace(dbSelected, 'true')],
    ['real-database', jobs['real-database'].if.replace(backendSelected + ' && ', '')],
    ['real-database', jobs['real-database'].if.replace(scopeSucceeded, 'true')],
  ]) {
    assert.throws(() => assertBackendShardRouting({...jobs, [id]: {...jobs[id], if: condition}}),
      /selected backend with successful scope/);
  }
  assert.equal(jobs.verify['continue-on-error'], undefined);

  const gate = jobs.verify.steps.at(-1);
  assert.deepEqual(gate.env, {
    BACKEND_SELECTED: '${{ needs.impact.outputs.backend }}',
    CHECKS_RESULT: '${{ needs.checks.result }}',
    SCOPE_RESULT: '${{ needs.impact.outputs.scope-result }}',
    SCOPE_MODE: '${{ needs.impact.outputs.scope-mode }}',
    SCOPE_DATABASE: '${{ needs.impact.outputs.scope-real-database }}',
    UNIT_RESULT: '${{ needs.unit.result }}',
    DATABASE_RESULT: '${{ needs.real-database.result }}',
  });
  const related = {
    GITHUB_EVENT_NAME: 'pull_request', BACKEND_SELECTED: 'true', CHECKS_RESULT: 'success',
    SCOPE_RESULT: 'success', SCOPE_MODE: 'related', SCOPE_DATABASE: 'false',
    UNIT_RESULT: 'success', DATABASE_RESULT: 'skipped',
  };
  const full = {...related, GITHUB_EVENT_NAME:'merge_group', BACKEND_SELECTED:'false',
    SCOPE_MODE:'full', SCOPE_DATABASE:'true', DATABASE_RESULT:'success'};
  const unselected = {...related, BACKEND_SELECTED:'false', CHECKS_RESULT:'skipped',
    SCOPE_RESULT:'skipped', SCOPE_MODE:'', SCOPE_DATABASE:'', UNIT_RESULT:'skipped'};
  const fullEvents = ['push', 'merge_group', 'schedule', 'workflow_dispatch'].map(event => ({...full, GITHUB_EVENT_NAME:event}));
  for (const env of [related, unselected, {...related, SCOPE_DATABASE:'true', DATABASE_RESULT:'success'}, ...fullEvents]) {
    const run = spawnSync('bash', ['-eu', '-c', gate.run], {encoding:'utf8', env:{...process.env,...env}});
    assert.equal(run.status, 0, run.stderr);
  }
  for (const env of [
    {...full, CHECKS_RESULT:'failure'}, {...full, CHECKS_RESULT:'cancelled'}, {...full, CHECKS_RESULT:'skipped'}, {...full, SCOPE_RESULT:'skipped'},
    {...related, CHECKS_RESULT:'failure'}, {...related, CHECKS_RESULT:'cancelled'}, {...related, CHECKS_RESULT:'skipped'},
    {...related, SCOPE_RESULT:'failure'}, {...related, SCOPE_RESULT:'cancelled'}, {...related, SCOPE_RESULT:''},
    {...full, UNIT_RESULT:'failure'}, {...full, UNIT_RESULT:'cancelled'}, {...full, UNIT_RESULT:'skipped'},
    {...full, DATABASE_RESULT:'failure'}, {...full, DATABASE_RESULT:'cancelled'}, {...full, DATABASE_RESULT:'skipped'},
    {...full, SCOPE_DATABASE:'false', DATABASE_RESULT:'skipped'},
    {...full, SCOPE_MODE:'related'}, {...related, SCOPE_DATABASE:''},
    {...related, DATABASE_RESULT:'failure'}, {...related, SCOPE_DATABASE:'true'},
    {...unselected, UNIT_RESULT:'failure'}, {...unselected, SCOPE_RESULT:'success'}, {...unselected, SCOPE_RESULT:''},
  ]) {
    const run = spawnSync('bash', ['-eu', '-c', gate.run], {encoding:'utf8', env:{...process.env,...env}});
    assert.notEqual(run.status, 0, JSON.stringify(env));
  }
});
function stubBackendTestCommands(t) {
  const bin = mkdtempSync(resolve(tmpdir(), 'backend-test-dispatch-'));
  t.after(() => rmSync(bin, {recursive: true, force: true}));
  for (const command of ['pnpm', 'psql']) {
    writeFileSync(resolve(bin, command), `#!/usr/bin/env node
const args = process.argv.slice(2);
console.log(JSON.stringify([${JSON.stringify(command)}, ...args]));
if (args[2] === 'test') process.exitCode = Number(process.env.JEST_STATUS);
`, {mode: 0o700});
  }
  return (step, env) => spawnSync('bash', ['-eu', '-c', step.run], {
    cwd: root, encoding: 'utf8',
    env: {PATH: `${bin}:${process.env.PATH}`, JEST_STATUS: '0', ...env},
  });
}
function dispatchedCommands(result, status = 0) {
  assert.equal(result.status, status, result.stderr);
  return result.stdout.trim().split('\n').map(line => JSON.parse(line));
}
function assertBackendCiTsconfig(config, trackedSpecs) {
  const {files, ...settings} = config;
  assert.deepEqual(settings, {
    extends: './tsconfig.json',
    include: ['**/*'],
  }, 'CI type-check preserves the implicit include and inherits compiler options and exclusions');
  assert.ok(Array.isArray(files), 'CI type-check files must be an array');
  assert.deepEqual([...files].sort(), [...trackedSpecs].sort(), 'CI type-check explicitly lists every tracked backend script spec');
}
test('backend CI type-check extends the original project and covers all tracked script specs', () => {
  const baseConfig = JSON.parse(readFileSync(resolve(root, 'backend/tsconfig.json'), 'utf8'));
  assert.equal(baseConfig.files, undefined, 'original project has no explicit file list to carry over');
  assert.equal(baseConfig.include, undefined, 'original project relies on the implicit include');
  assert.deepEqual(baseConfig.exclude, ['scripts', 'dist'], 'CI inherits the original project exclusions');
  const {scripts} = JSON.parse(readFileSync(resolve(root, 'backend/package.json'), 'utf8'));
  assert.equal(scripts['type-check'], 'prisma generate && tsc --noEmit');

  const config = JSON.parse(readFileSync(resolve(root, 'backend/tsconfig.ci.json'), 'utf8'));
  const trackedSpecs = execFileSync('git', ['ls-files', '-z', '--', 'backend/scripts'], {cwd: root, encoding: 'utf8'})
    .split('\0')
    .filter(path => path.endsWith('.spec.ts'))
    .map(path => path.slice('backend/'.length));
  assertBackendCiTsconfig(config, trackedSpecs);
  assert.throws(() => assertBackendCiTsconfig({...config, compilerOptions: {noCheck: true}}, trackedSpecs),
    /inherits compiler options and exclusions/);

  const unlistedSpec = 'scripts/tenant/x.spec.ts';
  const extendedSpecs = new Set([...trackedSpecs, unlistedSpec]);
  const incompleteConfig = {...config, files: config.files.filter(file => file !== unlistedSpec)};
  assert.throws(() => assertBackendCiTsconfig(incompleteConfig, extendedSpecs), /explicitly lists every tracked backend script spec/);
});
test('backend unit step uses isolated ts-jest in full and related modes and keeps one full-mode filter', t => {
  const step = parse(read('backend-ci.yml')).jobs.unit.steps.at(-1);
  assert.deepEqual(step.env, {
    CI: true,
    SCOPE_MODE: '${{ needs.impact.outputs.scope-mode }}',
    SCOPE_FILES: '${{ needs.impact.outputs.scope-files }}',
    SHARD: '${{ matrix.shard }}',
  });
  const execute = stubBackendTestCommands(t);
  const run = (mode, shard, files = '[]', status = '0') => execute(step, {
    SCOPE_MODE: mode, SHARD: shard, SCOPE_FILES: files, JEST_STATUS: status,
  });
  const unitCommand = [
    'pnpm', '--filter', './backend', 'test',
    `--transform=${JSON.stringify({
      '^.+\\.(t|j)s$': ['ts-jest', {tsconfig: {isolatedModules: true}}],
    })}`,
    '--testPathIgnorePatterns=/node_modules/',
    '--testPathIgnorePatterns=/dist/',
    '--testPathIgnorePatterns=<rootDir>/test/e2e/',
    '--testPathIgnorePatterns=<rootDir>/test/auth-e2e/',
    '--testPathIgnorePatterns=<rootDir>/test/agent-e2e/runtime/',
    String.raw`--testPathIgnorePatterns=<rootDir>/test/services/receipt-pdf-verifier\.service\.spec\.ts`,
  ];
  const full = [[...unitCommand, '--filter=../scripts/ci/backend-unit-shard.cjs']];
  for (const shard of ['1', '2']) {
    assert.deepEqual(dispatchedCommands(run('full', shard)), full);
  }
  assert.deepEqual(dispatchedCommands(run('full', '2', '[]', '7'), 7), full, 'Jest failure propagates with one invocation');
  assert.deepEqual(dispatchedCommands(run('related', '0', '["backend/service.ts"]')), [[
    ...unitCommand, '--passWithNoTests', '--findRelatedTests', resolve(root, 'backend/service.ts'),
  ]]);
  const empty = run('related', '0');
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, 'No changed backend source files for Jest\n');
  for (const [mode, shard] of [
    ['full', '0'], ['full', '3'], ['full', '4'], ['full', '5'],
    ['full', '01'], ['full', '1\n'], ['related', '1'], ['unknown', '1'],
  ]) {
    const result = run(mode, shard);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid backend test mode or shard/);
    assert.equal(result.stdout, '');
  }
  for (const files of ['{}', '[1]', '["frontend/page.tsx"]']) {
    const result = run('related', '0', files);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid backend test scope paths/);
    assert.equal(result.stdout, '');
  }
});
test('backend real-database step prepares its database and dispatches the exact Jest argv', t => {
  const step = parse(read('backend-ci.yml')).jobs['real-database'].steps.at(-1);
  const execute = stubBackendTestCommands(t);
  const expected = [
    ['psql', '-h', 'localhost', '-U', 'postgres', '-c', 'CREATE DATABASE throwaway_ci'],
    ['pnpm', '--filter', './backend', 'exec', 'prisma', 'migrate', 'deploy'],
    ['pnpm', '--filter', './backend', 'test', '--runInBand', '--filter=../scripts/ci/backend-database-shard.cjs',
      'test/prisma/', 'test/integrity/'],
  ];
  for (const shard of ['1', '2']) {
    assert.deepEqual(dispatchedCommands(execute(step, {SHARD: shard})), expected);
  }
  assert.deepEqual(dispatchedCommands(execute(step, {SHARD: '2', JEST_STATUS: '7'}), 7), expected,
    'Jest failure propagates with one invocation');
});
const scopeCondition = "inputs.component == 'backend' && (github.event_name != 'pull_request' || steps.validated.outputs.backend == 'true')";
const scopeOutputs = {
  'scope-result': '${{ steps.scope.outcome }}',
  'scope-mode': '${{ steps.scope.outputs.mode }}',
  'scope-files': '${{ steps.scope.outputs.files }}',
  'scope-real-database': '${{ steps.scope.outputs.real-database }}',
};
function assertReusableScope(workflow, previous, previousScope) {
  const exported = {...previous.on.workflow_call.outputs};
  for (const name of Object.keys(scopeOutputs)) exported[name] = {value: `\${{ jobs.classify.outputs.${name} }}`};
  assert.deepEqual(workflow.on.workflow_call.outputs, exported, 'reusable workflow exports only validated routing and scope');
  assert.deepEqual(workflow.jobs.classify.outputs, {...previous.jobs.classify.outputs, ...scopeOutputs},
    'classification exports the scope step outcome and data');
  assert.deepEqual(workflow.jobs.classify.steps, [...previous.jobs.classify.steps, {...previousScope, if: scopeCondition}],
    'scope follows validation and the artifact handoff with the historical full-history credential-free checkout inputs');
}

test('reusable backend scope shares protected classification history and only exports approved outputs', () => {
  const checkoutBase = 'f4c37580d88ea95ad376d55436ea9f3c934a7cfd';
  const atBase = file => parse(execFileSync('git', ['show', `${checkoutBase}:.github/workflows/${file}`], {cwd: root, encoding: 'utf8'}));
  const previous = atBase('ci-impact.yml');
  const previousScope = atBase('backend-ci.yml').jobs['test-scope'].steps.find(step => step.id === 'scope');
  assertReusableScope(reusable, previous, previousScope);
  for (const [change, error] of [
    [job => { job.steps[0].with['fetch-depth'] = 1; }, /full-history credential-free checkout/],
    [job => { job.steps[0].with['persist-credentials'] = true; }, /credential-free checkout/],
    [job => { job.steps.at(-1).if = job.steps.at(-1).if.replace("github.event_name != 'pull_request' || ", ''); }, /scope follows validation/],
    [job => { job.steps.at(-1).if = job.steps.at(-1).if.replace("inputs.component == 'backend' && ", ''); }, /scope follows validation/],
    [job => { job.steps.splice(1, 0, job.steps.pop()); }, /scope follows validation/],
    [job => { job.outputs['scope-result'] = 'success'; }, /scope step outcome/],
  ]) {
    const mutant = structuredClone(reusable);
    change(mutant.jobs.classify);
    assert.throws(() => assertReusableScope(mutant, previous, previousScope), error);
  }
});

test('backend scope reads the protected helper and bootstraps full coverage when it is absent', t => {
  const step = reusable.jobs.classify.steps.find(step => step.id === 'scope');
  const enabled = Function('inputs', 'github', 'steps', `"use strict"; return (${step.if});`);
  const selected = (component, event, backend) => enabled({component}, {event_name:event}, {validated:{outputs:{backend}}});
  for (const component of ['backend', 'frontend', 'mobile']) {
    assert.equal(selected(component, 'pull_request', 'false'), false);
    assert.equal(selected(component, 'pull_request', 'true'), component === 'backend');
    assert.equal(selected(component, 'merge_group', 'false'), component === 'backend');
  }
  const cwd = mkdtempSync(resolve(root, 'scripts/ci/.backend-scope-'));
  t.after(() => rmSync(cwd, {recursive:true,force:true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8'}).trim();
  const commit = () => {
    git('add', 'scripts/ci/backend-test-scope.mjs', 'backend/service.ts');
    git('-c','user.name=CI fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
    return git('rev-parse', 'HEAD');
  };
  const output = resolve(cwd, 'github-output');
  const run = (event, base, head) => {
    rmSync(output, {force:true});
    const result = spawnSync('bash', ['-eu','-c',step.run], {cwd, encoding:'utf8', env:{
      ...process.env, GITHUB_EVENT_NAME:event, BASE_SHA:base, HEAD_SHA:head, GITHUB_OUTPUT:output, RUNNER_TEMP:cwd,
    }});
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /candidate helper executed/);
    return Object.fromEntries(readFileSync(output,'utf8').trim().split('\n').map(line => line.split(/=(.*)/s).slice(0,2)));
  };

  git('init','-q');
  git('-c','user.name=CI fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-qm','before helper');
  const beforeHelper = git('rev-parse','HEAD');
  mkdirSync(resolve(cwd, 'scripts/ci'), {recursive:true});
  mkdirSync(resolve(cwd, 'backend'));
  const helper = resolve(cwd, 'scripts/ci/backend-test-scope.mjs');
  const source = resolve(cwd, 'backend/service.ts');
  writeFileSync(helper, readFileSync(resolve(root,'scripts/ci/backend-test-scope.mjs')));
  writeFileSync(source, 'export const value = 1;\n');
  const base = commit();
  writeFileSync(source, 'export const value = 2;\n');
  const head = commit();
  assert.deepEqual(run('pull_request', base, head), {mode:'related',files:'["backend/service.ts"]','real-database':'false'});

  const full = {mode:'full',files:'[]','real-database':'true'};
  assert.deepEqual(run('pull_request', beforeHelper, head), full);
  assert.deepEqual(run('pull_request', base, 'f'.repeat(40)), full);
  assert.deepEqual(run('merge_group', base, head), full, 'merge groups run full even with a valid PR-style diff');
  for (const event of ['push', 'schedule', 'workflow_dispatch']) {
    assert.equal(selected('backend', event, 'false'), true);
    assert.deepEqual(run(event, '', ''), full);
  }
  writeFileSync(helper, 'console.log("candidate helper executed"); process.exit(7);\n');
  assert.deepEqual(run('pull_request', base, commit()), full);
});
test('backend auth matrix, remaining steps, and every operational/deploy block match historical pins',()=>{
  const before = old('backend-ci.yml'), current = read('backend-ci.yml');
  const after = backendWorkflowAtBase(current, 'backend-ci.yml');
  const a = parse(before).jobs, b = parse(authE2EAtBase(shallowCheckoutAtBase(after, 'auth-e2e'), before)).jobs;
  assertBackendJobChanges(a,b,'backend-ci.yml',['impact','checks','unit','real-database']);
  for(const id of Object.keys(a).filter(id=>!['verify','auth-e2e','deploy-lightsail'].includes(id))) {
    assert.equal(jobText(after,id),jobText(before,id),`${id} raw block changed`);assert.deepEqual(b[id],a[id]);
  }
  assert.deepEqual(needs(b['auth-e2e']),['impact']);
  assert.equal(b['auth-e2e']['timeout-minutes'],15);
  const authSteps = stepsWithHistoricalNodePin(b['auth-e2e'].steps, 'backend auth e2e');
  assert.deepEqual({...b['auth-e2e'],steps:authSteps,needs:a['auth-e2e'].needs,if:undefined,'timeout-minutes':a['auth-e2e']['timeout-minutes']},{...a['auth-e2e'],if:undefined});
  assert.deepEqual(b['auth-e2e'].strategy.matrix.tenant_isolation_mode,['observe','enforce']);
  for(const id of ['build-lightsail-image','wait-database-patches','resolve-backend-deploy-target']) assert.deepEqual(b[id].needs,a[id].needs);
  assert.equal(needs(b.verify).includes('auth-e2e'),false);
  for(const [id,original,mutated] of [
    ['deploy-lightnode','"replace $GITHUB_SHA $IMAGE_DIGEST"','"status"'],
    ['wait-database-patches', 'run: bash backend/deploy/ci/wait-database-patches.sh', 'run: bash backend/deploy/ci/wait-database-patches.sh --unexpected'],
    ['deploy-cloudrun', 'if [[ "$schema_ok" != "true" ]]; then', 'if [[ "$schema_ok" == "true" ]]; then'],
  ]) {
    assert.equal(current.split(original).length-1,1,`${id}: negative mutation has one exact target`);
    const mutant = backendWorkflowAtBase(current.replace(original, mutated), 'negative mutation');
    const baseBlock = jobText(before, id);
    const mutantBlock = jobText(mutant, id);
    assert.ok(baseBlock?.includes(original), `${id}: frozen block contains the original text`);
    assert.ok(mutantBlock?.includes(mutated), `${id}: projected block contains the mutation`);
    assert.notEqual(mutantBlock, baseBlock, `${id}: unrelated deployment edits must remain visible to the frozen comparison`);
  }
});
test('LightNode lease comment projection rejects duplicate and unrecognized comment edits',()=>{
  const current=read('backend-ci.yml');
  assert.equal(withApprovedLightnodeLeaseCommentAtBase(current,'approved'),current.replace(lightnodeLeaseComment.after,lightnodeLeaseComment.before));
  assert.throws(()=>withApprovedLightnodeLeaseCommentAtBase(current.replace(lightnodeLeaseComment.after,`${lightnodeLeaseComment.after}\n${lightnodeLeaseComment.after}`),'duplicate'),/occurs exactly once/);
  assert.throws(()=>withApprovedLightnodeLeaseCommentAtBase(current.replace(lightnodeLeaseComment.after,lightnodeLeaseComment.after.replace('held=true','held=false')),'unrecognized'),/occurs exactly once/);
  const extraComment=current.replace('          expect_status lease_mode required','          # unapproved lease exception\n          expect_status lease_mode required');
  assert.notEqual(jobText(withApprovedLightnodeLeaseCommentAtBase(extraComment,'extra comment'),'deploy-lightnode'),jobText(withApprovedLightnodeLeaseCommentAtBase(current,'approved'),'deploy-lightnode'),'unrecognized extra comments remain visible');
});
test('staging patch routing projection rejects duplicate and unrecognized edits', () => {
  const current = read('backend-ci.yml');
  for (const {job, before, after} of stagingPatchEdits) {
    const project = (replacement) => withApprovedStagingPatchRoutingAtBase(current.replace(after, replacement), job);
    assert.throws(() => project(after + after), /occurs exactly once/);
    assert.throws(() => project(after.replace(/\n$/, ' # unapproved\n')), /occurs exactly once/);
    assert.throws(() => project(before + after), /old .* text is gone/);
  }
});
function assertMobileE2ERouting(job) {
  assert.deepEqual(needs(job), ['impact'], 'mobile E2E waits only for impact');
  // With no status check function, GitHub applies success() to the sole dependency.
  assert.doesNotMatch(job.if, /\b(?:always|cancelled|failure|success)\s*\(/i, 'mobile E2E requires implicit success of impact');
  for (const [event, ref, runsWhenSelected] of [
    ['pull_request', 'refs/pull/1/merge', true],
    ['merge_group', 'refs/heads/gh-readonly-queue/dev/pr-1', true],
    ['workflow_dispatch', 'refs/heads/preview', true],
    ['push', 'refs/heads/dev', true],
    ['push', 'refs/heads/main', false],
    ['push', 'refs/heads/preview', false],
    ['schedule', 'refs/heads/dev', false],
  ]) {
    const jobAtRef = {...job, if: job.if.replaceAll('github.ref', JSON.stringify(ref))};
    const label = `${event} ${ref}`;
    assert.equal(enabled(jobAtRef, {mobile:true}, event), runsWhenSelected, `selected mobile on ${label}`);
    assert.equal(enabled(jobAtRef, {backend:true,frontend:true,mobile:false}, event), false, `unselected mobile on ${label}`);
    assert.equal(enabled(jobAtRef, {}, event), false, `missing mobile output on ${label}`);
  }
}
test('mobile advisory waits only for impact and keeps every step/service and the full suite',()=>{
  const a=parse(old('mobile-ci.yml')).jobs.e2e,b=parse(read('mobile-ci.yml')).jobs.e2e;
  assertMobileE2ERouting(b);
  const {steps:_bSteps,...bRest}=b,{steps:aSteps,...aRest}=a;
  assert.deepEqual({...bRest,needs:a.needs,if:a.if,'runs-on':a['runs-on']},aRest);
  const steps=b.steps;
  const project=steps=>mobileE2EStepsAtBase(steps,aSteps);
  assert.deepEqual(stepsWithHistoricalNodePin(project(steps), 'mobile e2e'),aSteps,'every other step is unchanged');
  const setup=steps.findIndex(step=>step.name==='Prepare backend, mobile build, and Chromium');
  for(const mutate of [
    copy=>{copy[setup].run=copy[setup].run.replace(/wait "\$backend_pid" \|\| \{[^}]+\}/, 'wait "$backend_pid" || true');},
    copy=>{copy[setup].run=copy[setup].run.replace('db:seed:auth-e2e', 'db:seed:e2e');},
    copy=>{copy[setup].env={NODE_ENV:'production'};},
    copy=>{copy[setup].if='false';},
    copy=>{delete copy[setup].shell;},
    copy=>{[copy[setup],copy[setup+1]]=[copy[setup+1],copy[setup]];},
  ]) {
    const copy=structuredClone(steps);mutate(copy);
    assert.throws(()=>project(copy),/exact parallel setup and backend readiness block/);
  }
  const duplicate=steps.toSpliced(setup,0,steps[setup]);
  assert.throws(()=>project(duplicate),/exactly one combined setup step/);
  const copilot=steps.findIndex(step=>step.name==='Run mobile operational copilot against the real backend');
  const upload=steps.findIndex(step=>step.name==='Upload operational copilot Playwright report');
  for(const mutate of [
    copy=>{copy[copilot].env.PLAYWRIGHT_HTML_OUTPUT_DIR='unapproved-report';},
    copy=>{copy[copilot].env.EXTRA_ENV='1';},
    copy=>{delete copy[upload].if;},
  ]) {
    const copy=structuredClone(steps);mutate(copy);
    assert.throws(()=>project(copy),/exact copilot run and report upload block/);
  }
  assert.equal(b['runs-on'],'ubuntu-24.04','mobile advisory e2e is pinned to ubuntu-24.04');
  assert.equal(b['continue-on-error'],undefined);assert.ok(b.steps.some(s=>s.run==='pnpm --filter ./mobile run test:e2e'));
});
test('mobile advisory routing rejects dependency, status, event and selection regressions', () => {
  const job = parse(read('mobile-ci.yml')).jobs.e2e;
  for (const [override, error] of [
    [{needs:['verify','impact']}, /waits only for impact/],
    [{if:`always() && (${job.if})`}, /requires implicit success of impact/],
    [{if:job.if.replace("github.event_name == 'merge_group'", 'false')}, /selected mobile on merge_group/],
    [{if:job.if.replace(" && github.ref == 'refs/heads/dev'", '')}, /selected mobile on push refs\/heads\/main/],
    [{if:job.if.replace("needs.impact.outputs.mobile == 'true'", 'true')}, /unselected mobile on pull_request/],
  ]) {
    assert.throws(() => assertMobileE2ERouting({...job, ...override}), error);
  }
});
test('reusable classification and completion are self-contained protected-base authority with full bootstrap',()=>{
  assert.deepEqual(reusable.permissions,{contents:'read'});assert.equal(reusable.on.workflow_call.secrets,undefined);
  assert.equal(reusable.jobs.classify.steps[0].with['fetch-depth'],0);assert.equal(reusable.jobs.classify.steps[0].with['persist-credentials'],false);
  assert.doesNotMatch(read('ci-impact.yml'),/secrets\.|secrets: inherit|pull_request_target/);
  assert.match(loader,/event\.pull_request\?\.base\?\.sha/);assert.match(loader,/event\.merge_group\?\.base_sha/);
  assert.match(loader,/git\('ls-tree', base/);assert.match(loader,/git\('show', `\$\{base\}:\$\{helper\}`\)/);assert.match(loader,/mkdtempSync/);
  assert.match(loader,/IMPACT_RESULT !== 'success'.*REPORTED_SELECTION !== 'true'.*CHECKS_RESULT !== 'success'/);
  assert.match(loader,/bootstrap FULL/);assert.doesNotMatch(loader,/\$\{\{/,'event values must not be interpolated into shell');
  const source=readFileSync(resolve(root,'scripts/ci/impact.mjs'),'utf8');
  for(const imported of source.matchAll(/from ['"]([^'"]+)['"]/g))assert.ok(imported[1].startsWith('node:'),'helper must have no candidate/package imports');
  const upload=reusable.jobs.classify.steps.find(s=>s.uses?.startsWith('actions/upload-artifact@'));assert.equal(upload.with['if-no-files-found'],'error');
  assert.equal(existsSync(resolve(root,'.github/workflows/ci-aggregate-gate.yml')),false,'aggregate remains staged');
});
test('service-record-ui reaches all downstream path-filtered required and advisory consumers',()=>{
  for(const file of ['frontend-ci.yml','mobile-ci.yml','mobile-unit-ci.yml','shared-contracts-ci.yml']) {
    const w=parse(read(file));assert.ok(w.on.push.paths.includes('packages/service-record-ui/**'),file);
    if(w.on.pull_request.paths)assert.ok(w.on.pull_request.paths.includes('packages/service-record-ui/**'),file);
  }
});

const correctionBase = 'a05682829ef59dd072d07401b6cdcf058c309085';
const correctionOld = name => execFileSync('git', ['show', `${correctionBase}:.github/workflows/${name}`], {cwd:root,encoding:'utf8'});
test('backend installs declared compiler before executing CI impact contracts; operational blocks are unchanged', () => {
  const text = backendWorkflowAtBase(read('backend-ci.yml'), 'backend-ci.yml');
  const workflow = parse(text);
  assertBackendChecksRunner(workflow.jobs.checks);
  const steps = workflow.jobs.checks.steps;
  const contracts = steps.findIndex(step => step.name === 'CI impact routing contracts');
  const install = steps.findIndex(step => step.name === 'Install dependencies');
  assert.ok(install >= 0 && contracts > install, 'compiler consumer contracts require installed declared TypeScript');
  const before = correctionOld('backend-ci.yml');
  const previous = parse(before);
  assertBackendJobChanges(previous.jobs, workflow.jobs, 'backend-ci.yml', ['unit','real-database']);
  const previousChecks = stepsWithoutReplayPgGate(backendStepsAtBase(workflow.jobs,previous.jobs.checks.steps),'backend-ci.yml');
  assert.deepEqual(stepsWithoutStandbyContractTests(backendTypeCheckAtBase(stepsWithoutAuthorityPgGates(previousChecks,'backend-ci.yml'),'backend-ci.yml'),'backend-ci.yml').filter(s => s.name !== 'CI impact routing contracts'), withStateIntegrityRealDatabaseStep(previous.jobs.checks.steps.filter(s => s.name !== 'CI impact routing contracts')));
  const currentVerify = structuredClone(workflow.jobs.verify);
  assert.equal(currentVerify.steps.pop().name, 'Require every selected backend test lane');
  assert.deepEqual({...currentVerify, needs: previous.jobs.verify.needs}, previous.jobs.verify);
  for (const id of Object.keys(previous.jobs).filter(id => !['checks','verify','auth-e2e','deploy-lightsail'].includes(id))) {
    assert.equal(jobText(text,id), jobText(before,id), `${id} must be byte-identical to phase base`);
  }
});
function playwrightEnabled(job, outputs, result = 'success', cancelled = false) {
  const expression = (job.if ?? 'true').replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  // GitHub permits evaluating failed needs because the actual predicate contains
  // cancelled(). Evaluate the authored expression with independent needs data.
  return Function('needs', 'cancelled', `"use strict"; return (${expression});`)(
    {impact:{result,outputs}}, () => cancelled);
}
test('Playwright conditions the full service job, preserves the full lane and event surface, and has no cycles', () => {
  const w = parse(shallowCheckoutAtBase(read('playwright.yml'), 'test')), before = parse(correctionOld('playwright.yml'));
  assert.deepEqual(w.on, before.on);
  assert.deepEqual(w.permissions, {contents:'read'});
  assert.deepEqual(Object.keys(w.jobs).sort(), ['impact','test']);
  assert.deepEqual(w.jobs.impact, {uses:'./.github/workflows/ci-impact.yml',with:{component:'frontend-auth-lifecycle'}});
  assert.deepEqual(needs(w.jobs.test), ['impact']);
  assert.match(w.jobs.test.if, /!cancelled\(\)/);
  const {needs: _needs, if: _if, ...heavy} = w.jobs.test;
  assert.equal(heavy['runs-on'], 'ubuntu-24.04', 'frontend auth lifecycle job is pinned to ubuntu-24.04');
  const {steps: _heavySteps, ...heavyRest} = heavy, {steps: beforeSteps, ...beforeRest} = before.jobs.test;
  assert.deepEqual({...heavyRest, 'runs-on': before.jobs.test['runs-on']}, beforeRest, 'services, fixtures, artifacts and timeout remain unchanged');
  const steps = stepsWithoutBackendBuild(heavy, 'frontend auth lifecycle');
  const project = steps => frontendPlaywrightStepsAtBase(steps, beforeSteps);
  assert.deepEqual(stepsWithHistoricalNodePin(project(steps), 'frontend auth lifecycle'), beforeSteps, 'every other step and command remains unchanged');
  const run = steps.findIndex(step => step.name === 'Run Playwright');
  const upload = steps.findIndex(step => step.with?.name === 'frontend-playwright-report-release-a-legacy');
  const wrongCommand = structuredClone(steps);
  wrongCommand[run].run = wrongCommand[run].run.replace(' tests/dashboard-activities.spec.ts', '');
  assert.throws(() => project(wrongCommand), /exact dashboard command and Release A report block/);
  const wrongAction = structuredClone(steps);
  wrongAction[upload].uses = 'actions/upload-artifact@v4';
  assert.throws(() => project(wrongAction), /exact dashboard command and Release A report block/);
  const duplicateUpload = structuredClone(steps);
  duplicateUpload.push(duplicateUpload[upload]);
  assert.throws(() => project(duplicateUpload), /exactly one frontend-playwright-report-release-a-legacy upload/);
  const visited = new Set(), active = new Set();
  function visit(id) {
    assert.ok(w.jobs[id], `missing job ${id}`);assert.equal(active.has(id), false, `cycle at ${id}`);
    if (visited.has(id)) return;
    active.add(id);for (const parent of needs(w.jobs[id])) visit(parent);active.delete(id);visited.add(id);
  }
  Object.keys(w.jobs).forEach(visit);
  // Expected outputs are independent fixtures, not computed by classifyPaths.
  for (const [label, outputs, expected] of [
    ['docs', {backend:'false',frontend:'false',mobile:'false'}, false],
    ['empty', {backend:'false',frontend:'false',mobile:'false'}, false],
    ['mobile only', {backend:'false',frontend:'false',mobile:'true'}, false],
    ['frontend', {backend:'false',frontend:'true',mobile:'false'}, true],
    ['backend', {backend:'true',frontend:'false',mobile:'false'}, true],
    ['shared', {backend:'true',frontend:'true',mobile:'true'}, true],
    ['config/uncertain', {backend:'true',frontend:'true',mobile:'true'}, true],
    ['push/manual FULL', {backend:'true',frontend:'true',mobile:'true'}, true],
  ]) {
    assert.equal(playwrightEnabled(w.jobs.test, outputs), expected, label);
    assert.equal(playwrightEnabled(w.jobs.test, outputs, 'success', true), false, `${label}: cancellation wins`);
  }
  // Missing/malformed exports make impact fail through the validator below;
  // a failed, absent or skipped impact can never authorize a green skip.
  for (const result of ['failure','cancelled','skipped',undefined]) {
    const actualResult = result ?? '';
    for (const outputs of [{}, {backend:'false',frontend:'false'}, {backend:'invalid',frontend:'false',mobile:'false'}]) {
      assert.equal(playwrightEnabled(w.jobs.test, outputs, actualResult), true, `${actualResult}: full lane fallback`);
      assert.equal(playwrightEnabled(w.jobs.test, outputs, actualResult, true), false);
    }
  }
});
test('actual reusable output validator refuses missing, malformed and inconsistent data; only validated outputs are published', t => {
  const job = reusable.jobs.classify;
  const step = job.steps.find(s => s.id === 'validated');
  assert.ok(step, 'post-classification data validator is required');
  const validationIndex = job.steps.indexOf(step);
  assert.ok(validationIndex > job.steps.findIndex(s => s.id === 'impact'));
  assert.ok(validationIndex < job.steps.findIndex(s => s.uses?.startsWith('actions/upload-artifact@')));
  assert.equal(loader, parse(correctionOld('ci-impact.yml')).jobs.classify.steps.find(s => s.id === 'impact').run, 'protected loader body is unchanged');
  for (const app of apps) {
    assert.equal(job.outputs[app], `\${{ steps.validated.outputs.${app} }}`);
    assert.equal(step.env[app.toUpperCase()], `\${{ steps.impact.outputs.${app} }}`);
  }
  assert.equal(step.env.IMPACT_ARTIFACT, '${{ runner.temp }}/impact.json');
  const dir = mkdtempSync(resolve(root, 'scripts/ci/.impact-validator-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const artifact = resolve(dir, 'impact.json'), output = resolve(dir, 'output');
  function run(selected, exports, contents) {
    rmSync(output, {force:true});rmSync(artifact, {force:true});
    if (contents !== null) writeFileSync(artifact, contents ?? JSON.stringify({schemaVersion:1, selected}));
    return spawnSync('bash', ['-eu','-c',step.run], {cwd:dir,encoding:'utf8',env:{
      ...process.env, IMPACT_ARTIFACT:artifact, GITHUB_OUTPUT:output,
      BACKEND:exports.backend ?? '', FRONTEND:exports.frontend ?? '', MOBILE:exports.mobile ?? '',
    }});
  }
  for (const selected of [
    {backend:false,frontend:false,mobile:false}, {backend:true,frontend:false,mobile:false},
    {backend:false,frontend:true,mobile:false}, {backend:false,frontend:false,mobile:true},
    {backend:true,frontend:true,mobile:true},
  ]) {
    const exports = Object.fromEntries(apps.map(app => [app,String(selected[app])]));
    const valid = run(selected, exports);assert.equal(valid.status, 0, valid.stderr);
    assert.equal(readFileSync(output,'utf8'), apps.map(app => `${app}=${exports[app]}\n`).join(''));
    for (const app of apps) for (const value of ['', 'TRUE', 'false\nbackend=true', 'bogus', String(!selected[app])]) {
      const invalid = run(selected, {...exports,[app]:value});
      assert.notEqual(invalid.status, 0, `${app}=${JSON.stringify(value)} must fail`);
      assert.equal(existsSync(output), false, 'never publish partial validated outputs');
    }
  }
  const exports = {backend:'false',frontend:'false',mobile:'false'};
  for (const contents of [null, '{', '{}', JSON.stringify({selected:{backend:false,frontend:false}}), JSON.stringify({selected:{backend:'false',frontend:false,mobile:false}})]) {
    assert.notEqual(run({}, exports, contents).status, 0, 'invalid/missing artifact must fail');
    assert.equal(existsSync(output), false);
  }
});

test('authority PostgreSQL gate adapter rejects missing, duplicated, changed or bypassed required steps',()=>{
  const {checks} = parse(read('backend-ci.yml')).jobs;
  const steps = backendChecksAtBase(checks, backendChecksBeforeMatrix());
  stepsWithoutAuthorityPgGates(steps,'backend-ci.yml');
  for(const expected of authorityPgSteps) {
    for(const [label,mutate] of [
      ['missing',copy=>copy.splice(copy.findIndex(step=>step.name===expected.name),1)],
      ['duplicated',copy=>copy.push(structuredClone(expected))],
      ['changed command',copy=>{copy.find(step=>step.name===expected.name).run+=' || true';}],
      ['skipped',copy=>{copy.find(step=>step.name===expected.name).if=false;}],
      ['continue-on-error',copy=>{copy.find(step=>step.name===expected.name)['continue-on-error']=true;}],
      ['renamed',copy=>{copy.find(step=>step.name===expected.name).name='bypassed';}],
      ['foreign env',copy=>{copy.find(step=>step.name===expected.name).env={DATABASE_URL:'foreign'};}],
    ]) {
      const copy=structuredClone(steps);mutate(copy);
      assert.throws(()=>stepsWithoutAuthorityPgGates(copy,'negative control'),`${expected.name}: ${label}`);
    }
  }
  const early=structuredClone(steps),index=early.findIndex(step=>step.name===authorityPgSteps[1].name);
  early.unshift(early.splice(index,1)[0]);
  assert.throws(()=>stepsWithoutAuthorityPgGates(early,'negative control'),'real PostgreSQL must follow install');
});

function mobileChecksStepsAtBase(job, baseSteps) {
  const {steps, ...controls} = job;
  assert.deepEqual(controls, {
    name: 'mobile checks (${{ matrix.lane }})',
    needs: 'impact',
    if: "needs.impact.outputs.mobile == 'true'",
    'timeout-minutes': 30,
    'runs-on': 'ubuntu-latest',
    strategy: {'fail-fast': false, matrix: {lane: ['static', 'build']}},
  }, 'mobile checks: exact matrix and job controls');

  const afterInstall = lane => `\${{ !cancelled() && steps.install.outcome == 'success' && matrix.lane == '${lane}' }}`;
  const unitIndex = baseSteps.findIndex(step => step.name === 'Unit tests');
  assert.ok(unitIndex >= 0, 'mobile checks: unit tests exist in the base');
  const unitStep = baseSteps[unitIndex];
  assert.deepEqual(steps.slice(unitIndex, unitIndex + 2), [
    {...unitStep, name: 'Unit tests (2/2)', if: afterInstall('static'), run: `${unitStep.run} --shard=2/2`},
    {...unitStep, name: 'Unit tests (1/2)', if: "matrix.lane == 'build'", run: `${unitStep.run} --shard=1/2`},
  ], 'mobile checks: both Jest shards have exact predicates, commands, and env');

  const staticSteps = ['Type check', 'Type check shared package', 'Lint', 'data-component re-entry guard',
    'UI architecture gate', 'e2e copy drift gate'];
  const projected = [...steps.slice(0, unitIndex), unitStep, ...steps.slice(unitIndex + 2)].map(step => {
    if (step.name === 'Install dependencies') {
      const {id, ...baseStep} = step;
      assert.equal(id, 'install', 'mobile checks: the frozen install provides the outcome for subsequent checks');
      return baseStep;
    }
    const expected = step.name === 'Build' ? afterInstall('build')
      : staticSteps.includes(step.name) ? "matrix.lane == 'static'" : undefined;
    if (expected === undefined) return step;
    const {if: predicate, ...baseStep} = step;
    assert.equal(predicate, expected, `mobile checks: exact predicate for ${step.name}`);
    return baseStep;
  });
  assert.deepEqual(projected, baseSteps, 'mobile checks: preserve all setup and application step commands and env');
  return projected;
}

test('mobile checks project to the historical steps and reject changes outside the matrix contract', async t => {
  const job = parse(read('mobile-ci.yml')).jobs.checks;
  const baseSteps = parse(old('mobile-ci.yml')).jobs.verify.steps;
  assert.deepEqual(mobileChecksStepsAtBase(job, baseSteps), baseSteps);

  const step = (job, name) => job.steps.find(step => step.name === name);
  const removeStep = (job, name) => job.steps.splice(job.steps.findIndex(step => step.name === name), 1);
  for (const [label, mutate] of [
    ['missing matrix lane', job => job.strategy.matrix.lane.pop()],
    ['excluded matrix lane', job => {job.strategy.matrix.exclude = [{lane: 'static'}];}],
    ['enabled fail-fast', job => {job.strategy['fail-fast'] = true;}],
    ['job continue-on-error', job => {job['continue-on-error'] = true;}],
    ['job env added', job => {job.env = {CI: false};}],
    ['shallow checkout', job => {job.steps[0].with['fetch-depth'] = 1;}],
    ['conditional setup', job => {step(job, 'Install dependencies').if = "matrix.lane == 'static'";}],
    ['missing install outcome id', job => {delete step(job, 'Install dependencies').id;}],
    ['duplicate setup', job => job.steps.splice(3, 0, structuredClone(step(job, 'Setup pnpm')))],
    ['missing shared type check', job => removeStep(job, 'Type check shared package')],
    ['static lane predicate changed', job => {step(job, 'Lint').if = "matrix.lane == 'build'";}],
    ['copy drift command changed', job => {step(job, 'e2e copy drift gate').run = 'true';}],
    ['static gate env added', job => {step(job, 'Lint').env = {CI: false};}],
    ['build paired with the wrong lane', job => {step(job, 'Build').if = step(job, 'Build').if.replace("'build'", "'static'");}],
    ['build before its shard', job => job.steps.splice(-2, 2, step(job, 'Build'), step(job, 'Unit tests (1/2)'))],
    ['build skipped after Jest failure', job => {step(job, 'Build').if = "matrix.lane == 'build'";}],
    ['build can run after cancellation', job => {step(job, 'Build').if = step(job, 'Build').if.replace('!cancelled()', 'always()');}],
    ['build can run without a successful install', job => {step(job, 'Build').if = step(job, 'Build').if.replace("steps.install.outcome == 'success' && ", '');}],
    ['build command changed', job => {step(job, 'Build').run = 'true';}],
    ['build env removed', job => {delete step(job, 'Build').env;}],
    ['missing first Jest step', job => removeStep(job, 'Unit tests (1/2)')],
    ['missing second Jest step', job => removeStep(job, 'Unit tests (2/2)')],
    ['first Jest shard paired with the wrong lane', job => {step(job, 'Unit tests (1/2)').if = "matrix.lane == 'static'";}],
    ['second Jest shard paired with the wrong lane', job => {step(job, 'Unit tests (2/2)').if = step(job, 'Unit tests (2/2)').if.replace("'static'", "'build'");}],
    ['second Jest shard skipped after static failure', job => {step(job, 'Unit tests (2/2)').if = "matrix.lane == 'static'";}],
    ['second Jest shard can run after cancellation', job => {step(job, 'Unit tests (2/2)').if = step(job, 'Unit tests (2/2)').if.replace('!cancelled()', 'always()');}],
    ['second Jest shard can run without a successful install', job => {step(job, 'Unit tests (2/2)').if = step(job, 'Unit tests (2/2)').if.replace("steps.install.outcome == 'success' && ", '');}],
    ['Jest shard command duplicated', job => {step(job, 'Unit tests (2/2)').run = step(job, 'Unit tests (1/2)').run;}],
    ['Jest env removed', job => {delete step(job, 'Unit tests (1/2)').env;}],
    ['step continue-on-error', job => {step(job, 'Unit tests (2/2)')['continue-on-error'] = true;}],
  ]) {
    await t.test(label, () => {
      const copy = structuredClone(job);
      mutate(copy);
      assert.throws(() => mobileChecksStepsAtBase(copy, baseSteps), {code: 'ERR_ASSERTION'});
    });
  }
});
