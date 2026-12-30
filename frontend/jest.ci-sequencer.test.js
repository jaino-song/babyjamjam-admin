/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-require-imports */
const { resolve } = require('node:path');

const createJestConfig = require('./jest.config');
const CiSequencer = require('./jest.ci-sequencer');

jest.mock('next/jest', () => () => (config) => async () => ({ ...config }));

const DefaultSequencer = Object.getPrototypeOf(CiSequencer);
const formPdf = 'src/features/service-records/form/form-pdf.test.ts';
const recipient = 'src/components/app/messages/forms/__tests__/template-tab-recipient.test.tsx';
const babyAssignments = 'src/components/app/clients/__tests__/ClientFormDialog.baby-assignments.test.tsx';

function makeTests(paths) {
  const rootDir = resolve('checkout with spaces', 'frontend');
  const sizes = new Map(paths.map((file, index) => [resolve(rootDir, file), index + 1]));
  const context = {
    config: { rootDir, cache: false },
    hasteFS: { getSize: (file) => sizes.get(file) },
  };
  return paths.map((file) => ({ context, path: resolve(rootDir, file) }));
}

function selectShard(sequencer, tests, shardIndex, shardCount = 2) {
  return sequencer.shard(tests, { shardIndex, shardCount });
}

afterEach(() => jest.restoreAllMocks());

describe('frontend Jest config', () => {
  it.each([undefined, 'false', 'true'])('selects the custom sequencer only in CI (CI=%s)', async (ci) => {
    jest.replaceProperty(process, 'env', { ...process.env, CI: ci });

    const config = await createJestConfig();

    expect(config.testSequencer).toBe(ci === 'true' ? '<rootDir>/jest.ci-sequencer.js' : undefined);
  });
});

describe('CI Jest sequencer', () => {
  it('moves only form-pdf from shard 1 to shard 2 and orders the long suites first', () => {
    const tests = makeTests([
      formPdf, recipient, babyAssignments, 'src/new-43.test.ts',
      'src/new-3.test.ts', 'src/new-12.test.ts', 'src/new-23.test.ts',
    ]);
    const [pdf, recipients, assignments] = tests;
    const defaultFirst = selectShard(new DefaultSequencer(), tests, 1);
    const defaultSecond = selectShard(new DefaultSequencer(), tests, 2);
    expect(defaultFirst).toContain(pdf);

    const first = new CiSequencer();
    const second = new CiSequencer();
    const firstShard = selectShard(first, tests, 1);
    const secondShard = selectShard(second, [...tests].reverse(), 2);

    expect(firstShard).toEqual(defaultFirst.filter((test) => test !== pdf));
    expect(new Set(secondShard)).toEqual(new Set([...defaultSecond, pdf]));
    expect([...firstShard, ...secondShard]).toHaveLength(tests.length);
    expect(first.sort(firstShard).slice(0, 2)).toEqual([recipients, assignments]);
    expect(second.sort(secondShard)[0]).toBe(pdf);
  });

  it('keeps the default partition when form-pdf is already on shard 2', () => {
    const tests = makeTests([formPdf, 'src/new-a.test.ts', 'src/new-b.test.ts']);
    const defaultSecond = selectShard(new DefaultSequencer(), tests, 2);
    expect(defaultSecond).toContain(tests[0]);

    for (const shard of [1, 2]) {
      expect(selectShard(new CiSequencer(), tests, shard)).toEqual(selectShard(new DefaultSequencer(), tests, shard));
    }
  });

  it.each(['src/new.test.ts', `../frontend-other/${formPdf}`, `src/nested/${formPdf}`])(
    'keeps the default partition without the exact target path (%s)',
    (file) => {
      const tests = makeTests([file]);
      expect(selectShard(new CiSequencer(), tests, 1)).toEqual(tests);
      expect(selectShard(new CiSequencer(), tests, 2)).toEqual([]);
    },
  );

  it.each([1, 3])('preserves default selection and sorting with %s shards', (shardCount) => {
    const tests = makeTests([formPdf, recipient, babyAssignments, 'src/new.test.ts']);
    for (let shard = 1; shard <= shardCount; shard++) {
      const defaults = new DefaultSequencer();
      const sequencer = new CiSequencer();
      const actual = selectShard(sequencer, tests, shard, shardCount);
      const expected = selectShard(defaults, tests, shard, shardCount);
      expect(actual).toEqual(expected);
      expect(sequencer.sort(actual)).toEqual(defaults.sort(expected));
    }
  });

  it('preserves default sorting in an unsharded run', () => {
    const tests = makeTests([formPdf, recipient, 'src/new.test.ts']);
    expect(new CiSequencer().sort([...tests])).toEqual(new DefaultSequencer().sort([...tests]));
  });

  it('rejects duplicate discovered paths', () => {
    const tests = makeTests([formPdf, formPdf]);
    expect(() => selectShard(new CiSequencer(), tests, 1)).toThrow(/duplicate/i);
  });

  it.each([
    ['duplicates', [0], [0], /duplicate/i],
    ['omissions', [], [], /missing/i],
    ['unexpected paths', [1], [], /unexpected/i],
  ])('rejects %s in the computed union at runtime', (_label, first, second, error) => {
    const tests = makeTests(['src/new-a.test.ts', 'src/new-b.test.ts']);
    jest.spyOn(DefaultSequencer.prototype, 'shard').mockImplementation((_tests, { shardIndex }) =>
      (shardIndex === 1 ? first : second).map((index) => tests[index]));

    expect(() => selectShard(new CiSequencer(), [tests[0]], 1)).toThrow(error);
  });
});
