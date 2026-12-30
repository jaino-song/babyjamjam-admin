import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync, closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync,
  readSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import { requiredGatesForFiles } from '../ci/aggregate-gate.mjs';

const COMMAND_MS = 8_000;
const CAPTURE_MS = 120_000;
const MAX_API_REQUESTS = 200;
const RETRY_MS = 250;
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_ATTEMPTS = 5;
const MAX_COMMITS = 500;
const MAX_COMMAND_BYTES = 8 * 1024 * 1024;
const MAX_LEDGER_BYTES = 1024 * 1024;
const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i;
const RUN_STATES = new Set(['completed', 'in_progress', 'pending', 'queued', 'requested', 'waiting']);
const CONCLUSIONS = new Set(['action_required', 'cancelled', 'failure', 'neutral', 'skipped', 'stale',
  'startup_failure', 'success', 'timed_out']);
const STATUS_STATES = new Set(['error', 'failure', 'pending', 'success']);

class PacketError extends Error {}

function requireThat(condition, message) {
  if (!condition) throw new PacketError(message);
}

const isId = (value) => Number.isSafeInteger(value) && value > 0;
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const isSha = (value) => typeof value === 'string' && SHA.test(value);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const byId = (left, right) => left.id - right.id;
const unique = (items) => new Set(items).size === items.length;
const splitNull = (text) => text.split('\0').slice(0, -1);

function json(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new PacketError(`Invalid JSON from ${label}`);
  }
}

function commands() {
  const deadline = performance.now() + CAPTURE_MS;
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  gitEnv.GIT_OPTIONAL_LOCKS = '0';
  gitEnv.GIT_NO_REPLACE_OBJECTS = '1';
  gitEnv.GIT_NO_LAZY_FETCH = '1';
  const ghEnv = { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };
  delete ghEnv.GH_DEBUG;
  delete ghEnv.DEBUG;
  let requests = 0;

  function run(program, args, env, label) {
    const remaining = Math.floor(deadline - performance.now());
    requireThat(remaining > 0, 'Capture time limit exceeded');
    const result = spawnSync(program, args, {
      env, encoding: 'utf8', timeout: Math.min(remaining, COMMAND_MS),
      killSignal: 'SIGKILL', maxBuffer: MAX_COMMAND_BYTES,
    });
    requireThat(performance.now() < deadline, 'Capture time limit exceeded');
    requireThat(!result.error && !result.signal, `${label} could not finish within command limits`);
    return result;
  }

  function git(args) {
    const result = run('git', ['-c', 'core.fsmonitor=false', ...args], gitEnv, `git ${args[0]}`);
    requireThat(result.status === 0, `git ${args[0]} failed`);
    return result.stdout;
  }

  async function api(endpoint, { allow404 = false } = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      requests += 1;
      requireThat(requests <= MAX_API_REQUESTS, 'GitHub request limit exceeded');
      const result = run('gh', ['api', '--hostname', 'github.com', '--method', 'GET', '--include',
        '--header', 'Accept: application/vnd.github+json', '--header', 'Cache-Control: no-cache',
        '--header', 'X-GitHub-Api-Version: 2022-11-28', endpoint], ghEnv, 'GitHub read');
      const response = /^(HTTP\/\S+ (\d{3})[^\r\n]*(?:\r?\n[^\r\n]+)*)\r?\n\r?\n([\s\S]*)$/.exec(result.stdout);
      requireThat(response, `GitHub read returned no HTTP response for ${endpoint}`);
      const [, headers, statusText, body] = response;
      const status = Number(statusText);
      if (allow404 && status === 404) return null;
      if (attempt === 0 && [500, 502, 503, 504].includes(status)) {
        await delay(RETRY_MS);
        continue;
      }
      requireThat(result.status === 0 && status === 200, `GitHub read returned HTTP ${status} for ${endpoint}`);
      return { data: json(body, endpoint), next: /^link:.*\brel="next"/im.test(headers) };
    }
  }

  async function pages(endpoint, key) {
    const entries = [];
    let total;
    const separator = endpoint.includes('?') ? '&' : '?';
    for (let number = 1; number <= MAX_PAGES; number += 1) {
      const { data, next } = await api(`${endpoint}${separator}per_page=${PAGE_SIZE}&page=${number}`);
      const page = key ? data?.[key] : data;
      requireThat(Array.isArray(page) && page.length <= PAGE_SIZE, `Invalid page for ${endpoint}`);
      if (key) {
        total ??= data.total_count;
        requireThat(Number.isSafeInteger(total) && total >= 0 && data.total_count === total,
          `Missing or inconsistent item count for ${endpoint}`);
        requireThat(total < PAGE_SIZE * MAX_PAGES, `Page limit reached for ${endpoint}`);
      }
      entries.push(...page);
      if (!next) {
        requireThat(entries.length < PAGE_SIZE * MAX_PAGES, `Page limit reached for ${endpoint}`);
        requireThat(total === undefined || entries.length === total, `Incomplete pages for ${endpoint}`);
        return entries;
      }
      requireThat(page.length > 0, `Empty intermediate page for ${endpoint}`);
    }
    throw new PacketError(`Page limit reached for ${endpoint}`);
  }

  return { git, api, pages };
}

