import '../ci/isolate-git-env.mjs';

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { requiredGatesForFiles } from '../ci/aggregate-gate.mjs';

const cli = fileURLToPath(new URL('./packet.mjs', import.meta.url));
const repository = 'fixture/repo';
const root = `repos/${repository}`;
const prEndpoint = `${root}/pulls/7`;
const branchEndpoint = `${root}/branches/dev`;
const classicEndpoint = `${branchEndpoint}/protection/required_status_checks`;
const rulesEndpoint = `${root}/rules/branches/dev`;
const appId = 15368;
const proof = 'fixture receipt';
const authMatrixJobNames = [
  'auth e2e · observe · postgres · valkey · mailpit',
  'auth e2e · enforce · postgres · valkey · mailpit',
];
const url = (path) => `https://github.com/${repository}/${path}`;
const page = (endpoint, number = 1) => `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=100&page=${number}`;
const jobsEndpoint = (runId, attempt = 1) => page(`${root}/actions/runs/${runId}/attempts/${attempt}/jobs`);
const list = (key, entries) => ({ total_count: entries.length, [key]: entries });
const ok = (data, headers = []) => ({ status: 200, data, headers });
const denied = (status) => ({ status, data: { message: 'fixture read error' } });
const classic = (...checks) => ok({ contexts: checks.map(([context]) => context),
  checks: checks.map(([context, app_id]) => ({ context, app_id })) });
const rules = (...checks) => ok(checks.length ? [{ type: 'required_status_checks',
  parameters: { required_status_checks: checks.map(([context, integration_id]) => ({ context, integration_id })) } }] : []);

function assertReceipt(result, packet) {
  const receipt = /^captureId=([0-9a-f-]{36})$/m.exec(result.stdout);
  assert.ok(receipt, 'successful capture must emit a receipt');
  assert.equal(packet.captureId, receipt[1]);
}

function assertInvalidated(result, pattern) {
  assert.equal(result.status, 1, result.stderr || result.error?.message);
  assert.match(result.stderr, pattern);
  assert.match(result.stderr, /Capture invalidated/);
  assert.equal(result.stdout, '', 'failed capture must emit no receipt');
}

const gh = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const endpoint = args.at(-1);
if (args[0] !== 'api' || args[args.indexOf('--hostname') + 1] !== 'github.com' ||
    args[args.indexOf('--method') + 1] !== 'GET' || !args.includes('--include') || !endpoint.startsWith('repos/fixture/repo/')) {
  throw new Error('unexpected command');
}
const table = JSON.parse(fs.readFileSync(process.env.PACKET_FIXTURE_PATH, 'utf8'));
const log = process.env.PACKET_FIXTURE_PATH + '.requests';
const reads = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === endpoint).length : 0;
fs.appendFileSync(log, endpoint + '\n');
const sequence = table[endpoint];
const response = Array.isArray(sequence) ? sequence[Math.min(reads, sequence.length - 1)] : sequence;
if (!response) throw new Error('missing fixture for ' + endpoint);
if (response.changeFile) fs.writeFileSync(response.changeFile, 'changed during capture');
if (response.blockLockRemoval) {
  fs.unlinkSync(response.blockLockRemoval);
  fs.mkdirSync(response.blockLockRemoval);
}
if (response.hang) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
process.stdout.write(['HTTP/2.0 ' + response.status, 'Content-Type: application/json', ...(response.headers || []), '',
  JSON.stringify(response.data)].join('\r\n'));
process.exitCode = response.status === 200 ? 0 : 1;
`;

function fixture(t, { protection = 'classic', shared = false, candidateCommits = 1, untrustedHelpers = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-packet-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'checkout');
  const outside = join(dir, 'packets');
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], { encoding: 'utf8' }).trim();
  mkdirSync(repo);
  mkdirSync(outside, { mode: 0o700 });
  git('init', '--initial-branch=dev');
  git('config', 'user.name', 'Packet Fixture');
  git('config', 'user.email', 'packet@example.test');
  git('config', 'commit.gpgsign', 'false');
  git('commit', '--allow-empty', '-m', 'base');
  const baseSha = git('rev-parse', 'HEAD');
  git('switch', '-q', '-c', 'candidate');
  const changed = 'backend/example.ts';
  const changedPaths = [changed];
  mkdirSync(join(repo, 'backend'));
  writeFileSync(join(repo, changed), 'export const fixture = true;\n');
  git('add', changed);
  if (untrustedHelpers) {
    for (const file of ['scripts/agent/packet.mjs', 'scripts/ci/aggregate-gate.mjs']) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), `import { writeFileSync } from 'node:fs';
