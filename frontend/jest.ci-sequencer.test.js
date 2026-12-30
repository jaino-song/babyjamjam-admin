/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-require-imports */
const CiSequencer = require('./jest.ci-sequencer');
const weights = require('./jest.ci-weights.json');

jest.mock('./jest.ci-weights.json', () => ({
  'src/a.test.js': 8,
  'src/b.test.js': 7,
  'src/c.test.js': 6,
  'src/d.test.js': 5,
  'src/e.test.js': 4,
  'src/f.test.js': 3,
  'src/g.test.js': 2,
  'src/(group)/short.test.js': 0.5,
}));

const DefaultSequencer = Object.getPrototypeOf(CiSequencer);
const root = '/workspace/frontend';
const windowsRoot = 'D:\\other checkout\\frontend';
const options = (shardIndex, shardCount = 2) => ({ shardIndex, shardCount });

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