function under(root, path) {
  const name = relative(root, path);
  return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`);
}

function optionalStat(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function canonicalInput(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return resolve(path);
    throw error;
  }
}

function withOutput(git, requestedPath, ledgerPath, capture) {
  const absolute = resolve(requestedPath);
  const directory = realpathSync(dirname(absolute));
  const path = join(directory, basename(absolute));
  const worktrees = splitNull(git(['worktree', 'list', '--porcelain', '-z']))
    .filter((entry) => entry.startsWith('worktree ')).map((entry) => entry.slice('worktree '.length));
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).replace(/\n$/, '');
  requireThat(worktrees.length > 0 && [...worktrees, common].every((root) => !under(canonicalInput(root), path)),
    'Output must be outside the repository and all its worktrees');
  const lock = join(directory, `.${basename(path)}.packet-lock`);
  const ledger = canonicalInput(ledgerPath);
  const ledgerEntry = join(canonicalInput(dirname(resolve(ledgerPath))), basename(ledgerPath));
  requireThat(ledger !== path && ledger !== lock && ledgerEntry !== path && ledgerEntry !== lock,
    'Ledger and output must use separate files');
  try {
    closeSync(openSync(lock, 'wx', 0o600));
  } catch (error) {
    if (error.code === 'EEXIST') throw new PacketError('Output lock already exists');
    throw error;
  }
  return publish();

  async function publish() {
    let temporary;
    let published = false;
    let ready;
    let failure;

    function cleanup(action) {
      try {
        action();
      } catch (error) {
        failure ??= error;
      }
    }

    try {
      const existing = optionalStat(path);
      requireThat(!existing || existing.isFile() || existing.isSymbolicLink(), 'Existing output must be a regular file or symbolic link');
      if (existing) unlinkSync(path);
      const packet = await capture();
      temporary = mkdtempSync(join(directory, '.packet-'));
      chmodSync(temporary, 0o700);
      const staged = join(temporary, 'output.json');
      writeFileSync(staged, `${JSON.stringify(packet, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      chmodSync(staged, 0o600);
      renameSync(staged, path);
      published = true;
      ready = packet.ready;
    } catch (error) {
      failure = error;
    }

    if (temporary) cleanup(() => rmSync(temporary, { recursive: true, force: true }));
    if (failure && published) {
      // Invalidate before releasing the lock so another writer cannot publish first.
      cleanup(() => unlinkSync(path));
      published = false;
    }
    cleanup(() => unlinkSync(lock));
    if (failure) {
      if (published) cleanup(() => unlinkSync(path));
      throw failure;
    }
    return ready;
  }
}

