import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from './deps.mjs';

const root = 'fixture-root';
const child = 'fixture-child';
const rootId = root + '@1.0.0';
const childId = child + '@1.0.0';
const integrity = 'fixture-integrity';
const github = 'https://api.github.com';
const repoUrl = github + '/repos/example/fixture-root';

const registryUrl = (name) => 'https://registry.npmjs.org/' + encodeURIComponent(name);
const reviewedUrl = (name) => github + '/advisories?ecosystem=npm&type=reviewed&affects=' + encodeURIComponent(name) + '&per_page=50';

function release(name, version = '1.0.0') {
  return {
    name,
    version,
    dist: { integrity },
    repository: { url: 'https://code.example.invalid/fixtures/' + name },
  };
}

function mockPackage(responses, ...releases) {
  const [{ name }] = releases;
  const versions = Object.fromEntries(releases.map((entry) => [entry.version, entry]));
  responses.set(registryUrl(name), { body: { name, versions } });
  responses.set(reviewedUrl(name), { body: [] });
}

function fixture() {
  const lock = {
    lockfileVersion: '9.0',
    importers: {
      '.': { dependencies: { [root]: { specifier: '^1.0.0', version: '1.0.0' } } },
    },
    packages: {
      [rootId]: { resolution: { integrity } },
      [childId]: { resolution: { integrity } },
    },
    snapshots: {
      [rootId]: { dependencies: { [child]: '1.0.0' } },
      [childId]: {},
    },
  };
  const rootRelease = { ...release(root), dependencies: { [child]: '^1.0.0' } };
  const responses = new Map();
  mockPackage(responses, rootRelease);
  mockPackage(responses, release(child));
  return { lock, rootRelease, responses, args: [rootId] };
}

function writeFixture(t, lock) {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-deps-refusals-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // JSON is a YAML subset and lets each case change just the fixture data it needs.
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), JSON.stringify(lock, null, 2));
  return cwd;
}

async function preflight(t, { lock, responses, args }) {
  const cwd = writeFixture(t, lock);
  const requests = [];
  const unexpected = [];
  const output = [];
  const exitCode = await run(args, {
    cwd,
    request: responses && (async (url) => {
      requests.push(url.href);
      const response = responses.get(url.href);
      if (response === undefined) {
        unexpected.push(url.href);
        return { failure: 'Unexpected mock request.' };
      }
      return typeof response === 'function' ? response() : response;
    }),
    write: (value) => output.push(value),
  });
  assert.deepEqual(unexpected, []);
  assert.equal(output.length, 1);
  return { exitCode, report: JSON.parse(output[0]), requests };
}

function assertRefusal({ exitCode, report }, source, subject, reason) {
  assert.equal(exitCode, 1);
  assert.equal(report.status, 'incomplete');
  const expected = subject === undefined ? { source, reason } : { source, subject, reason };
  assert.ok(report.missingEvidence.some((entry) => (
    entry.source === source && entry.subject === subject && entry.reason === reason
  )), 'Expected ' + JSON.stringify(expected) + ' in ' + JSON.stringify(report.missingEvidence));
}

test('the refusal fixture completes with consistent lock, metadata and advisories', async (t) => {
  const { exitCode, report } = await preflight(t, fixture());
  assert.equal(exitCode, 0);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.missingEvidence, []);
});

test('Python imports PyYAML in isolation from the checkout and PYTHONPATH', async (t) => {
  const cli = fileURLToPath(new URL('./deps.mjs', import.meta.url));
  const cwd = writeFixture(t, { lockfileVersion: 'fixture-version' });
  const pythonPath = writeFixture(t, {});
  for (const dir of [cwd, pythonPath]) {
    writeFileSync(join(dir, 'yaml.py'), 'raise ImportError("fixture module shadowed PyYAML")\n');
  }
  for (const [label, path] of [['checkout', ''], ['PYTHONPATH', pythonPath]]) {
    await t.test(label, () => {
      const child = spawnSync(process.execPath, [cli, rootId], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, PYTHONPATH: path },
      });
      assert.equal(child.stderr, '');
      assertRefusal({ exitCode: child.status, report: JSON.parse(child.stdout) },
        'preflight', undefined, 'Expected pnpm v9 lockfile with importers, packages, and snapshots.');
    });
  }
});

