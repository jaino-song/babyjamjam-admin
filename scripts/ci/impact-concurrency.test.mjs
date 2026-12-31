import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const environmentBranches = ['main', 'dev', 'preview'];
const featureBranches = [...environmentBranches, 'feature/**', 'fix/**'];
const ciBranches = [...featureBranches, 'ci/**'];
const workspacePaths = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'scripts/ci/**'];
const impactPaths = [...workspacePaths, '.github/workflows/ci-impact.yml'];
const legacyWorkflow = 'mobile-unit-ci.yml';
const firstAttemptWorkflows = [
  'frontend-ci.yml',
  'mobile-ci.yml',
  'playwright.yml',
  'shared-contracts-ci.yml',
  'backend-full-flow-ci.yml',
  'windows-compatibility.yml',
];

const triggerContracts = {
  'frontend-ci.yml': {
    branches: ciBranches,
    pushPaths: ['frontend/**', 'packages/shared/**', 'packages/service-record-ui/**',
      ...impactPaths, '.github/workflows/frontend-ci.yml'],
  },
  'mobile-ci.yml': {
    branches: featureBranches,
    pushPaths: ['mobile/**', 'packages/shared/**', 'packages/service-record-ui/**',
      ...impactPaths, '.github/workflows/mobile-ci.yml', '.github/workflows/mobile-unit-ci.yml'],
  },
  [legacyWorkflow]: {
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
const firstPrAttempt = `${prOnly} && github.run_attempt == '1'`;
const legacySuffix = `${prOnly} && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id)`;
const prGroup = "format('ci-pr-{0}-{1}', github.workflow, github.event.pull_request.number)";
const runGroup = "format('ci-run-{0}-{1}-{2}', github.workflow, github.run_id, github.run_attempt)";
const expression = source => '${{ ' + source + ' }}';
const legacyConcurrency = {
  group: `${expression('github.workflow')}-${expression(legacySuffix)}`,
  'cancel-in-progress': expression(prOnly),
};
const firstAttemptConcurrency = {
  group: expression(`${firstPrAttempt} && ${prGroup} || ${runGroup}`),
  'cancel-in-progress': expression(firstPrAttempt),
};

function readWorkflow(file) {
  const input = readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');
  return JSON.parse(execFileSync('ruby', [
    '-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(STDIN.read))',
  ], { input, encoding: 'utf8' }));
}

function assertTriggers(file, workflow) {
  const { branches, pushPaths, filterPullRequests } = triggerContracts[file];
  // Ruby's YAML loader can read the unquoted key `on` as the boolean `true`.
  assert.deepEqual(workflow.on ?? workflow.true, {
    workflow_dispatch: null,
    ...(pushPaths && { push: { branches: environmentBranches, paths: pushPaths } }),
    pull_request: { branches, ...(filterPullRequests && { paths: pushPaths }) },
    merge_group: null,
  }, `${file} trigger contract`);
}

function concurrencyFor(file, workflow) {
  const legacy = file === legacyWorkflow;
  assert.deepEqual(workflow.concurrency, legacy ? legacyConcurrency : firstAttemptConcurrency,
    `${file} workflow-level concurrency policy`);
  assert.ok(typeof workflow.name === 'string' && workflow.name.trim(), `${file} has a workflow name`);

  // Model only the validated expressions. Workflow text stays data.
  return ({ eventName, prNumber, runId, runAttempt }) => {
    const cancel = eventName === 'pull_request' && (legacy || runAttempt === '1');
    const { name } = workflow;
    if (legacy) {
      const suffix = cancel ? `pr-${prNumber}` : `run-${runId}`;
      return { group: `${name}-${suffix}`, cancel };
    }
    const group = cancel ? `ci-pr-${name}-${prNumber}` : `ci-run-${name}-${runId}-${runAttempt}`;
    return { group, cancel };
  };
}

const firstPrRun = { eventName: 'pull_request', prNumber: 42, runId: '831', runAttempt: '1' };
const otherPrRun = { ...firstPrRun, prNumber: 43, runId: '833' };
const nonPrEvents = ['push', 'merge_group', 'workflow_dispatch', 'schedule', 'workflow_run', 'pull_request_target'];

function assertDistinctGroups(runs) {
  // GitHub compares group keys case-insensitively when replacing pending runs too.
  const groups = runs.map(run => run.group.toLowerCase());
  assert.equal(new Set(groups).size, groups.length, `concurrency groups must be distinct: ${groups.join(', ')}`);
}

for (const file of firstAttemptWorkflows) {
  test(`${file} cancels only superseded first attempts of the same PR`, () => {
    const workflow = readWorkflow(file);
    if (file in triggerContracts) assertTriggers(file, workflow);
    const concurrency = concurrencyFor(file, workflow);

    const first = concurrency(firstPrRun);
    const other = concurrency(otherPrRun);
    assert.deepEqual(first, { group: `ci-pr-${workflow.name}-42`, cancel: true });
    assert.deepEqual(concurrency({ ...firstPrRun, runId: '832' }), first);
    assert.deepEqual(other, { group: `ci-pr-${workflow.name}-43`, cancel: true });

    const independentRuns = [
      { ...firstPrRun, runAttempt: '2' },
      { ...firstPrRun, runAttempt: '3' },
      ...nonPrEvents.flatMap((eventName, index) => {
        const runId = String(42 + index * 2);
        return [
          { eventName, runId, runAttempt: '1' },
          { eventName, runId: String(43 + index * 2), runAttempt: '1' },
          { eventName, runId, runAttempt: '2' },
        ];
      }),
    ];
    const independentGroups = independentRuns.map(run => {
      const result = concurrency(run);
      assert.deepEqual(result, {
        group: `ci-run-${workflow.name}-${run.runId}-${run.runAttempt}`,
        cancel: false,
      }, `${run.eventName} run ${run.runId}, attempt ${run.runAttempt}`);
      return result;
    });
    assertDistinctGroups([first, other, ...independentGroups]);
  });
}

test(`${legacyWorkflow} retains its legacy trigger and concurrency contracts`, () => {
  const workflow = readWorkflow(legacyWorkflow);
  assertTriggers(legacyWorkflow, workflow);
  const concurrency = concurrencyFor(legacyWorkflow, workflow);
  const first = concurrency(firstPrRun);
  assert.deepEqual(first, { group: `${workflow.name}-pr-42`, cancel: true });
  assert.deepEqual(concurrency({ ...firstPrRun, runId: '832' }), first);
  assert.deepEqual(concurrency({ ...firstPrRun, runAttempt: '2' }), first);
  const nonPrRuns = nonPrEvents.flatMap((eventName, index) => {
    return [42 + index * 2, 43 + index * 2].map(runId => {
      const result = concurrency({ eventName, runId, runAttempt: '1' });
      assert.deepEqual(result, { group: `${workflow.name}-run-${runId}`, cancel: false }, eventName);
      return result;
    });
  });
  assertDistinctGroups([first, concurrency(otherPrRun), ...nonPrRuns]);
});

test('workflows use independent groups for PRs and isolated runs', () => {
  const groups = [...firstAttemptWorkflows, legacyWorkflow].flatMap(file => {
    const concurrency = concurrencyFor(file, readWorkflow(file));
    return [
      concurrency(firstPrRun),
      concurrency(otherPrRun),
      concurrency({ eventName: 'workflow_dispatch', runId: '42', runAttempt: '1' }),
    ];
  });
  assertDistinctGroups(groups);
});

const file = 'frontend-ci.yml';
const mutations = [
  ['remove the policy', 'concurrency policy', workflow => {
    delete workflow.concurrency;
  }],
  ['cancel every event', 'concurrency policy', workflow => {
    workflow.concurrency['cancel-in-progress'] = true;
  }],
  ['allow PR reruns to cancel in-progress runs', 'concurrency policy', workflow => {
    workflow.concurrency['cancel-in-progress'] = expression(prOnly);
  }],
  ['put PR reruns into the cancellable group', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace(firstPrAttempt, prOnly);
  }],
  ['group all PRs together', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace('github.event.pull_request.number', 'github.workflow');
  }],
  ['group PRs by ref', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace('github.event.pull_request.number', 'github.ref');
  }],
  ['share a run group by branch', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace('github.run_id', 'github.ref');
  }],
  ['drop the workflow namespace', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace(prGroup,
      "format('ci-pr-{0}', github.event.pull_request.number)");
  }],
  ['use a shared workflow namespace', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace('github.workflow', "'common'");
  }],
  ['share a fallback group across run IDs', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace(runGroup,
      "format('ci-run-{0}-{1}', github.workflow, github.run_attempt)");
  }],
  ['share a fallback group across attempts', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace(runGroup,
      "format('ci-run-{0}-{1}', github.workflow, github.run_id)");
  }],
  ['allow PR numbers to collide with run IDs', 'concurrency policy', workflow => {
    workflow.concurrency.group = workflow.concurrency.group.replace(runGroup,
      "format('ci-pr-{0}-{1}', github.workflow, github.run_id)");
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
    const validate = failure === 'trigger contract' ? assertTriggers : concurrencyFor;
    validate(file, workflow);
    mutate(workflow);
    assert.throws(() => validate(file, workflow), {
      code: 'ERR_ASSERTION',
      message: new RegExp(failure),
    });
  });
}
