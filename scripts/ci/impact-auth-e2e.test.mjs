import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const workflow = new URL('../../.github/workflows/backend-ci.yml', import.meta.url);
const { jobs } = JSON.parse(execFileSync('ruby', [
  '-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(STDIN.read))',
], { input: readFileSync(workflow), encoding: 'utf8' }));
const job = jobs['auth-e2e'];
const stepName = 'Run auth and agent E2E in parallel';

const selector = String.raw`test/agent-e2e/runtime/agent-task-.*\.e2e\.spec\.ts$`;
const primary = 'postgresql://postgres@localhost:5432/postgres';
const conversation = 'postgresql://bjj_test@127.0.0.1:55433/bjj_conversation_test';
const valkey = 'redis://localhost:6379';
const commands = {
  auth: {
    args: ['test:auth-e2e'],
    env: { DATABASE_URL: primary, DIRECT_URL: primary, VALKEY_URL: valkey },
    label: 'Real auth and tenant E2E',
    code: 41,
  },
  runtime: {
    args: ['test:agent-e2e', `--testPathIgnorePatterns=${selector}`],
    env: {
      DATABASE_URL: primary, DIRECT_URL: primary, VALKEY_URL: valkey,
      AGENT_E2E: '1', AGENT_ENABLED: 'true', AGENT_READ_ENABLED: 'true', AGENT_RATE_LIMIT_PER_MINUTE: '100',
    },
    after: 'auth',
    label: 'Deterministic agent runtime E2E',
    code: 42,
  },
  migration: {
    args: ['db:migrate:deploy'],
    env: { DATABASE_URL: conversation, DIRECT_URL: conversation, VALKEY_URL: valkey },
    label: 'Isolated conversation task migrations',
    code: 43,
  },
  task: {
    args: ['test:agent-e2e', `--testPathPatterns=${selector}`, '--cacheDirectory=<rootDir>/node_modules/.cache/jest-agent-task-e2e'],
    env: { DATABASE_URL: conversation, DIRECT_URL: conversation, VALKEY_URL: `${valkey}/1`, AGENT_E2E: '1' },
    after: 'migration',
    label: 'Isolated conversation task E2E',
    code: 44,
  },
};

async function fakePnpm(commands, expectedEnv, failures) {
  const assert = require('node:assert/strict');
  const { isDeepStrictEqual } = require('node:util');
  const { existsSync, writeFileSync } = require('node:fs');
  const { setTimeout } = require('node:timers/promises');

  const args = process.argv.slice(2);
  const [name, command] = Object.entries(commands).find(([, command]) =>
    isDeepStrictEqual(args, ['--filter', './backend', 'run', ...command.args])) ?? [];
  assert.ok(command, 'Unexpected pnpm arguments');

  // Bash supplies these bookkeeping variables to child processes.
  const env = { ...process.env };
  for (const key of ['PWD', 'SHLVL', '_']) delete env[key];
  assert.deepEqual(env, { ...expectedEnv, ...command.env }, `${name}: exact pnpm environment`);
  if (command.after) {
    assert.ok(existsSync(`${command.after}.succeeded`), `${name} requires successful ${command.after}`);
  }

  writeFileSync(`${name}.started`, '', { flag: 'wx' });
  // Require both chains to reach their first commands, and both Jest runs to
  // reach their second commands whenever their prerequisites both succeed.
  const [first, second] = command.after ? ['runtime', 'task'] : ['auth', 'migration'];
  if (!command.after || (!failures.includes('auth') && !failures.includes('migration'))) {
    const deadline = Date.now() + 5_000;
    while (!existsSync(`${first}.started`) || !existsSync(`${second}.started`)) {
      assert.ok(Date.now() < deadline, `${first} and ${second} did not overlap`);
      await setTimeout(10);
    }
  }

  writeFileSync(`${name}.finished`, '');
  if (failures.includes(name)) {
    process.exitCode = command.code;
  } else {
    writeFileSync(`${name}.succeeded`, '');
  }
}

