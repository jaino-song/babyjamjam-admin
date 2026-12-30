import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const npmHost = 'registry.npmjs.org';
const githubHost = 'api.github.com';
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const exactMetadataPackages = new Set(['next', 'typescript']);
const maxRequests = 160;
const maxPages = 5;
const maxRequestMs = 8_000;
const maxNetworkMs = 120_000;
const retryDelayMs = 500;
const npmBytes = 12 * 1024 * 1024;
const npmByteLimitFailure = 'npm response exceeded the byte limit.';
const ghBytes = 4 * 1024 * 1024;
const localCommand = { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' };
const dependencyGroups = ['dependencies', 'optionalDependencies', 'devDependencies'];
const advisoryRangeOptions = { includePrerelease: true };

const yamlParser = `
import json
import sys

try:
    import yaml
except ImportError:
    sys.exit(3)

try:
    with open(sys.argv[1], "rb") as source:
        raw = source.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        sys.exit(4)
    lock = yaml.safe_load(raw)
    tree = yaml.compose(raw, Loader=yaml.SafeLoader)
    pending, visited = [tree], set()
    while pending:
        node = pending.pop()
        if node in visited:
            continue
        visited.add(node)
        if isinstance(node, yaml.MappingNode):
            keys = [key.value for key, _ in node.value if isinstance(key, yaml.ScalarNode)]
            if len(set(keys)) != len(node.value):
                sys.exit(4)
            pending.extend(value for _, value in node.value)
        elif isinstance(node, yaml.SequenceNode):
            pending.extend(node.value)
    lines = {
        selector.value: selector.start_mark.line + 1
        for key, value in tree.value if key.value == "overrides"
        for selector, _ in value.value
    }
    print(json.dumps([lock, lines], allow_nan=False, separators=(",", ":")))
except (OSError, yaml.YAMLError, ValueError, TypeError, AttributeError):
    sys.exit(4)
`;

function readLock(cwd) {
  const parsed = spawnSync('python3', ['-I', '-c', yamlParser, resolve(cwd, 'pnpm-lock.yaml')], {
    ...localCommand,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (parsed.status === 3 || parsed.error?.code === 'ENOENT') {
    throw new Error('Python 3 with PyYAML is required to parse pnpm-lock.yaml.');
  }
  if (parsed.status !== 0) {
    throw new Error('pnpm-lock.yaml is unreadable, invalid, or exceeded the YAML parser limits.');
  }
  const [lock, lines] = JSON.parse(parsed.stdout);
  if (lock?.lockfileVersion !== '9.0' || ![lock.importers, lock.packages, lock.snapshots].every(isRecord)) {
    throw new Error('Expected pnpm v9 lockfile with importers, packages, and snapshots.');
  }
  return { lock, lines };
}

function loadSemver() {
  try {
    const npm = spawnSync('sh', ['-c', 'command -v npm'], localCommand);
    if (npm.status !== 0) throw new Error();
    const cli = realpathSync(npm.stdout.trim());
    const require = createRequire(cli);
    if (require(resolve(dirname(cli), '../package.json')).name !== 'npm') throw new Error();
    return require('semver');
  } catch {
    throw new Error('Installed npm CLI and its semver dependency are required (command -v npm).');
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function entries(value) {
  return Object.entries(value ?? {});
}

function splitPackage(id) {
  const separator = id.indexOf('@', id.startsWith('@') ? 1 : 0);
  if (separator < 1) return { name: id, version: null };
  return { name: id.slice(0, separator), version: id.slice(separator + 1) };
}

function isExactVersion(version, semver) {
  return typeof version === 'string' && /^\d/.test(version) && !/\s/.test(version) && semver.valid(version) !== null;
}

function dependencyEntries(data, groups) {
  const effective = new Map();
  for (const group of groups) {
    for (const [name, reference] of entries(data[group])) {
      effective.set(name, { name, group, reference });
    }
  }
  return [...effective.values()];
}

function registryResolution(resolution) {
  if (!isRecord(resolution) || resolution.type || resolution.directory || resolution.repo) return false;
  if (!resolution.tarball) return typeof resolution.integrity === 'string';
  try {
    const url = new URL(resolution.tarball);
    return url.origin === 'https://' + npmHost && !url.username && !url.password;
  } catch {
    return false;
  }
}

function lockGraph(lock, semver) {
  const snapshots = new Map();
  const importers = new Map();
  const byName = new Map();
  const incoming = new Map();

  for (const [id, data] of entries(lock.snapshots)) {
    const baseId = id.split('(', 1)[0];
    const { name, version } = splitPackage(baseId);
    const pkg = Object.hasOwn(lock.packages, baseId) ? lock.packages[baseId] : null;
    const registry = packageName.test(name) && semver.valid(version) && registryResolution(pkg?.resolution);
    const node = { id, name, version, data, pkg, registry, kind: 'snapshot' };
    snapshots.set(id, node);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(node);
  }
  for (const [id, data] of entries(lock.importers)) {
    importers.set(id, { id, data, kind: 'importer' });
  }
  for (const node of [...importers.values(), ...snapshots.values()]) {
    // The v9 snapshot includes resolved peers in dependencies. Workspace links are importer-relative.
    if (!isRecord(node.data) || dependencyGroups.some((group) => (
      Object.hasOwn(node.data, group) && !isRecord(node.data[group])
    ))) throw new Error('Invalid dependency map in a lockfile importer or snapshot.');
    node.edges = dependencyGroups.flatMap((group) => entries(node.data[group])
      .map(([name, entry]) => ({ name, group, entry })));
    for (const edge of node.edges) {
      const { name, entry } = edge;
      const reference = typeof entry === 'string' ? entry : entry?.version;
      edge.from = node;
      edge.declared = entry?.specifier;
      edge.packageNames = [name];
      if (typeof reference !== 'string') continue;
      if (reference.startsWith('link:') && node.kind === 'importer') {
        edge.to = importers.get(posix.normalize(posix.join(node.id, reference.slice(5))));
      } else {
        const ref = reference.replace(/^npm:/, '');
        const bare = ref.split('(', 1)[0];
        const alias = splitPackage(bare);
        const isAlias = alias.version && packageName.test(alias.name);
        if (isAlias) edge.packageNames.push(alias.name);
        edge.to = snapshots.get(isAlias ? ref : name + '@' + ref);
      }
      if (!edge.to) continue;
      if (!incoming.has(edge.to)) incoming.set(edge.to, []);
      incoming.get(edge.to).push(edge);
    }
  }
  const edges = [...importers.values(), ...snapshots.values()].flatMap((node) => node.edges);
  return { snapshots, byName, incoming, edges };
}

function selectorParts(selector) {
  // pnpm uses a single parent separator. A range comparator can also contain ">".
  const parentSeparator = selector.match(/[^ |@]>/);
  if (!parentSeparator) return { child: splitPackage(selector), parent: null };
  const i = parentSeparator.index + 1;
  return { child: splitPackage(selector.slice(i + 1)), parent: splitPackage(selector.slice(0, i)) };
}

function declaredPackage(name, specifier, semver) {
  if (typeof specifier !== 'string') return { name, range: null };
  const actual = specifier.startsWith('npm:') ? splitPackage(specifier.slice(4)) : { name, version: specifier };
  return { name: actual.name, range: semver.validRange(actual.version) === null ? null : actual.version };
}

function parentMatches(override, node, semver) {
  return !override.parent || (
    override.parent.name === node.name &&
    (!override.parent.version || semver.satisfies(node.version, override.parent.version))
  );
}

function prospectivePin(overrides, dependency, parent, semver) {
  const applicable = overrides.filter((override) => {
    if (override.child.name !== dependency.name || !parentMatches(override, parent, semver)) return false;
    return !override.child.version
      || !semver.validRange(override.child.version)
      || semver.intersects(dependency.range, override.child.version);
  });
  const parentRules = applicable.filter(({ parent: selector }) => selector);
  const candidates = parentRules.length ? parentRules : applicable;
  if (!candidates.length) return {};
  const exact = new Set(candidates.map(({ pin }) => semver.valid(pin) ? pin : null));
  const coversRange = candidates.some(({ child }) => !child.version || (
    semver.validRange(child.version) && semver.subset(dependency.range, child.version)
  ));
  if (exact.size === 1 && !exact.has(null) && coversRange) return { version: [...exact][0] };
  return { reason: 'Override coverage or pinned version is ambiguous.' };
}

function repositoryFor(value) {
  if (isRecord(value)) value = value.url;
  if (typeof value !== 'string') return null;
  const githubPrefix = /^(?:(?:git\+)?(?:https?|git):\/\/|(?:git\+)?ssh:\/\/git@)(?:www\.)?github\.com\/|^git@(?:www\.)?github\.com:|^github:/i;
  const path = value.replace(githubPrefix, '');
  const github = path.match(/^([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)\/?$/i);
  if (github) {
    const repo = github[2].replace(/\.git$/i, '');
    if (!repo || repo === '.' || repo === '..') return null;
    return github[1] + '/' + repo;
  }
  try {
    const url = new URL(value.replace(/^git\+/i, ''));
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    // Git and SSH URLs can retain percent-encoded hostname characters.
    if (host === 'github.com' || host.endsWith('.github.com') || host.includes('%')) return null;
    if (['https:', 'http:', 'git:', 'ssh:'].includes(url.protocol) && host) return false;
  } catch {
    // Invalid upstream identity is missing evidence.
  }
  return null;
}

async function liveRequest(url, timeout) {
  if (url.hostname === npmHost) {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    if (!response.ok) {
      await response.body?.cancel();
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        return { failure: 'npm redirect refused (HTTP ' + response.status + ').' };
      }
      return { status: response.status };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > npmBytes) return { failure: npmByteLimitFailure };
        chunks.push(Buffer.from(value));
      }
      return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
    } finally {
      await reader.cancel().catch((error) => {
        if (size <= npmBytes) throw error;
      });
    }
  }
  const result = spawnSync('gh', [
    'api', '--hostname', 'github.com', '--method', 'GET', '--include', url.pathname.slice(1) + url.search,
  ], {
    ...localCommand, timeout, maxBuffer: ghBytes,
    env: { ...process.env, GH_DEBUG: '', GH_PROMPT_DISABLED: '1', GH_PAGER: '' },
  });
  if (result.error?.code === 'ENOENT') return { failure: 'GitHub CLI (gh) is required.' };
  if (result.error?.code === 'ENOBUFS') return { failure: 'GitHub response exceeded the byte limit.' };
  if (result.error?.code === 'ETIMEDOUT') return { status: 408 };
  const boundary = /\r?\n\r?\n/.exec(result.stdout ?? '');
  const headers = boundary ? result.stdout.slice(0, boundary.index) : '';
  const status = Number(headers.match(/^HTTP\/\S+ (\d{3})/i)?.[1]);
  if (status >= 400) return { status };
  if (result.status !== 0 || status !== 200) return { failure: 'GitHub CLI read failed; check GitHub authentication and access.' };
  return {
    body: JSON.parse(result.stdout.slice(boundary.index + boundary[0].length)),
    link: headers.match(/^link: *([^\r\n]+)/im)?.[1],
  };
}

function createReaders(request) {
  let attempts = 0;
  const start = performance.now();
  let stopped;
  async function read(url) {
    for (let retry = 0; retry <= 1; retry++) {
      const remaining = Math.floor(maxNetworkMs - (performance.now() - start));
      if (remaining < 1 || attempts >= maxRequests) {
        stopped = 'External read deadline or request limit reached.';
        throw new Error(stopped);
      }
      attempts++;
      let result;
      try {
        result = await request(url, Math.min(remaining, maxRequestMs));
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error('Invalid JSON response.');
        result = { status: 408 };
      }
      if (result.failure) throw new Error(result.failure);
      if (!result.status || result.status === 200) return result;
      if (retry === 0 && [408, 500, 502, 503, 504].includes(result.status)) {
        if (maxNetworkMs - (performance.now() - start) > retryDelayMs) await delay(retryDelayMs);
        continue;
      }
      throw new Error('HTTP ' + result.status + (result.status === 429 || result.status === 403 ? ' (rate limit or access restriction).' : '.'));
    }
  }

  async function pages(path, params, onPage) {
    const base = new URL(path, 'https://' + githubHost);
    for (const [key, value] of Object.entries({ ...params, per_page: '50' })) base.searchParams.set(key, value);
    const url = new URL(base);
    const seen = new Set([url.search]);
    for (let count = 0; count < maxPages; count++) {
      const { body, link } = await read(url);
      if (!Array.isArray(body)) throw new Error('Expected an advisory list.');
      if (body.length > 50) throw new Error('Advisory response exceeded the page size.');
      onPage(body);
      const nextLinks = [...(link ?? '').matchAll(/<([^<>]+)>\s*;\s*rel="?next"?(?=\s*[,;]|\s*$)/gi)];
      if (!nextLinks.length) {
        if (/rel\s*=\s*"?next\b/i.test(link ?? '')) throw new Error('Invalid advisory pagination.');
        return;
      }
      const next = new URL(nextLinks[0][1]);
      const keys = ['after', 'before', 'page'].filter((key) => next.searchParams.has(key));
      if (nextLinks.length !== 1 || next.origin !== base.origin || next.pathname !== base.pathname || keys.length !== 1) {
        throw new Error('Unexpected advisory pagination endpoint or cursor.');
      }
      const [key] = keys;
      const value = next.searchParams.get(key);
      if (!/^[a-zA-Z0-9_+=\/.-]{1,256}$/.test(value)) throw new Error('Invalid advisory pagination cursor.');
      url.search = base.search;
      url.searchParams.set(key, value);
      if (seen.has(url.search)) throw new Error('Repeated advisory pagination cursor.');
      seen.add(url.search);
    }
    throw new Error('Advisory page limit reached.');
  }

  return { read, pages, get stopped() { return stopped; } };
}

function advisoryInterval(text, semver) {
  const range = new semver.Range(text.replaceAll(',', ' '), advisoryRangeOptions);
  const [comparators] = range.set;
  // minVersion can miss the next patch's prereleases after an exclusive stable lower bound.
  if (!semver.minVersion(range, advisoryRangeOptions) && !comparators.some(({ operator, semver: version }) => (
    operator === '>' && !version.prerelease.length && range.test(semver.inc(version, 'prepatch'))
  ))) return null;

  let upper = null;
  for (const { operator, semver: version } of comparators) {
    if (!version.version || operator === '>' || operator === '>=') continue;
    const order = upper ? semver.compare(version, upper.version) : -1;
    if (order < 0 || (order === 0 && operator === '<')) upper = { operator, version };
  }
  return { text, range, upper };
}

function advisoryIntervals(value, semver) {
  if (typeof value !== 'string') return null;
  const intervals = [];
  try {
    for (const alternative of value.split('||')) {
      const parts = alternative.split(',').map((part) => part.trim());
      if (parts.some((part) => !part)) return null;
      const conjunction = advisoryInterval(alternative.trim(), semver);
      if (conjunction) {
        // Each comma part must be a single comparator to read the list as AND.
        // Comparator throws on compound ranges, which the outer catch rejects.
        if (parts.length > 1 && parts.some((part) => new semver.Comparator(part).value === '')) return null;
        intervals.push(conjunction);
        continue;
      }
      // A comma can also separate complete, disjoint intervals in repository advisories.
      const separate = parts.map((part) => advisoryInterval(part, semver));
      if (!separate.every((interval) => interval?.upper?.operator === '<')) return null;
      const ordered = [...separate].sort((a, b) => semver.compare(a.upper.version, b.upper.version));
      if (ordered.some(({ range }, index) => index > 0
        && range.intersects(ordered[index - 1].range, advisoryRangeOptions))) return null;
      intervals.push(...separate);
    }
  } catch {
    return null;
  }
  return intervals;
}

function advisoryPatches(row, intervals, semver) {
  const patch = Object.hasOwn(row, 'patched_versions') ? row.patched_versions
    : isRecord(row.first_patched_version) ? row.first_patched_version.identifier : row.first_patched_version;
  if (patch === null) return { patchedVersions: [], byInterval: [] };
  if (typeof patch !== 'string') return null;
  const fixes = patch.split(',').map((part) => part.trim());
  const normalized = fixes.map((fix) => semver.valid(fix));
  if (normalized.includes(null) || new Set(normalized).size !== fixes.length || fixes.length !== intervals.length) return null;
  if (fixes.some((fix) => intervals.some(({ range }) => range.test(fix)))) return null;

  const byInterval = intervals.map(({ upper }) => {
    if (!upper) return null;
    const { operator, version } = upper;
    if (intervals.length > 1) return operator === '<' ? fixes.find((fix) => semver.eq(fix, version)) : null;
    return fixes.find((fix) => semver.gt(fix, version) || (operator === '<' && semver.eq(fix, version)));
  });
  if (byInterval.some((fix) => !fix) || new Set(byInterval).size !== fixes.length) return null;
  return { patchedVersions: fixes, byInterval };
}

function inspectAdvisories(items, subject, versions, output, missing, semver) {
  for (const item of items) {
    if (item?.state === 'withdrawn' || (typeof item?.withdrawn_at === 'string' && item.withdrawn_at)) continue;
    if (!Array.isArray(item?.vulnerabilities) || item.vulnerabilities.length === 0) {
      missing('advisory', subject, 'Advisory record lacks vulnerability data.');
      continue;
    }
    for (const row of item.vulnerabilities) {
      if (!row?.package?.ecosystem || typeof row.package.name !== 'string') {
        missing('advisory', subject, 'Advisory record lacks package identity.');
        continue;
      }
      if (row.package.ecosystem !== 'npm' || row.package.name !== subject) continue;
      const intervals = advisoryIntervals(row.vulnerable_version_range, semver);
      if (typeof item.ghsa_id !== 'string' || !/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(item.ghsa_id) || !intervals) {
        missing('advisory', subject, 'Applicable advisory has an invalid ID or unsupported version range.');
        continue;
      }
      const patches = advisoryPatches(row, intervals, semver);
      if (!patches) missing('advisory', subject, item.ghsa_id + ' lacks usable patched version data.');
      const affectedRanges = intervals.map(({ text, range }, index) => ({
        range: text,
        affectedVersions: versions.filter((version) => range.test(version)),
        firstPatchedVersion: patches?.byInterval[index] ?? null,
      })).filter(({ affectedVersions }) => affectedVersions.length);
      if (!affectedRanges.length) continue;
      const affected = new Set(affectedRanges.flatMap(({ affectedVersions }) => affectedVersions));
      const affectedVersions = versions.filter((version) => affected.has(version));
      output.push({
        id: item.ghsa_id, name: subject, affectedVersions, vulnerableRange: row.vulnerable_version_range,
        firstPatchedVersion: affectedRanges.length === 1 ? affectedRanges[0].firstPatchedVersion : null,
        patchedVersions: patches?.patchedVersions ?? [], affectedRanges,
      });
    }
  }
}

function showConsumer({ from, name, group, declared }, semver) {
  return {
    from: from.id, kind: from.kind, name, group,
    ...(typeof declared === 'string' && semver.validRange(declared) !== null ? { declared } : {}),
  };
}

async function analyze(targets, lock, lines, semver, readers) {
  const graph = lockGraph(lock, semver);
  const overrides = entries(lock.overrides).map(([selector, pin]) => ({
    ...selectorParts(selector), selector, pin, line: lines[selector],
  }));
  const report = {
    status: 'incomplete', targets, impactedPackages: [], overrides: [], unusedPins: [],
    rangeChecks: [], unmetRange: [], reviewedAdvisories: [], upstreamAdvisories: [], advisoryCoverage: [],
    missingEvidence: [], proposedScope: {},
  };
  const issues = new Set();
  function missing(source, subject, reason) {
    const key = JSON.stringify([source, subject, reason]);
    if (issues.has(key)) return;
    issues.add(key);
    report.missingEvidence.push({ source, subject, reason });
  }

  const relevantNames = new Set(targets.map(({ name }) => name));
  const publicNames = new Set(relevantNames);
  const localNames = new Set(graph.edges.filter(({ to }) => to?.kind === 'importer').map(({ name }) => name.toLowerCase()));
  const isLocalName = (name) => localNames.has(name.toLowerCase());
  const pinned = new Map();
  const traversed = new Set();
  const pendingReleases = new Map();
  const releases = new Map();
  const attempted = new Set();
  const oversizedPackuments = new Set();
  const compared = new Set();
  const knownVersions = new Map();

  function rememberVersion(name, version) {
    if (!knownVersions.has(name)) knownVersions.set(name, new Set());
    knownVersions.get(name).add(version);
  }
  for (const { name, version, registry } of graph.snapshots.values()) {
    if (registry) rememberVersion(name, version);
    else localNames.add(name.toLowerCase());
  }
  for (const { child, pin } of overrides) {
    if (semver.valid(pin)) rememberVersion(child.name, pin);
  }
  function queue(name, version) {
    const id = name + '@' + version;
    pendingReleases.set(id, { name, version });
    return id;
  }
  function walk(roots) {
    const stack = [...roots];
    while (stack.length) {
      const node = stack.pop();
      if (traversed.has(node)) continue;
      traversed.add(node);
      if (node.name) relevantNames.add(node.name);
      if (node.registry) {
        const id = queue(node.name, node.version);
        if (!pinned.has(id)) pinned.set(id, new Set());
        pinned.get(id).add(node);
      } else if (node.kind === 'snapshot' && node.pkg?.resolution?.type !== 'directory') {
        missing('lockfile', node.id, 'Snapshot lacks public npm resolution evidence.');
      }
      for (const edge of node.edges) {
        if (edge.to) stack.push(edge.to);
        else missing('lockfile', node.id + ' → ' + edge.name, 'No exact snapshot or workspace importer for the lockfile reference.');
      }
    }
  }

  for (const target of targets) {
    rememberVersion(target.name, target.version);
    queue(target.name, target.version);
    const current = graph.byName.get(target.name) ?? [];
    target.installedVersions = [...new Set(current.map(({ version }) => version))];
    target.snapshots = current.map(({ id }) => id);
    target.incomingConsumers = current.flatMap((node) => (graph.incoming.get(node) ?? [])
      .map((edge) => ({ ...showConsumer(edge, semver), snapshot: node.id })));
    for (const edge of graph.edges) {
      if (edge.packageNames.includes(target.name) && !edge.to) {
        missing('lockfile', edge.from.id + ' → ' + edge.name, 'Incoming reference has no exact resolution.');
      }
    }
    walk(current);
  }

  function recordRelease(name, version, metadata) {
    if (metadata?.name !== name || metadata.version !== version) return;
    const id = name + '@' + version;
    if (['dependencies', 'optionalDependencies', 'peerDependencies'].some((group) => (
      Object.hasOwn(metadata, group) && !isRecord(metadata[group])
    ))) {
      missing('npm', id, 'Exact release has an invalid dependency declaration map.');
      return;
    }
    releases.set(id, metadata);
  }

  async function readPackument(name) {
    if (attempted.has(name)) return;
    attempted.add(name);
    try {
      const url = new URL('/' + encodeURIComponent(name), 'https://' + npmHost);
      const { body } = await readers.read(url);
      if (body?.name !== name || !isRecord(body.versions)) throw new Error('Invalid public npm package metadata.');
      for (const number of knownVersions.get(name) ?? []) {
        if (Object.hasOwn(body.versions, number)) recordRelease(name, number, body.versions[number]);
      }
    } catch (error) {
      if (error.message === npmByteLimitFailure) oversizedPackuments.add(name);
      else missing('npm', name, error.message);
    }
  }

  async function readRelease(name, version) {
    if (readers.stopped || !publicNames.has(name) || isLocalName(name)) return;
    if (!exactMetadataPackages.has(name) && !oversizedPackuments.has(name)) {
      await readPackument(name);
      if (!oversizedPackuments.has(name)) return;
    }

    const id = name + '@' + version;
    if (attempted.has(id)) return;
    attempted.add(id);
    try {
      if (!isExactVersion(version, semver)) throw new Error('Expected an exact public npm version.');
      const path = '/' + encodeURIComponent(name) + '/' + encodeURIComponent(version);
      const { body } = await readers.read(new URL(path, 'https://' + npmHost));
      if (body?.name !== name || body.version !== version) throw new Error('Invalid exact public npm release metadata.');
      recordRelease(name, version, body);
    } catch (error) {
      missing('npm', id, error.message);
    }
  }

  function targetContexts(id, { name, version }) {
    const installed = graph.byName.get(name) ?? [];
    const exact = installed.filter((node) => node.version === version);
    if (exact.length) return exact;

    const major = semver.major(version);
    const sameMajor = installed.filter((node) => node.registry && semver.major(node.version) === major);
    const matching = sameMajor.filter((node) => (graph.incoming.get(node) ?? []).some((edge) => {
      const { name: declaredName, range } = declaredPackage(edge.name, edge.declared, semver);
      return declaredName === name && range !== null && semver.satisfies(version, range);
    }));
    const candidates = matching.length ? matching : sameMajor;
    if (candidates.length === 1) return candidates;

    const reason = candidates.length
      ? 'Current same-major snapshot context is ambiguous.'
      : 'No same-major snapshot context for the requested release.';
    missing('resolution', id, reason);
    return [null];
  }

  function compare(id, release, contexts) {
    const declarations = [
      ...dependencyEntries(release, ['dependencies', 'optionalDependencies']),
      ...dependencyEntries(release, ['peerDependencies']),
    ];
    for (const entry of declarations) {
      const dependency = declaredPackage(entry.name, entry.reference, semver);
      const subject = id + ' → ' + entry.name;
      relevantNames.add(dependency.name);
      if (dependency.range === null || !packageName.test(dependency.name)) {
        missing('resolution', subject, 'Declared dependency is not a supported npm semver range.');
        continue;
      }
      const override = prospectivePin(overrides, dependency, release, semver);
      if (override.reason) missing('resolution', subject, override.reason);
      const optionalPeer = entry.group === 'peerDependencies' && release.peerDependenciesMeta?.[entry.name]?.optional;
      for (const context of contexts) {
        const edges = context?.edges.filter(({ name }) => name === entry.name) ?? [];
        const choices = new Map();
        if (edges.length) {
          const matches = new Set(edges.map(({ to }) => to));
          const [node] = matches;
          if (matches.size !== 1 || !node?.registry || node.name !== dependency.name) {
            missing('resolution', subject, 'Current slot does not uniquely resolve to the declared npm package.');
          } else {
            choices.set(node.version, 'locked edge');
          }
        }
        if (override.version && !choices.has(override.version)) {
          choices.set(override.version, 'applicable exact override');
          const pinId = queue(dependency.name, override.version);
          if (!pinned.has(pinId)) pinned.set(pinId, new Set());
          const matches = (graph.byName.get(dependency.name) ?? [])
            .filter((node) => node.registry && node.version === override.version);
          if (matches.length > 1) missing('resolution', subject, 'Exact override version has multiple snapshot contexts.');
          walk(matches);
        }
        if (!edges.length && !choices.size && !optionalPeer && !override.reason) {
          missing('resolution', subject, 'No locked edge or applicable exact override.');
        }
        for (const [version, evidence] of choices) {
          const check = {
            release: id, context: context?.id ?? null, group: entry.group, name: dependency.name,
            range: dependency.range, pinnedVersion: version, evidence, met: semver.satisfies(version, dependency.range),
          };
          report.rangeChecks.push(check);
          if (!check.met) report.unmetRange.push(check);
        }
      }
    }
  }

  for (;;) {
    const next = [...pendingReleases].find(([id, entry]) => (
      publicNames.has(entry.name) && !isLocalName(entry.name) && !compared.has(id)
    ));
    if (!next) break;
    const [id, { name, version }] = next;
    compared.add(id);
    await readRelease(name, version);
    const release = releases.get(id);
    if (!release) {
      missing('npm', id, 'Exact public release metadata is unavailable.');
      continue;
    }
    for (const node of pinned.get(id) ?? []) {
      const integrity = node.pkg.resolution.integrity;
      if (integrity && release.dist?.integrity !== integrity) {
        missing('npm', node.id, 'Lockfile integrity does not match public npm metadata.');
      }
    }
    for (const { name: label, reference } of dependencyEntries(release, ['dependencies', 'optionalDependencies', 'peerDependencies'])) {
      const dependency = declaredPackage(label, reference, semver);
      if (dependency.range !== null && packageName.test(dependency.name)) publicNames.add(dependency.name);
    }
    if (targets.some((target) => target.name === name && target.version === version)) {
      compare(id, release, targetContexts(id, release));
    } else if (pinned.get(id)?.size === 0) {
      compare(id, release, [null]);
    }
  }
  for (const [id, { name }] of pendingReleases) {
    if (isLocalName(name)) missing('npm', id, 'Lockfile also identifies this name as a local or non-registry package.');
    else if (!publicNames.has(name)) missing('npm', id, 'Package name lacks public npm provenance for external reads.');
  }

  const advisoryOnlyPins = new Set();
  for (const override of overrides) {
    const { child, selector, pin, line } = override;
    if (!relevantNames.has(child.name)) continue;
    const observedPins = graph.edges.filter(({ to, from }) => (
      to?.name === child.name && to.version === pin && parentMatches(override, from, semver)
    )).length;
    const row = {
      selector, pin: semver.validRange(pin) === null ? null : pin,
      line, observedPins,
    };
    report.overrides.push(row);
    const exactPin = semver.valid(pin);
    if (!exactPin || (child.version && !semver.validRange(child.version))
      || (override.parent?.version && !semver.validRange(override.parent.version))) {
      missing('override', selector, 'Override requires manual resolution of its selector or value.');
    }
    if (!exactPin) continue;
    if (!observedPins) report.unusedPins.push(row);
    if (!publicNames.has(child.name) || isLocalName(child.name)) continue;
    const id = child.name + '@' + pin;
    await readRelease(child.name, pin);
    if (releases.has(id)) advisoryOnlyPins.add(id);
    else missing('npm', id, 'Exact public release metadata is unavailable.');
  }

  const byPublicName = new Map();
  for (const [id, release] of releases) {
    if (!pendingReleases.has(id) && !advisoryOnlyPins.has(id)) continue;
    const { name, version } = release;
    if (!byPublicName.has(name)) byPublicName.set(name, []);
    byPublicName.get(name).push(version);
  }
  const repositoryChecks = new Map();
  for (const [name, versions] of byPublicName) {
    const coverage = { name, versions, reviewed: 'incomplete', upstream: [] };
    report.advisoryCoverage.push(coverage);
    try {
      await readers.pages('/advisories', { ecosystem: 'npm', type: 'reviewed', affects: name }, (items) => {
        inspectAdvisories(items, name, versions, report.reviewedAdvisories, missing, semver);
      });
      coverage.reviewed = 'read';
    } catch (error) {
      missing('reviewedAdvisories', name, error.message);
    }
    const byRepo = new Map();
    for (const version of versions) {
      const repo = repositoryFor(releases.get(name + '@' + version).repository);
      if (!byRepo.has(repo)) byRepo.set(repo, []);
      byRepo.get(repo).push(version);
    }
    for (const [repo, repoVersions] of byRepo) {
      if (!repo) {
        coverage.upstream.push({ repository: null, versions: repoVersions, status: repo === false ? 'non-GitHub' : 'incomplete' });
        if (repo === null) missing('upstreamAdvisories', name, 'Public npm metadata lacks a usable upstream repository.');
        continue;
      }
      const upstream = { repository: repo, versions: repoVersions, status: 'incomplete' };
      coverage.upstream.push(upstream);
      if (!repositoryChecks.has(repo)) {
        const cached = { items: [], error: null };
        repositoryChecks.set(repo, cached);
        try {
          const { body } = await readers.read(new URL('/repos/' + repo, 'https://' + githubHost));
          if (body?.private !== false) throw new Error('Upstream repository could not be verified as public.');
          await readers.pages('/repos/' + repo + '/security-advisories', { state: 'published' }, (items) => {
            cached.items.push(...items);
          });
        } catch (error) {
          cached.error = error.message;
        }
      }
      const { items, error } = repositoryChecks.get(repo);
      inspectAdvisories(items, name, repoVersions, report.upstreamAdvisories, missing, semver);
      if (error) missing('upstreamAdvisories', name + ' (' + repo + ')', error);
      else upstream.status = 'read';
    }
  }

  const impacted = new Map();
  for (const [id, nodes] of pinned) {
    const { name, version } = pendingReleases.get(id);
    if (!impacted.has(name)) impacted.set(name, { name, versions: [], snapshots: [], incomingConsumers: [] });
    impacted.get(name).versions.push(version);
    impacted.get(name).snapshots.push(...[...nodes].map(({ id: snapshot }) => snapshot));
    for (const node of nodes) {
      impacted.get(name).incomingConsumers.push(...(graph.incoming.get(node) ?? [])
        .map((edge) => ({ ...showConsumer(edge, semver), snapshot: node.id })));
    }
  }
  report.impactedPackages = [...impacted.values()];
  const manifestPaths = targets.flatMap(({ incomingConsumers }) => incomingConsumers
    .filter(({ kind }) => kind === 'importer')
    .map(({ from }) => posix.join(from, 'package.json')));
  report.proposedScope = {
    requests: targets.map(({ name, version }) => name + '@' + version),
    reviewPaths: [...new Set(['pnpm-lock.yaml', 'package.json', ...manifestPaths])],
    overrideSelectors: report.overrides.map(({ selector }) => selector),
    impactedPackages: [...impacted.keys()],
  };
  report.status = report.missingEvidence.length ? 'incomplete' : 'complete';
  return report;
}

/** Run the read-only preflight. The request and output parameters support offline tests. */
export async function run(args, { cwd = process.cwd(), request = liveRequest, write = console.log } = {}) {
  try {
    const semver = loadSemver();
    const targets = args.map(splitPackage);
    if (!targets.length || targets.some(({ name, version }) => !packageName.test(name)
      || !isExactVersion(version, semver))
      || new Set(targets.map(({ name }) => name)).size !== targets.length) {
      throw new Error('Use node scripts/agent/deps.mjs PACKAGE@EXACT_VERSION [more...] with one exact version per package.');
    }
    const { lock, lines } = readLock(cwd);
    const report = await analyze(targets, lock, lines, semver, createReaders(request));
    write(JSON.stringify(report, null, 2));
    return report.status === 'complete' ? 0 : 1;
  } catch (error) {
    write(JSON.stringify({ status: 'incomplete', missingEvidence: [{ source: 'preflight', reason: error.message }] }, null, 2));
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await run(process.argv.slice(2));
}
