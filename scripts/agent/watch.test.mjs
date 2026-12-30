import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const source = fileURLToPath(new URL('./watch.mjs', import.meta.url));
const sha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);
const branch = 'release/one+qa';
const pr = {
  merged: true, number: 17, merge_commit_sha: sha,
  base: { ref: branch, repo: { full_name: 'Owner/Repo' } },
};
const expected = ['Backend CI', 'Web CI'];
const fakeSecret = 'fake-secret-must-never-appear';
const minute = 60_000;
const watchStartedAt = Date.UTC(2026, 0, 1);

function run(id, name, fields = {}) {
  return {
    id, name, status: 'completed', conclusion: 'success', event: 'push',
    head_branch: branch, head_sha: sha, run_attempt: 1,
    html_url: 'https://other.invalid/?token=' + fakeSecret,
    ...fields,
  };
}

const successful = [run(1, expected[0]), run(2, expected[1])];
const listing = (workflow_runs, total_count = workflow_runs.length) => ({ total_count, workflow_runs });

async function until(action) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const result = await action();
    if (result) return result;
    // Synchronize subprocesses without waiting for the production poll intervals.
    await sleep(10);
  }
  assert.fail('Timed out waiting for the fixture subprocess.');
}

async function readIfPresent(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function hasExited(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    assert.equal(error.code, 'ESRCH');
    return true;
  }
}