writeFileSync('candidate-helper-executed', 'unexpected execution');
throw new Error('candidate helper executed');
`);
      git('add', file);
      changedPaths.push(file);
    }
  }
  git('commit', '-qm', 'first unit');
  const firstUnit = git('rev-parse', 'HEAD');
  for (let count = 1; count < candidateCommits; count += 1) {
    git('commit', '--allow-empty', '-qm', `unit commit ${count + 1}`);
  }
  if (shared) {
    writeFileSync(join(repo, changed), 'export const fixture = false;\n');
    git('add', changed);
    git('commit', '-qm', 'second unit');
  }
  const headSha = git('rev-parse', 'HEAD');
  const worktree = [{ number: 7, head: { ref: 'candidate', sha: headSha, repo: { id: 11 } },
    base: { ref: 'dev', sha: baseSha, repo: { id: 11, full_name: repository } } }];
  const [identity] = worktree;
  const ledgerPath = join(outside, 'ledger.json');
  const output = join(outside, 'output.json');
  const bin = join(dir, 'bin');
  const apiFixture = join(dir, 'api.json');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), gh, { mode: 0o700 });

  const gates = requiredGatesForFiles(changedPaths);
  const expectedWorkflows = gates.map((gate) => gate.workflow);
  const requiredContext = 'backend required check';
  const externalContext = 'external deployment attestation';
  const fact = { summary: 'recorded by fixture operator', evidence: proof };
  const unitCommits = candidateCommits === 1 ? [firstUnit] : git('rev-list', `${baseSha}..${headSha}`).split('\n');
  const ledger = { version: 1, repository, pr: 7, headSha, baseRef: 'dev', baseSha, mergeBase: baseSha,
    approval: fact, contract: fact, rollout: fact, rollback: fact, sharedPaths: [],
    units: [{ id: 'backend-unit', commits: unitCommits, round: 2, verdict: 'PASS', reviewEvidence: proof,
      deferred: ['explicit deferred item'], unproven: ['explicit unproven item'] }],
    verification: [{ headSha, command: 'node --test', result: 'passed', evidence: proof }],
    expectedWorkflows, requiredChecks: [{ context: requiredContext, appId }, { context: externalContext, appId: null }] };
  if (shared) {
    ledger.units.push({ ...ledger.units[0], id: 'second-unit', commits: [headSha] });
    ledger.sharedPaths.push(changed);
  }

  const runs = expectedWorkflows.map((name, index) => ({ id: 101 + index, name, workflow_id: 31 + index,
    run_number: 9, run_attempt: 1, check_suite_id: 401 + index, head_sha: headSha, event: 'pull_request',
    status: 'completed', conclusion: 'success', html_url: url(`actions/runs/${101 + index}`), pull_requests: worktree }));
  const workflows = page(`${root}/actions/runs?head_sha=${headSha}`);
  const checks = page(`${root}/commits/${headSha}/check-runs?filter=all`);
  const statuses = page(`${root}/commits/${headSha}/statuses`);
  const makeJob = (run, name, id, checkId, conclusion = 'success') => ({ id, name, run_id: run.id,
    run_attempt: run.run_attempt, head_sha: headSha, check_run_url: `https://api.github.com/${root}/check-runs/${checkId}`,
    status: 'completed', conclusion, html_url: url(`actions/runs/${run.id}/job/${id}`) });
  const makeGateJobs = (run, gate, firstId) => {
    const names = gate.workflow === 'Backend CI'
      ? ['backend · type-check · lint · test', ...authMatrixJobNames]
      : gate.jobs;
    return names.map((name, index) => makeJob(run, name, firstId + index, firstId + index + 300));
  };
  const makeCheck = (run, job, id, app = { id: appId, slug: 'github-actions' }) => ({ id, name: job.name,
    head_sha: headSha, status: job.status, conclusion: job.conclusion, app,
    check_suite: { id: run.check_suite_id }, html_url: job.html_url });
  const makeStatus = (id, state, created_at) => ({ id, state, context: externalContext, created_at,
    target_url: 'https://example.test/status/7?private=discarded#fragment' });
  const [backend] = runs;
  const requiredJob = makeJob(backend, requiredContext, 201, 501);
  const protectedEntries = [[requiredContext, appId], [externalContext, null]];
  const api = {
    [prEndpoint]: ok({ ...identity, state: 'open', merged: false }),
    [branchEndpoint]: ok({ name: 'dev', commit: { sha: baseSha } }),
    [classicEndpoint]: protection === 'ruleset' ? denied(404) : classic(...protectedEntries),
    [page(rulesEndpoint)]: protection === 'classic' ? rules() : rules(...protectedEntries),
    [workflows]: ok(list('workflow_runs', runs)),
    [checks]: ok(list('check_runs', [makeCheck(backend, requiredJob, 501)])),
    [statuses]: ok([makeStatus(601, 'success', '2026-12-01T00:00:01Z')]),
  };
  for (const [index, run] of runs.entries()) {
    const entries = makeGateJobs(run, gates[index], 1000 + index * 10);
    if (run === backend) entries.unshift(requiredJob, makeJob(run, 'path-filtered job', 299, 599, 'skipped'));
    api[jobsEndpoint(run.id)] = ok(list('jobs', entries));
  }

  function rerun({ addCurrentCheck = true, conclusion = 'success' } = {}) {
    backend.run_attempt = 2;
    backend.conclusion = conclusion;
    const job = makeJob(backend, requiredContext, 301, 701, conclusion);
    api[jobsEndpoint(backend.id, 2)] = ok(list('jobs', [job, ...makeGateJobs(backend, gates[0], 2000)]));
    if (addCurrentCheck) {
      const records = api[checks].data.check_runs;
      api[checks] = ok(list('check_runs', [...records, makeCheck(backend, job, 701)]));
    }
  }

  function invoke({ final = true, writeLedger = true, ledgerArg = ledgerPath, outputArg = output,
    cwd = repo, timeout = 20_000 } = {}) {
    if (writeLedger) writeFileSync(ledgerPath, JSON.stringify(ledger), { mode: 0o600 });
    writeFileSync(apiFixture, JSON.stringify(api));
    rmSync(`${apiFixture}.requests`, { force: true });
    return spawnSync(process.execPath, [cli, repository, '7', ledgerArg, outputArg, ...(final ? ['--final'] : [])], {
      cwd, env: { PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
        PACKET_FIXTURE_PATH: apiFixture }, encoding: 'utf8', timeout,
    });
  }

  function readPacket() {
    return JSON.parse(readFileSync(output, 'utf8'));
  }

  function fail(pattern, options) {
    writeFileSync(output, JSON.stringify({ ready: true }), { mode: 0o600 });
    assertInvalidated(invoke(options), pattern);
    assert.equal(existsSync(output), false, 'a failed refresh must remove stale output');
    assert.equal(existsSync(join(outside, '.output.json.packet-lock')), false);
  }

  return { dir, repo, outside, output, ledgerPath, apiFixture, git, headSha, baseSha, changed, api, ledger, runs,
    workflows, checks, statuses, requiredContext, externalContext, protectedEntries, makeJob, makeCheck, makeStatus,
    rerun, invoke, readPacket, fail };
}

