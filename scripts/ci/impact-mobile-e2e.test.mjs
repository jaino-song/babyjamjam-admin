import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const workflow = new URL('../../.github/workflows/mobile-ci.yml', import.meta.url);
const { jobs } = JSON.parse(execFileSync('ruby', [
  '-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(STDIN.read))',
], { input: readFileSync(workflow), encoding: 'utf8' }));
const setup = jobs.e2e.steps.find(step => step.name === 'Prepare backend, mobile build, and Chromium');
const backendTasks = ['migrate', 'seed-e2e', 'seed-auth-e2e', 'backend-build'];
const tasks = [...backendTasks, 'chromium', 'mobile-build'];

const fakePnpm = `#!/bin/bash
set -euo pipefail

case "$*" in
  '--filter ./backend run db:migrate:deploy') task=migrate ;;
  '--filter ./backend run db:seed:e2e') task=seed-e2e ;;
  '--filter ./backend run db:seed:auth-e2e') task=seed-auth-e2e ;;
  '--filter ./backend run build') task=backend-build ;;
  '--filter ./mobile exec playwright install --with-deps chromium') task=chromium ;;
  '--filter ./mobile exec next build') task=mobile-build ;;
  *) echo 'Unexpected pnpm command' >&2; exit 2 ;;
esac

if [[ "$task" == mobile-build ]]; then
  [[ "$NODE_ENV" == production && "$NEXT_PUBLIC_E2E_TEST" == true ]]
else
  [[ "$NODE_ENV" == development && -z "\${NEXT_PUBLIC_E2E_TEST+x}" ]]
fi
[[ "$NEXT_PUBLIC_API_BASE_URL" == http://localhost:3001 && -z "\${NEXT_PUBLIC_AGENT_SHELL_ENABLED+x}" ]]
touch "$task.started"

case "$task" in
  migrate|chromium|mobile-build)
    # All three must start before any can complete. Poll for events, not elapsed overlap.
    deadline=$((SECONDS + 5))
    until [[ -f migrate.started && -f chromium.started && -f mobile-build.started ]]; do
      if (( SECONDS >= deadline )); then
        echo 'Setup tasks did not overlap' >&2
        exit 3
      fi
      sleep 0.01
    done
    ;;
  seed-e2e) [[ -f migrate.succeeded ]] ;;
  seed-auth-e2e) [[ -f seed-e2e.succeeded ]] ;;
  backend-build) [[ -f seed-auth-e2e.succeeded ]] ;;
esac

touch "$task.finished"
if [[ "$task" == "$FAIL_TASK" ]]; then
  exit 42
fi
touch "$task.succeeded"
`;

function runSetup(failedTask) {
  assert.ok(setup, 'mobile E2E must have a combined preparation step');
  const directory = mkdtempSync(join(tmpdir(), 'mobile-e2e-setup-'));
  try {
    writeFileSync(join(directory, 'pnpm'), fakePnpm, { mode: 0o700 });
    const result = spawnSync('bash', [
      '--noprofile', '--norc', '-e', '-o', 'pipefail', '-c',
      "trap 'jobs -pr > running-jobs' EXIT\n" + setup.run,
    ], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        PATH: directory + ':/usr/bin:/bin',
        NODE_ENV: 'development',
        NEXT_PUBLIC_API_BASE_URL: 'http://localhost:3001',
        FAIL_TASK: failedTask,
        ...setup.env,
      },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, failedTask ? 42 : 0, result.stderr);
    const failureLabel = {
      chromium: 'Chromium install',
      'mobile-build': 'Mobile build',
    }[failedTask] ?? 'Backend preparation';
    assert.equal(result.stderr, failedTask ? `::error::${failureLabel} failed (exit 42)\n` : '');

    const failureIndex = backendTasks.indexOf(failedTask);
    const expectedTasks = failureIndex < 0 ? tasks : [
      ...backendTasks.slice(0, failureIndex + 1), 'chromium', 'mobile-build',
    ];
    assert.deepEqual(tasks.filter(task => existsSync(join(directory, task + '.started'))), expectedTasks);
    assert.deepEqual(tasks.filter(task => existsSync(join(directory, task + '.finished'))), expectedTasks);
    assert.deepEqual(
      tasks.filter(task => existsSync(join(directory, task + '.succeeded'))),
      expectedTasks.filter(task => task !== failedTask),
    );
    assert.equal(readFileSync(join(directory, 'running-jobs'), 'utf8'), '', 'all setup jobs were reaped');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('mobile E2E setup overlaps all three jobs and preserves backend order and build env', () => {
  runSetup('');
});

for (const task of tasks) {
  test(`mobile E2E setup reports and propagates failure from ${task} and reaps all jobs`, () => {
    runSetup(task);
  });
}
