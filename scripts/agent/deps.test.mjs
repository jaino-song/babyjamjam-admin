import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run } from './deps.mjs';

const lockfile = `
lockfileVersion: '9.0'
overrides:
  brace-expansion@1: 1.1.21
  brace-expansion@2: 2.1.7
  brace-expansion@5: 5.0.12
  minimatch@>=7.0.0 <11.0.10: 11.0.10
importers:
  backend:
    devDependencies:
      '@fixture/consumer':
        specifier: 1.0.0
        version: 1.0.0
      '@fixture/alias':
        specifier: npm:minimatch@11.0.10
        version: minimatch@11.0.10
packages:
  '@fixture/consumer@1.0.0': { resolution: { integrity: fixture } }
  '@fixture/peer@1.0.0': { resolution: { integrity: fixture } }
  'minimatch@11.0.10': { resolution: { integrity: fixture } }
  'brace-expansion@5.0.12': { resolution: { integrity: fixture } }
  '@fixture/balanced@1.0.0': { resolution: { integrity: fixture } }
snapshots:
  '@fixture/consumer@1.0.0':
    dependencies:
      minimatch: 11.0.10
  '@fixture/peer@1.0.0': {}
  'minimatch@11.0.10':
    dependencies:
      brace-expansion: 5.0.12
      '@fixture/peer': 1.0.0
  'brace-expansion@5.0.12':
    dependencies:
      '@fixture/balanced': 1.0.0
  '@fixture/balanced@1.0.0': {}
`;

function release(name, version, fields = {}) {
  return {
    name,
    version,
    dist: { integrity: 'fixture' },
    repository: { url: 'git+https://github.com/example/' + name.split('/').at(-1) + '.git' },
    ...fields,
  };
}

function fixture(t, mutate = () => {}, yaml = lockfile) {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-deps-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), yaml);
  const metadata = {
    minimatch: {
      '11.0.10': release('minimatch', '11.0.10', {
        dependencies: { 'brace-expansion': '^5.0.12', '@fixture/peer': '^1.0.0' },
      }),
      '11.0.25': release('minimatch', '11.0.25', {
        dependencies: { 'brace-expansion': '^5.1.6' },
        optionalDependencies: { '@fixture/peer': '^1.0.0' },
      }),
    },
    'brace-expansion': {
      '1.1.21': release('brace-expansion', '1.1.21'),
      '2.1.7': release('brace-expansion', '2.1.7'),
      '5.0.12': release('brace-expansion', '5.0.12', {
        dependencies: { '@fixture/balanced': '^1.0.0' },
      }),
    },
    '@fixture/peer': { '1.0.0': release('@fixture/peer', '1.0.0') },
    '@fixture/balanced': { '1.0.0': release('@fixture/balanced', '1.0.0') },
  };
  mutate(metadata);
  const requests = [];
  const id = 'GHSA-abcd-2345-wxyz';
  const request = async (url) => {
    requests.push(url.href);
    if (url.hostname === 'registry.npmjs.org') {
      const name = decodeURIComponent(url.pathname.slice(1));
      return Object.hasOwn(metadata, name)
        ? { body: { name, versions: metadata[name] } }
        : { status: 404 };
    }
    assert.equal(url.hostname, 'api.github.com');
    if (url.pathname === '/advisories') return { body: [] };
    if (url.pathname === '/repos/example/brace-expansion/security-advisories') {
      if (!url.searchParams.has('after')) {
        return {
          body: [],
          link: '<https://api.github.com/repos/example/brace-expansion/security-advisories?after=cursor_2>; rel="next"',
        };
      }
      assert.equal(url.searchParams.get('after'), 'cursor_2');
      assert.equal(url.searchParams.get('state'), 'published');
      return {
        body: [{
          ghsa_id: id,
          vulnerabilities: [{
            package: { ecosystem: 'npm', name: 'brace-expansion' },
            vulnerable_version_range: '>= 5.0.0, < 5.1.6',
            patched_versions: '5.1.6',
          }],
        }],
      };
    }
    if (url.pathname.endsWith('/security-advisories')) return { body: [] };
    return { body: { private: false } };
  };
  return { cwd, id, request, requests };
}

async function preflight(options, args = ['minimatch@11.0.25']) {
  let stdout = '';
  const exitCode = await run(args, {
    ...options,
    write: (output) => { stdout += output; },
  });
  return { exitCode, report: JSON.parse(stdout) };
}

