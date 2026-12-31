/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock('next/jest', () => () => (config) => async () => ({ ...config }));

const weights = {
  'src/a.test.js': 8,
  'src/b.test.js': 7,
  'src/c.test.js': 6,
  'src/d.test.js': 5,
  'src/e.test.js': 4,
  'src/f.test.js': 3,
  'src/g.test.js': 2,
  'src/(group)/short.test.js': 0.5,
};

let CiSequencer;
jest.isolateModules(() => {
  jest.doMock('./jest.ci-weights.json', () => weights);
  CiSequencer = require('./jest.ci-sequencer');
});
jest.dontMock('./jest.ci-weights.json');

const DefaultSequencer = Object.getPrototypeOf(CiSequencer);
const root = '/workspace/checkout with spaces/frontend';
const windowsRoot = 'D:\\other checkout\\frontend';
const options = (shardIndex, shardCount = 2) => ({ shardIndex, shardCount });
const formPdf = 'src/features/service-records/form/form-pdf.test.ts';
const recipient = 'src/components/app/messages/forms/__tests__/template-tab-recipient.test.tsx';
const babyAssignments = 'src/components/app/clients/__tests__/ClientFormDialog.baby-assignments.test.tsx';

function makeTests(names, rootDir = root) {
  const separator = rootDir.includes('\\') ? '\\' : '/';
  const context = {
    config: { rootDir, cache: false },
    hasteFS: { getSize: (path) => path.length },
  };
  return names.map((name) => ({
    context,
    path: rootDir + separator + name.replaceAll('/', separator),
  }));
}

function namesOf(tests) {
  return tests.map(({ path, context }) => (
    path.slice(context.config.rootDir.length + 1).replaceAll('\\', '/')
  ));
}

function partition(names, shardIndex, rootDir) {
  return namesOf(new CiSequencer().shard(makeTests(names, rootDir), options(shardIndex)));
}

test('both shards keep their assignments across reversed, shuffled and relocated discovery', () => {
  const names = [...Object.keys(weights), ...Array.from({ length: 23 }, (_, i) => `new/${i}.test.js`)];
  const reversed = [...names].reverse();
  const shuffled = names.map((_, i) => names[(i * 7 + 3) % names.length]);
  const first = partition(names, 1);
  const second = partition(reversed, 2, windowsRoot);

  for (const [index, expected] of [[1, first], [2, second]]) {
    expect(partition(names, index)).toEqual(expected);
    expect(partition(reversed, index)).toEqual(expected);
    expect(partition(shuffled, index)).toEqual(expected);
    expect(partition(reversed, index, windowsRoot)).toEqual(expected);
    expect(partition(shuffled, index, windowsRoot)).toEqual(expected);
  }
  expect(first.filter((name) => second.includes(name))).toEqual([]);
  expect([...first, ...second].sort()).toEqual([...names].sort());
});

test('breaks equal durations by UTF-8 path bytes and balances equal-weight suite counts', () => {
  const names = [
    ...Array.from({ length: 32 }, (_, i) => `src/${String(i).padStart(2, '0')}.test.js`),
    'src/A.test.js',
    'src/Z.test.js',
    'src/z.test.js',
    'src/é.test.js',
    'src/\uE000.test.js',
    'src/\u{10000}.test.js',
    'src/\u{10001}.test.js',
  ];
  expect(partition([...names].reverse(), 1)).toEqual(names.filter((_, i) => i % 2 === 0));
  expect(partition([...names].reverse(), 2)).toEqual(names.filter((_, i) => i % 2 === 1));
});

test('uses suite count before shard index when the estimated loads tie', () => {
  const names = [
    'src/a.test.js', 'src/b.test.js', 'src/d.test.js', 'src/g.test.js',
    'src/new-a.test.js', 'src/new-b.test.js', 'src/(group)/short.test.js',
  ];
  expect(partition(names, 1)).toEqual(['src/a.test.js', 'src/g.test.js', 'src/new-a.test.js', 'src/new-b.test.js']);
  expect(partition(names, 2)).toEqual(['src/b.test.js', 'src/d.test.js', 'src/(group)/short.test.js']);
});

test('sorts shard work by duration then path and defaults unseen suites to one second', () => {
  const sequencer = new CiSequencer();
  sequencer.shard([], options(1));
  const names = ['src/(group)/short.test.js', 'src/z.test.js', 'src/b.test.js', 'src/a.test.js', 'src/other.test.js'];
  const sorted = sequencer.sort(makeTests(names, windowsRoot));
  expect(namesOf(sorted)).toEqual([
    'src/a.test.js', 'src/b.test.js', 'src/other.test.js', 'src/z.test.js', 'src/(group)/short.test.js',
  ]);
});

test('preserves Jest sharding and sorting outside a two-way shard run', () => {
  const sequencer = new CiSequencer();
  const stock = new DefaultSequencer();
  const names = ['src/test.test.js', 'src/longer.test.js', 'src/a.test.js'];
  const defaultOrder = namesOf(stock.sort(makeTests(names)));
  expect(namesOf(sequencer.sort(makeTests(names)))).toEqual(defaultOrder);

  sequencer.shard(makeTests(names), options(1));
  const otherShard = options(1, 3);
  expect(namesOf(sequencer.shard(makeTests(names), otherShard))).toEqual(
    namesOf(stock.shard(makeTests(names), otherShard)),
  );
  expect(namesOf(sequencer.sort(makeTests(names)))).toEqual(defaultOrder);
});

