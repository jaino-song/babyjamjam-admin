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
// Group by frontend-relative path with forward slashes and record median seconds across
// attempts, counting each PASS with no duration as 1 second. Entries at 1 may be omitted.
// The initial profile comes from run 52660858989, attempts 1–5.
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

module.exports = class CiSequencer extends DefaultSequencer {
  weightedRun = false;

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
};