function runParallelStep(mode, failures = []) {
  const index = job.steps.findIndex(step => step.name === stepName);
  assert.ok(index >= 2, 'auth E2E must have a combined step after primary migrations and seed');
  assert.deepEqual(job.steps.slice(index - 2, index), [
    { name: 'Apply migrations', run: 'pnpm --filter ./backend run db:migrate:deploy' },
    { name: 'Seed isolated auth fixtures', run: 'pnpm --filter ./backend run db:seed:auth-e2e' },
  ]);
  const step = job.steps[index];
  assert.equal(step.shell, 'bash');

  const directory = mkdtempSync(join(tmpdir(), 'auth-e2e-'));
  try {
    const expectedEnv = {
      PATH: directory + ':/usr/bin:/bin',
      CI: 'true',
      NODE_ENV: 'test',
      TENANT_ISOLATION_MODE: mode,
      EMAIL_TRANSPORT: 'smtp',
      SMTP_HOST: 'localhost',
      SMTP_PORT: '1025',
      E2E_VENDOR_STUBS: '1',
      DEVELOPMENT_FRONTEND_URL: 'http://localhost:3000',
      DEVELOPMENT_MOBILE_FRONTEND_URL: 'http://localhost:3002',
      STORAGE_BOOTSTRAP_DISABLED: '1',
      JWT_SECRET: 'synthetic-jwt',
      AUTH_EMAIL_TOKEN_HMAC_SECRET: 'synthetic-email-hmac',
    };
    const jobEnv = Object.fromEntries(Object.entries(job.env).map(([key, value]) => [key, String(value)]));
    const env = {
      PATH: expectedEnv.PATH,
      ...jobEnv,
      TENANT_ISOLATION_MODE: mode,
      JWT_SECRET: expectedEnv.JWT_SECRET,
      AUTH_EMAIL_TOKEN_HMAC_SECRET: expectedEnv.AUTH_EMAIL_TOKEN_HMAC_SECRET,
    };
    assert.deepEqual(env, { ...expectedEnv, ...commands.auth.env });
    const fake = JSON.stringify([commands, expectedEnv, failures]);
    writeFileSync(join(directory, 'pnpm'), `#!${process.execPath}\n(${fakePnpm.toString()})(...${fake});\n`, { mode: 0o700 });
    const result = spawnSync('bash', [
      '--noprofile', '--norc', '-e', '-o', 'pipefail', '-c',
      "trap 'jobs -p > child-jobs' EXIT\n" + step.run,
    ], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 12_000,
      env: { ...env, ...step.env },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    const expectedStatuses = failures.length ? failures.map(name => commands[name].code) : [0];
    assert.ok(expectedStatuses.includes(result.status), `unexpected exit ${result.status}\n${result.stderr}`);
    assert.deepEqual(result.stderr.trim().split('\n').filter(Boolean).sort(), failures.map(name =>
      `::error::${commands[name].label} failed (exit ${commands[name].code})`).sort());
    assert.equal(result.stdout, '', 'the step should not print commands or environment values');
    assert.equal(readFileSync(join(directory, 'child-jobs'), 'utf8'), '', 'both chains were reaped');

    const expectedFiles = ['pnpm', 'child-jobs'];
    for (const [name, command] of Object.entries(commands)) {
      if (failures.includes(command.after)) continue;
      expectedFiles.push(`${name}.started`, `${name}.finished`);
      if (!failures.includes(name)) expectedFiles.push(`${name}.succeeded`);
    }
    assert.deepEqual(readdirSync(directory).sort(), expectedFiles.sort());
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const mode of ['observe', 'enforce']) {
  test(`auth E2E overlaps both chains while preserving exact commands and environment in ${mode}`, () => {
    runParallelStep(mode);
  });
}

for (const name of Object.keys(commands)) {
  test(`auth E2E propagates ${name} failure, stops that chain, and reaps both`, () => {
    runParallelStep('enforce', [name]);
  });
}

test('auth E2E reports failures from both chains', () => {
  runParallelStep('enforce', ['auth', 'task']);
});