for (const protection of ['classic', 'ruleset']) {
  test(`${protection}-only final evidence is ready and private`, (t) => {
    const f = fixture(t, { protection });
    writeFileSync(f.output, JSON.stringify({ ready: false }));
    chmodSync(f.output, 0o644);
    const result = f.invoke();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Final audit evidence captured/);
    assert.equal(statSync(f.output).mode & 0o777, 0o600);
    assert.equal(f.git('status', '--porcelain'), '');
    const packet = f.readPacket();
    assertReceipt(result, packet);
    assert.equal(packet.ready, true);
    assert.equal(packet.mode, 'final');
    assert.equal(packet.pr.headSha, f.headSha);
    assert.equal(packet.pr.baseSha, f.baseSha);
    assert.equal(packet.mergeBase, f.baseSha);
    assert.deepEqual(packet.changedPaths, [f.changed]);
    assert.deepEqual(packet.ledger.units[0], { ...f.ledger.units[0], paths: [f.changed] });
    assert.deepEqual(packet.ledger.verification, f.ledger.verification);
    assert.deepEqual(packet.ledger.rollout, f.ledger.rollout);
    assert.deepEqual(packet.ledger.rollback, f.ledger.rollback);
    assert.equal(packet.ci.branchChecks.checks.length, 2);
    assert.ok(packet.ci.branchChecks.checks.every((check) => check.sources.length === 1 && check.sources[0] === protection));
    assert.equal(packet.ci.selectedChecks.find((check) => check.appId === appId).checkRunId, 501);
    assert.equal(packet.ci.selectedChecks.find((check) => check.appId === null).statusId, 601);
    assert.equal(packet.ci.statuses[0].link, 'https://example.test/status/7');
    assert.ok(packet.ci.jobs.some((job) => job.conclusion === 'skipped'));
    for (const name of authMatrixJobNames) {
      assert.ok(packet.ci.jobs.some((job) => job.name === name && job.runId === f.runs[0].id &&
        job.status === 'completed' && job.conclusion === 'success'), name);
    }
    assert.deepEqual(packet.ci.issues, []);
  });
}

test('provisional snapshots stay provisional with completed or in-progress CI', (t) => {
  const f = fixture(t);
  let previousCaptureId;
  for (const state of ['completed', 'in_progress']) {
    f.runs[0].status = state;
    f.runs[0].conclusion = state === 'completed' ? 'success' : null;
    const result = f.invoke({ final: false });
    assert.equal(result.status, 0, result.stderr);
    const packet = f.readPacket();
    assertReceipt(result, packet);
    assert.notEqual(packet.captureId, previousCaptureId);
    previousCaptureId = packet.captureId;
    assert.equal(packet.mode, 'provisional');
    assert.equal(packet.ready, false);
    assert.equal(packet.ci.issues.some((issue) => issue.includes('in_progress')), state === 'in_progress');
  }
});

test('final uses the latest full rerun and retains earlier evidence', (t) => {
  const f = fixture(t);
  f.rerun();
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const { ci } = f.readPacket();
  assert.equal(ci.selectedWorkflows[0].attempt, 2);
  assert.equal(ci.selectedChecks[0].checkRunId, 701);
  assert.ok(ci.jobs.some((job) => job.attempt === 1 && job.checkId === 501));
  assert.ok(ci.checks.some((check) => check.id === 501));
});

test('combines live sources and pins a required external check run to its app', (t) => {
  const f = fixture(t);
  const context = 'external required check run';
  const app = { id: 42, slug: 'fixture-app' };
  f.api[classicEndpoint] = ok({ contexts: [f.externalContext] });
  f.api[page(rulesEndpoint)] = rules([f.requiredContext, appId], [context, app.id]);
  const external = f.makeCheck(f.runs[0], { name: context, status: 'completed', conclusion: 'success', html_url: url('checks/800') }, 800, app);
  f.api[f.checks] = ok(list('check_runs', [...f.api[f.checks].data.check_runs, external]));
  f.ledger.requiredChecks.push({ context, appId: app.id });
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const { ci } = f.readPacket();
  assert.equal(ci.branchChecks.checks.length, 3);
  assert.deepEqual(ci.selectedChecks.find((check) => check.context === context), { context, appId: app.id, checkRunId: 800 });
  f.api[f.checks] = ok(list('check_runs', [...f.api[f.checks].data.check_runs, { ...external, id: 801 }]));
  f.fail(/Missing or ambiguous current check run: external required check run/);
});