function readLedger(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENOENT') throw new PacketError('Missing operator ledger');
    throw error;
  }
  try {
    const info = fstatSync(fd);
    requireThat(info.isFile() && info.size <= MAX_LEDGER_BYTES, 'Ledger must be a regular file of at most 1 MiB');
    const bytes = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, null);
      if (read === 0) break;
      count += read;
    }
    requireThat(count === info.size, 'Ledger changed while being read');
    return bytes.toString('utf8', 0, count);
  } finally {
    closeSync(fd);
  }
}

function localHead(git) {
  requireThat(git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']) === '',
    'Local worktree must be clean');
  requireThat(git(['rev-parse', '--is-shallow-repository']).trim() === 'false', 'Local history must be complete');
  const head = git(['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  requireThat(isSha(head), 'Invalid local HEAD');
  return head;
}

async function pullIdentity({ api }, repository, pr, localSha) {
  const repo = `repos/${repository}`;
  const { data: pull } = await api(`${repo}/pulls/${pr}`);
  requireThat(pull?.number === pr && pull.state === 'open' && pull.merged === false, 'PR must be open');
  requireThat(pull.base?.repo?.full_name?.toLowerCase() === repository.toLowerCase() && isText(pull.base.ref)
    && isSha(pull.base.sha) && isId(pull.base.repo.id), 'PR base identity is missing or mismatched');
  requireThat(pull.head?.sha === localSha && isText(pull.head.ref) && isId(pull.head.repo?.id),
    'PR head does not match local HEAD or has missing identity');
  const { data: branch } = await api(`${repo}/branches/${encodeURIComponent(pull.base.ref)}`);
  requireThat(branch?.name === pull.base.ref && branch.commit?.sha === pull.base.sha,
    'PR base SHA does not match the live base branch');
  return { repository, pr, baseRef: pull.base.ref, baseSha: pull.base.sha, headSha: localSha,
    headRef: pull.head.ref, baseRepoId: pull.base.repo.id, headRepoId: pull.head.repo.id,
    url: `https://github.com/${repository}/pull/${pr}` };
}

function localChanges(git, base, head) {
  const mergeBases = git(['merge-base', '--all', base, head]).trim().split('\n');
  requireThat(mergeBases.length === 1 && isSha(mergeBases[0]), 'Candidate must have one local merge base');
  const [mergeBase] = mergeBases;
  const diff = (start, end) => splitNull(git([
    'diff', '--no-relative', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', start, end, '--',
  ]));
  const changedPaths = diff(mergeBase, head).sort();
  const history = git(['rev-list', '--parents', '--topo-order', `--max-count=${MAX_COMMITS + 1}`, `${mergeBase}..${head}`])
    .trim().split('\n').filter(Boolean).map((line) => line.split(' '));
  requireThat(history.length <= MAX_COMMITS, 'Candidate commit limit exceeded');
  requireThat(changedPaths.length > 0 && history.length > 0, 'Candidate has no changes to audit');
  const commits = new Map();
  const mergeCommits = [];
  for (const [commit, ...parents] of history) {
    requireThat(parents.length > 0 && [commit, ...parents].every(isSha), 'Candidate history is incomplete');
    if (parents.length > 1) mergeCommits.push(commit);
    else commits.set(commit, diff(parents[0], commit));
  }
  return { mergeBase, changedPaths, commits, mergeCommits };
}

function textList(value, label) {
  requireThat(Array.isArray(value) && value.every(isText) && unique(value), `Invalid or missing ${label} in ledger`);
  return value;
}

function ledgerEvidence(ledger, pr, changes) {
  requireThat(ledger?.version === 1, 'Ledger version must be 1');
  for (const property of ['repository', 'pr', 'baseRef', 'baseSha', 'headSha']) {
    requireThat(ledger[property] === pr[property], `Ledger ${property} does not match the candidate`);
  }
  requireThat(ledger.mergeBase === changes.mergeBase, 'Ledger mergeBase does not match local history');
  const facts = {};
  for (const property of ['approval', 'contract', 'rollout', 'rollback']) {
    const fact = ledger[property];
    requireThat(isObject(fact) && isText(fact.summary) && isText(fact.evidence), `Missing ledger ${property} fact or reference`);
    facts[property] = { summary: fact.summary, evidence: fact.evidence };
  }

  const sharedPaths = textList(ledger.sharedPaths, 'sharedPaths');
  const claims = new Set();
  const pathsByUnit = new Map();
  requireThat(Array.isArray(ledger.units) && ledger.units.length > 0, 'Ledger must contain units');
  const units = ledger.units.map((unit) => {
    requireThat(isObject(unit) && isText(unit.id) && isId(unit.round) && isText(unit.reviewEvidence)
      && ['PASS', 'FAIL', 'BLOCKED', 'INCONCLUSIVE', 'PENDING'].includes(unit.verdict),
    'Unit must have an ID, review round, explicit verdict and review evidence');
    const commits = textList(unit.commits, 'unit commits');
    requireThat(commits.length > 0, 'Each unit must identify its commits');
    const changed = new Set();
    for (const commit of commits) {
      requireThat(changes.commits.has(commit) && !claims.has(commit), 'Ledger commit is off-candidate, a merge, or assigned multiple times');
      claims.add(commit);
      for (const path of changes.commits.get(commit)) changed.add(path);
    }
    for (const path of changed) pathsByUnit.set(path, (pathsByUnit.get(path) ?? 0) + 1);
    return { id: unit.id, round: unit.round, verdict: unit.verdict, reviewEvidence: unit.reviewEvidence,
      commits, paths: [...changed].sort(), deferred: textList(unit.deferred, 'unit deferred'),
      unproven: textList(unit.unproven, 'unit unproven') };
  });
  requireThat(unique(units.map((unit) => unit.id)), 'Duplicate ledger unit ID');
  requireThat(claims.size === changes.commits.size, 'Ledger does not cover every non-merge candidate commit');
  for (const [path, count] of pathsByUnit) {
    requireThat(count < 2 || sharedPaths.includes(path), 'Ledger omits a shared path touched by multiple units');
  }
  requireThat(sharedPaths.every((path) => pathsByUnit.has(path) || changes.changedPaths.includes(path)),
    'Ledger shared path was not changed on the candidate');

  requireThat(Array.isArray(ledger.verification) && ledger.verification.length > 0, 'Missing ledger verification evidence');
  const verification = ledger.verification.map((entry) => {
    requireThat(isObject(entry) && entry.headSha === pr.headSha && isText(entry.command) && isText(entry.evidence)
      && ['passed', 'failed', 'pending'].includes(entry.result), 'Verification entry lacks evidence or matches a different SHA');
    return { headSha: entry.headSha, command: entry.command, result: entry.result, evidence: entry.evidence };
  });
  const expectedWorkflows = textList(ledger.expectedWorkflows, 'expectedWorkflows');
  requireThat(expectedWorkflows.length > 0, 'Ledger expectedWorkflows must be explicit and non-empty');
  requireThat(Array.isArray(ledger.requiredChecks) && ledger.requiredChecks.length > 0,
    'Ledger requiredChecks must be explicit and non-empty');
  const requiredChecks = ledger.requiredChecks.map((check) => {
    requireThat(isObject(check) && isText(check.context) && (check.appId === null || isId(check.appId)),
      'Each ledger required check needs a context and an appId (null for a commit status)');
    return { context: check.context, appId: check.appId };
  });
  requireThat(unique(requiredChecks.map(checkKey)), 'Duplicate ledger required check');
  return { ...facts, units, sharedPaths, verification, expectedWorkflows, requiredChecks };
}

function checkKey({ context, appId }) {
  return JSON.stringify([context, appId]);
}

async function protection(client, repo, base) {
  const branch = encodeURIComponent(base);
  const classic = await client.api(`${repo}/branches/${branch}/protection/required_status_checks`, { allow404: true });
  const rules = await client.pages(`${repo}/rules/branches/${branch}`);
  const required = new Map();
  function add(context, appId, source) {
    requireThat(isText(context) && (appId === null || isId(appId)), 'Invalid required check in branch protection');
    const key = checkKey({ context, appId });
    if (!required.has(key)) required.set(key, { context, appId, sources: [] });
    const sources = required.get(key).sources;
    if (!sources.includes(source)) sources.push(source);
  }
  if (classic) {
    const { contexts, checks } = classic.data ?? {};
    requireThat(Array.isArray(contexts) && (checks === undefined || Array.isArray(checks)), 'Invalid classic protection response');
    const names = new Set();
    for (const check of checks ?? []) {
      requireThat(isObject(check) && Object.hasOwn(check, 'app_id'), 'Missing classic required check app identity');
      add(check.context, check.app_id === -1 ? null : check.app_id, 'classic');
      names.add(check.context);
    }
    for (const context of contexts) {
      if (!names.has(context)) add(context, null, 'classic');
    }
  }
  const statusRules = new Set();
  for (const rule of rules) {
    requireThat(isText(rule?.type), 'Invalid branch ruleset response');
    if (rule.type === 'workflows' || rule.type === 'required_workflows') {
      throw new PacketError('Required workflow ruleset needs independent evidence');
    }
    if (rule.type === 'code_scanning' || rule.type === 'merge_queue') {
      throw new PacketError(`Branch rule ${rule.type} needs independent evidence`);
    }
    if (rule.type !== 'required_status_checks') continue;
    const checks = rule.parameters?.required_status_checks;
    requireThat(Array.isArray(checks) && checks.length > 0, 'Invalid required-status-check ruleset');
    const identity = rule.ruleset_id ?? JSON.stringify(rule);
    requireThat(!statusRules.has(identity), 'Duplicate required-status-check rule in paginated evidence');
    statusRules.add(identity);
    for (const check of checks) add(check?.context, check?.integration_id ?? null, 'ruleset');
  }
  const checks = [...required.values()].sort((left, right) => checkKey(left).localeCompare(checkKey(right)));
  requireThat(checks.length > 0, 'No required checks were returned by branch protection');
  return { classic: classic === null ? 'absent (HTTP 404)' : 'present', rulesets: 'read', checks };
}

function runState(record, label) {
  requireThat(isId(record?.id) && RUN_STATES.has(record.status)
    && (record.conclusion === null || CONCLUSIONS.has(record.conclusion)),
    `Invalid ${label} identity or result`);
  return { id: record.id, status: record.status, conclusion: record.conclusion };
}

function evidenceLink(value, label) {
  // Strip query and fragment data from external links and reject embedded credentials.
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new PacketError(`Missing or invalid ${label} link`);
  }
  requireThat(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password, `Invalid ${label} link`);
  return `${url.origin}${url.pathname}`;
}

async function ciInventory(client, repo, pr) {
  const sha = pr.headSha;
  const workflowRuns = await client.pages(`${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs');
  const checkRuns = await client.pages(`${repo}/commits/${sha}/check-runs?filter=all`, 'check_runs');
  const commitStatuses = await client.pages(`${repo}/commits/${sha}/statuses`);
  const runs = workflowRuns.map((run) => {
    const state = runState(run, 'workflow');
    requireThat(run.head_sha === sha && isId(run.workflow_id) && isId(run.run_number) && isId(run.run_attempt)
      && run.run_attempt <= MAX_ATTEMPTS && isId(run.check_suite_id) && isText(run.name) && isText(run.event)
      && Array.isArray(run.pull_requests), 'Wrong SHA, missing attribution, or attempt limit reached for workflow run');
    const associations = run.pull_requests.map((pull) => ({ number: pull.number, baseRef: pull.base?.ref,
      baseSha: pull.base?.sha, baseRepoId: pull.base?.repo?.id, headSha: pull.head?.sha, headRepoId: pull.head?.repo?.id }));
    return { ...state, workflowId: run.workflow_id, runNumber: run.run_number, attempt: run.run_attempt,
      name: run.name, event: run.event, headSha: sha, checkSuiteId: run.check_suite_id,
      link: evidenceLink(run.html_url, 'workflow'), pullRequests: associations.sort((left, right) => left.number - right.number) };
  }).sort(byId);
  const checks = checkRuns.map((check) => {
    const state = runState(check, 'check');
    requireThat(check.head_sha === sha && isText(check.name) && isId(check.app?.id) && isText(check.app.slug)
      && isId(check.check_suite?.id), 'Wrong SHA or missing check run attribution');
    return { ...state, name: check.name, headSha: sha, appId: check.app.id, app: check.app.slug,
      checkSuiteId: check.check_suite.id, link: evidenceLink(check.html_url ?? check.details_url, 'check') };
  }).sort(byId);
  const statuses = commitStatuses.map((status) => {
    requireThat(isId(status?.id) && isText(status.context) && STATUS_STATES.has(status.state)
      && Number.isFinite(Date.parse(status.created_at)) && (status.sha === undefined || status.sha === sha),
    'Wrong SHA or invalid commit status');
    return { id: status.id, context: status.context, state: status.state, headSha: sha, createdAt: status.created_at,
      link: evidenceLink(status.target_url || status.url || `${pr.url}/checks`, 'commit status') };
  }).sort(byId);
  for (const collection of [runs, checks, statuses]) {
    requireThat(unique(collection.map((entry) => entry.id)), 'Duplicate IDs in paginated CI evidence');
  }
  return { runs, checks, statuses };
}

async function workflowJobs(client, repo, runs) {
  const jobs = [];
  for (const run of runs) {
    for (let attempt = 1; attempt <= run.attempt; attempt += 1) {
      const entries = await client.pages(`${repo}/actions/runs/${run.id}/attempts/${attempt}/jobs`, 'jobs');
      for (const job of entries) {
        const state = runState(job, 'job');
        const checkId = Number(/\/check-runs\/(\d+)$/.exec(job.check_run_url)?.[1]);
        requireThat(job.run_id === run.id && job.run_attempt === attempt && job.head_sha === run.headSha
          && isText(job.name) && isId(checkId)
          && job.check_run_url.toLowerCase() === `https://api.github.com/${repo}/check-runs/${checkId}`.toLowerCase(),
        'Wrong SHA or mismatched workflow/job attempt evidence');
        jobs.push({ ...state, name: job.name, runId: run.id, attempt, headSha: run.headSha, checkId,
          link: evidenceLink(job.html_url, 'job') });
      }
    }
  }
  requireThat(unique(jobs.map((job) => job.id)) && unique(jobs.map((job) => job.checkId)), 'Ambiguous workflow job IDs');
  return jobs.sort(byId);
}

