import './isolate-git-env.mjs';

import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const helper = join(root, 'scripts/ci/isolate-git-env.mjs');

// Every test file that runs git, each with one of its tests that does.
const suites = {
  'scripts/agent/packet.test.mjs': 'classic-only final evidence is ready and private',
  'scripts/ci/backend-test-scope.test.mjs': 'only changed backend sources reach Jest and the CLI preserves a path with spaces',
  'scripts/ci/impact-git.test.mjs': 'real divergent PR compares merge-base; rebased head and empty PR remain correct',
  'scripts/ci/impact-qa-handoff.test.mjs': 'isolated UI handoff preserves every case/viewport and emits inert lifecycle argv',
  'scripts/ci/impact-workflow.test.mjs': 'backend scope reads the protected helper and bootstraps full coverage when it is absent',
  // Already gives git an explicit env, so only the import check guards this one.
  'backend/deploy/fallback-server/ci/resolve-deploy-target.test.mjs': 'the CLI resolves main only from the exact pushed commit',
};

function assertImportsHelperFirst(file) {
  const specifier = relative(dirname(join(root, file)), helper).split(sep).join('/');
  const imported = readFileSync(join(root, file), 'utf8').match(/^import\s[^;]*;/m)?.[0] ?? '';
  assert.equal(imported.replaceAll('"', "'"), `import '${specifier.startsWith('.') ? specifier : `./${specifier}`}';`,
    `${file} must import the git environment helper before anything else`);
}

test('every script test that runs git is listed above', () => {
  // This file runs git too, but has no row: it would run itself.
  const self = relative(root, fileURLToPath(import.meta.url)).split(sep).join('/');
  assertImportsHelperFirst(self);

  const gitCall = /\b(exec|execFile|spawn)(Sync|Async)?\s*\(\s*["'`]git(?=["'`\s])/;
  const directories = ['scripts', 'backend/deploy', 'backend/scripts', 'packages/shared/scripts'];
  const found = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    ...directories.map(directory => `${directory}/*.test.mjs`)], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(file => file && file !== self && gitCall.test(readFileSync(join(root, file), 'utf8')));

  assert.deepEqual(found.sort(), Object.keys(suites).sort(),
    "The test files that run git differ from `suites`. Import scripts/ci/isolate-git-env.mjs first in a new one and add its row.");
});

function throwawayRepository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'git-env-isolation-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(cwd, 'tracked'), 'untouched\n');
  git('add', 'tracked');
  git('-c', 'user.name=Sentinel', '-c', 'user.email=sentinel@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'sentinel');
  const snapshot = () => ({
    head: git('symbolic-ref', 'HEAD'),
    refs: git('for-each-ref'),
    commits: git('rev-list', '--all', '--count'),
    config: readFileSync(join(cwd, '.git/config'), 'utf8'),
    status: git('status', '--porcelain', '--untracked-files=all'),
    tracked: readFileSync(join(cwd, 'tracked'), 'utf8'),
  });
  return { cwd, snapshot };
}

function runInside(repository, file, name) {
  const env = {
    ...process.env,
    GIT_DIR: join(repository, '.git'),
    GIT_WORK_TREE: repository,
    GIT_INDEX_FILE: join(repository, '.git/index'),
  };
  // Set by the outer test runner; the child would report to it instead of printing TAP.
  delete env.NODE_TEST_CONTEXT;
  const pattern = `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  return new Promise(done => execFile(
    process.execPath,
    ['--test-reporter=tap', `--test-name-pattern=${pattern}`, file],
    { cwd: root, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
    (error, stdout, stderr) => done({ error, stdout, output: `${stdout}\n${stderr}` }),
  ));
}

describe('an inherited GIT_DIR is never written to', { concurrency: 3 }, () => {
  for (const [file, name] of Object.entries(suites)) {
    test(file, async t => {
      assertImportsHelperFirst(file);

      const repository = throwawayRepository(t);
      const before = repository.snapshot();
      const child = await runInside(repository.cwd, file, name);
      assert.deepEqual(repository.snapshot(), before, `${file} changed the repository named by GIT_DIR\n${child.output.slice(-4000)}`);
      assert.equal(child.error, null, child.output.slice(-4000));
      assert.ok(child.stdout.split('\n').some(line => /^\s*ok \d+ - /.test(line) && line.trimEnd().endsWith(` - ${name}`)),
        `${file} did not run "${name}"\n${child.output.slice(-4000)}`);
    });
  }
});
