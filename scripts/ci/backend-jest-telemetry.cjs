const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { isMainThread } = require('node:worker_threads');

const repoRoot = path.resolve(__dirname, '../..');

function jestTelemetryConfig({ GITHUB_ACTIONS, CI, SHARD }) {
  if (GITHUB_ACTIONS !== 'true' || CI !== 'true' || !['0', '1', '2', '3', '4'].includes(SHARD)) {
    return {};
  }
  return {
    reporters: ['default', ['<rootDir>/../scripts/ci/backend-jest-reporter.cjs', { shard: Number(SHARD) }]],
    testEnvironment: '<rootDir>/../scripts/ci/backend-jest-environment.cjs',
    testEnvironmentOptions: { telemetryRunPid: process.pid },
  };
}

function specPath(testPath) {
  if (typeof testPath !== 'string' || !path.isAbsolute(testPath)) return;
  const relative = path.relative(repoRoot, testPath).split(path.sep).join('/');
  if (relative.length <= 512 && relative.startsWith('backend/') && relative.endsWith('.spec.ts') &&
      !/[^a-zA-Z0-9@_./-]/.test(relative)) return relative;
}

function emit(record) {
  try {
    // One bounded write through Jest's existing worker stderr pipe. Leave machine-readable stdout available to Jest.
    fs.writeSync(2, `BACKEND_JEST_TELEMETRY ${JSON.stringify(record)}\n`);
  } catch {
    // An unavailable log stream must not change the test outcome.
  }
}

function startWorkerSample(testPath, runPid, workerSlot = process.env.JEST_WORKER_ID) {
  try {
    const path = specPath(testPath);
    const workerId = Number(workerSlot);
    if (!path || !Number.isSafeInteger(runPid) || runPid < 1 || !Number.isSafeInteger(workerId) || workerId < 1) return;
    const pid = process.pid;
    return {
      path, runPid, workerId, pid, inBand: isMainThread && pid === runPid,
      sampleStartMs: performance.timeOrigin + performance.now(),
      memoryBefore: process.memoryUsage(),
      cpuBefore: process.cpuUsage(),
    };
  } catch {
    // Keep running if a process metric is unavailable.
  }
}

function finishWorkerSample(sample) {
  if (!sample) return;
  try {
    const { path, runPid, workerId, pid, inBand, sampleStartMs, memoryBefore, cpuBefore } = sample;
    const { user: cpuUserUs, system: cpuSystemUs } = process.cpuUsage(cpuBefore);
    const { rss: rssBytesAfter, heapUsed: heapUsedBytesAfter } = process.memoryUsage();
    const { rss: rssBytesBefore, heapUsed: heapUsedBytesBefore } = memoryBefore;
    if (![cpuUserUs, cpuSystemUs, rssBytesBefore, rssBytesAfter, heapUsedBytesBefore, heapUsedBytesAfter]
      .every(value => Number.isSafeInteger(value) && value >= 0)) return;

    // Within a job log, join worker and reporter records by runPid and path. For each out-of-band slot,
    // order by sampleStartMs (Unix milliseconds). A changed PID is an observed replacement
    // with unknown cause. Suites terminated before teardown may have no worker sample.
    emit({
      kind: 'worker', path, runPid, workerId, pid, inBand, sampleStartMs,
      cpuUserUs, cpuSystemUs, rssBytesBefore, rssBytesAfter, heapUsedBytesBefore, heapUsedBytesAfter,
    });
  } catch {
    // A metric failure leaves Jest's own file result and errors intact.
  }
}

module.exports = { jestTelemetryConfig, specPath, emit, startWorkerSample, finishWorkerSample };
