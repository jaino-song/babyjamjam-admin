import { execFile, spawn } from 'node:child_process';
import {
  chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const source = fileURLToPath(import.meta.url);
const root = join(homedir(), '.local', 'state', 'bjj-agent-ci');
const shaPattern = /^[0-9a-f]{40}$/;
const attemptPattern = /^[1-9][0-9]{0,14}$/;
const repoPattern = /^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/i;
const controls = /[\x00-\x1f\x7f]/;

const requestTimeout = 10_000;
const pageSize = 100;
const pageLimit = 10;
const requestLimit = 240;
const pollLimit = 180;
const pollInterval = 15_000;
const duration = 45 * 60_000;
const startupGrace = 30_000;
const heartbeatGrace = 2 * 60_000;
const backoffs = [5000, 10_000];
const runStatuses = new Set(['completed', 'queued', 'in_progress', 'pending', 'requested', 'waiting']);
const conclusions = new Set([
  'action_required', 'cancelled', 'failure', 'neutral', 'skipped',
  'stale', 'startup_failure', 'success', 'timed_out',
]);

class WatchError extends Error {}
class LimitError extends WatchError {}

function privateState() {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const state = lstatSync(root);
  if (!state.isDirectory() || (state.mode & 0o077) || state.uid !== process.getuid()) {
    throw new WatchError('State directory must be owned by the current user and private (0700).');
  }
}

function latestAttempt(sha) {
  const directory = join(root, sha);
  let entries;
  try {
    entries = readdirSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const number = entries.filter((entry) => attemptPattern.test(entry))
    .reduce((max, entry) => Math.max(max, Number(entry)), 0);
  return number ? { number, path: join(directory, String(number)) } : null;
}

function receiptAt(directory) {
  return JSON.parse(readFileSync(join(directory, 'receipt.json'), 'utf8'));
}

function saveReceipt(directory, receipt) {
  receipt.updatedAt = Date.now();
  const temporary = join(directory, 'receipt.next');
  writeFileSync(temporary, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flush: true });
  renameSync(temporary, join(directory, 'receipt.json'));
}

function isCurrent(directory, sha) {
  return latestAttempt(sha)?.path === directory;
}

function pendingIsLive(receipt) {
  if (!receipt.pid) return Date.now() - receipt.startedAt < startupGrace;
  if (Date.now() - receipt.updatedAt >= heartbeatGrace) return false;
  try {
    process.kill(receipt.pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

function report(attempt, receipt = receiptAt(attempt.path)) {
  let { state, reason } = receipt;
  if (state === 'pending' && (!pendingIsLive(receipt) || Date.now() >= receipt.deadline)) {
    state = 'stale';
    reason = 'The observer stopped updating or exceeded its deadline before writing a final receipt.';
  }
  console.log(JSON.stringify({
    ...receipt,
    state,
    reason,
    receiptPath: join(attempt.path, 'receipt.json'),
    statusCommand: 'node "$HOME/.local/state/bjj-agent-ci/' +
      receipt.sha + '/' + attempt.number + '/watch.mjs" status ' + receipt.sha,
  }, null, 2));
  return state;
}

async function github(endpoint, timeout = requestTimeout) {
  let stdout;
  try {
    ({ stdout } = await exec('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint], {
      cwd: root,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GH_DEBUG: '', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    }));
  } catch (error) {
    // Child errors can contain request details, credentials, and raw API output.
    if (error.code === 'ENOENT') throw new WatchError('GitHub CLI could not be found.');
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new WatchError('GitHub CLI exceeded its response size limit.');
    }
    if (error.killed) throw new WatchError('GitHub CLI request timed out.');
    throw new WatchError('GitHub CLI request failed.');
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new WatchError('GitHub CLI returned invalid JSON.');
  }
}

async function validateMerge({ repo, pr, sha, branch }) {
  const pull = await github('repos/' + repo + '/pulls/' + pr);
  if (pull?.merged !== true || pull.number !== pr || pull.merge_commit_sha !== sha ||
    pull.base?.ref !== branch || pull.base?.repo?.full_name?.toLowerCase() !== repo) {
    throw new WatchError('The PR does not confirm a merge into the exact repository, branch and SHA.');
  }
}

function targetFrom(args) {
  const [repository, pull, sha, branch, ...workflows] = args;
  const pr = Number(pull);
  if (!repoPattern.test(repository ?? '') || !/^[1-9][0-9]*$/.test(pull ?? '') ||
    !Number.isSafeInteger(pr) || !shaPattern.test(sha ?? '') || !branch?.trim() ||
    controls.test(branch) || !workflows.length ||
    workflows.some((name) => !name.trim() || controls.test(name)) ||
    new Set(workflows).size !== workflows.length) {
    throw new WatchError('Provide OWNER/REPO, a positive PR number, a full lowercase merge SHA, ' +
      'a branch, and the complete list of distinct workflow names.');
  }
  return { repo: repository.toLowerCase(), pr, sha, branch, workflows: workflows.sort() };
}

function sameTarget(receipt, target) {
  return receipt.repo === target.repo && receipt.pr === target.pr &&
    receipt.branch === target.branch && JSON.stringify(receipt.workflows) === JSON.stringify(target.workflows);
}

async function start(args) {
  const target = targetFrom(args);
  privateState();
  await validateMerge(target);
  const previous = latestAttempt(target.sha);
  if (previous) {
    const receipt = receiptAt(previous.path);
    if (receipt.state === 'pending' && pendingIsLive(receipt)) {
      if (!sameTarget(receipt, target)) throw new WatchError('A different watch already owns this SHA.');
      return report(previous, receipt) === 'pending' ? 0 : 2;
    }
  }

  const directory = join(root, target.sha);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const number = (previous?.number ?? 0) + 1;
  const attempt = { number, path: join(directory, String(number)) };
  const staging = mkdtempSync(join(directory, '.start-'));
  const startedAt = Date.now();
  const receipt = {
    ...target,
    state: 'pending',
    startedAt,
    deadline: startedAt + duration,
    missingWorkflows: target.workflows,
    runs: [],
    failedRuns: [],
    cancelledRuns: [],
  };
  try {
    copyFileSync(source, join(staging, 'watch.mjs'));
    chmodSync(join(staging, 'watch.mjs'), 0o600);
    saveReceipt(staging, receipt);
    try {
      // Numeric attempts are never replaced. An existing attempt directory is nonempty.
      renameSync(staging, attempt.path);
    } catch (error) {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
      const existing = receiptAt(attempt.path);
      if (!sameTarget(existing, target)) throw new WatchError('A different watch already owns this SHA.');
      const state = report(attempt, existing);
      return state === 'pending' ? 0 : statusCode(state);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  // Node preloads from the caller can depend on the checkout or its working directory.
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const child = spawn(process.execPath, [join(attempt.path, 'watch.mjs')], {
    cwd: attempt.path,
    detached: true,
    stdio: 'ignore',
    env,
  });
  try {
    await new Promise((accept, reject) => {
      child.once('spawn', accept);
      child.once('error', reject);
    });
    child.unref();
  } catch {
    Object.assign(receipt, { state: 'incomplete', reason: 'The detached observer could not be launched.' });
    saveReceipt(attempt.path, receipt);
    report(attempt, receipt);
    return 2;
  }
  report(attempt, receipt);
  return 0;
}

function checkRun(raw, receipt, ids, observed) {
  if (!Number.isSafeInteger(raw?.id) || raw.id <= 0 || ids.has(raw.id) ||
    typeof raw.event !== 'string' || typeof raw.head_branch !== 'string' ||
    !shaPattern.test(raw.head_sha ?? '')) {
    throw new WatchError('GitHub returned invalid or duplicate workflow run identities.');
  }
  ids.add(raw.id);
  if (raw.event !== 'push' || raw.head_branch !== receipt.branch || raw.head_sha !== receipt.sha) return;
  if (!Number.isSafeInteger(raw.run_attempt) || raw.run_attempt < 1 ||
    typeof raw.name !== 'string' || !raw.name.trim() || controls.test(raw.name) ||
    !runStatuses.has(raw.status) || (raw.status === 'completed' && !conclusions.has(raw.conclusion))) {
    throw new WatchError('GitHub returned an unrecognized workflow run state or name.');
  }
  const { id, name, status, run_attempt: attempt } = raw;
  observed.set(id, {
    id, name, attempt, status,
    conclusion: status === 'completed' ? raw.conclusion : null,
    url: 'https://github.com/' + receipt.repo + '/actions/runs/' + id,
  });
}

async function poll(receipt, request, observed) {
  const ids = new Set();
  let count;
  for (let page = 1; page <= pageLimit; page++) {
    const query = new URLSearchParams({
      event: 'push', head_sha: receipt.sha, branch: receipt.branch, per_page: pageSize, page,
    });
    const response = await request('repos/' + receipt.repo + '/actions/runs?' + query);
    count ??= response?.total_count;
    if (!Number.isSafeInteger(count) || count < 0 || count !== response?.total_count) {
      throw new WatchError('GitHub returned an invalid or changing workflow run count.');
    }
    // GitHub caps filtered listings at 1,000. The boundary cannot prove the listing is complete.
    if (count >= pageSize * pageLimit) throw new LimitError('Workflow listing reached the pagination limit.');
    const offset = (page - 1) * pageSize;
    const expected = Math.min(pageSize, count - offset);
    if (!Array.isArray(response.workflow_runs) || response.workflow_runs.length !== expected) {
      throw new WatchError('GitHub returned an incomplete workflow page.');
    }
    for (const raw of response.workflow_runs) checkRun(raw, receipt, ids, observed);
    if (offset + expected === count) return;
  }
  throw new LimitError('Workflow listing exceeded the pagination limit.');
}

function recordRuns(receipt, observed, current) {
  receipt.runs = [...observed.values()].sort((a, b) => a.id - b.id);
  if (current) {
    const names = new Set([...current.values()].map((run) => run.name));
    receipt.missingWorkflows = receipt.workflows.filter((name) => !names.has(name));
  }
  receipt.cancelledRuns = receipt.runs.filter((run) => run.conclusion === 'cancelled');
  receipt.failedRuns = receipt.runs.filter((run) => run.status === 'completed' &&
    run.conclusion !== 'success' && run.conclusion !== 'cancelled');
}

async function notify(state) {
  if (state === 'success' || !/^unix:[^;]+$/.test(process.env.DBUS_SESSION_BUS_ADDRESS ?? '')) return;
  try {
    await exec('notify-send', ['BabyJamJam CI watch', 'Post-merge watch ended as ' + state + '. Check its receipt.'], {
      cwd: root, timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    });
  } catch {
    // The private receipt is authoritative even when a desktop session is unavailable.
  }
}

async function observe(directory) {
  const receipt = receiptAt(directory);
  if (receipt.state !== 'pending' || !isCurrent(directory, receipt.sha)) return;
  try {
    writeFileSync(join(directory, 'observer'), '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') return;
    throw error;
  }
  receipt.pid = process.pid;
  const observed = new Map();
  let requests = 0;
  let errors = 0;
  let previousSuccess;
  let delay = 0;
  let reason = 'The polling limit was reached.';
  const request = (endpoint) => {
    const remaining = receipt.deadline - Date.now();
    if (remaining <= 0) throw new LimitError('The watch deadline expired.');
    if (requests >= requestLimit) throw new LimitError('The GitHub request limit was reached.');
    requests++;
    return github(endpoint, Math.min(requestTimeout, remaining));
  };
  for (let scan = 0; scan < pollLimit; scan++) {
    if (delay) await sleep(Math.max(0, Math.min(delay, receipt.deadline - Date.now())));
    if (!isCurrent(directory, receipt.sha)) return;
    if (Date.now() >= receipt.deadline) {
      reason = 'The watch deadline expired.';
      break;
    }
    receipt.polls = scan + 1;
    saveReceipt(directory, receipt);
    const current = new Map();
    let pollError;
    let limitReached;
    try {
      await poll(receipt, request, current);
    } catch (error) {
      pollError = error instanceof WatchError ? error.message : 'Workflow discovery failed.';
      limitReached = error instanceof LimitError;
    }
    for (const [id, run] of current) {
      if (run.attempt < (observed.get(id)?.attempt ?? 0)) {
        pollError ??= 'GitHub returned an older attempt for an observed workflow run.';
        continue;
      }
      observed.set(id, run);
    }
    recordRuns(receipt, observed, !pollError || current.size ? current : null);
    if (limitReached) {
      reason = pollError;
      break;
    }
    if (receipt.failedRuns.length || receipt.cancelledRuns.length) {
      receipt.state = receipt.failedRuns.length ? 'failed' : 'cancelled';
      reason = 'GitHub reported a completed workflow run with a non-success conclusion.';
      break;
    }

    if (!pollError && receipt.runs.some((run) => !current.has(run.id))) {
      pollError = 'A previously observed workflow run disappeared from the listing.';
    }
    if (pollError) {
      previousSuccess = undefined;
      reason = pollError;
      if (requests >= requestLimit || errors === backoffs.length) break;
      delay = backoffs[errors++];
    } else {
      errors = 0;
      delay = pollInterval;
      reason = 'The polling limit was reached.';
      const complete = !receipt.missingWorkflows.length &&
        receipt.runs.every((run) => run.conclusion === 'success');
      const signature = complete ? JSON.stringify(receipt.runs) : undefined;
      if (signature && signature === previousSuccess && Date.now() < receipt.deadline) {
        receipt.state = 'success';
        reason = 'Two consecutive complete polls found the same successful workflow runs.';
        break;
      }
      previousSuccess = signature;
    }
    if (Date.now() >= receipt.deadline) {
      reason = 'The watch deadline expired.';
      break;
    }
    receipt.reason = pollError ?? 'Waiting for all expected workflows and two stable complete polls.';
    saveReceipt(directory, receipt);
  }

  if (!isCurrent(directory, receipt.sha)) return;
  if (receipt.state === 'pending') receipt.state = 'incomplete';
  receipt.reason = reason;
  saveReceipt(directory, receipt);
  await notify(receipt.state);
}

function statusCode(state) {
  if (state === 'success') return 0;
  return state === 'failed' || state === 'cancelled' ? 1 : 2;
}

function status(args) {
  const [sha] = args;
  if (args.length > 1 || (args.length === 1 && !shaPattern.test(sha))) {
    throw new WatchError('Usage: status [MERGE_SHA]');
  }
  privateState();
  if (sha) {
    const attempt = latestAttempt(sha);
    if (attempt) return statusCode(report(attempt));
    throw new WatchError('No receipt exists for the requested merge SHA.');
  }
  let newest;
  for (const candidate of readdirSync(root).filter((name) => shaPattern.test(name)).sort()) {
    const attempt = latestAttempt(candidate);
    if (!attempt) continue;
    const receipt = receiptAt(attempt.path);
    if (!newest || receipt.startedAt >= newest.receipt.startedAt) newest = { attempt, receipt };
  }
  if (!newest) throw new WatchError('No watch receipts exist.');
  return statusCode(report(newest.attempt, newest.receipt));
}

async function main([command, ...args]) {
  const directory = dirname(source);
  const sha = dirname(directory).split('/').at(-1);
  // A copied script launched without arguments is the private observer entry point.
  if (command === undefined && shaPattern.test(sha) && directory.startsWith(root + '/') &&
    isCurrent(directory, sha)) return observe(directory);
  if (command === 'start') return start(args);
  if (command === 'status') return status(args);
  throw new WatchError('Usage: watch.mjs start OWNER/REPO PR MERGE_SHA BRANCH WORKFLOW_NAME... | status [MERGE_SHA]');
}

try {
  process.exitCode = (await main(process.argv.slice(2))) ?? 0;
} catch (error) {
  console.error(error instanceof WatchError ? error.message : 'Unable to access or update local watch state.');
  process.exitCode = 2;
}
