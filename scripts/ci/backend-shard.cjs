const { statSync } = require('node:fs');
const { isAbsolute, relative, resolve, sep } = require('node:path');

const backendRoot = resolve(__dirname, '../../backend');
const databaseSeconds = new Map([
  // Hosted Jest medians rounded to whole seconds. See the timing notes in README.md.
  ['test/integrity/clients/client-termination-agent.real-db.spec.ts', 6],
  ['test/integrity/clients/client-termination-window.real-db.spec.ts', 7],
  ['test/integrity/contracts/status-migration.real-db.spec.ts', 5],
  ['test/integrity/message-policy/message-policy-schema.real-db.spec.ts', 5],
  ['test/integrity/sms/message-occurrence-admission.real-db.spec.ts', 25],
  ['test/integrity/sms/receipt-recovery.real-db.spec.ts', 108],
  ['test/integrity/sms/service-record-bundle-access.real-db.spec.ts', 6],
  ['test/integrity/sms/service-record-bundle.real-db.spec.ts', 10],
  ['test/integrity/sms/service-record-link-recovery.real-db.spec.ts', 15],
  ['test/integrity/sms/sms-migration.real-db.spec.ts', 9],
  ['test/prisma/baby-record-case-keys.real-db.spec.ts', 6],
  ['test/prisma/baby-record-foundation.real-db.spec.ts', 4],
  ['test/prisma/canonical-phone-identity-tombstones.real-db.spec.ts', 26],
  ['test/prisma/holiday-review.real-db.spec.ts', 7],
  ['test/prisma/service-record-bundle.real-db.spec.ts', 4],
  ['test/prisma/standalone-receipt-issue.real-db.spec.ts', 16],
]);
const modes = new Map([
  ['unit', {
    count: 2,
    weight: (_, path) => 8 + Math.min(24, Math.ceil(statSync(path).size / 1024)),
  }],
  ['real-database', {count: 2, weight: key => databaseSeconds.get(key) ?? 1}],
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
  const shards = Array.from({length: model.count}, () => ({paths: [], load: 0}));
  for (const test of tests) {
    const lightest = shards.reduce((best, candidate) => candidate.load < best.load ? candidate : best);
    lightest.paths.push(test.path);
    lightest.load += test.weight;
  }
  return {filtered: shards[Number(shard) - 1].paths};
}

module.exports = {selectShard};
