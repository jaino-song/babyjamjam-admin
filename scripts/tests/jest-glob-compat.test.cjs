const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { test } = require('node:test');

const frontendRequire = createRequire(resolve(__dirname, '../../frontend/package.json'));

function makeFixture(t, files) {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'jest-glob-'));
  t.after(() => rmSync(fixtureDir, { recursive: true, force: true }));
  const root = realpathSync.native(fixtureDir);
  for (const [name, contents] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  return root;
}

test('Istanbul finds the same instrumentable files with sync and async glob', async t => {
  const jestRequire = createRequire(frontendRequire.resolve('jest/package.json'));
  const cliRequire = createRequire(jestRequire.resolve('jest-cli/package.json'));
  const coreRequire = createRequire(cliRequire.resolve('@jest/core/package.json'));
  const transformRequire = createRequire(coreRequire.resolve('@jest/transform/package.json'));
  const istanbulRequire = createRequire(transformRequire.resolve('babel-plugin-istanbul/package.json'));
  const TestExclude = istanbulRequire('test-exclude');
  const cwd = makeFixture(t, {
    'src/subject.js': '',
    'src/.hidden.js': '',
    'src/subject.ts': '',
    'src/ignored.test.js': '',
    'node_modules/dependency/index.js': '',
  });
  const exclude = new TestExclude({ cwd, extension: ['.js'], exclude: ['**/*.test.js'] });
  const expected = ['src/.hidden.js', 'src/subject.js'];
  assert.deepEqual(exclude.globSync().sort(), expected);
  assert.deepEqual((await exclude.glob()).sort(), expected);
});

test('Jest expands absolute project and coverage patterns and suggests sibling files', t => {
  const root = makeFixture(t, {
    'project-one/jest.config.json': JSON.stringify({
      cacheDirectory: '<rootDir>/.cache',
      moduleFileExtensions: ['js'],
    }),
    'project-one/src/subject.js': 'module.exports = 42;',
    'project-one/src/sibling.txt': 'fixture',
    'project-one/src/subject.test.js': String.raw`
      test('loads the subject', () => expect(require('./subject')).toBe(42));
      test('suggests the file with a different extension', () => {
        expect(() => require('./sibling')).toThrow(/Jest was able to find:\s*'\.\/sibling\.txt'/);
      });
    `,
  });
  const project = join(root, 'project-one');
  const config = {
    rootDir: root,
    projects: [join(root, 'project-*', 'jest.config.json')],
    coverageDirectory: join(root, 'coverage'),
    coverageReporters: ['text'],
    coverageThreshold: {
      [join(project, 'src', 'subject.js')]: { lines: 100 },
      [join(project, 'src', 'sub*.js')]: { lines: 100 },
    },
  };
  const result = spawnSync(process.execPath, [
    frontendRequire.resolve('jest/bin/jest'), '--config', JSON.stringify(config),
    '--runInBand', '--coverage',
  ], { cwd: root, encoding: 'utf8', timeout: 30_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /Tests:\s+2 passed, 2 total/);
  assert.match(result.stdout, /subject\.js\s*\|\s*100/);
});