test('npm redirects are refused once without reading the destination', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: url.href, redirect: options.redirect });
    return new Response(null, {
      status: 302,
      headers: { location: 'https://untrusted.invalid/fixture-location' },
    });
  });
  const result = await preflight(t, { ...fixture(), responses: undefined });
  assertRefusal(result, 'npm', root, 'npm redirect refused (HTTP 302).');
  assert.deepEqual(calls, [{ url: registryUrl(root), redirect: 'manual' }]);
  assert.doesNotMatch(JSON.stringify(result.report), /untrusted\.invalid|fixture-location/);
});

test('exact npm metadata still refuses a streamed response beyond 12 MiB', async (t) => {
  const lock = { lockfileVersion: '9.0', importers: {}, packages: {}, snapshots: {} };
  let cancelled = false;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url.href);
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(12 * 1024 * 1024 + 1)); },
      cancel() { cancelled = true; },
    });
    return new Response(body);
  });
  const result = await preflight(t, { lock, args: ['next@1.0.0'] });
  assertRefusal(result, 'npm', 'next@1.0.0', 'npm response exceeded the byte limit.');
  assert.deepEqual(calls, [registryUrl('next') + '/1.0.0']);
  assert.equal(cancelled, true);
});

test('an oversized exact fallback never retries, even when stream cancellation fails', async (t) => {
  const lock = { lockfileVersion: '9.0', importers: {}, packages: {}, snapshots: {} };
  const calls = [];
  const cancelled = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: url.href, redirect: options.redirect });
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(12 * 1024 * 1024 + 1)); },
      cancel() {
        cancelled.push(url.href);
        if (url.pathname.endsWith('/1.0.0')) throw new Error('Fixture cancellation failed.');
      },
    });
    return new Response(body);
  });
  const result = await preflight(t, { lock, args: [rootId] });
  assertRefusal(result, 'npm', rootId, 'npm response exceeded the byte limit.');
  assertRefusal(result, 'npm', rootId, 'Exact public release metadata is unavailable.');
  const expected = [registryUrl(root), registryUrl(root) + '/1.0.0'];
  assert.deepEqual(calls, expected.map((url) => ({ url, redirect: 'manual' })));
  assert.deepEqual(cancelled, expected);
  assert.deepEqual(result.report.advisoryCoverage, []);
});

test('failed exact fallbacks leave other evidence intact and validate identity and integrity', async (t) => {
  const cases = [
    ['absent release', { status: 404 }, 'HTTP 404.'],
    ['wrong name', { body: release('unexpected-package') }, 'Invalid exact public npm release metadata.'],
    ['wrong version', { body: release(child, '1.0.1') }, 'Invalid exact public npm release metadata.'],
    ['wrong integrity', { body: { ...release(child), dist: { integrity: 'wrong-integrity' } } },
      'Lockfile integrity does not match public npm metadata.'],
  ];
  for (const [label, response, reason] of cases) {
    await t.test(label, async (t) => {
      const f = fixture();
      f.responses.set(registryUrl(child), { failure: 'npm response exceeded the byte limit.' });
      f.responses.set(registryUrl(child) + '/1.0.0', response);
      const result = await preflight(t, f);
      assertRefusal(result, 'npm', childId, reason);
      assert.ok(result.report.advisoryCoverage.some(({ name }) => name === root));
      assert.deepEqual(result.requests.filter((url) => url.startsWith(registryUrl(child))), [
        registryUrl(child), registryUrl(child) + '/1.0.0',
      ]);
    });
  }
});