test('reports the #1252 range mismatch, upstream-only advisory and unused override', async (t) => {
  const f = fixture(t);
  const { report, exitCode } = await preflight(f);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.missingEvidence, []);
  assert.deepEqual(report.unmetRange.map(({ name, range, pinnedVersion }) => (
    { name, range, pinnedVersion }
  )), [{ name: 'brace-expansion', range: '^5.1.6', pinnedVersion: '5.0.12' }]);
  assert.deepEqual(report.reviewedAdvisories, []);
  assert.deepEqual(report.upstreamAdvisories.map(({ id, affectedVersions, firstPatchedVersion }) => (
    { id, affectedVersions, firstPatchedVersion }
  )), [{ id: f.id, affectedVersions: ['5.0.12'], firstPatchedVersion: '5.1.6' }]);
  assert.ok(report.unusedPins.some(({ selector }) => selector === 'brace-expansion@2'));
  assert.equal(report.overrides.find(({ selector }) => selector === 'brace-expansion@2').line, 5);
  assert.ok(report.targets[0].incomingConsumers.some(({ from }) => from === '@fixture/consumer@1.0.0'));
  assert.ok(report.targets[0].incomingConsumers.some(({ name }) => name === '@fixture/alias'));
  assert.ok(report.impactedPackages.some(({ name }) => name === '@fixture/balanced'));
  assert.ok(report.impactedPackages.some(({ name }) => name === '@fixture/peer'));
  assert.ok(f.requests.some((url) => url.endsWith('/%40fixture%2Fbalanced')));
  assert.ok(!f.requests.some((url) => url.includes('fixture%2Fconsumer')));
});

const twoMajorLockfile = lockfile
  .replace("      '@fixture/alias':", `      old-minimatch:
        specifier: npm:minimatch@*
        version: minimatch@3.1.5
      '@fixture/alias':`)
  .replace('packages:\n', `packages:
  'minimatch@3.1.5': { resolution: { integrity: fixture } }
  'brace-expansion@1.1.21': { resolution: { integrity: fixture } }
`)
  .replace('snapshots:\n', `snapshots:
  'minimatch@3.1.5':
    dependencies:
      brace-expansion: 1.1.21
  'brace-expansion@1.1.21': {}
`);

function withMinimatchMajors(metadata) {
  metadata.minimatch['3.1.5'] = release('minimatch', '3.1.5', { dependencies: { 'brace-expansion': '^1.1.21' } });
  metadata.minimatch['11.0.26'] = release('minimatch', '11.0.26', {
    dependencies: { 'brace-expansion': '^5.0.12', '@fixture/peer': '^1.0.0' },
  });
  metadata.minimatch['12.0.0'] = release('minimatch', '12.0.0');
}

test('compares a nonexact target only in its own major even when another major has a matching incoming range', async (t) => {
  const f = fixture(t, withMinimatchMajors, twoMajorLockfile);
  const { report, exitCode } = await preflight(f, ['minimatch@11.0.26']);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.targets[0].installedVersions.sort(), ['11.0.10', '3.1.5']);
  assert.deepEqual(report.rangeChecks.map(({ context, name, pinnedVersion }) => ({ context, name, pinnedVersion })), [
    { context: 'minimatch@11.0.10', name: 'brace-expansion', pinnedVersion: '5.0.12' },
    { context: 'minimatch@11.0.10', name: '@fixture/peer', pinnedVersion: '1.0.0' },
  ]);
  assert.deepEqual(report.unmetRange, []);
});

test('marks a target with no same-major context incomplete even when it declares no dependencies', async (t) => {
  const f = fixture(t, withMinimatchMajors, twoMajorLockfile);
  const { report, exitCode } = await preflight(f, ['minimatch@12.0.0']);
  assert.equal(exitCode, 1);
  assert.equal(report.status, 'incomplete');
  assert.deepEqual(report.rangeChecks, []);
  assert.ok(report.missingEvidence.some(({ source, subject, reason }) => (
    source === 'resolution' && subject === 'minimatch@12.0.0' && /no same-major snapshot/i.test(reason)
  )));
});

test('uses matching incoming ranges to distinguish same-major contexts and reports ties as incomplete', async (t) => {
  const multiple = twoMajorLockfile
    .replace("      '@fixture/alias':", `      next-minimatch:
        specifier: npm:minimatch@^11.0.20
        version: minimatch@11.0.20
      '@fixture/alias':`)
    .replace('packages:\n', "packages:\n  'minimatch@11.0.20': { resolution: { integrity: fixture } }\n")
    .replace('snapshots:\n', `snapshots:
  'minimatch@11.0.20':
    dependencies:
      brace-expansion: 5.0.12
      '@fixture/peer': 1.0.0
`);
  const metadataWithMultipleContexts = (metadata) => {
    withMinimatchMajors(metadata);
    metadata.minimatch['11.0.20'] = release('minimatch', '11.0.20', {
      dependencies: metadata.minimatch['11.0.26'].dependencies,
    });
  };
  const args = ['minimatch@11.0.26'];
  const selected = await preflight(fixture(t, metadataWithMultipleContexts, multiple), args);
  assert.equal(selected.exitCode, 0);
  assert.deepEqual(selected.report.rangeChecks.map(({ context }) => context), ['minimatch@11.0.20', 'minimatch@11.0.20']);

  const tied = multiple.replace('specifier: npm:minimatch@11.0.10', 'specifier: npm:minimatch@^11.0.0');
  const noMatch = multiple.replace('specifier: npm:minimatch@^11.0.20', 'specifier: npm:minimatch@11.0.20');
  for (const yaml of [tied, noMatch]) {
    const { report, exitCode } = await preflight(fixture(t, metadataWithMultipleContexts, yaml), args);
    assert.equal(exitCode, 1);
    assert.equal(report.status, 'incomplete');
    assert.ok(report.rangeChecks.every(({ context }) => context === null));
    assert.ok(report.missingEvidence.some(({ source, subject, reason }) => (
      source === 'resolution' && subject === args[0] && /ambiguous/i.test(reason)
    )));
  }
});