async function fixture(t, settings = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'bjj-watch-test-'));
  const home = join(directory, 'home');
  const bin = join(directory, 'bin');
  const checkout = join(directory, 'checkout');
  const original = join(checkout, 'watch.mjs');
  const preload = join(directory, 'clock.cjs');
  const apiLog = join(directory, 'api.jsonl');
  const notification = join(directory, 'notification');
  const state = join(home, '.local', 'state', 'bjj-agent-ci');
  const config = { pr, scans: [[listing(successful)]], ...settings };
  const relativeMarker = join(directory, 'relative-preload-loaded');

  t.after(async () => {
    await writeFile(join(directory, 'release'), '');
    const attempts = await readdir(join(state, sha)).catch(() => []);
    for (const attempt of attempts.filter((name) => /^[0-9]+$/.test(name))) {
      const data = await readIfPresent(join(state, sha, attempt, 'receipt.json'));
      if (!data) continue;
      const receipt = JSON.parse(data);
      if (!receipt.pid) continue;
      if (receipt.state === 'pending') {
        try {
          process.kill(receipt.pid, 'SIGTERM');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      await until(() => hasExited(receipt.pid));
    }
    await rm(directory, { recursive: true, force: true });
  });
  await Promise.all([home, bin, checkout].map((path) => mkdir(path)));
  await copyFile(source, original);
  if (config.relativePreload) {
    await writeFile(join(checkout, 'relative.cjs'),
      "require('node:fs').writeFileSync(process.env.WATCH_FIXTURE + '/relative-preload-loaded', process.cwd());\n");
  }
  await writeFile(join(directory, 'config.json'), JSON.stringify(config));
  await writeFile(preload, String.raw`
const children = require('node:child_process');
const fs = require('node:fs');
const { dirname, join } = require('node:path');
const timers = require('node:timers/promises');
const { promisify } = require('node:util');
const realSleep = timers.setTimeout;
const realNow = Date.now;
const clockTime = process.env.WATCH_CLOCK_TIME;
const now = clockTime === undefined ? realNow : () => Number(clockTime);
const isWatch = process.argv[1]?.endsWith('/watch.mjs');
const directory = process.env.WATCH_FIXTURE;
const config = JSON.parse(fs.readFileSync(directory + '/config.json', 'utf8'));
let advance = 0;
let sleeps = 0;

if (isWatch) Date.now = () => now() + advance;
if (isWatch && process.argv[2] === 'start') {
  const spawn = children.spawn;
  // Install the test clock via argv without changing the observer's environment.
  children.spawn = (file, args, options) =>
    spawn(file, ['--require', __filename, ...args], options);
  if (config.competingRename) {
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (from.includes('/.start-') && to.endsWith('/1')) {
        const receipt = JSON.parse(fs.readFileSync(from + '/receipt.json', 'utf8'));
        fs.mkdirSync(to, { mode: 0o700 });
        fs.writeFileSync(to + '/receipt.json',
          JSON.stringify({ ...receipt, workflows: ['Competing CI'] }), { mode: 0o600 });
        // A newer attempt can appear before the failed publisher handles the collision.
        const newer = join(dirname(to), '2');
        fs.mkdirSync(newer, { mode: 0o700 });
        fs.writeFileSync(newer + '/receipt.json', JSON.stringify(receipt), { mode: 0o600 });
      }
      return rename(from, to);
    };
  }
}
if (isWatch && process.argv.length === 2) {
  timers.setTimeout = async (ms) => {
    if (++sleeps === config.holdAfterPoll) {
      fs.writeFileSync(directory + '/paused', '');
      const deadline = realNow() + 8000;
      while (!fs.existsSync(directory + '/release') && realNow() < deadline) await realSleep(5);
      if (!fs.existsSync(directory + '/release')) throw new Error('Fixture did not release the observer');
    }
    advance += config.clockAdvance ?? ms;
  };
  if (config.interceptActions) {
    const native = children.execFile;
    const nativeAsync = promisify(native);
    children.execFile = (...args) => native(...args);
    children.execFile[promisify.custom] = async (file, args, options) => {
      const endpoint = args.at(-1);
      if (file !== 'gh' || !endpoint.startsWith('repos/owner/repo/actions/runs?')) {
        return nativeAsync(file, args, options);
      }
      fs.appendFileSync(directory + '/request-options.jsonl', JSON.stringify({
        timeout: options.timeout, killSignal: options.killSignal,
      }) + '\n');
      if (config.interceptActions === 'timeout') {
        throw Object.assign(new Error('fake-secret-must-never-appear'), { killed: true });
      }
      const page = Number(new URLSearchParams(endpoint.split('?')[1]).get('page'));
      const scan = config.scans[Math.min(sleeps, config.scans.length - 1)];
      if (sleeps + 1 === config.deadlineOnScan && page === scan.length) {
        advance = 45 * 60_000 + 1;
      }
      return { stdout: JSON.stringify(scan[page - 1]) };
    };
  }
}
require('node:module').syncBuiltinESMExports();
`);
  const gh = config.relativePreload ? 'gh.cjs' : 'gh';
  if (config.relativePreload) {
    // Real gh is native. Keep the JS stand-in independent of the CLI's preloads too.
    await writeFile(join(bin, 'gh'), '#!/bin/sh\nunset NODE_OPTIONS\nexec "$WATCH_FIXTURE/bin/gh.cjs" "$@"\n',
      { mode: 0o700 });
  }
  await writeFile(join(bin, gh), String.raw`#!${process.execPath}
const fs = require('node:fs');
const dir = process.env.WATCH_FIXTURE;
const cfg = JSON.parse(fs.readFileSync(dir + '/config.json', 'utf8'));
const log = dir + '/api.jsonl';
const args = process.argv.slice(2);
const endpoint = args.at(-1);
if (args.slice(0, -1).join(' ') !== 'api --hostname github.com --method GET') process.exit(91);
const history = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
fs.appendFileSync(log, JSON.stringify({ args, cwd: process.cwd() }) + '\n');
if (endpoint === 'repos/owner/repo/pulls/17') {
  console.log(JSON.stringify(cfg.pr));
} else if (endpoint.startsWith('repos/owner/repo/actions/runs?')) {
  const query = new URLSearchParams(endpoint.split('?')[1]);
  const page = Number(query.get('page'));
  const scans = history.trim().split('\n').filter(Boolean).filter((line) => {
    const url = JSON.parse(line).args.at(-1);
    return url.startsWith('repos/owner/repo/actions/runs?') && new URLSearchParams(url.split('?')[1]).get('page') === '1';
  }).length;
  const scanIndex = page === 1 ? scans : scans - 1;
  const scan = cfg.scans[Math.min(scanIndex, cfg.scans.length - 1)];
  const response = scan[page - 1];
  if (response === 'error' || response === undefined) {
    console.error('${fakeSecret}');
    process.exit(1);
  }
  if (response === 'bad-json') process.stdout.write('${fakeSecret}');
  else console.log(JSON.stringify(response));
} else {
  process.exit(92);
}
`, { mode: 0o700 });
  await writeFile(join(bin, 'notify-send'), `#!${process.execPath}
require('node:fs').writeFileSync(process.env.WATCH_FIXTURE + '/notification', JSON.stringify(process.argv.slice(2)));
`, { mode: 0o700 });

  const env = {
    HOME: home,
    PATH: bin,
    WATCH_FIXTURE: directory,
  };
  if (config.localBus) env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/fixture-only';
  const setClock = (time) => { env.WATCH_CLOCK_TIME = String(time); };
  async function cli(script, ...args) {
    const fromCheckout = config.relativePreload && script === original;
    const options = fromCheckout
      ? { cwd: checkout, env: { ...env, NODE_OPTIONS: '--require ./relative.cjs' } }
      : { cwd: directory, env };
    try {
      const result = await exec(process.execPath, ['--require', preload, script, ...args], {
        ...options, timeout: 8000,
      });
      return { ...result, code: 0 };
    } catch (error) {
      if (error.killed || !Number.isInteger(error.code)) throw error;
      return { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
  }

  const args = ['start', 'Owner/Repo', '17', sha, branch, ...expected];
  const start = (...override) => cli(original, ...(override.length ? override : args));
  async function started() {
    const result = await start();
    assert.equal(result.code, 0, result.stderr);
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.state, 'pending');
    return receipt;
  }
  const calls = async () => (await readIfPresent(apiLog)).trim().split('\n').filter(Boolean).map(JSON.parse);
  const requestOptions = async () =>
    (await readIfPresent(join(directory, 'request-options.jsonl'))).trim().split('\n').filter(Boolean).map(JSON.parse);
  const pausing = () => until(() => access(join(directory, 'paused')).then(() => true, () => false));
  const release = () => writeFile(join(directory, 'release'), '');
  async function terminal(receiptPath) {
    return until(async () => {
      const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
      return receipt.state === 'pending' ? null : receipt;
    });
  }
  return { checkout, original, state, notification, args, cli, start, started, calls,
    pausing, release, terminal, requestOptions, setClock, relativeMarker };
}

function assertStale(result, receiptPath) {
  assert.equal(result.code, 2);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.state, 'stale');
  assert.equal(receipt.receiptPath, receiptPath);
  assert.equal(receipt.reason,
    'The observer stopped updating or exceeded its deadline before writing a final receipt.');
}

test('requires exact merged PR identity and explicit workflow names before launching', async (t) => {
  const cases = [
    ['different target branch', { ...pr, base: { ...pr.base, ref: 'main' } }],
    ['different merge SHA', { ...pr, merge_commit_sha: otherSha }],
    ['unmerged PR with a provisional merge SHA', { ...pr, merged: false }],
    ['different repository', { ...pr, base: { ...pr.base, repo: { full_name: 'elsewhere/repo' } } }],
    ['different PR number', { ...pr, number: 18 }],
  ];
  for (const [label, response] of cases) {
    await t.test(label, async (sub) => {
      const setup = await fixture(sub, { pr: response });
      const result = await setup.start();
      assert.equal(result.code, 2);
      assert.match(result.stderr, /exact repository, branch and SHA/);
      assert.deepEqual((await setup.calls()).map(({ args }) => args.at(-1)), ['repos/owner/repo/pulls/17']);
      assert.deepEqual(await readdir(setup.state), []);
    });
  }
  const setup = await fixture(t);
  for (const names of [[], ['', 'Web CI'], [expected[0], expected[0]]]) {
    const result = await setup.start(...setup.args.slice(0, 5), ...names);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /complete list of distinct workflow names/);
  }
  assert.deepEqual(await setup.calls(), []);
});

