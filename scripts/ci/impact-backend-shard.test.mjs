import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { selectShard } from './backend-shard.cjs';

const phone = 'test/prisma/canonical-phone-identity-tombstones.real-db.spec.ts';
const receipt = 'test/integrity/sms/receipt-recovery.real-db.spec.ts';
const record = 'test/integrity/sms/service-record-link-recovery.real-db.spec.ts';
const standaloneReceipt = 'test/prisma/standalone-receipt-issue.real-db.spec.ts';

function filesAt(t, entries) {
  const root = mkdtempSync(join(tmpdir(), 'backend shard '));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  for (const [key, bytes] of entries) {
    const file = join(root, key);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, Buffer.alloc(bytes));
  }
  return root;
}

// Jest 30's default sequencer partitions sorted path hashes by file count.
function legacyShards(names, count) {
  const ordered = names.map(name => [createHash('sha1').update(name).digest('hex'), name])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([, name]) => name);
  return Array.from({length: count}, (_, index) =>
    ordered.splice(0, Math.floor(names.length / count) + Number(index < names.length % count)));
}

function getShards(mode, names, root) {
  const paths = names.map(name => join(root, name));
  return Array.from({length: 2}, (_, index) => {
    const {filtered} = selectShard(paths, {mode, root, shard: String(index + 1)});
    assert.ok(filtered.length > 0);
    return filtered.map(path => relative(root, path).split(sep).join('/')).sort();
  });
}

function loads(shards, weight) {
  return shards.map(shard => shard.reduce((sum, name) => sum + weight(name), 0));
}

test('unit sharding balances file-size skew across two shards and covers new and renamed specs', t => {
  const names = Array.from({length: 40}, (_, index) => `test/suite-${index}.spec.ts`);
  const baseline = legacyShards(names, 2);
  // Concentrate the large specs in one shard of the legacy partition.
  const large = new Set(baseline[0].slice(0, 6));
  const entries = names.map(name => [name, large.has(name) ? 128 * 1024 : 0]);
  const root = filesAt(t, entries);
  const shards = getShards('unit', names, root);
  const weight = name => large.has(name) ? 32 : 8;
  assert.ok(Math.max(...loads(shards, weight)) < Math.max(...loads(baseline, weight)));
  assert.deepEqual(shards.flat().sort(), [...names].sort());

  const changedEntries = [
    ...entries.slice(1), ['test/Renamed suite.spec.ts', entries[0][1]], ['test/new.spec.ts', 0],
  ];
  const changedNames = changedEntries.map(([name]) => name);
  const changedRoot = filesAt(t, changedEntries);
  const changedShards = getShards('unit', changedNames, changedRoot);
  assert.deepEqual(changedShards.flat().sort(), [...changedNames].sort());
  assert.deepEqual(getShards('unit', [...changedNames].reverse(), filesAt(t, changedEntries)), changedShards);
});

test('unit sharding caps the file-size contribution at 24 KiB and breaks ties deterministically', t => {
  const entries = [
    ['a-small.spec.ts', 0],
    ['b-large.spec.ts', 128 * 1024],
    ['c-at-cap.spec.ts', 24 * 1024],
    ['d-at-cap.spec.ts', 24 * 1024],
    ['e-at-cap.spec.ts', 24 * 1024],
  ];
  const root = filesAt(t, entries);
  const names = entries.map(([name]) => name);

  // The four largest files tie at weight 32, so the small spec goes to shard 1.
  assert.deepEqual(getShards('unit', names.reverse(), root), [
    ['a-small.spec.ts', 'b-large.spec.ts', 'd-at-cap.spec.ts'],
    ['c-at-cap.spec.ts', 'e-at-cap.spec.ts'],
  ]);
});