test('reads upstream advisories for www.github.com and GitHub shorthand', async (t) => {
  const f = fixture(t, (metadata) => {
    metadata['brace-expansion']['5.0.12'].repository = { url: 'git+https://www.github.com/example/brace-expansion.git' };
    metadata['brace-expansion']['1.1.21'].repository = 'github:example/brace-expansion';
  });
  const { report, exitCode } = await preflight(f);
  assert.equal(exitCode, 0);
  const coverage = report.advisoryCoverage.find(({ name }) => name === 'brace-expansion');
  assert.deepEqual(coverage.upstream, [{
    repository: 'example/brace-expansion', versions: ['5.0.12', '1.1.21', '2.1.7'], status: 'read',
  }]);
  assert.deepEqual(report.upstreamAdvisories.map(({ affectedVersions }) => affectedVersions), [['5.0.12']]);
});

test('reports ambiguous GitHub repository URLs as incomplete without querying a guessed repository', async (t) => {
  const urls = [
    'git+https://www.github.com/example',
    'https://api.github.com/repos/example/minimatch',
    'https://gist.github.com/example/minimatch',
    'https://github.com./example/minimatch',
    'git+ssh://git@github%2ecom/example/minimatch',
    'github:example/minimatch/tree/main',
  ];
  for (const url of urls) {
    await t.test(url, async (t) => {
      const f = fixture(t, (metadata) => {
        metadata.minimatch['11.0.25'].repository = { url };
        metadata.minimatch['11.0.10'].repository = 'https://gitlab.com/example/minimatch.git';
      });
      const { report, exitCode } = await preflight(f);
      assert.equal(exitCode, 1);
      assert.equal(report.status, 'incomplete');
      const coverage = report.advisoryCoverage.find(({ name }) => name === 'minimatch');
      assert.deepEqual(coverage.upstream, [
        { repository: null, versions: ['11.0.10'], status: 'non-GitHub' },
        { repository: null, versions: ['11.0.25'], status: 'incomplete' },
      ]);
      assert.ok(report.missingEvidence.some(({ source, subject, reason }) => (
        source === 'upstreamAdvisories' && subject === 'minimatch' && /usable upstream repository/.test(reason)
      )));
      const upstreamPaths = f.requests.map((request) => new URL(request).pathname).filter((path) => path.startsWith('/repos/'));
      assert.ok(upstreamPaths.every((path) => /^\/repos\/example\/(brace-expansion|peer|balanced)(\/|$)/.test(path)));
    });
  }
});

const disjointRange = '< 1.1.22, >= 2.0.0 < 2.1.8, >= 3.0.0 < 3.0.10, >= 4.0.0 < 5.0.13';
const disjointPatches = '5.0.13, 3.0.10, 2.1.8, 1.1.22';

function withUpstream(f, name, range, patches) {
  const id = 'GHSA-6jwq-xf8q-xcwh';
  return {
    ...f,
    id,
    request: async (url) => {
      if (url.pathname !== '/repos/example/' + name + '/security-advisories') return f.request(url);
      f.requests.push(url.href);
      return { body: [{
        ghsa_id: id,
        vulnerabilities: [{
          package: { ecosystem: 'npm', name },
          vulnerable_version_range: range,
          patched_versions: patches,
        }],
      }] };
    },
  };
}