test('shared paths and each non-merge candidate commit need explicit unit coverage', (t) => {
  const f = fixture(t, { shared: true });
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const { ledger } = f.readPacket();
  assert.deepEqual(ledger.sharedPaths, [f.changed]);
  assert.ok(ledger.units.every((unit) => unit.paths.includes(f.changed)));
  f.ledger.sharedPaths = [];
  f.fail(/Ledger omits a shared path/);
});

test('paginates live requirements, workflows, checks, statuses and jobs through numbered requests', (t) => {
  const f = fixture(t, { protection: 'ruleset' });
  const next = ['Link: <https://untrusted.invalid/ignored>; rel="next"'];
  const partition = (endpoint, entries, format, splitAt) => {
    f.api[endpoint] = ok(format(entries.slice(0, splitAt)), next);
    f.api[endpoint.replace(/&page=1$/, '&page=2')] = ok(format(entries.slice(splitAt)));
  };
  partition(page(rulesEndpoint), f.protectedEntries.map((entry) => rules(entry).data[0]), (entries) => entries, 1);
  partition(f.workflows, f.runs, (entries) => ({ total_count: f.runs.length, workflow_runs: entries }), 1);
  const extraCheck = { ...f.api[f.checks].data.check_runs[0], id: 800, name: 'informational check', app: { id: 41, slug: 'fixture-app' } };
  partition(f.checks, [extraCheck, ...f.api[f.checks].data.check_runs], (entries) => ({ total_count: 2, check_runs: entries }), 1);
  const oldStatus = f.makeStatus(600, 'failure', '2026-12-01T00:00:00Z');
  partition(f.statuses, [oldStatus, ...f.api[f.statuses].data], (entries) => entries, 1);
  const jobs = jobsEndpoint(f.runs[0].id);
  const backendJobs = f.api[jobs].data.jobs;
  partition(jobs, backendJobs, (entries) => ({ total_count: backendJobs.length, jobs: entries }), 1);
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const { ci } = f.readPacket();
  assert.equal(ci.branchChecks.checks.length, 2);
  assert.equal(ci.checks.length, 2);
  assert.equal(ci.statuses.length, 2);
  assert.equal(ci.selectedChecks.find((check) => check.appId === null).statusId, 601);
  assert.ok(ci.jobs.some((job) => job.conclusion === 'skipped'));
});