test('fallback only reads eligible exact versions of public nonlocal names', async (t) => {
  const f = fixture();
  const local = 'fixture-local';
  const lockOnly = 'fixture-lock-only';
  for (const name of [local, lockOnly]) {
    const id = name + '@1.0.0';
    f.lock.packages[id] = { resolution: { integrity } };
    f.lock.snapshots[id] = {};
    f.lock.snapshots[rootId].dependencies[name] = '1.0.0';
  }
  f.rootRelease.dependencies[local] = '^1.0.0';
  f.lock.packages['Fixture-Local@2.0.0'] = { resolution: { type: 'directory', directory: 'fixtures/local' } };
  f.lock.snapshots['Fixture-Local@2.0.0'] = {};
  f.lock.overrides = { [child + '@1.0.1']: 'v1.0.1' };
  f.responses.set(registryUrl(child), { failure: 'npm response exceeded the byte limit.' });
  f.responses.set(registryUrl(child) + '/1.0.0', { body: release(child) });

  const result = await preflight(t, f);
  assertRefusal(result, 'npm', local + '@1.0.0', 'Lockfile also identifies this name as a local or non-registry package.');
  assertRefusal(result, 'npm', lockOnly + '@1.0.0', 'Package name lacks public npm provenance for external reads.');
  assertRefusal(result, 'npm', child + '@v1.0.1', 'Expected an exact public npm version.');
  assert.deepEqual(result.requests, [
    registryUrl(root), registryUrl(child), registryUrl(child) + '/1.0.0', reviewedUrl(root), reviewedUrl(child),
  ]);
});

test('a non-size packument failure does not trigger an exact lookup', async (t) => {
  const f = fixture();
  f.responses.set(registryUrl(child), { status: 404 });
  const result = await preflight(t, f);
  assertRefusal(result, 'npm', child, 'HTTP 404.');
  assert.deepEqual(result.requests, [registryUrl(root), registryUrl(child), reviewedUrl(root)]);
});

test('the 160-request cap refuses further reads and reports incomplete evidence', async (t) => {
  const lock = { lockfileVersion: '9.0', importers: {}, packages: {}, snapshots: {} };
  const names = Array.from({ length: 81 }, (_, index) => 'fixture-budget-' + (index + 1));
  const responses = new Map();
  for (const name of names) mockPackage(responses, release(name));
  t.mock.method(performance, 'now', () => 0);

  const result = await preflight(t, { lock, responses, args: names.map((name) => name + '@1.0.0') });
  assert.equal(result.requests.length, 160);
  assert.equal(result.requests.at(-1), reviewedUrl(names[78]));
  assertRefusal(result, 'reviewedAdvisories', names[79], 'External read deadline or request limit reached.');
});

test('a packument that exhausts the request budget leaves no attempt for its exact fallback', async (t) => {
  const lock = { lockfileVersion: '9.0', importers: {}, packages: {}, snapshots: {} };
  const names = Array.from({ length: 159 }, (_, index) => 'fixture-budget-' + (index + 1));
  const responses = new Map();
  for (const name of names) mockPackage(responses, release(name));
  responses.set(registryUrl(root), { failure: 'npm response exceeded the byte limit.' });
  t.mock.method(performance, 'now', () => 0);

  const result = await preflight(t, { lock, responses, args: [...names.map((name) => name + '@1.0.0'), rootId] });
  assert.equal(result.requests.length, 160);
  assert.equal(result.requests.at(-1), registryUrl(root));
  assertRefusal(result, 'npm', rootId, 'External read deadline or request limit reached.');
});

test('transient reads retry once and report the final HTTP failure', async (t) => {
  for (const status of [408, 500, 502, 503, 504]) {
    await t.test('HTTP ' + status, async (t) => {
      const f = fixture();
      let now = 0;
      t.mock.method(performance, 'now', () => now);
      f.responses.set(reviewedUrl(root), () => {
        // Leave enough elapsed-time budget to retry, but less than the backoff would need.
        if (now === 0) {
          now = 119_750;
          return { status };
        }
        return { status: 503 };
      });
      const result = await preflight(t, f);
      assert.equal(result.requests.filter((url) => url === reviewedUrl(root)).length, 2);
      assertRefusal(result, 'reviewedAdvisories', root, 'HTTP 503.');
    });
  }
});

test('a public release with different integrity fails the locked snapshot check', async (t) => {
  const f = fixture();
  f.rootRelease.dist.integrity = 'different-fixture-integrity';
  assertRefusal(await preflight(t, f), 'npm', rootId, 'Lockfile integrity does not match public npm metadata.');
});