test('matches disjoint upstream ranges against installed and unused pins even with no global findings', async (t) => {
  const yaml = lockfile
    .replace('  brace-expansion@5: 5.0.12', `  brace-expansion@5: 5.0.12
  brace-expansion@1.1.22: 1.1.22
  brace-expansion@2.1.8: 2.1.8`)
    .replace("      '@fixture/alias':", `      brace-expansion:
        specifier: 1.1.21
        version: 1.1.21
      '@fixture/alias':`)
    .replace("  'brace-expansion@5.0.12': { resolution:", `  'brace-expansion@1.1.21': { resolution: { integrity: fixture } }
  'brace-expansion@5.0.12': { resolution:`)
    .replace("  'brace-expansion@5.0.12':\n", "  'brace-expansion@1.1.21': {}\n  'brace-expansion@5.0.12':\n");
  const f = withUpstream(fixture(t, (metadata) => {
    for (const version of ['1.1.22', '2.1.8', '5.1.6']) {
      metadata['brace-expansion'][version] = release('brace-expansion', version);
    }
  }, yaml), 'brace-expansion', disjointRange, disjointPatches);
  const { report, exitCode } = await preflight(f, ['minimatch@11.0.25', 'brace-expansion@5.1.6']);
  assert.equal(exitCode, 0);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.reviewedAdvisories, []);
  const reviewedRequest = f.requests.findIndex((url) => new URL(url).searchParams.get('affects') === 'brace-expansion');
  const upstreamRequest = f.requests.findIndex((url) => new URL(url).pathname === '/repos/example/brace-expansion/security-advisories');
  assert.ok(reviewedRequest !== -1 && upstreamRequest > reviewedRequest);

  assert.equal(report.upstreamAdvisories.length, 1);
  const [advisory] = report.upstreamAdvisories;
  assert.equal(advisory.id, f.id);
  assert.equal(advisory.vulnerableRange, disjointRange);
  assert.equal(advisory.firstPatchedVersion, null);
  assert.deepEqual(advisory.patchedVersions, ['5.0.13', '3.0.10', '2.1.8', '1.1.22']);
  assert.deepEqual([...advisory.affectedVersions].sort(), ['1.1.21', '2.1.7', '5.0.12']);
  assert.deepEqual(advisory.affectedRanges, [
    { range: '< 1.1.22', affectedVersions: ['1.1.21'], firstPatchedVersion: '1.1.22' },
    { range: '>= 2.0.0 < 2.1.8', affectedVersions: ['2.1.7'], firstPatchedVersion: '2.1.8' },
    { range: '>= 4.0.0 < 5.0.13', affectedVersions: ['5.0.12'], firstPatchedVersion: '5.0.13' },
  ]);
  const coverage = report.advisoryCoverage.find(({ name }) => name === 'brace-expansion');
  assert.ok(['1.1.22', '2.1.8', '5.1.6'].every((version) => coverage.versions.includes(version)));
  const installed = report.targets.find(({ name }) => name === 'brace-expansion').installedVersions;
  assert.deepEqual([...installed].sort(), ['1.1.21', '5.0.12']);
  assert.deepEqual(report.unusedPins.find(({ pin }) => pin === '2.1.7'), {
    selector: 'brace-expansion@2', pin: '2.1.7', line: 5, observedPins: 0,
  });
  assert.ok(!report.impactedPackages.find(({ name }) => name === 'brace-expansion').versions.includes('2.1.7'));

  const { report: transitive, exitCode: transitiveExit } = await preflight(f);
  assert.equal(transitiveExit, 0);
  assert.deepEqual([...transitive.upstreamAdvisories[0].affectedVersions].sort(), ['1.1.21', '2.1.7', '5.0.12']);
  assert.equal(transitive.overrides.find(({ pin }) => pin === '1.1.21').observedPins, 1);
});

test('keeps comma conjunctions inclusive at both boundaries', async (t) => {
  const versions = ['10.9.99', '11.0.0', '11.0.30', '11.0.31'];
  const yaml = lockfile.replace('overrides:\n', 'overrides:\n' + versions
    .map((version) => `  minimatch@${version}: ${version}\n`).join(''));
  const f = withUpstream(fixture(t, (metadata) => {
    for (const version of versions) metadata.minimatch[version] = release('minimatch', version);
  }, yaml), 'minimatch', '>= 11.0.0, <= 11.0.30', '11.0.31');
  const { report, exitCode } = await preflight(f);
  assert.equal(exitCode, 0);
  const advisory = report.upstreamAdvisories.find(({ id }) => id === f.id);
  assert.deepEqual([...advisory.affectedVersions].sort(), ['11.0.0', '11.0.10', '11.0.25', '11.0.30']);
  assert.equal(advisory.firstPatchedVersion, '11.0.31');
});

test('marks overlapping multi-comparator comma ranges incomplete', async (t) => {
  for (const range of ['< 5.0.13, >= 5.0.0 < 5.0.5', '>= 5.0.0 < 5.0.5, < 5.0.13']) {
    await t.test(range, async (t) => {
      const f = withUpstream(fixture(t), 'brace-expansion', range, null);
      const { report, exitCode } = await preflight(f);
      assert.equal(exitCode, 1);
      assert.equal(report.status, 'incomplete');
      assert.ok(report.missingEvidence.some(({ subject, reason }) => (
        subject === 'brace-expansion' && reason.includes('version range')
      )));
    });
  }
});