test('waits for two stable complete paginated polls and survives checkout removal with a relative preload', async (t) => {
  const dozens = Array.from({ length: 99 }, (_, i) => run(i + 10, 'Extra ' + i));
  const firstPage = [successful[0], ...dozens];
  const late = run(200, 'Late optional workflow');
  const setup = await fixture(t, {
    relativePreload: true,
    holdAfterPoll: 1,
    scans: [
      [listing(firstPage, 101), listing([successful[1]], 101)],
      [listing(firstPage, 102), listing([successful[1], late], 102)],
      [listing(firstPage, 102), listing([late, successful[1]], 102)],
    ],
  });
  const pending = await setup.started();
  assert.equal(await readFile(setup.relativeMarker, 'utf8'), await realpath(setup.checkout));
  assert.match(pending.statusCommand, /\.local\/state\/bjj-agent-ci\//);
  await setup.pausing();
  const snapshot = join(setup.state, sha, '1', 'watch.mjs');
  assert.equal((await setup.cli(snapshot, 'status', sha)).code, 2);
  assert.equal((await stat(setup.state)).mode & 0o777, 0o700);
  for (const path of [snapshot, pending.receiptPath]) assert.equal((await stat(path)).mode & 0o777, 0o600);
  await rm(setup.checkout, { recursive: true });
  await setup.release();

  const receipt = await setup.terminal(pending.receiptPath);
  assert.equal(receipt.state, 'success');
  assert.equal(receipt.polls, 3);
  assert.equal(receipt.runs.length, 102);
  assert.deepEqual(receipt.missingWorkflows, []);
  const calls = await setup.calls();
  assert.ok(calls.every((call) => call.cwd === setup.state));
  const queries = calls.slice(1).map(({ args }) => new URLSearchParams(args.at(-1).split('?')[1]));
  assert.deepEqual(queries.map((q) => q.get('page')), ['1', '2', '1', '2', '1', '2']);
  for (const query of queries) {
    assert.deepEqual(Object.fromEntries(query), {
      head_sha: sha, event: 'push', branch, per_page: '100', page: query.get('page'),
    });
  }
  assert.equal((await setup.cli(snapshot, 'status', sha)).code, 0);
  assert.equal((await setup.cli(snapshot, 'status')).code, 0);
  assert.equal((await setup.cli(snapshot, 'status', otherSha)).code, 2);
  await until(() => hasExited(receipt.pid));
  await assert.rejects(access(setup.notification), { code: 'ENOENT' });
});

test('success stays silent while the same mocked bus delivers a failure notification', async (t) => {
  const failed = run(1, expected[0], { conclusion: 'failure' });
  const setup = await fixture(t, {
    localBus: true,
    scans: [[listing(successful)], [listing(successful)], [listing([failed, successful[1]])]],
  });
  const pending = await setup.started();
  const success = await setup.terminal(pending.receiptPath);
  assert.equal(success.state, 'success');
  assert.equal(success.polls, 2);
  await until(() => hasExited(success.pid));
  await assert.rejects(access(setup.notification), { code: 'ENOENT' });

  const retry = await setup.started();
  const failure = await setup.terminal(retry.receiptPath);
  assert.equal(failure.state, 'failed');
  assert.deepEqual(JSON.parse(await until(() => readIfPresent(setup.notification))), [
    'BabyJamJam CI watch', 'Post-merge watch ended as failed. Check its receipt.',
  ]);
});

test('reports exact failed links from all pages and distinguishes cancellation', async (t) => {
  const scenarios = [
    ['failure', 'failed', 'failedRuns'],
    ['cancelled', 'cancelled', 'cancelledRuns'],
  ];
  for (const [conclusion, state, field] of scenarios) {
    await t.test(state, async (sub) => {
      const firstPage = [...successful, ...Array.from({ length: 98 }, (_, i) => run(i + 10, 'Extra'))];
      const setup = await fixture(sub, {
        localBus: true,
        scans: [[listing(firstPage, 101), listing([run(999, 'Unexpected workflow', { conclusion })], 101)]],
      });
      const pending = await setup.started();
      const receipt = await setup.terminal(pending.receiptPath);
      assert.equal(receipt.state, state);
      assert.deepEqual(receipt[field].map(({ url }) => url), ['https://github.com/owner/repo/actions/runs/999']);
      assert.equal(receipt.polls, 1);
      assert.equal(receipt.missingWorkflows.length, 0);
      const result = await setup.cli(setup.original, 'status', sha);
      assert.equal(result.code, 1);
      assert.ok(!result.stdout.includes(fakeSecret));
      assert.ok(!result.stderr.includes(fakeSecret));
      const note = await until(() => readIfPresent(setup.notification));
      assert.match(note, new RegExp(state));
    });
  }
});

test('empty listings and stale SHA, other event, branch or differently cased names stay incomplete', async (t) => {
  const cases = [
    ['empty listing', []],
    ['invalid matches', [
      run(1, expected[0], { head_sha: otherSha }),
      run(5, expected[0], { head_branch: 'other' }),
      run(3, expected[0], { event: 'pull_request' }),
      run(4, 'backend ci'),
      successful[1],
    ]],
    ['in-progress run', [run(1, expected[0], { status: 'in_progress', conclusion: null }), successful[1]]],
  ];
  for (const [label, runs] of cases) {
    await t.test(label, async (sub) => {
      const setup = await fixture(sub, { scans: [[listing(runs)]], clockAdvance: 45 * 60_000 });
      const pending = await setup.started();
      const receipt = await setup.terminal(pending.receiptPath);
      assert.equal(receipt.state, 'incomplete');
      assert.match(receipt.reason, /deadline/);
      assert.deepEqual(receipt.missingWorkflows,
        label === 'empty listing' ? expected : label === 'invalid matches' ? [expected[0]] : []);
      assert.equal(receipt.runs.length, label === 'empty listing' ? 0 : 2);
      assert.equal((await setup.cli(setup.original, 'status', sha)).code, 2);
      assert.equal((await setup.calls()).length, 2);
    });
  }
});

test('API retry exhaustion, invalid JSON and pagination limits remain incomplete', async (t) => {
  for (const [label, scans, reason] of [
    ['API failures', [['error']], /request failed/],
    ['invalid JSON', [['bad-json']], /invalid JSON/],
    ['pagination cap', [[listing([], 1000)]], /pagination limit/],
    ['truncated listing', [[listing(successful, 101)]], /incomplete workflow page/],
    ['duplicate across pages', [[
      listing([...successful, ...Array.from({ length: 98 }, (_, i) => run(i + 10, 'Extra'))], 101),
      listing([successful[0]], 101),
    ]], /duplicate workflow run identities/],
  ]) {
    await t.test(label, async (sub) => {
      const setup = await fixture(sub, { scans });
      const pending = await setup.started();
      const receipt = await setup.terminal(pending.receiptPath);
      assert.equal(receipt.state, 'incomplete');
      assert.match(receipt.reason, reason);
      assert.equal(receipt.polls, label === 'pagination cap' ? 1 : 3);
      const requestCounts = { 'duplicate across pages': 7, 'pagination cap': 2 };
      assert.equal((await setup.calls()).length, requestCounts[label] ?? 4);
      const status = await setup.cli(setup.original, 'status');
      assert.equal(status.code, 2);
      assert.ok(!status.stdout.includes(fakeSecret) && !status.stderr.includes(fakeSecret));
    });
  }
});

test('bounds individual requests and the total scan and request counts', async (t) => {
  await t.test('individual GitHub CLI request timeout', async (sub) => {
    const setup = await fixture(sub, { interceptActions: 'timeout' });
    const pending = await setup.started();
    const receipt = await setup.terminal(pending.receiptPath);
    assert.equal(receipt.state, 'incomplete');
    assert.match(receipt.reason, /request timed out/);
    assert.deepEqual(await setup.requestOptions(), Array.from({ length: 3 },
      () => ({ timeout: 10_000, killSignal: 'SIGKILL' })));
    const result = await setup.cli(setup.original, 'status', sha);
    assert.equal(result.code, 2);
    assert.ok(!result.stdout.includes(fakeSecret));
  });
  await t.test('request budget across multi-page scans', async (sub) => {
    const firstPage = Array.from({ length: 100 }, (_, i) => run(i + 10, 'Extra'));
    const setup = await fixture(sub, {
      interceptActions: 'list',
      scans: [[listing(firstPage, 101), listing([successful[0]], 101)]],
    });
    const pending = await setup.started();
    const receipt = await setup.terminal(pending.receiptPath);
    assert.equal(receipt.state, 'incomplete');
    assert.match(receipt.reason, /request limit/);
    assert.equal((await setup.requestOptions()).length, 240);
    assert.deepEqual(receipt.missingWorkflows, [expected[1]]);
  });
  await t.test('poll count for empty scans', async (sub) => {
    const setup = await fixture(sub, { interceptActions: 'list', scans: [[listing([])]] });
    const pending = await setup.started();
    const receipt = await setup.terminal(pending.receiptPath);
    assert.equal(receipt.state, 'incomplete');
    assert.match(receipt.reason, /polling limit/);
    assert.equal(receipt.polls, 180);
    assert.equal((await setup.requestOptions()).length, 180);
  });
});

test('disappearance, an older attempt and a transient API error prevent adjacent success polls', async (t) => {
  const rerun = run(3, 'Extras', { run_attempt: 2 });
  const setup = await fixture(t, { scans: [
    [listing([...successful, rerun])], [listing(successful)],
    [listing([...successful, run(3, 'Extras')])], [listing([...successful, rerun])],
    ['error'], [listing([...successful, rerun])],
  ] });
  const pending = await setup.started();
  const receipt = await setup.terminal(pending.receiptPath);
  assert.equal(receipt.state, 'success');
  assert.equal(receipt.polls, 7);
  assert.equal(receipt.runs.at(-1).attempt, 2);
});

test('two successful scans cannot confirm success when the final allowed scan crosses the deadline', async (t) => {
  const setup = await fixture(t, {
    interceptActions: 'list',
    deadlineOnScan: 180,
    scans: [...Array.from({ length: 178 }, () => [listing([])]), [listing(successful)]],
  });
  setup.setClock(watchStartedAt);
  const pending = await setup.started();
  const receipt = await setup.terminal(pending.receiptPath);
  assert.equal(receipt.state, 'incomplete');
  assert.equal(receipt.reason, 'The watch deadline expired.');
  assert.equal(receipt.updatedAt, receipt.deadline + 1);
  assert.equal(receipt.polls, 180);
  assert.deepEqual(receipt.missingWorkflows, []);
  assert.deepEqual(receipt.runs.map(({ name, conclusion }) => [name, conclusion]),
    expected.map((name) => [name, 'success']));
  assert.deepEqual(await setup.requestOptions(), Array.from({ length: 180 },
    () => ({ timeout: 10_000, killSignal: 'SIGKILL' })));
  assert.equal((await setup.cli(setup.original, 'status', sha)).code, 2);
});

test('consecutive successful older attempts cannot replace a newer in-progress attempt', async (t) => {
  const current = run(1, expected[0], { run_attempt: 2, status: 'in_progress', conclusion: null });
  const setup = await fixture(t, { scans: [
    [listing([current, successful[1]])],
    [listing(successful)],
    [listing(successful)],
  ] });
  setup.setClock(watchStartedAt);
  const pending = await setup.started();
  const receipt = await setup.terminal(pending.receiptPath);
  assert.equal(receipt.state, 'incomplete');
  assert.equal(receipt.reason, 'GitHub returned an older attempt for an observed workflow run.');
  assert.equal(receipt.polls, 4);
  assert.deepEqual(receipt.missingWorkflows, []);
  const observed = receipt.runs.find(({ id }) => id === current.id);
  assert.equal(observed.attempt, 2);
  assert.equal(observed.status, 'in_progress');
  assert.equal(observed.conclusion, null);
  assert.equal((await setup.cli(setup.original, 'status', sha)).code, 2);
});

test('deduplicates concurrent and live starts and restarts a crashed observer', async (t) => {
  const setup = await fixture(t, { holdAfterPoll: 1 });
  const starts = await Promise.all([setup.started(), setup.started()]);
  assert.equal(starts[0].receiptPath, starts[1].receiptPath);
  const pending = starts[0];
  await setup.pausing();
  const live = JSON.parse(await readFile(pending.receiptPath, 'utf8'));
  assert.ok(live.pid > 0);
  const duplicate = await setup.started();
  assert.equal(duplicate.receiptPath, pending.receiptPath);
  assert.deepEqual(await readdir(join(setup.state, sha)), ['1']);
  const conflict = await setup.start(...setup.args.slice(0, 5), 'Some other workflow');
  assert.equal(conflict.code, 2);
  assert.match(conflict.stderr, /different watch/);

  process.kill(live.pid, 'SIGKILL');
  await until(() => hasExited(live.pid));
  const stale = await setup.cli(setup.original, 'status', sha);
  assert.equal(stale.code, 2);
  assert.equal(JSON.parse(stale.stdout).state, 'stale');

  await setup.release();
  const restarted = await setup.started();
  assert.notEqual(restarted.receiptPath, pending.receiptPath);
  const receipt = await setup.terminal(restarted.receiptPath);
  assert.equal(receipt.state, 'success');
  assert.equal(receipt.polls, 2);
  assert.equal((await setup.cli(setup.original, 'status', sha)).code, 0);
});

test('a competing rename checks the exact destination even if a newer watch matches', async (t) => {
  const setup = await fixture(t, { competingRename: true });
  const result = await setup.start();
  assert.equal(result.code, 2);
  assert.match(result.stderr, /different watch/);
  assert.equal(result.stdout, '');
  const directory = join(setup.state, sha);
  assert.deepEqual(await readdir(directory), ['1', '2']);
  for (const [attempt, workflows] of [['1', ['Competing CI']], ['2', expected]]) {
    const path = join(directory, attempt);
    assert.deepEqual(await readdir(path), ['receipt.json']);
    assert.deepEqual(JSON.parse(await readFile(join(path, 'receipt.json'), 'utf8')).workflows, workflows);
  }
  assert.deepEqual((await setup.calls()).map(({ args }) => args.at(-1)), ['repos/owner/repo/pulls/17']);
});

test('the exclusive observer lock prevents a second invocation from updating the attempt', async (t) => {
  const setup = await fixture(t, { holdAfterPoll: 1 });
  const pending = await setup.started();
  await setup.pausing();
  const directory = join(setup.state, sha, '1');
  assert.equal((await stat(join(directory, 'observer'))).mode & 0o777, 0o600);
  const before = await readFile(pending.receiptPath, 'utf8');
  const calls = await setup.calls();
  const duplicate = await setup.cli(join(directory, 'watch.mjs'));
  assert.deepEqual(duplicate, { code: 0, stdout: '', stderr: '' });
  assert.equal(await readFile(pending.receiptPath, 'utf8'), before);
  assert.deepEqual(await setup.calls(), calls);
  await setup.release();
  const receipt = await setup.terminal(pending.receiptPath);
  assert.equal(receipt.state, 'success');
  assert.equal(receipt.pid, JSON.parse(before).pid);
  assert.equal(receipt.polls, 2);
});

test('an expired heartbeat makes a live observer stale and permits a restart', async (t) => {
  const setup = await fixture(t, { holdAfterPoll: 1 });
  setup.setClock(watchStartedAt);
  const pending = await setup.started();
  await setup.pausing();
  const live = JSON.parse(await readFile(pending.receiptPath, 'utf8'));
  assert.ok(live.pid > 0);
  assert.equal(hasExited(live.pid), false);

  setup.setClock(live.updatedAt + 2 * minute);
  assertStale(await setup.cli(setup.original, 'status', sha), pending.receiptPath);
  const restarted = await setup.started();
  assert.equal(restarted.receiptPath, join(setup.state, sha, '2', 'receipt.json'));
  await setup.release();
  assert.equal((await setup.terminal(restarted.receiptPath)).state, 'success');
  assert.equal((await setup.cli(setup.original, 'status', sha)).code, 0);
});

test('a receipt with no PID becomes stale after startup grace and permits a restart', async (t) => {
  const setup = await fixture(t);
  const attempt = join(setup.state, sha, '1');
  await mkdir(setup.state, { recursive: true, mode: 0o700 });
  await mkdir(attempt, { recursive: true, mode: 0o700 });
  const receiptPath = join(attempt, 'receipt.json');
  await writeFile(receiptPath, JSON.stringify({
    repo: 'owner/repo', pr: 17, sha, branch, workflows: expected,
    state: 'pending', startedAt: watchStartedAt, updatedAt: watchStartedAt,
    deadline: watchStartedAt + 45 * minute,
    missingWorkflows: expected, runs: [], failedRuns: [], cancelledRuns: [],
  }), { mode: 0o600 });

  setup.setClock(watchStartedAt + 29_999);
  const withinGrace = await setup.cli(setup.original, 'status', sha);
  assert.equal(withinGrace.code, 2);
  assert.equal(JSON.parse(withinGrace.stdout).state, 'pending');
  setup.setClock(watchStartedAt + 30_000);
  assertStale(await setup.cli(setup.original, 'status', sha), receiptPath);

  setup.setClock(watchStartedAt + 2 * minute);
  assertStale(await setup.cli(setup.original, 'status', sha), receiptPath);
  const restarted = await setup.started();
  assert.equal(restarted.receiptPath, join(setup.state, sha, '2', 'receipt.json'));
  assert.equal((await setup.terminal(restarted.receiptPath)).state, 'success');
  assert.equal((await setup.cli(setup.original, 'status', sha)).code, 0);
});

test('the deadline makes a fresh live observer stale but prevents a duplicate until heartbeat expiry', async (t) => {
  const waiting = [run(1, expected[0], { status: 'in_progress', conclusion: null }), successful[1]];
  const setup = await fixture(t, {
    holdAfterPoll: 2,
    clockAdvance: 44 * minute,
    scans: [[listing(waiting)], [listing(waiting)], [listing(successful)]],
  });
  setup.setClock(watchStartedAt);
  const pending = await setup.started();
  await setup.pausing();
  const live = JSON.parse(await readFile(pending.receiptPath, 'utf8'));
  assert.ok(live.pid > 0);
  assert.equal(hasExited(live.pid), false);
  assert.equal(live.deadline - live.updatedAt, minute);
  const calls = await setup.calls();

  setup.setClock(live.deadline);
  assertStale(await setup.cli(setup.original, 'status', sha), pending.receiptPath);
  assertStale(await setup.start(), pending.receiptPath);
  assert.deepEqual(await readdir(join(setup.state, sha)), ['1']);
  assert.deepEqual(JSON.parse(await readFile(pending.receiptPath, 'utf8')), live);
  assert.deepEqual((await setup.calls()).slice(calls.length).map(({ args }) => args.at(-1)),
    ['repos/owner/repo/pulls/17']);

  setup.setClock(live.updatedAt + 2 * minute);
  assert.equal(hasExited(live.pid), false);
  const restarted = await setup.started();
  assert.equal(restarted.receiptPath, join(setup.state, sha, '2', 'receipt.json'));
  await setup.release();
  assert.equal((await setup.terminal(restarted.receiptPath)).state, 'success');
  assert.equal((await setup.cli(setup.original, 'status', sha)).code, 0);
});