test('a locally resolved target name stays local and reports missing public evidence', async (t) => {
  const f = fixture();
  f.lock.packages[rootId].resolution = { directory: 'fixtures/root', type: 'directory' };
  const result = await preflight(t, f);
  assertRefusal(result, 'npm', rootId, 'Lockfile also identifies this name as a local or non-registry package.');
  assert.deepEqual(result.requests, []);
});

test('a case variant of a non-registry name stays local before exact npm reads', async (t) => {
  const f = fixture();
  f.lock.packages['TypeScript@1.0.0'] = { resolution: { directory: 'fixtures/local', type: 'directory' } };
  f.lock.snapshots['TypeScript@1.0.0'] = {};
  f.args = ['typescript@1.0.0'];
  const result = await preflight(t, f);
  assertRefusal(result, 'npm', 'typescript@1.0.0', 'Lockfile also identifies this name as a local or non-registry package.');
  assert.deepEqual(result.requests, []);
});

test('a mixed-case workspace importer link blocks reads for a lowercase target', async (t) => {
  const f = fixture();
  f.lock.importers['.'].dependencies['Fixture-Workspace'] = {
    specifier: 'workspace:*', version: 'link:fixtures/workspace',
  };
  f.lock.importers['fixtures/workspace'] = {};
  f.args = ['fixture-workspace@1.0.0'];
  mockPackage(f.responses, release('fixture-workspace'));

  const result = await preflight(t, f);
  assert.deepEqual(result.requests, []);
  assertRefusal(result, 'npm', f.args[0], 'Lockfile also identifies this name as a local or non-registry package.');
});

test('a lowercase non-registry snapshot blocks reads for a mixed-case target', async (t) => {
  const f = fixture();
  f.lock.packages['fixture-local@1.0.0'] = { resolution: { directory: 'fixtures/local', type: 'directory' } };
  f.lock.snapshots['fixture-local@1.0.0'] = {};
  f.args = ['Fixture-Local@1.0.0'];
  mockPackage(f.responses, release('Fixture-Local'));

  const result = await preflight(t, f);
  assert.deepEqual(result.requests, []);
  assertRefusal(result, 'npm', f.args[0], 'Lockfile also identifies this name as a local or non-registry package.');
});

test('a private upstream repository prevents advisory reads', async (t) => {
  const f = fixture();
  f.rootRelease.repository.url = 'https://github.com/example/fixture-root.git';
  f.responses.set(repoUrl, { body: { private: true } });
  const advisories = repoUrl + '/security-advisories?state=published&per_page=50';
  f.responses.set(advisories, { body: [] });
  const result = await preflight(t, f);
  assertRefusal(result, 'upstreamAdvisories', root + ' (example/fixture-root)',
    'Upstream repository could not be verified as public.');
  assert.ok(result.requests.includes(repoUrl));
  assert.ok(!result.requests.includes(advisories));
});

test('a new dependency without a locked slot or override needs resolution evidence', async (t) => {
  const f = fixture();
  f.rootRelease.dependencies['fixture-new'] = '^1.0.0';
  assertRefusal(await preflight(t, f), 'resolution', rootId + ' → fixture-new',
    'No locked edge or applicable exact override.');
});

test('two locked resolutions for one slot require manual resolution', async (t) => {
  const f = fixture();
  const alternateId = child + '@1.1.0';
  f.lock.packages[alternateId] = { resolution: { integrity } };
  f.lock.snapshots[alternateId] = {};
  f.lock.snapshots[rootId].optionalDependencies = { [child]: '1.1.0' };
  mockPackage(f.responses, release(child), release(child, '1.1.0'));
  assertRefusal(await preflight(t, f), 'resolution', rootId + ' → ' + child,
    'Current slot does not uniquely resolve to the declared npm package.');
});

test('a traversed edge with a missing snapshot reports the unresolved reference', async (t) => {
  const f = fixture();
  f.lock.snapshots[childId].dependencies = { 'fixture-unresolved': '1.0.0' };
  assertRefusal(await preflight(t, f), 'lockfile', childId + ' → fixture-unresolved',
    'No exact snapshot or workspace importer for the lockfile reference.');
});