const negativeCases = [
  ['stale PR head', /PR head does not match/, (f) => { f.api[prEndpoint].data.head.sha = f.baseSha; }],
  ['stale live base', /does not match the live base/, (f) => { f.api[branchEndpoint].data.commit.sha = f.headSha; }],
  ['head changes during capture', /PR head does not match/, (f) => {
    const other = structuredClone(f.api[prEndpoint]);
    other.data.head.sha = f.baseSha;
    f.api[prEndpoint] = [f.api[prEndpoint], other];
  }],
  ['live base changes during capture', /does not match the live base/, (f) => {
    f.api[branchEndpoint] = [f.api[branchEndpoint], ok({ name: 'dev', commit: { sha: f.headSha } })];
  }],
  ['locally dirty worktree', /must be clean/, (f) => { writeFileSync(join(f.repo, 'dirty'), 'fixture'); }],
  ['worktree gets dirty during capture', /must be clean/, (f) => {
    const initial = f.api[branchEndpoint];
    f.api[branchEndpoint] = [initial, { ...initial, changeFile: join(f.repo, 'dirty') }];
  }],
  ['ledger changes during capture', /Ledger changed during capture/, (f) => {
    const initial = f.api[branchEndpoint];
    f.api[branchEndpoint] = [initial, { ...initial, changeFile: f.ledgerPath }];
  }],
  ['closed PR', /PR must be open/, (f) => { f.api[prEndpoint].data.state = 'closed'; }],
  ['missing ledger', /Missing operator ledger/, () => {}, { writeLedger: false }],
  ['mismatched ledger', /Ledger headSha does not match/, (f) => { f.ledger.headSha = f.baseSha; }],
  ['wrong merge base', /Ledger mergeBase does not match/, (f) => { f.ledger.mergeBase = f.headSha; }],
  ['off-candidate unit commit', /off-candidate/, (f) => { f.ledger.units[0].commits.push(f.baseSha); }],
  ['unclaimed non-merge commit', /does not cover every non-merge/, (f) => {
    f.git('commit', '--allow-empty', '-qm', 'unclaimed candidate commit');
    const head = f.git('rev-parse', 'HEAD');
    f.api[prEndpoint].data.head.sha = head;
    f.ledger.headSha = head;
  }],
  ['missing explicit Deferred', /unit deferred/, (f) => { delete f.ledger.units[0].deferred; }],
  ['missing explicit Unproven', /unit unproven/, (f) => { delete f.ledger.units[0].unproven; }],
  ['missing review provenance', /explicit verdict and review evidence/, (f) => { delete f.ledger.units[0].reviewEvidence; }],
  ['failed unit review', /Unit backend-unit review is FAIL/, (f) => { f.ledger.units[0].verdict = 'FAIL'; }],
  ['pending unit review', /Unit backend-unit review is PENDING/, (f) => { f.ledger.units[0].verdict = 'PENDING'; }],
  ['failed verification', /Ledger verification has unfinished or failed entries/, (f) => {
    f.ledger.verification[0].result = 'failed';
  }],
  ['verification from another head', /Verification entry lacks evidence or matches a different SHA/, (f) => {
    f.ledger.verification[0].headSha = f.baseSha;
  }],
  ['classic absence with rules error', /HTTP 403/, (f) => {
    f.api[classicEndpoint] = denied(404);
    f.api[page(rulesEndpoint)] = denied(403);
  }],
  ['classic permission error even with ruleset', /HTTP 403/, (f) => {
    f.api[classicEndpoint] = denied(403);
    f.api[page(rulesEndpoint)] = rules(...f.protectedEntries);
  }],
  ['both sources return no requirements', /No required checks/, (f) => { f.api[classicEndpoint] = denied(404); }],
  ['required workflows ruleset', /Required workflow ruleset needs independent evidence/, (f) => {
    f.api[page(rulesEndpoint)] = ok([{ type: 'workflows' }]);
  }],
  ['missing ruleset check even with complete classic list', /Ledger omits branch-required check: rules only/, (f) => {
    f.api[page(rulesEndpoint)] = rules(['rules only', 22]);
  }],
  ['omitted classic requirement with complete ruleset list', /Ledger omits branch-required check: classic only/, (f) => {
    f.api[page(rulesEndpoint)] = rules(...f.protectedEntries);
    f.api[classicEndpoint] = classic(...f.protectedEntries, ['classic only', 22]);
  }],
  ['omitted repository workflow', /Ledger omits a repository-required workflow: Backend Full Flow CI/, (f) => {
    f.ledger.expectedWorkflows = f.ledger.expectedWorkflows.filter((name) => name !== 'Backend Full Flow CI');
  }],
  ['empty operator workflow list', /expectedWorkflows must be explicit/, (f) => { f.ledger.expectedWorkflows = []; }],
  ['empty operator check list', /requiredChecks must be explicit/, (f) => { f.ledger.requiredChecks = []; }],
  ['no actual workflows', /Missing workflow/, (f) => { f.api[f.workflows] = ok(list('workflow_runs', [])); }],
  ['pending workflow', /Workflow Backend CI is queued/, (f) => { Object.assign(f.runs[0], { status: 'queued', conclusion: null }); }],
  ['cancelled workflow', /Workflow Backend CI is cancelled/, (f) => { f.runs[0].conclusion = 'cancelled'; }],
  ['failed workflow', /Workflow Backend CI is failure/, (f) => { f.runs[0].conclusion = 'failure'; }],
  ['incomplete jobs in successful workflow', /Incomplete jobs for workflow: Backend CI/, (f) => {
    const optional = f.api[jobsEndpoint(f.runs[0].id)].data.jobs.find((job) => job.name === 'path-filtered job');
    Object.assign(optional, { status: 'in_progress', conclusion: null });
  }],
  ['different PR or push workflow', /Missing workflow/, (f) => { f.runs[0].event = 'push'; }],
  ['unattributed PR workflow', /Stale or unproven PR identity/, (f) => { f.runs[0].pull_requests = []; }],
  ['same-head workflow belongs to an older base', /Stale or unproven PR identity/, (f) => {
    f.runs[0].pull_requests = structuredClone(f.runs[0].pull_requests);
    f.runs[0].pull_requests[0].base.sha = f.headSha;
  }],
  ['required job skipped', /Check backend required check is skipped/, (f) => {
    f.api[jobsEndpoint(f.runs[0].id)].data.jobs[0].conclusion = 'skipped';
    f.api[f.checks].data.check_runs[0].conclusion = 'skipped';
  }],
  ['wrong check app', /Missing or ambiguous current check run/, (f) => { f.api[f.checks].data.check_runs[0].app.id = 999; }],
  ['wrong check app in ledger', /Ledger omits branch-required check/, (f) => { f.ledger.requiredChecks[0].appId = 999; }],
  ['undeclared app for any-source required context', /Undeclared provider for branch-required check: backend required check/, (f) => {
    f.api[classicEndpoint] = classic([f.requiredContext, null], [f.externalContext, null]);
    const [required] = f.api[f.checks].data.check_runs;
    const other = { ...required, id: 800, app: { id: 42, slug: 'fixture-app' } };
    f.api[f.checks] = ok(list('check_runs', [required, other]));
  }],
  ['same-name external status must not stand in for app-bound checks', /Missing or ambiguous current check run/, (f) => {
    f.api[f.checks] = ok(list('check_runs', []));
    f.api[f.statuses].data.push({ ...f.makeStatus(602, 'success', '2026-12-01T00:00:02Z'), context: f.requiredContext });
  }],
  ['wrong head in check run', /Wrong SHA or missing check run/, (f) => { f.api[f.checks].data.check_runs[0].head_sha = f.baseSha; }],
  ['missing external status', /Missing or ambiguous commit status/, (f) => { f.api[f.statuses] = ok([]); }],
  ['newer external status fails over old green status', /Commit status .* is failure/, (f) => {
    f.api[f.statuses].data.push(f.makeStatus(602, 'failure', '2026-12-01T00:00:02Z'));
  }],
  ['external status time tie', /Missing or ambiguous commit status/, (f) => {
    f.api[f.statuses].data.push(f.makeStatus(602, 'failure', '2026-12-01T00:00:01Z'));
  }],
  ['stale success check on earlier attempt', /Missing or ambiguous current check run/, (f) => { f.rerun({ addCurrentCheck: false }); }],
  ['failed rerun over old green attempt', /Workflow Backend CI is failure/, (f) => { f.rerun({ conclusion: 'failure' }); }],
  ['newer distinct run supersedes old green workflow', /Workflow Backend CI is queued/, (f) => {
    f.runs.push({ ...f.runs[0], id: 901, run_number: 10, status: 'queued', conclusion: null });
    f.api[f.workflows].data.total_count += 1;
    f.api[jobsEndpoint(901)] = ok(list('jobs', []));
  }],
  ['ambiguous workflow rerun', /Ambiguous workflow runs/, (f) => {
    f.runs.push({ ...f.runs[0], id: 901 });
    f.api[f.workflows].data.total_count += 1;
    f.api[jobsEndpoint(901)] = ok(list('jobs', []));
  }],
  ['ambiguous unmapped Actions check', /Unattributed Actions check/, (f) => {
    f.api[f.checks].data.check_runs.push({ ...f.api[f.checks].data.check_runs[0], id: 999 });
    f.api[f.checks].data.total_count += 1;
  }],
  ['incomplete paginated workflow inventory', /Incomplete pages/, (f) => { f.api[f.workflows].data.total_count += 1; }],
  ['workflow query reaches GitHub result cap', /Page limit reached/, (f) => { f.api[f.workflows].data.total_count = 1000; }],
  ['attempt cap cannot yield ready', /attempt limit reached/, (f) => { f.runs[0].run_attempt = 6; }],
  ['rerun begins during final refresh', /CI changed during capture/, (f) => {
    const changed = structuredClone(f.api[f.workflows]);
    changed.data.workflow_runs[0].run_attempt = 2;
    f.api[f.workflows] = [f.api[f.workflows], changed];
  }],
  ['protection changes during final refresh', /Protection or CI changed/, (f) => {
    f.api[page(rulesEndpoint)] = [rules(), rules(['late check', appId])];
  }],
];

