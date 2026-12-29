import assert from 'node:assert/strict';

const checkoutJobs = {
  'backend-ci.yml': ['checks', 'unit', 'real-database', 'verify'],
  'frontend-ci.yml': ['checks', 'verify'],
  'mobile-ci.yml': ['checks', 'verify', 'e2e'],
  'ci-impact.yml': ['classify'],
};
const checkout = '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0';
const firstAttempt = [
  '        id: checkout',
  '        timeout-minutes: 1',
  '        continue-on-error: true',
];
const retryCondition = "        if: steps.checkout.outcome != 'success'";
const reportCondition = "        if: always() && (steps.checkout.outcome == 'success' || steps.checkout_retry.outcome == 'success')";

function checkoutInputs(shallow) {
  return shallow ? [
    '        env:',
    "          GIT_HTTP_LOW_SPEED_LIMIT: '1024'",
    "          GIT_HTTP_LOW_SPEED_TIME: '20'",
    '        with:',
    '          persist-credentials: false',
  ] : [
    '        with:',
    '          fetch-depth: 0',
    '          persist-credentials: false',
  ];
}

function contentLines(step = '') {
  return step.split('\n').filter(line => line.trim() && !line.trimStart().startsWith('#'));
}

// Validate all authored checkout fields before restoring the single-step snapshots.
// Use current workflow text so this also runs in a depth-one checkout without Ruby.
export function checkoutRetriesAtBase(workflow, fileName) {
  for (const jobId of checkoutJobs[fileName] ?? []) {
    const label = `${fileName} ${jobId}`;
    const job = workflow.match(new RegExp(`^  ${jobId}:\\n[\\s\\S]*?(?=^  [\\w-]+:|(?![\\s\\S]))`, 'm'))?.[0];
    assert.ok(job, `${label}: job exists`);
    const stepsHeader = '    steps:\n';
    const stepsStart = job.indexOf(`\n${stepsHeader}`);
    assert.ok(stepsStart >= 0, `${label}: steps exist`);
    const prefix = job.slice(0, stepsStart + 1 + stepsHeader.length);
    const [first, retry, ...remaining] = job.slice(prefix.length).split(/(?=^      - )/m);
    const inputs = checkoutInputs(fileName === 'backend-ci.yml' && ['unit', 'real-database'].includes(jobId));
    const mobileE2E = fileName === 'mobile-ci.yml' && jobId === 'e2e';

    assert.deepEqual(contentLines(first), [checkout, ...firstAttempt, ...inputs], `${label}: exact first checkout`);
    assert.deepEqual(contentLines(retry), [
      checkout,
      ...(mobileE2E ? ['        id: checkout_retry'] : []),
      retryCondition,
      '        timeout-minutes: 2',
      ...inputs,
    ], `${label}: exact immediate checkout retry`);
    assert.doesNotMatch(remaining.join(''), /^\s*(?:-\s+)?uses: actions\/checkout@/m, `${label}: only two checkout attempts`);

    if (mobileE2E) {
      for (const name of ['Upload Playwright report', 'Upload operational copilot Playwright report', 'Upload backend log']) {
        const index = remaining.findIndex(step => step.startsWith(`      - name: ${name}\n`));
        assert.ok(index >= 0, `${label}: ${name} exists`);
        assert.deepEqual(contentLines(remaining[index]).filter(line => /^        if:/.test(line)), [reportCondition],
          `${label}: ${name} requires a successful checkout`);
        remaining[index] = remaining[index].replace(`${reportCondition}\n`, '        if: always()\n');
      }
    }

    const single = first.split('\n').filter(line => !firstAttempt.includes(line)).join('\n').trimEnd();
    const trailing = retry.slice(retry.trimEnd().length);
    const projected = prefix + single + trailing + remaining.join('');
    assert.doesNotMatch(projected, /^\s*(?:-\s+)?['"]?continue-on-error['"]?\s*:/m,
      `${label}: only the first checkout may continue on error`);
    workflow = workflow.replace(job, () => projected);
  }
  return workflow;
}
