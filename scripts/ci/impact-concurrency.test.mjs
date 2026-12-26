import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const environmentBranches = ['main', 'dev', 'preview'];
const featureBranches = [...environmentBranches, 'feature/**', 'fix/**'];
const ciBranches = [...featureBranches, 'ci/**'];
const workspacePaths = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'scripts/ci/**'];
const impactPaths = [...workspacePaths, '.github/workflows/ci-impact.yml'];

const triggerContracts = {
  'frontend-ci.yml': {
    branches: ciBranches,
    pushPaths: ['frontend/**', 'packages/shared/**', 'packages/service-record-ui/**',
      ...impactPaths, '.github/workflows/frontend-ci.yml'],
  },
  'mobile-ci.yml': {
    branches: featureBranches,
    pushPaths: ['mobile/**', 'packages/shared/**', 'packages/service-record-ui/**',
      ...impactPaths, '.github/workflows/mobile-ci.yml'],
  },
  'mobile-unit-ci.yml': {
    branches: ciBranches,
    pushPaths: ['mobile/src/**', 'mobile/tests/**', 'mobile/scripts/**', 'mobile/*.config.*',
      'mobile/*config*', 'mobile/*.json', 'mobile/package.json', 'mobile/next-env.d.ts',
      'packages/shared/**', 'packages/service-record-ui/**', ...workspacePaths,
      '.github/workflows/mobile-unit-ci.yml'],
    filterPullRequests: true,
  },
  'playwright.yml': { branches: environmentBranches },
  'shared-contracts-ci.yml': {
    branches: ciBranches,
    pushPaths: ['packages/shared/**', 'packages/service-record-ui/**', 'frontend/**', 'mobile/**',
      'backend/**', ...workspacePaths, '.github/workflows/shared-contracts-ci.yml'],
    filterPullRequests: true,
  },
};

const prOnly = "github.event_name == 'pull_request'";
const groupSuffix = `${prOnly} && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id)`;
const expression = source => '${{ ' + source + ' }}';
const expectedConcurrency = {
  group: `${expression('github.workflow')}-${expression(groupSuffix)}`,
  'cancel-in-progress': expression(prOnly),
};

function readWorkflow(file) {
  const input = readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');
  return JSON.parse(execFileSync('ruby', [
    '-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(STDIN.read))',
  ], { input, encoding: 'utf8' }));
}

function assertPolicy(file, workflow) {
  const { branches, pushPaths, filterPullRequests } = triggerContracts[file];
  // Ruby's YAML loader can read the unquoted key `on` as the boolean `true`.
  assert.deepEqual(workflow.on ?? workflow.true, {
    workflow_dispatch: null,
    ...(pushPaths && { push: { branches: environmentBranches, paths: pushPaths } }),
    pull_request: { branches, ...(filterPullRequests && { paths: pushPaths }) },
    merge_group: null,
  }, `${file} trigger contract`);
  assert.deepEqual(workflow.concurrency, expectedConcurrency, `${file} workflow-level concurrency policy`);
}

// Model only the expressions accepted by assertPolicy. GitHub compares group keys
// case-insensitively, including when replacing a pending run in the same group.
function runPolicy(workflow, event, runId, prNumber) {
  const isPullRequest = event === 'pull_request';
  const suffix = isPullRequest ? `pr-${prNumber}` : `run-${runId}`;
  return {
    group: workflow.concurrency.group
      .replace(expression('github.workflow'), () => workflow.name)
      .replace(expression(groupSuffix), suffix)
      .toLowerCase(),
    cancel: isPullRequest,
  };
}

const files = Object.keys(triggerContracts);

for (const file of files) {
  test(`${file} cancels only superseded runs of the same PR`, () => {
    const workflow = readWorkflow(file);
    assertPolicy(file, workflow);

    const pr = runPolicy(workflow, 'pull_request', 100, 42);
    assert.equal(pr.cancel, true);
    assert.deepEqual(runPolicy(workflow, 'pull_request', 101, 42), pr);
    assert.notEqual(runPolicy(workflow, 'pull_request', 102, 43).group, pr.group);

    const groups = new Set([pr.group]);
    for (const [index, event] of ['push', 'merge_group', 'workflow_dispatch'].entries()) {
      for (const runId of [42 + index * 2, 43 + index * 2]) {
        const run = runPolicy(workflow, event, runId);
        assert.equal(run.cancel, false, event);
        assert.ok(!groups.has(run.group), `${event} run ${runId} must have its own group`);
        groups.add(run.group);
      }
    }
  });
}

test('workflows use independent groups for the same PR', () => {
  const groups = files.map(file => {
    const workflow = readWorkflow(file);
    assertPolicy(file, workflow);
    assert.ok(workflow.name?.trim(), `${file} has a workflow name`);
    return runPolicy(workflow, 'pull_request', 100, 42).group;
  });
  assert.equal(new Set(groups).size, files.length);
});

const file = 'frontend-ci.yml';
const mutations = [
  ['cancel every event', 'concurrency policy', workflow => {
    workflow.concurrency['cancel-in-progress'] = true;
  }],
  ['group all PRs together', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace('github.event.pull_request.number', 'github.workflow');
  }],
  ['share a run group by branch', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace('github.run_id', 'github.ref');
  }],
  ['drop the workflow namespace', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace(`${expression('github.workflow')}-`, '');
  }],
  ['allow PR numbers to collide with run IDs', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace("'run-{0}'", "'pr-{0}'");
  }],
  ['replace pull_request with pull_request_target', 'trigger contract', workflow => {
    const triggers = workflow.on ?? workflow.true;
    triggers.pull_request_target = triggers.pull_request;
    delete triggers.pull_request;
  }],
  ['drop the merge queue trigger', 'trigger contract', workflow => {
    delete (workflow.on ?? workflow.true).merge_group;
  }],
  ['filter the required PR check by path', 'trigger contract', workflow => {
    (workflow.on ?? workflow.true).pull_request.paths = ['frontend/**'];
  }],
];

for (const [description, failure, mutate] of mutations) {
  test(`reject a mutation that would ${description}`, () => {
    const workflow = readWorkflow(file);
    assertPolicy(file, workflow);
    mutate(workflow);
    assert.throws(() => assertPolicy(file, workflow), {
      code: 'ERR_ASSERTION',
      message: new RegExp(failure),
    });
  });
}