test('lowers the maximum estimated shard load compared with stock Jest', () => {
  const names = [...Object.keys(weights), 'src/new.test.js'];
  const tests = makeTests(names);
  const stock = new DefaultSequencer();
  const load = (names) => names.reduce((total, name) => total + (weights[name] ?? 1), 0);
  const stockLoads = [1, 2].map((index) => load(namesOf(stock.shard(tests, options(index)))));
  const weightedLoads = [1, 2].map((index) => load(partition(names, index)));
  expect(Math.max(...weightedLoads)).toBeLessThan(Math.max(...stockLoads));
});

describe('frontend Jest config', () => {
  afterEach(() => jest.restoreAllMocks());

  test.each([undefined, 'false', '1', 'true'])('selects the custom sequencer only for CI=true (CI=%s)', async (ci) => {
    const env = { ...process.env };
    delete env.CI;
    if (ci !== undefined) {
      env.CI = ci;
    }
    jest.replaceProperty(process, 'env', env);

    let createJestConfig;
    jest.isolateModules(() => {
      createJestConfig = require('./jest.config');
    });

    const config = await createJestConfig();
    expect(config.testSequencer).toBe(ci === 'true' ? '<rootDir>/jest.ci-sequencer.js' : undefined);
  });
});

describe('CI Jest sequencer with calibrated weights', () => {
  let RealCiSequencer;
  let realWeights;

  beforeAll(() => {
    jest.isolateModules(() => {
      realWeights = jest.requireActual('./jest.ci-weights.json');
      RealCiSequencer = jest.requireActual('./jest.ci-sequencer');
    });
  });

  test('separates the PDF suites and runs the longest suites first on each shard', () => {
    const tests = makeTests([
      formPdf, recipient, babyAssignments, 'src/new-43.test.ts',
      'src/new-3.test.ts', 'src/new-12.test.ts', 'src/new-23.test.ts',
    ]);
    const [pdf, recipients, assignments] = tests;
    const first = new RealCiSequencer();
    const second = new RealCiSequencer();
    const firstShard = first.shard(tests, options(1));
    const secondShard = second.shard([...tests].reverse(), options(2));

    expect(firstShard).toContain(recipients);
    expect(secondShard).toContain(pdf);
    expect(secondShard).toContain(assignments);
    expect(first.sort([...firstShard].reverse())[0]).toBe(recipients);
    expect(second.sort([...secondShard].reverse()).slice(0, 2)).toEqual([pdf, assignments]);
  });

  test.each(['src/new.test.ts', `../frontend-other/${formPdf}`, `src/nested/${formPdf}`])(
    'uses the one-second default for paths without an exact weight (%s)',
    (file) => {
      const [pdf, unweighted, other] = makeTests([formPdf, file, 'src/other.test.ts']);
      const tests = [unweighted, other, pdf];
      expect(new RealCiSequencer().shard(tests, options(1))).toEqual([pdf]);
      expect(new Set(new RealCiSequencer().shard(tests, options(2)))).toEqual(new Set([unweighted, other]));
    },
  );

  test.each([1, 3])('preserves default selection and sorting with %s shards', (shardCount) => {
    const tests = makeTests([formPdf, recipient, babyAssignments, 'src/new.test.ts']);
    for (let index = 1; index <= shardCount; index++) {
      const defaults = new DefaultSequencer();
      const sequencer = new RealCiSequencer();
      const actual = sequencer.shard(tests, options(index, shardCount));
      const expected = defaults.shard(tests, options(index, shardCount));
      expect(actual).toEqual(expected);
      expect(sequencer.sort(actual)).toEqual(defaults.sort(expected));
    }
  });

  test('preserves default sorting in an unsharded run', () => {
    const names = [formPdf, recipient, 'src/new.test.ts'];
    expect(namesOf(new RealCiSequencer().sort(makeTests(names)))).toEqual(
      namesOf(new DefaultSequencer().sort(makeTests(names))),
    );
  });

  test('produces a disjoint union with no missing or unexpected suites', () => {
    const names = [...Object.keys(realWeights), 'src/new-a.test.ts', 'src/new-b.test.ts'];
    const first = namesOf(new RealCiSequencer().shard(makeTests(names), options(1)));
    const second = namesOf(new RealCiSequencer().shard(makeTests([...names].reverse()), options(2)));
    const assigned = [...first, ...second];

    expect(new Set(assigned).size).toBe(assigned.length);
    expect(new Set(assigned)).toEqual(new Set(names));
  });

  test.each([1, 2])('rejects duplicate discovered paths for shard %s', (index) => {
    const tests = makeTests([formPdf, formPdf]);
    expect(() => new RealCiSequencer().shard(tests, options(index))).toThrow(/discovered duplicate suite paths/i);
  });

  test.each([
    ['duplicates', [0], [0], /assigned a duplicate suite/i],
    ['omissions', [], [], /missing 1 discovered suite/i],
    ['unexpected paths', [1], [], /assigned an unexpected suite/i],
  ])('rejects %s during runtime partition validation', (_label, first, second, error) => {
    const tests = makeTests(['src/new-a.test.ts', 'src/new-b.test.ts']);
    expect(() => RealCiSequencer.validatePartition(
      [tests[0]],
      first.map((index) => tests[index]),
      second.map((index) => tests[index]),
    )).toThrow(error);
  });
});