test('marks contradictory and malformed upstream ranges incomplete', async (t) => {
  for (const range of [
    '< 1.1.22, >= 4.0.0',
    '>= 5.0.0, , < 5.0.13',
    '>= 5.0.0, < invalid',
    '>= 5.0.0 < 5.0.13 ||',
  ]) {
    await t.test(range, async (t) => {
      const f = withUpstream(fixture(t), 'brace-expansion', range, '5.0.13');
      const { report, exitCode } = await preflight(f);
      assert.equal(exitCode, 1);
      assert.equal(report.status, 'incomplete');
      assert.ok(report.missingEvidence.some(({ subject, reason }) => (
        subject === 'brace-expansion' && reason.includes('version range')
      )));
    });
  }
});

test('keeps affected pins visible when upstream patch data is malformed or unmappable', async (t) => {
  for (const [label, range, patches, affected] of [
    ['invalid version', disjointRange, '5.0.13, invalid, 2.1.8, 1.1.22', true],
    ['wrong interval boundary', disjointRange, '5.0.13, 3.0.10, 2.1.9, 1.1.22', true],
    ['missing interval patches', disjointRange, '5.0.13', true],
    ['vulnerable patch', '>= 5.0.0, < 5.0.13', '5.0.12', true],
    ['patch for one interval is vulnerable in another', '>= 5.0.0 < 5.0.13 || >= 5.0.12 < 5.0.14', '5.0.13, 5.0.14', true],
    ['patch is outside the range but below its upper bound', '>= 5.0.10, < 5.0.13', '5.0.9', true],
    ['patch for an interval without an upper bound', '>= 5.0.10', '5.0.9', true],
    ['wrong patch type', '>= 5.0.0, < 5.0.13', { identifier: '5.0.13' }, true],
    ['malformed patch outside checked versions', '>= 7.0.0, < 7.0.13', 'invalid', false],
  ]) {
    await t.test(label, async (t) => {
      const f = withUpstream(fixture(t), 'brace-expansion', range, patches);
      const { report, exitCode } = await preflight(f);
      assert.equal(exitCode, 1);
      assert.equal(report.status, 'incomplete');
      assert.ok(report.missingEvidence.some(({ subject, reason }) => (
        subject === 'brace-expansion' && reason.includes('patched version')
      )));
      const advisory = report.upstreamAdvisories.find(({ id }) => id === f.id);
      if (affected) {
        assert.ok(advisory.affectedVersions.includes('5.0.12'));
        assert.deepEqual(advisory.patchedVersions, []);
      } else {
        assert.equal(advisory, undefined);
      }
    });
  }
});

test('ignores withdrawn reviewed and upstream advisories before validating their records', async (t) => {
  const f = fixture(t);
  const active = {
    ghsa_id: 'GHSA-aaaa-2222-bbbb',
    vulnerabilities: [{
      package: { ecosystem: 'npm', name: 'minimatch' },
      vulnerable_version_range: '< 11.0.25',
      first_patched_version: '11.0.25',
    }],
  };
  const request = async (url) => {
    if (url.pathname === '/advisories' && url.searchParams.get('affects') === 'minimatch') {
      return { body: [
        { withdrawn_at: '2026-11-01T00:00:00Z' },
        { ...active, ghsa_id: 'GHSA-cccc-3333-dddd', withdrawn_at: '2026-11-01T00:00:00Z' },
        { ...active, withdrawn_at: null },
      ] };
    }
    if (url.pathname === '/repos/example/minimatch/security-advisories') {
      return { body: [{ state: 'withdrawn' }, { ...active, state: 'published' }] };
    }
    return f.request(url);
  };
  const { report, exitCode } = await preflight({ ...f, request });
  assert.equal(exitCode, 0);
  assert.deepEqual(report.missingEvidence, []);
  assert.deepEqual(report.reviewedAdvisories.map(({ id }) => id), [active.ghsa_id]);
  assert.deepEqual(report.upstreamAdvisories.filter(({ name }) => name === 'minimatch').map(({ id }) => id), [active.ghsa_id]);
});

test('keeps explicit semver alternatives and advisories with an unpublished patch', async (t) => {
  const range = '< 1.1.22 || >= 5.0.0, < 5.0.13';
  const f = withUpstream(fixture(t), 'brace-expansion', range, null);
  const { report, exitCode } = await preflight(f);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.upstreamAdvisories[0].affectedRanges, [
    { range: '< 1.1.22', affectedVersions: ['1.1.21'], firstPatchedVersion: null },
    { range: '>= 5.0.0, < 5.0.13', affectedVersions: ['5.0.12'], firstPatchedVersion: null },
  ]);
});