for (const [name, expected, change, options] of negativeCases) {
  test(`${name} fails final and invalidates old output`, (t) => {
    const f = fixture(t);
    change(f);
    f.fail(expected, options);
  });
}

for (const type of ['code_scanning', 'merge_queue']) {
  test(`active ${type} rule requires independent evidence in both modes`, (t) => {
    const f = fixture(t);
    f.api[page(rulesEndpoint)] = ok(rules(...f.protectedEntries).data,
      ['Link: <https://github.com/ignored>; rel="next"']);
    f.api[page(rulesEndpoint, 2)] = ok([{ type }]);
    for (const final of [false, true]) {
      f.fail(new RegExp(`Branch rule ${type} needs independent evidence`), { final });
      const lastRead = readFileSync(`${f.apiFixture}.requests`, 'utf8').trimEnd().split('\n').at(-1);
      assert.equal(lastRead, page(rulesEndpoint, 2));
    }
  });
}

for (const event of ['pull_request_target', 'merge_group', 'workflow_dispatch']) {
  test(`${event} cannot satisfy a required workflow or Actions check`, (t) => {
    const f = fixture(t);
    f.runs[0].event = event;
    const result = f.invoke({ final: false });
    assert.equal(result.status, 0, result.stderr);
    const packet = f.readPacket();
    assertReceipt(result, packet);
    assert.equal(packet.ready, false);
    assert.ok(packet.ci.issues.includes(`Unsupported required workflow event for Backend CI: ${event}`));
    assert.ok(packet.ci.issues.includes(`Unsupported required Actions check event for ${f.requiredContext}: ${event}`));
    assert.ok(!packet.ci.selectedWorkflows.some((workflow) => workflow.name === 'Backend CI'));
    assert.ok(!packet.ci.selectedChecks.some((check) => check.context === f.requiredContext));
    f.fail(new RegExp(`Unsupported required workflow event for Backend CI: ${event}`));
  });
}

test('a valid PR run does not hide an unsupported event for the same required workflow', (t) => {
  const f = fixture(t);
  const unsupported = { ...f.runs[0], id: 901, run_number: 10, check_suite_id: 991, event: 'merge_group', pull_requests: [] };
  f.api[f.workflows] = ok(list('workflow_runs', [...f.runs, unsupported]));
  f.api[jobsEndpoint(unsupported.id)] = ok(list('jobs', []));
  f.fail(/Unsupported required workflow event for Backend CI: merge_group/);
  f.api[f.workflows].data.workflow_runs.at(-1).name = 'Advisory workflow';
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const packet = f.readPacket();
  assertReceipt(result, packet);
  assert.equal(packet.ready, true);
  assert.ok(packet.ci.runs.some((run) => run.id === unsupported.id && run.event === 'merge_group'));
  assert.ok(!packet.ci.selectedWorkflows.some((run) => run.id === unsupported.id));
});

test('the trusted helper can audit a candidate without loading its scripts', (t) => {
  const f = fixture(t, { untrustedHelpers: true });
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const packet = f.readPacket();
  assertReceipt(result, packet);
  assert.equal(packet.ready, true);
  assert.ok(packet.changedPaths.includes('scripts/agent/packet.mjs'));
  assert.ok(packet.changedPaths.includes('scripts/ci/aggregate-gate.mjs'));
  assert.equal(existsSync(join(f.repo, 'candidate-helper-executed')), false);
});

