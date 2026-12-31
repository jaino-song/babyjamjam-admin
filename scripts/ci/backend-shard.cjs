const { statSync } = require('node:fs');
const { isAbsolute, relative, resolve, sep } = require('node:path');

const backendRoot = resolve(__dirname, '../../backend');
const standaloneReceipt = 'test/prisma/standalone-receipt-issue.real-db.spec.ts';
// Preserve the grouping from the successful hosted baseline. These weights
// define fixture placement, so re-estimating them can mix incompatible suites.
const databaseSeconds = new Map([
  ['test/prisma/canonical-phone-identity-tombstones.real-db.spec.ts', 35],
  ['test/integrity/sms/receipt-recovery.real-db.spec.ts', 110],
  ['test/integrity/sms/service-record-link-recovery.real-db.spec.ts', 34],
]);
const modes = new Map([
  ['unit', {
    count: 2,
    weight: (_, path) => 8 + Math.min(24, Math.ceil(statSync(path).size / 1024)),
  }],
  ['real-database', {count: 2, weight: key => databaseSeconds.get(key) ?? 3}],
]);

function selectShard(paths, {mode, shard, root = backendRoot}) {
  const model = modes.get(mode);
  if (!model) throw new Error('Invalid backend shard mode');
  if (typeof shard !== 'string' || !/^[1-9]$/.test(shard) || Number(shard) > model.count) {
    throw new Error(`Invalid backend shard for ${mode}`);
  }
  if (paths.length < model.count) throw new Error(`Empty backend shard for ${mode}`);

  const seen = new Set();
  const tests = paths.map(path => {
    const key = relative(root, path).split(sep).join('/');
    if (!isAbsolute(path) || !key || key === '..' || key.startsWith('../') || isAbsolute(key)) {
      throw new Error('Backend shard expected an absolute Jest test path inside backend');
    }
    if (seen.has(key)) throw new Error(`Duplicate backend test path: ${key}`);
    seen.add(key);
    return {path, key, weight: model.weight(key, path)};
  });
  tests.sort((a, b) => b.weight - a.weight || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  // Heaviest first. Equal loads choose the lowest shard index.
  const shards = Array.from({length: model.count}, () => ({tests: [], load: 0}));
  for (const test of tests) {
    const lightest = shards.reduce((best, candidate) => candidate.load < best.load ? candidate : best);
    lightest.tests.push(test);
    lightest.load += test.weight;
  }

  // Move only the branch-scoped receipt suite (~16 s median) so the remaining
  // suites keep their baseline neighbors in the shared database.
  if (mode === 'real-database' && shards[1].tests.length > 1) {
    const receiptIndex = shards[1].tests.findIndex(test => test.key === standaloneReceipt);
    if (receiptIndex !== -1) {
      const [receipt] = shards[1].tests.splice(receiptIndex, 1);
      shards[0].tests.push(receipt);
    }
  }

  return {filtered: shards[Number(shard) - 1].tests.map(test => test.path)};
}

module.exports = {selectShard};