test('reports missing advisory metadata for an unused exact override', async (t) => {
  const f = fixture(t, (metadata) => { delete metadata['brace-expansion']['2.1.7']; });
  const { report, exitCode } = await preflight(f);
  assert.equal(exitCode, 1);
  assert.equal(report.status, 'incomplete');
  assert.ok(report.missingEvidence.some(({ source, subject }) => source === 'npm' && subject === 'brace-expansion@2.1.7'));
  assert.ok(report.unusedPins.some(({ pin }) => pin === '2.1.7'));
  assert.deepEqual(report.upstreamAdvisories[0].affectedVersions, ['5.0.12']);
});

test('reports missing exact metadata and exits nonzero', async (t) => {
  const f = fixture(t, (metadata) => { delete metadata['@fixture/balanced']; });
  const { report, exitCode } = await preflight(f);
  assert.notEqual(exitCode, 0);
  assert.ok(report.missingEvidence.some(({ subject }) => subject === '@fixture/balanced@1.0.0'));
  assert.ok(report.upstreamAdvisories.some(({ id }) => id === f.id));
});

test('keeps a scoped requested package intact and groups both requests', async (t) => {
  const f = fixture(t, (metadata) => {
    metadata['@fixture/peer']['1.0.1'] = release('@fixture/peer', '1.0.1');
  });
  const { report, exitCode } = await preflight(f, ['minimatch@11.0.25', '@fixture/peer@1.0.1']);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.targets.map(({ name }) => name), ['minimatch', '@fixture/peer']);
  assert.deepEqual(report.proposedScope.requests, ['minimatch@11.0.25', '@fixture/peer@1.0.1']);
});

test('preserves legacy package casing in public aliases, registry reads and the advisory report', async (t) => {
  const legacy = '@Fixture/LegacyName';
  const legacyId = legacy + '@1.0.0';
  const yaml = lockfile
    .replace("  '@fixture/peer@1.0.0': {}", "  '" + legacyId + "': {}")
    .replace("  '@fixture/peer@1.0.0': { resolution:", "  '" + legacyId + "': { resolution:")
    .replace("      '@fixture/peer': 1.0.0", "      '@fixture/peer': '" + legacyId + "'");
  const f = fixture(t, (metadata) => {
    delete metadata['@fixture/peer'];
    for (const version of ['11.0.10', '11.0.25']) {
      const entry = metadata.minimatch[version];
      const dependencies = version === '11.0.10' ? entry.dependencies : entry.optionalDependencies;
      dependencies['@fixture/peer'] = 'npm:' + legacy + '@^1.0.0';
    }
    metadata[legacy] = { '1.0.0': release(legacy, '1.0.0') };
  }, yaml);
  const request = async (url) => {
    if (url.pathname !== '/advisories' || url.searchParams.get('affects') !== legacy) return f.request(url);
    f.requests.push(url.href);
    return { body: [{
      ghsa_id: 'GHSA-aaaa-2222-bbbb',
      vulnerabilities: [{
        package: { ecosystem: 'npm', name: legacy },
        vulnerable_version_range: '< 1.0.1',
        first_patched_version: '1.0.1',
      }],
    }] };
  };
  const { report, exitCode } = await preflight({ ...f, request });
  assert.deepEqual(report.missingEvidence, []);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.impactedPackages.find(({ name }) => name === legacy).snapshots, [legacyId]);
  assert.ok(report.rangeChecks.some(({ name, met }) => name === legacy && met));
  assert.ok(f.requests.some((url) => url.endsWith('/%40Fixture%2FLegacyName')));
  assert.deepEqual(report.reviewedAdvisories.map(({ name, affectedVersions }) => ({ name, affectedVersions })),
    [{ name: legacy, affectedVersions: ['1.0.0'] }]);

  const requested = await preflight({ ...f, request }, [legacyId]);
  assert.equal(requested.exitCode, 0);
  assert.deepEqual(requested.report.targets[0].snapshots, [legacyId]);
});