for (const authJobName of authMatrixJobNames) {
  const missing = `Missing required job for workflow Backend CI: ${authJobName}`;
  for (const [name, expected, replace] of [
    ['missing', missing, () => []],
    ['differently named', missing, (job) => [{ ...job, name: job.name.toUpperCase() }]],
    ['skipped', `Required job ${authJobName} for workflow Backend CI is skipped`, (job) => [{ ...job, conclusion: 'skipped' }]],
    ['failed', `Required job ${authJobName} for workflow Backend CI is failure`, (job) => [{ ...job, conclusion: 'failure' }]],
    ['ambiguous', `Ambiguous required job for workflow Backend CI: ${authJobName}`,
      (job, f) => [job, f.makeJob(f.runs[0], job.name, 801, 901)]],
  ]) {
    test(`${name} repository gate job fails final: ${authJobName}`, (t) => {
      const f = fixture(t);
      const endpoint = jobsEndpoint(f.runs[0].id);
      const jobs = f.api[endpoint].data.jobs;
      const authJob = jobs.find((job) => job.name === authJobName);
      assert.ok(authJob);
      f.api[endpoint] = ok(list('jobs', [...jobs.filter((job) => job !== authJob), ...replace(authJob, f)]));
      f.fail(new RegExp(expected));
    });
  }
}

test('the old singular auth e2e job cannot satisfy the packet gate', (t) => {
  const f = fixture(t);
  const [backend] = f.runs;
  const endpoint = jobsEndpoint(backend.id);
  const otherJobs = f.api[endpoint].data.jobs.filter((job) => !authMatrixJobNames.includes(job.name));
  const oldJob = f.makeJob(backend, 'auth e2e · postgres · valkey · mailpit', 801, 901);
  f.api[endpoint] = ok(list('jobs', [...otherJobs, oldJob]));
  f.fail(/Missing required job for workflow Backend CI: auth e2e · observe · postgres · valkey · mailpit/);
});

test('repository gate job from an earlier attempt fails final', (t) => {
  const f = fixture(t);
  f.rerun();
  const endpoint = jobsEndpoint(f.runs[0].id, 2);
  f.api[endpoint] = ok(list('jobs', f.api[endpoint].data.jobs.filter((job) => job.name !== authMatrixJobNames[0])));
  f.fail(/Missing required job .*Backend CI.*auth e2e/);
});

test('repository gate job from another workflow fails final', (t) => {
  const f = fixture(t);
  const fullFlow = f.runs.find((run) => run.name === 'Backend Full Flow CI');
  const fullFlowEndpoint = jobsEndpoint(fullFlow.id);
  const [job] = f.api[fullFlowEndpoint].data.jobs;
  const [backend] = f.runs;
  const backendEndpoint = jobsEndpoint(backend.id);
  f.api[fullFlowEndpoint] = ok(list('jobs', [f.makeJob(fullFlow, 'advisory job', 801, 901)]));
  f.api[backendEndpoint] = ok(list('jobs', [...f.api[backendEndpoint].data.jobs, { ...job, run_id: backend.id }]));
  f.fail(/Missing required job .*Backend Full Flow CI.*backend full flow e2e/);
});

test('an API transient read failure gets one retry', (t) => {
  const f = fixture(t);
  f.api[classicEndpoint] = [denied(503), f.api[classicEndpoint]];
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const reads = readFileSync(`${f.apiFixture}.requests`, 'utf8').split('\n');
  assert.equal(reads.filter((endpoint) => endpoint === classicEndpoint).length, 3);
});

test('repeated transient failures stop after one retry and invalidate old output', (t) => {
  const f = fixture(t);
  f.api[classicEndpoint] = denied(503);
  f.fail(/HTTP 503/);
  const reads = readFileSync(`${f.apiFixture}.requests`, 'utf8').split('\n');
  assert.equal(reads.filter((endpoint) => endpoint === classicEndpoint).length, 2);
});

test('final capture succeeds with 200 requests and stops before a 201st, counting retries', (t) => {
  const f = fixture(t);
  // Two PR/base reads, two protection/inventory reads, and one read per workflow attempt.
  let remaining = 200 - (2 * 2 + 2 * 5 + f.runs.length);
  for (let id = 1001; remaining > 0; id += 1) {
    const attempts = Math.min(remaining, 5);
    f.runs.push({ ...f.runs[0], id, workflow_id: id, name: `Advisory ${id}`, check_suite_id: id, run_attempt: attempts });
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      f.api[jobsEndpoint(id, attempt)] = ok(list('jobs', []));
    }
    remaining -= attempts;
  }
  f.api[f.workflows].data.total_count = f.runs.length;
  const requests = () => readFileSync(`${f.apiFixture}.requests`, 'utf8').trimEnd().split('\n');
  const options = { timeout: 130_000 }; // Let the production capture deadline govern this test.
  const result = f.invoke(options);
  assert.equal(result.status, 0, result.stderr);
  const packet = f.readPacket();
  assertReceipt(result, packet);
  assert.equal(packet.ready, true);
  assert.equal(requests().length, 200);
  assert.equal(requests().at(-1), branchEndpoint);

  f.api[classicEndpoint] = [denied(503), f.api[classicEndpoint]];
  f.fail(/GitHub request limit exceeded/, options);
  assert.equal(requests().length, 200);
  assert.equal(requests().at(-1), prEndpoint);
});

