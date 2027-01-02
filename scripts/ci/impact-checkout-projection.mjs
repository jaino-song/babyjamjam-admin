import assert from 'node:assert/strict';

const fullHistoryCheckoutJobs = {
  'backend-ci.yml': ['checks', 'verify'],
  'frontend-ci.yml': ['verify'],
  'mobile-ci.yml': ['verify'],
  'ci-impact.yml': ['classify'],
};
const shallowCheckoutJobs = {
  'backend-ci.yml': ['unit', 'real-database', 'auth-e2e'],
  'backend-full-flow-ci.yml': ['full-flow', 'message-automation-cron', 'call-inbox', 'baby-record-message-groups'],
  'shared-contracts-ci.yml': ['shared-contracts'],
  'mobile-ci.yml': ['e2e'],
  'mobile-unit-ci.yml': ['mobile-unit'],
  'playwright.yml': ['test'],
};
const laneCheckoutJobs = {
  'frontend-ci.yml': ['checks'],
  'mobile-ci.yml': ['checks'],
};
const laneDepth = "${{ matrix.lane == 'static' && '0' || '1' }}";
const sparseCheckoutJobs = {
  'backend-ci.yml': { verify: 'scripts/ci' },
  'frontend-ci.yml': { verify: 'scripts/ci' },
  'mobile-ci.yml': { verify: 'scripts/ci' },
  'ci-impact.yml': {
    classify: "${{ (inputs.component == 'frontend' || inputs.component == 'mobile') && 'scripts/ci' || '' }}",
  },
};
const checkoutReports = {
  'mobile-ci.yml': {
    e2e: ['Upload Playwright report', 'Upload operational copilot Playwright report', 'Upload backend log']
      .map(name => [name, '      - name: ' + name]),
  },
  'playwright.yml': {
    test: [
      'frontend-playwright-report',
      'frontend-playwright-report-release-a-legacy',
      'frontend-playwright-report-release-a-shell',
      'frontend-playwright-report-release-a-real',
      'frontend-playwright-report-client-creation',
      'frontend-backend-log',
    ].map(name => [name, '          name: ' + name]),
  },
};
const checkout = '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0';
const firstAttempt = [
  '        id: checkout',
  '        timeout-minutes: 1',
  '        continue-on-error: true',
];
const retryCondition = "        if: steps.checkout.outcome != 'success'";
const reportCondition = "        if: always() && (steps.checkout.outcome == 'success' || steps.checkout_retry.outcome == 'success')";

function checkoutInputs(shallow, depth = '0') {
  return shallow ? [
    '        env:',
    "          GIT_HTTP_LOW_SPEED_LIMIT: '1024'",
    "          GIT_HTTP_LOW_SPEED_TIME: '20'",
    '        with:',
    '          persist-credentials: false',
  ] : [
    '        with:',
    `          fetch-depth: ${depth}`,
    '          persist-credentials: false',
  ];
}

function contentLines(step = '') {
  return step.split('\n').filter(line => line.trim() && !line.trimStart().startsWith('#'));
}

// Validate all authored checkout fields before restoring the single-step snapshots.
// Use current workflow text so this also runs in a depth-one checkout without Ruby.
export function checkoutRetriesAtBase(workflow, fileName, onlyJob) {
  const shallowJobs = shallowCheckoutJobs[fileName] ?? [];
  const laneJobs = laneCheckoutJobs[fileName] ?? [];
  const jobs = [...laneJobs, ...(fullHistoryCheckoutJobs[fileName] ?? []), ...shallowJobs];
  if (onlyJob) assert.ok(jobs.includes(onlyJob), `${fileName}: ${onlyJob} has a checkout contract`);
  for (const jobId of onlyJob ? [onlyJob] : jobs) {
    const label = `${fileName} ${jobId}`;
    const job = workflow.match(new RegExp(`^  ${jobId}:\\n[\\s\\S]*?(?=^  [\\w-]+:|(?![\\s\\S]))`, 'm'))?.[0];
    assert.ok(job, `${label}: job exists`);
    const stepsHeader = '    steps:\n';
    const stepsStart = job.indexOf(`\n${stepsHeader}`);
    assert.ok(stepsStart >= 0, `${label}: steps exist`);
    const prefix = job.slice(0, stepsStart + 1 + stepsHeader.length);
    const [first, retry, ...remaining] = job.slice(prefix.length).split(/(?=^      - )/m);
    const laneCheckout = laneJobs.includes(jobId);
    const inputs = checkoutInputs(shallowJobs.includes(jobId), laneCheckout ? laneDepth : '0');
    const sparsePath = sparseCheckoutJobs[fileName]?.[jobId];
    const sparseInput = sparsePath && `          sparse-checkout: ${sparsePath}`;
    if (sparseInput) inputs.push(sparseInput);
    const reports = checkoutReports[fileName]?.[jobId] ?? [];

    assert.deepEqual(contentLines(first), [checkout, ...firstAttempt, ...inputs], `${label}: exact first checkout`);
    assert.deepEqual(contentLines(retry), [
      checkout,
      ...(reports.length ? ['        id: checkout_retry'] : []),
      retryCondition,
      '        timeout-minutes: 2',
      ...inputs,
    ], `${label}: exact immediate checkout retry`);
    assert.doesNotMatch(remaining.join(''), /^\s*(?:-\s+)?uses: actions\/checkout@/m, `${label}: only two checkout attempts`);

    for (const [name, stepLine] of reports) {
      const index = remaining.findIndex(step => contentLines(step).includes(stepLine));
      assert.ok(index >= 0, `${label}: ${name} exists`);
      assert.deepEqual(contentLines(remaining[index]).filter(line => /^        if:/.test(line)), [reportCondition],
        `${label}: ${name} requires a successful checkout`);
      remaining[index] = remaining[index].replace(`${reportCondition}\n`, '        if: always()\n');
    }

    // The pinned checks and mobile e2e snapshots used a single full-history checkout.
    const historicalFullHistory = laneCheckout || (fileName === 'mobile-ci.yml' && jobId === 'e2e');
    const single = historicalFullHistory
      ? [checkout, ...checkoutInputs(false)].join('\n')
      : first.split('\n').filter(line => !firstAttempt.includes(line) && line !== sparseInput).join('\n').trimEnd();
    const trailing = retry.slice(retry.trimEnd().length);
    const projected = prefix + single + trailing + remaining.join('');
    assert.doesNotMatch(projected, /^\s*(?:-\s+)?['"]?continue-on-error['"]?\s*:/m,
      `${label}: only the first checkout may continue on error`);
    workflow = workflow.replace(job, () => projected);
  }
  return workflow;
}