test('reads exact versions for next and typescript without requesting oversized packuments', async (t) => {
  const pin = 'next@1.0.2';
  const target = 'next@1.0.1';
  const installed = 'next@1.0.0';
  const dependency = 'typescript@1.0.0';
  const cwd = mkdtempSync(join(tmpdir(), 'agent-deps-large-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const lock = {
    lockfileVersion: '9.0',
    overrides: { [pin]: '1.0.2' },
    importers: { '.': { dependencies: { next: { specifier: '^1.0.0', version: '1.0.0' } } } },
    packages: Object.fromEntries([installed, dependency].map((id) => [id, { resolution: { integrity: 'fixture' } }])),
    snapshots: { [installed]: { dependencies: { typescript: '1.0.0' } }, [dependency]: {} },
  };
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), JSON.stringify(lock));
  const versions = new Map([
    ['/next/1.0.0', release('next', '1.0.0', { dependencies: { typescript: '^1.0.0' } })],
    ['/next/1.0.1', release('next', '1.0.1', { dependencies: { typescript: '^1.0.0' } })],
    ['/next/1.0.2', release('next', '1.0.2')],
    ['/typescript/1.0.0', release('typescript', '1.0.0')],
  ]);
  const npmPaths = [];
  const request = async (url) => {
    if (url.hostname === 'registry.npmjs.org') {
      npmPaths.push(url.pathname);
      if (['/next', '/typescript'].includes(url.pathname)) return { failure: 'npm response exceeded the byte limit.' };
      return versions.has(url.pathname) ? { body: versions.get(url.pathname) } : { status: 404 };
    }
    assert.equal(url.hostname, 'api.github.com');
    if (url.pathname.endsWith('/security-advisories') || url.pathname === '/advisories') return { body: [] };
    return { body: { private: false } };
  };
  const { report, exitCode } = await preflight({ cwd, request }, [target]);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.missingEvidence, []);
  assert.deepEqual(npmPaths.sort(), [...versions.keys()].sort());
  assert.equal(report.unusedPins[0].pin, '1.0.2');
  assert.deepEqual(report.advisoryCoverage.map(({ name, versions }) => ({ name, versions })), [
    { name: 'next', versions: ['1.0.1', '1.0.0', '1.0.2'] },
    { name: 'typescript', versions: ['1.0.0'] },
  ]);

  for (const mismatched of [release('typescript', '9.9.9'), release('unrelated', '1.0.0')]) {
    versions.set('/typescript/1.0.0', mismatched);
    const before = npmPaths.length;
    const incomplete = await preflight({ cwd, request }, [target]);
    assert.equal(incomplete.exitCode, 1);
    assert.ok(incomplete.report.missingEvidence.some(({ subject, reason }) => (
      subject === dependency && reason === 'Invalid exact public npm release metadata.'
    )));
    assert.deepEqual(npmPaths.slice(before).sort(), [...versions.keys()].sort());
    assert.deepEqual(incomplete.report.advisoryCoverage.map(({ name }) => name), ['next']);
  }
});

test('an oversized Playwright packument falls back for the locked release and an unused exact pin', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-deps-fallback-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const target = 'next@16.4.5';
  const testRunner = '@playwright/test@1.58.2';
  const locked = 'playwright@1.58.2';
  const unrelated = 'playwright@1.58.0';
  const lock = {
    lockfileVersion: '9.0',
    overrides: { 'playwright@1.58.1': '1.58.1' },
    importers: { '.': { dependencies: { next: { specifier: '16.4.5', version: '16.4.5' } } } },
    packages: Object.fromEntries([target, testRunner, locked, unrelated]
      .map((id) => [id, { resolution: { integrity: 'fixture' } }])),
    snapshots: {
      [target]: { optionalDependencies: { '@playwright/test': '1.58.2' } },
      [testRunner]: { dependencies: { playwright: '1.58.2' } },
      [locked]: {},
      [unrelated]: {},
    },
  };
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), JSON.stringify(lock));
  const runnerRelease = release('@playwright/test', '1.58.2', { dependencies: { playwright: '1.58.2' } });
  const npm = new Map([
    ['/next/16.4.5', { body: release('next', '16.4.5', { peerDependencies: { '@playwright/test': '^1.58.2' } }) }],
    ['/%40playwright%2Ftest', { body: { name: runnerRelease.name, versions: { '1.58.2': runnerRelease } } }],
    ['/playwright', { failure: 'npm response exceeded the byte limit.' }],
    ['/playwright/1.58.2', { body: release('playwright', '1.58.2') }],
    ['/playwright/1.58.1', { body: release('playwright', '1.58.1') }],
  ]);
  const npmPaths = [];
  const request = async (url) => {
    if (url.hostname === 'registry.npmjs.org') {
      npmPaths.push(url.pathname);
      return npm.get(url.pathname) ?? { status: 404 };
    }
    assert.equal(url.hostname, 'api.github.com');
    if (url.pathname.endsWith('/security-advisories') || url.pathname === '/advisories') return { body: [] };
    return { body: { private: false } };
  };
  const { report, exitCode } = await preflight({ cwd, request }, [target]);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.missingEvidence, []);
  assert.deepEqual(npmPaths, [...npm.keys()]);
  assert.deepEqual(report.advisoryCoverage.find(({ name }) => name === 'playwright')?.versions, ['1.58.2', '1.58.1']);
});

test('keeps partial reviewed findings when the page budget is exhausted', async (t) => {
  const f = fixture(t);
  let pages = 0;
  const request = async (url) => {
    if (url.pathname !== '/advisories' || url.searchParams.get('affects') !== 'minimatch') return f.request(url);
    pages++;
    const body = pages === 1 ? [{
      ghsa_id: 'GHSA-zzzz-2345-wxyz',
      vulnerabilities: [{
        package: { ecosystem: 'npm', name: 'minimatch' },
        vulnerable_version_range: '< 11.0.25',
        first_patched_version: '11.0.25',
      }],
    }] : [];
    return { body, link: '<https://api.github.com/advisories?page=' + (pages + 1) + '>; rel="next"' };
  };
  const { report, exitCode } = await preflight({ ...f, request });
  assert.equal(exitCode, 1);
  assert.equal(pages, 5);
  assert.deepEqual(report.reviewedAdvisories[0].affectedVersions, ['11.0.10']);
  assert.deepEqual(report.reviewedAdvisories[0].patchedVersions, ['11.0.25']);
  assert.ok(report.missingEvidence.some(({ reason }) => reason.includes('page limit')));
});