test('an incoming reference without an exact resolution is reported separately', async (t) => {
  const f = fixture();
  f.lock.importers['other'] = { dependencies: { [root]: { specifier: '^1.0.0', version: '1.1.0' } } };
  assertRefusal(await preflight(t, f), 'lockfile', 'other → ' + root,
    'Incoming reference has no exact resolution.');
});

test('missing public npm repository metadata leaves upstream evidence incomplete', async (t) => {
  const f = fixture();
  delete f.rootRelease.repository;
  assertRefusal(await preflight(t, f), 'upstreamAdvisories', root,
    'Public npm metadata lacks a usable upstream repository.');
});

test('a malformed next link is not treated as the last advisory page', async (t) => {
  const f = fixture();
  f.responses.set(reviewedUrl(root), { body: [], link: 'missing-url; rel="next"' });
  assertRefusal(await preflight(t, f), 'reviewedAdvisories', root, 'Invalid advisory pagination.');
});

test('an invalid advisory cursor is refused before fetching the next page', async (t) => {
  const f = fixture();
  f.responses.set(reviewedUrl(root), {
    body: [],
    link: '<' + github + '/advisories?after=invalid%20cursor>; rel="next"',
  });
  const nextUrl = reviewedUrl(root) + '&after=invalid+cursor';
  f.responses.set(nextUrl, { body: [] });
  const result = await preflight(t, f);
  assertRefusal(result, 'reviewedAdvisories', root, 'Invalid advisory pagination cursor.');
  assert.ok(!result.requests.includes(nextUrl));
});

test('a repeated advisory cursor is refused before a second fetch of the same page', async (t) => {
  const f = fixture();
  const next = { body: [], link: '<' + github + '/advisories?after=fixture_cursor>; rel="next"' };
  const nextUrl = reviewedUrl(root) + '&after=fixture_cursor';
  f.responses.set(reviewedUrl(root), next);
  f.responses.set(nextUrl, next);
  const result = await preflight(t, f);
  assertRefusal(result, 'reviewedAdvisories', root, 'Repeated advisory pagination cursor.');
  assert.equal(result.requests.filter((url) => url === nextUrl).length, 1);
});

test('a non-exact override pin requires manual resolution', async (t) => {
  const f = fixture();
  f.lock.overrides = { [root]: '^1.0.0' };
  assertRefusal(await preflight(t, f), 'override', root,
    'Override requires manual resolution of its selector or value.');
});

test('an applicable advisory must have both a valid GHSA ID and a supported range', async (t) => {
  const validId = 'GHSA-aaaa-2222-bbbb';
  for (const [label, id, range] of [
    ['invalid ID', 'invalid-id', '< 1.1.0'],
    ['invalid range', validId, 'invalid-range'],
  ]) {
    await t.test(label, async (t) => {
      const f = fixture();
      f.responses.set(reviewedUrl(root), { body: [{
        ghsa_id: id,
        vulnerabilities: [{
          package: { ecosystem: 'npm', name: root },
          vulnerable_version_range: range,
          first_patched_version: '1.1.0',
        }],
      }] });
      assertRefusal(await preflight(t, f), 'advisory', root,
        'Applicable advisory has an invalid ID or unsupported version range.');
    });
  }
});

test('an advisory record with no vulnerabilities lacks evidence', async (t) => {
  const f = fixture();
  f.responses.set(reviewedUrl(root), { body: [{ ghsa_id: 'GHSA-aaaa-2222-bbbb', vulnerabilities: [] }] });
  assertRefusal(await preflight(t, f), 'advisory', root, 'Advisory record lacks vulnerability data.');
});

test('an invalid lockfile dependency map is rejected before external reads', async (t) => {
  const f = fixture();
  f.lock.snapshots[rootId].optionalDependencies = [];
  const result = await preflight(t, f);
  assertRefusal(result, 'preflight', undefined, 'Invalid dependency map in a lockfile importer or snapshot.');
  assert.deepEqual(result.requests, []);
});

test('an invalid public release dependency map is specifically reported', async (t) => {
  const f = fixture();
  f.rootRelease.optionalDependencies = [];
  assertRefusal(await preflight(t, f), 'npm', rootId, 'Exact release has an invalid dependency declaration map.');
});