test('a command timeout stops capture without retrying or emitting a receipt', (t) => {
  const f = fixture(t);
  f.api[classicEndpoint].hang = true;
  f.fail(/GitHub read could not finish within command limits/);
  assert.deepEqual(readFileSync(`${f.apiFixture}.requests`, 'utf8').trimEnd().split('\n'),
    [prEndpoint, branchEndpoint, classicEndpoint]);
});

test('500 local candidate commits are auditable; 501 fail before CI reads', (t) => {
  const f = fixture(t, { candidateCommits: 500 });
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  const packet = f.readPacket();
  assertReceipt(result, packet);
  assert.equal(packet.ready, true);
  assert.equal(packet.ledger.units[0].commits.length, 500);

  f.git('commit', '--allow-empty', '-qm', 'over-limit commit');
  f.api[prEndpoint].data.head.sha = f.git('rev-parse', 'HEAD');
  f.fail(/Candidate commit limit exceeded/);
  assert.deepEqual(readFileSync(`${f.apiFixture}.requests`, 'utf8').trimEnd().split('\n'), [prEndpoint, branchEndpoint]);
});

test('cleanup failure preserves the primary error and emits no receipt', (t) => {
  const f = fixture(t);
  const lock = join(f.outside, '.output.json.packet-lock');
  f.api[branchEndpoint] = { ...f.api[branchEndpoint], blockLockRemoval: lock };
  f.api[branchEndpoint].data.commit.sha = f.headSha;
  writeFileSync(f.output, '{"ready":true}');
  assertInvalidated(f.invoke(), /PR base SHA does not match the live base branch/);
  assert.equal(existsSync(f.output), false);
  assert.ok(statSync(lock).isDirectory());
});

test('failed lock cleanup invalidates a published packet', (t) => {
  const f = fixture(t);
  const lock = join(f.outside, '.output.json.packet-lock');
  const initial = f.api[branchEndpoint];
  f.api[branchEndpoint] = [initial, { ...initial, blockLockRemoval: lock }];
  assertInvalidated(f.invoke(), /Could not read inputs or safely publish the packet/);
  assert.equal(existsSync(f.output), false);
  assert.ok(statSync(lock).isDirectory());
});

test('git failure before locking invalidates the capture and preserves the existing packet', (t) => {
  const f = fixture(t);
  const success = f.invoke();
  assert.equal(success.status, 0, success.stderr);
  assertReceipt(success, f.readPacket());
  const previous = readFileSync(f.output, 'utf8');
  assertInvalidated(f.invoke({ cwd: f.outside }), /git worktree failed/);
  assert.equal(readFileSync(f.output, 'utf8'), previous);
  assert.equal(existsSync(join(f.outside, '.output.json.packet-lock')), false);
});

test('an existing lock invalidates the capture and preserves the lock and packet', (t) => {
  const f = fixture(t);
  const success = f.invoke();
  assert.equal(success.status, 0, success.stderr);
  assertReceipt(success, f.readPacket());
  const previous = readFileSync(f.output, 'utf8');
  const lock = join(f.outside, '.output.json.packet-lock');
  writeFileSync(lock, 'other writer lock');
  assertInvalidated(f.invoke(), /Output lock already exists/);
  assert.equal(readFileSync(lock, 'utf8'), 'other writer lock');
  assert.equal(readFileSync(f.output, 'utf8'), previous);
});

test('output paths cannot target the repository via a parent symlink or replace the ledger', (t) => {
  const f = fixture(t);
  const alias = join(f.outside, 'alias');
  symlinkSync(f.repo, alias, 'dir');
  const checkoutFile = join(f.repo, 'output.json');
  assertInvalidated(f.invoke({ outputArg: join(alias, 'output.json') }), /outside the repository/);
  assert.equal(existsSync(checkoutFile), false);
  writeFileSync(checkoutFile, 'checkout file');
  assertInvalidated(f.invoke({ outputArg: join(alias, 'output.json') }), /outside the repository/);
  assert.equal(readFileSync(checkoutFile, 'utf8'), 'checkout file');
  assertInvalidated(f.invoke({ outputArg: f.ledgerPath }), /separate files/);
  assert.deepEqual(JSON.parse(readFileSync(f.ledgerPath, 'utf8')), f.ledger);
  const lock = join(f.outside, '.output.json.packet-lock');
  writeFileSync(lock, JSON.stringify(f.ledger));
  writeFileSync(f.output, 'unrelated file');
  assertInvalidated(f.invoke({ ledgerArg: lock }), /separate files/);
  assert.deepEqual(JSON.parse(readFileSync(lock, 'utf8')), f.ledger);
  assert.equal(readFileSync(f.output, 'utf8'), 'unrelated file');
});

test('a failed refresh invalidates an output symlink without touching its target', (t) => {
  const f = fixture(t);
  const target = join(f.outside, 'target.json');
  writeFileSync(target, '{"ready":true}');
  symlinkSync(target, f.output);
  const result = f.invoke({ writeLedger: false });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Missing operator ledger/);
  assert.equal(existsSync(f.output), false);
  assert.equal(readFileSync(target, 'utf8'), '{"ready":true}');
});