test('rejects advisory pagination to another host', async (t) => {
  const f = fixture(t);
  const request = async (url) => {
    assert.ok(['registry.npmjs.org', 'api.github.com'].includes(url.hostname));
    if (url.pathname !== '/advisories') return f.request(url);
    return { body: [], link: '<https://untrusted.invalid/advisories?page=2>; rel="next"' };
  };
  const { report, exitCode } = await preflight({ ...f, request });
  assert.equal(exitCode, 1);
  assert.ok(report.missingEvidence.some(({ reason }) => reason.includes('Unexpected advisory pagination')));
});

test('uses an exact parent-scoped pin and reports an ambiguous competing pin', async (t) => {
  const configured = lockfile.replace('overrides:\n', "overrides:\n  'minimatch@11.0.25>@fixture/new@1': 1.1.0\n");
  const releases = (metadata) => {
    metadata.minimatch['11.0.25'].dependencies['@fixture/new'] = '^1.0.0';
    metadata['@fixture/new'] = { '1.1.0': release('@fixture/new', '1.1.0') };
  };
  const complete = await preflight(fixture(t, releases, configured));
  assert.equal(complete.exitCode, 0);
  assert.ok(complete.report.rangeChecks.some(({ name, pinnedVersion, evidence }) => (
    name === '@fixture/new' && pinnedVersion === '1.1.0' && evidence === 'applicable exact override'
  )));

  const conflicting = configured.replace('overrides:\n', "overrides:\n  'minimatch@^11.0.0>@fixture/new@^1.0.0': 1.2.0\n");
  const incomplete = await preflight(fixture(t, releases, conflicting));
  assert.equal(incomplete.exitCode, 1);
  assert.ok(incomplete.report.missingEvidence.some(({ subject, reason }) => (
    subject.endsWith('@fixture/new') && reason.includes('ambiguous')
  )));
});

test('follows exact peer snapshots and keeps lock-only names and non-registry packages local', async (t) => {
  const privateName = '@internal/never-send';
  const yaml = lockfile
    .replace("  '@fixture/peer@1.0.0': {}", `  '@fixture/peer@1.0.0': {}
  '@fixture/peer@1.0.0(other@1.0.0)':
    dependencies:
      '${privateName}': 1.0.0
      '@internal/local': file:vendor/local
  '${privateName}@1.0.0': {}
  '@internal/local@file:vendor/local': {}`)
    .replace("      '@fixture/peer': 1.0.0", "      '@fixture/peer': 1.0.0(other@1.0.0)")
    .replace("  'minimatch@11.0.10': { resolution:", `  '${privateName}@1.0.0': { resolution: { integrity: fixture } }
  '@internal/local@file:vendor/local': { resolution: { directory: vendor/local, type: directory } }
  'minimatch@11.0.10': { resolution:`);
  const f = fixture(t, () => {}, yaml);
  const { report, exitCode } = await preflight(f);
  assert.equal(exitCode, 1);
  const peer = report.impactedPackages.find(({ name }) => name === '@fixture/peer');
  assert.deepEqual(peer.snapshots, ['@fixture/peer@1.0.0(other@1.0.0)']);
  assert.ok(report.missingEvidence.some(({ subject }) => subject === privateName + '@1.0.0'));
  assert.ok(f.requests.every((url) => !decodeURIComponent(url).includes('@internal')));

  const localTarget = await preflight(f, ['@internal/local@1.0.0']);
  assert.equal(localTarget.exitCode, 1);
  assert.ok(f.requests.every((url) => !decodeURIComponent(url).includes('@internal')));
});

test('rejects input ranges and duplicate lock resolutions before making requests', async (t) => {
  const f = fixture(t, () => {}, lockfile.replace('      brace-expansion: 5.0.12', (
    '      brace-expansion: 5.0.12\n      brace-expansion: 5.1.6'
  )));
  const invalid = await preflight(f, ['minimatch@^11.0.25']);
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.report.missingEvidence[0].reason, /EXACT_VERSION/);

  const duplicate = await preflight(f);
  assert.equal(duplicate.exitCode, 1);
  assert.match(duplicate.report.missingEvidence[0].reason, /pnpm-lock.yaml is unreadable, invalid/);
  assert.deepEqual(f.requests, []);
});
