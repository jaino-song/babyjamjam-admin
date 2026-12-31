/* eslint-disable @typescript-eslint/no-require-imports */
const { createRequire } = require('node:module');
const { posix } = require('node:path');
const secondsBySuite = require('./jest.ci-weights.json');

// Resolve via Jest's declared dependencies for pnpm's isolated installs.
const requireFromJest = createRequire(require.resolve('jest/package.json'));
const requireFromJestCli = createRequire(requireFromJest.resolve('jest-cli/package.json'));
const requireFromJestConfig = createRequire(requireFromJestCli.resolve('jest-config/package.json'));
const DefaultSequencer = requireFromJestConfig('@jest/test-sequencer').default;

// Refresh jest.ci-weights.json from both Jest jobs in several representative Frontend CI
// attempts (gh run view <run-id> --attempt <number> --log). Use only PASS entries.
// Group by frontend-relative path with forward slashes and take the median of the PASS
// durations present for each suite (the mean for two values). A PASS without a printed
// duration counts as 1 second. Round to two decimals and omit 1s and undiscovered suites.
// The post-optimization profile uses runs 52718849965 (#1257), 52728571046 (dev merge),
// and 52728674185 (#1256 after dev sync, with the previous weights), filtered to edec1f68.
// Check that the two CI=true --shard=1/2 and --shard=2/2 --listTests runs have a
// disjoint union matching the unsharded --listTests run, and compare estimated loads.
const millisecondsBySuite = new Map(
  Object.entries(secondsBySuite).map(([path, seconds]) => [path, Math.round(seconds * 1000)]),
);
const DEFAULT_MILLISECONDS = 1000;

function byEstimatedDuration(tests) {
  return tests.map((test) => {
    const root = test.context.config.rootDir.replaceAll('\\', '/');
    const path = posix.relative(root, test.path.replaceAll('\\', '/'));
    return {
      test,
      pathBytes: Buffer.from(path),
      milliseconds: millisecondsBySuite.get(path) ?? DEFAULT_MILLISECONDS,
    };
  }).sort((a, b) => b.milliseconds - a.milliseconds || Buffer.compare(a.pathBytes, b.pathBytes));
}

class CiSequencer extends DefaultSequencer {
  weightedRun = false;

  static validatePartition(tests, first, second) {
    const discovered = new Set(tests.map((test) => test.path));
    if (discovered.size !== tests.length) {
      throw new Error('Frontend Jest discovered duplicate suite paths');
    }
    const assigned = new Set();
    for (const { path } of [...first, ...second]) {
      if (assigned.has(path)) {
        throw new Error(`Frontend Jest shards assigned a duplicate suite: ${path}`);
      }
      if (!discovered.has(path)) {
        throw new Error(`Frontend Jest shards assigned an unexpected suite: ${path}`);
      }
      assigned.add(path);
    }
    if (assigned.size !== discovered.size) {
      throw new Error(`Frontend Jest shards are missing ${discovered.size - assigned.size} discovered suite(s)`);
    }
  }

  shard(tests, options) {
    this.weightedRun = options.shardCount === 2;
    if (!this.weightedRun) {
      return super.shard(tests, options);
    }

    const first = { load: 0, tests: [] };
    const second = { load: 0, tests: [] };
    for (const { test, milliseconds } of byEstimatedDuration(tests)) {
      // Compare projected load, then suite count. A full tie goes to shard 1.
      const useSecond = second.load < first.load ||
        (second.load === first.load && second.tests.length < first.tests.length);
      const shard = useSecond ? second : first;
      shard.tests.push(test);
      shard.load += milliseconds;
    }

    CiSequencer.validatePartition(tests, first.tests, second.tests);
    return options.shardIndex === 1 ? first.tests : second.tests;
  }

  sort(tests) {
    if (!this.weightedRun) {
      return super.sort(tests);
    }

    return byEstimatedDuration(tests).map(({ test }) => {
      // Keep the cached duration that Jest uses for its scheduler and reporters.
      test.duration = this.time(test);
      return test;
    });
  }
}

module.exports = CiSequencer;
