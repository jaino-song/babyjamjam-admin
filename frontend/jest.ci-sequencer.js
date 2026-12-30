/* eslint-disable @typescript-eslint/no-require-imports */
const { createRequire } = require('node:module');
const { relative, sep } = require('node:path');

// Resolve through Jest's declared dependencies so this works with pnpm's isolated installs.
const requireFromJest = createRequire(require.resolve('jest/package.json'));
const requireFromJestCli = createRequire(requireFromJest.resolve('jest-cli/package.json'));
const requireFromJestConfig = createRequire(requireFromJestCli.resolve('jest-config/package.json'));
const DefaultSequencer = requireFromJestConfig('@jest/test-sequencer').default;

const FORM_PDF_SUITE = 'src/features/service-records/form/form-pdf.test.ts';
const LONG_SUITE_PRIORITY = new Map([
  ['src/components/app/messages/forms/__tests__/template-tab-recipient.test.tsx', 3],
  [FORM_PDF_SUITE, 2],
  ['src/components/app/clients/__tests__/ClientFormDialog.baby-assignments.test.tsx', 1],
]);

function suitePath(test) {
  return relative(test.context.config.rootDir, test.path).split(sep).join('/');
}

module.exports = class CiSequencer extends DefaultSequencer {
  twoShardRun = false;

  shard(tests, options) {
    this.twoShardRun = options.shardCount === 2;
    if (!this.twoShardRun) {
      return super.shard(tests, options);
    }

    // Compute both partitions on each runner so the move and union check use the same input.
    const first = super.shard(tests, { ...options, shardIndex: 1 });
    const second = super.shard(tests, { ...options, shardIndex: 2 });
    const pdfIndex = first.findIndex((test) => suitePath(test) === FORM_PDF_SUITE);
    if (pdfIndex !== -1) {
      const [pdf] = first.splice(pdfIndex, 1);
      second.push(pdf);
    }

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

    return options.shardIndex === 1 ? first : second;
  }

  sort(tests) {
    const sorted = super.sort(tests);
    if (!this.twoShardRun) {
      return sorted;
    }

    // Stable sort keeps Jest's failure, duration, and size ordering for the other suites.
    const priority = (test) => LONG_SUITE_PRIORITY.get(suitePath(test)) ?? 0;
    return sorted.sort((a, b) => priority(b) - priority(a));
  }
};