function success(run) {
  return run.status === 'completed' && run.conclusion === 'success';
}

function evaluate(pr, changes, ledger, branchChecks, { runs, checks, statuses }, jobs) {
  const issues = [];
  const workflowNames = new Set(ledger.expectedWorkflows);
  const requiredJobs = new Map(requiredGatesForFiles(changes.changedPaths).map((gate) => [gate.workflow, gate.jobs]));
  for (const workflow of requiredJobs.keys()) {
    if (!workflowNames.has(workflow)) issues.push(`Ledger omits a repository-required workflow: ${workflow}`);
  }
  const latest = new Map();
  for (const name of workflowNames) {
    const relatedRuns = runs.filter((run) => run.name === name
      && (run.pullRequests.length === 0 || run.pullRequests.some((pull) => pull.number === pr.pr)));
    const unsupportedEvents = new Set(relatedRuns.map((run) => run.event));
    unsupportedEvents.delete('pull_request');
    for (const event of unsupportedEvents) issues.push(`Unsupported required workflow event for ${name}: ${event}`);
    const candidates = relatedRuns.filter((run) => run.event === 'pull_request');
    if (!candidates.length) {
      issues.push(`Missing workflow: ${name}`);
      continue;
    }
    if (new Set(candidates.map((run) => run.workflowId)).size !== 1 || !unique(candidates.map((run) => run.runNumber))) {
      issues.push(`Ambiguous workflow runs: ${name}`);
      continue;
    }
    const run = candidates.sort((left, right) => right.runNumber - left.runNumber)[0];
    const matches = run.pullRequests.filter((pull) => pull.number === pr.pr && pull.baseRepoId === pr.baseRepoId);
    if (matches.length !== 1 || !isDeepStrictEqual(matches[0], { number: pr.pr, baseRef: pr.baseRef,
      baseSha: pr.baseSha, baseRepoId: pr.baseRepoId, headSha: pr.headSha, headRepoId: pr.headRepoId })) {
      issues.push(`Stale or unproven PR identity for workflow: ${name}`);
      continue;
    }
    latest.set(name, run);
    const currentJobs = jobs.filter((job) => job.runId === run.id && job.attempt === run.attempt);
    if (!success(run)) issues.push(`Workflow ${name} is ${run.conclusion ?? run.status}`);
    if (!currentJobs.some(success) || currentJobs.some((job) => job.status !== 'completed' || job.conclusion === null)) {
      issues.push(`Incomplete jobs for workflow: ${name}`);
    }
    for (const jobName of requiredJobs.get(name) ?? []) {
      const matches = currentJobs.filter((job) => job.name === jobName);
      if (matches.length === 0) {
        issues.push(`Missing required job for workflow ${name}: ${jobName}`);
      } else if (matches.length > 1) {
        issues.push(`Ambiguous required job for workflow ${name}: ${jobName}`);
      } else if (!success(matches[0])) {
        const [job] = matches;
        const result = job.status === 'completed' ? job.conclusion ?? 'missing a conclusion' : job.status;
        issues.push(`Required job ${jobName} for workflow ${name} is ${result}`);
      }
    }
  }

  const jobsByCheck = new Map(jobs.map((job) => [job.checkId, job]));
  const runsById = new Map(runs.map((run) => [run.id, run]));
  const expectedKeys = new Set(ledger.requiredChecks.map(checkKey));
  for (const required of branchChecks.checks) {
    if (!ledger.requiredChecks.some((check) => check.context === required.context
      && (required.appId === null || required.appId === check.appId))) {
      issues.push(`Ledger omits branch-required check: ${required.context}`);
    }
    if (required.appId === null) {
      const sources = checks.filter((check) => check.name === required.context)
        .map((check) => ({ context: check.name, appId: check.appId }));
      if (statuses.some((status) => status.context === required.context)) sources.push({ context: required.context, appId: null });
      if (sources.some((source) => !expectedKeys.has(checkKey(source)))) {
        issues.push(`Undeclared provider for branch-required check: ${required.context}`);
      }
    }
  }

  const selectedChecks = [];
  for (const check of ledger.requiredChecks) {
    const { context, appId } = check;
    if (appId === null) {
      const candidates = statuses.filter((status) => status.context === context)
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
      const [status, previous] = candidates;
      if (!status || (previous && Date.parse(status.createdAt) === Date.parse(previous.createdAt))) {
        issues.push(`Missing or ambiguous commit status: ${context}`);
      } else {
        selectedChecks.push({ ...check, statusId: status.id });
        if (status.state !== 'success') issues.push(`Commit status ${context} is ${status.state}`);
      }
      continue;
    }

    const candidates = checks.filter((record) => record.name === context && record.appId === appId);
    const current = candidates.filter((record) => {
      if (record.app !== 'github-actions') return true;
      const job = jobsByCheck.get(record.id);
      const run = runsById.get(job?.runId);
      if (run && run.event !== 'pull_request') {
        issues.push(`Unsupported required Actions check event for ${context}: ${run.event}`);
        return false;
      }
      const active = latest.get(run?.name);
      if (!job || !run || !active || run.checkSuiteId !== record.checkSuiteId || job.name !== context) {
        issues.push(`Unattributed Actions check: ${context}`);
        return false;
      }
      return active.id === run.id && run.attempt === job.attempt;
    });
    if (current.length !== 1) {
      issues.push(`Missing or ambiguous current check run: ${context}`);
      continue;
    }
    const [record] = current;
    selectedChecks.push({ ...check, checkRunId: record.id });
    const job = jobsByCheck.get(record.id);
    if (!success(record) || (record.app === 'github-actions' && !success(job))) {
      issues.push(`Check ${context} is ${record.conclusion ?? record.status}${job ? ` (job ${job.conclusion ?? job.status})` : ''}`);
    }
  }
  for (const unit of ledger.units) {
    if (unit.verdict !== 'PASS') issues.push(`Unit ${unit.id} review is ${unit.verdict}`);
  }
  if (ledger.verification.some((entry) => entry.result !== 'passed')) issues.push('Ledger verification has unfinished or failed entries');
  return { issues, selectedChecks, selectedWorkflows: [...latest.values()].map(({ name, id, attempt }) => ({ name, id, attempt })) };
}