test('database sharding moves only standalone receipt and preserves fixture separation', t => {
  const bundleAccess = 'test/integrity/sms/service-record-bundle-access.real-db.spec.ts';
  const bundle = 'test/integrity/sms/service-record-bundle.real-db.spec.ts';
  const membership = 'test/integrity/users/membership-removal.real-db.spec.ts';
  const early = Array.from({length: 14}, (_, index) => `test/integrity/fixture-${index}.spec.ts`);
  // At weight 3 per file, these first 14 paths bring shard 2 from 69 to 111.
  // From there the baseline alternates between shards in path order.
  const alternating = [
    [bundleAccess, 'test/integrity/sms/service-record-bundle-access.zz.spec.ts'],
    [bundle, 'test/integrity/sms/service-record-bundle.zz.spec.ts'],
    [membership, 'test/integrity/users/membership-removal.zz.spec.ts'],
    ['test/prisma/New suite.spec.ts', standaloneReceipt],
  ];
  const baseline = [
    [receipt, ...alternating.map(([first]) => first)],
    [phone, record, ...early, ...alternating.map(([, second]) => second)],
  ];
  const names = baseline.flat();
  const root = filesAt(t, []);
  const shards = getShards('real-database', names, root);
  assert.deepEqual(shards, [
    [...baseline[0], standaloneReceipt].sort(),
    baseline[1].filter(name => name !== standaloneReceipt).sort(),
  ]);
  assert.deepEqual(getShards('real-database', names.toReversed(), filesAt(t, [])), shards);

  // Sum of the hosted per-suite medians, in milliseconds. The totals before
  // adding standalone receipt are 146906 and 162235.
  const modeledMs = groups => [146906, 162235].map((rest, index) =>
    rest + (groups[index].includes(standaloneReceipt) ? 15644 : 0));
  assert.deepEqual(modeledMs(baseline), [146906, 177879]);
  assert.deepEqual(modeledMs(shards), [162550, 162235]);
});

test('database sharding keeps standalone receipt on shard 2 if moving it would empty the shard', t => {
  assert.deepEqual(getShards('real-database', [standaloneReceipt, receipt], filesAt(t, [])), [
    [receipt],
    [standaloneReceipt],
  ]);
});

test('database sharding handles discovery with no timed paths', t => {
  const names = [
    'test/integrity/new.spec.ts',
    'test/integrity/renamed spec.spec.ts',
    'test/prisma/b.spec.ts',
    'test/prisma/c.spec.ts',
    'test/prisma/d.spec.ts',
  ];
  assert.deepEqual(getShards('real-database', names.toReversed(), filesAt(t, [])), [
    [names[0], names[2], names[4]],
    [names[1], names[3]],
  ]);
});

test('shard selection rejects invalid modes, indices, duplicates and empty assignments', t => {
  const entries = ['a', 'b', 'c', 'd'].map(name => [`${name}.spec.ts`, 0]);
  const root = filesAt(t, entries);
  const paths = entries.map(([name]) => join(root, name));
  for (const mode of ['unit', 'real-database']) {
    const select = (shard, tests = paths) => selectShard(tests, {mode, shard, root});
    for (const shard of [undefined, '', '0', '01', '-1', '1/2', '1\n', '2.5', 1, '3', '4', '5']) {
      assert.throws(() => select(shard), /Invalid backend shard/);
    }
    assert.throws(() => select('1', [...paths, paths[0]]), /Duplicate backend test path/);
    assert.throws(() => select('1', [`${root}${sep}.${sep}a.spec.ts`, ...paths]), /Duplicate backend test path/);
    assert.throws(() => select('1', []), /Empty backend shard/);
    assert.throws(() => select('1', paths.slice(0, 1)), /Empty backend shard/);
  }
  assert.throws(() => selectShard(paths, {mode: 'related', shard: '1', root}), /Invalid backend shard mode/);
});

test('shard selection requires absolute Jest paths strictly inside the backend root', () => {
  const root = join(process.cwd(), 'backend');
  const validPath = join(root, 'valid.spec.ts');
  const invalidPaths = [
    join(process.cwd(), 'backend-sibling', 'outside.spec.ts'),
    join('backend', 'relative.spec.ts'),
    root,
  ];

  for (const path of invalidPaths) {
    assert.throws(
      () => selectShard([validPath, path], {mode: 'real-database', shard: '1', root}),
      /Backend shard expected an absolute Jest test path inside backend/,
      path,
    );
  }
});