async function main(args) {
  const [repository, number, ledgerPath, output, flag] = args;
  requireThat(output && ledgerPath, 'Usage: node scripts/agent/packet.mjs OWNER/REPO PR LEDGER.json OUTPUT.json [--final]');
  const captureId = randomUUID();
  const client = commands();
  const { git } = client;
  const ready = await withOutput(git, output, ledgerPath, async () => {
    requireThat((args.length === 4 || (args.length === 5 && flag === '--final'))
      && REPO.test(repository) && !repository.endsWith('/.') && !repository.endsWith('/..')
      && /^[1-9]\d*$/.test(number) && isId(Number(number)),
    'Usage: node scripts/agent/packet.mjs OWNER/REPO PR LEDGER.json OUTPUT.json [--final]');
    const final = flag === '--final';
    const source = readLedger(ledgerPath);
    const head = localHead(git);
    const pr = await pullIdentity(client, repository, Number(number), head);
    const changes = localChanges(git, pr.baseSha, head);
    const ledger = ledgerEvidence(json(source, 'operator ledger'), pr, changes);
    const repo = `repos/${repository}`;
    const branchChecks = await protection(client, repo, pr.baseRef);
    const inventory = await ciInventory(client, repo, pr);
    const jobs = await workflowJobs(client, repo, inventory.runs);
    const evaluation = evaluate(pr, changes, ledger, branchChecks, inventory, jobs);
    if (final) {
      requireThat(evaluation.issues.length === 0, `Final evidence is incomplete: ${evaluation.issues.join('; ')}`);
      const refreshedProtection = await protection(client, repo, pr.baseRef);
      const refreshedInventory = await ciInventory(client, repo, pr);
      requireThat(isDeepStrictEqual(branchChecks, refreshedProtection) && isDeepStrictEqual(inventory, refreshedInventory),
        'Protection or CI changed during capture; refresh the packet');
    }
    const currentPr = await pullIdentity(client, repository, Number(number), head);
    requireThat(isDeepStrictEqual(pr, currentPr) && localHead(git) === head, 'PR, live base, or local HEAD changed during capture');
    requireThat(readLedger(ledgerPath) === source, 'Ledger changed during capture');
    return { version: 1, captureId, mode: final ? 'final' : 'provisional', ready: final, capturedAt: new Date().toISOString(),
      pr, mergeBase: changes.mergeBase, changedPaths: changes.changedPaths, mergeCommits: changes.mergeCommits,
      ledger, ci: { branchChecks, ...inventory, jobs, ...evaluation } };
  });
  const summary = ready ? 'Final audit evidence captured' : 'Provisional audit evidence captured (ready=false)';
  process.stdout.write(`${summary}\ncaptureId=${captureId}\n`);
}

main(process.argv.slice(2)).catch((error) => {
  // Subprocess output and filesystem exceptions can include secrets or private paths.
  const message = error instanceof PacketError ? error.message : 'Could not read inputs or safely publish the packet';
  process.stderr.write(`packet: ${message.replace(/[\x00-\x1f\x7f]/g, ' ')}\n`
    + 'packet: Capture invalidated. Any existing output is stale for this invocation.\n');
  process.exitCode = 1;
});
