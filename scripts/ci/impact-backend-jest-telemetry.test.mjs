import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import telemetry from './backend-jest-telemetry.cjs';
import Reporter from './backend-jest-reporter.cjs';

const prefix = 'BACKEND_JEST_TELEMETRY ';
const backendDomain = fileURLToPath(new URL('../../backend/domain/', import.meta.url));
const specPath = name => join(backendDomain, `${name}.spec.ts`);

function captureRecords(t) {
  const records = [];
  t.mock.method(fs, 'writeSync', (fd, line) => {
    assert.equal(fd, 2);
    assert.match(line, /^BACKEND_JEST_TELEMETRY [^\r\n]+\n$/);
    records.push(JSON.parse(line.slice(prefix.length)));
  });
  return records;
}

test('only existing GitHub Actions CI shard values add Jest telemetry', () => {
  const ci = { GITHUB_ACTIONS: 'true', CI: 'true' };
  for (const shard of ['0', '1', '2', '3', '4']) {
    const config = telemetry.jestTelemetryConfig({ ...ci, SHARD: shard });
    assert.deepEqual(config.reporters, ['default', ['<rootDir>/../scripts/ci/backend-jest-reporter.cjs', { shard: Number(shard) }]]);
    assert.equal(config.testEnvironment, '<rootDir>/../scripts/ci/backend-jest-environment.cjs');
    assert.deepEqual(config.testEnvironmentOptions, { telemetryRunPid: process.pid });
  }
  for (const shard of [undefined, '', ' 0', '01', '1\n', '-1', '5', '1/4']) {
    assert.deepEqual(telemetry.jestTelemetryConfig({ ...ci, SHARD: shard }), {});
  }
  for (const env of [{}, { CI: 'true' }, { GITHUB_ACTIONS: 'true' }, { ...ci, CI: '1' }]) {
    assert.deepEqual(telemetry.jestTelemetryConfig({ ...env, SHARD: '1' }), {});
  }
});

test('reporter uses Jest runtime and emits only the normalized spec path and metrics', t => {
  const records = captureRecords(t);
  const reporter = new Reporter({ maxWorkers: 2 }, { shard: 0 });
  reporter.onRunStart();
  reporter.onTestFileResult({ path: specPath('holiday-review') }, {
    perfStats: { start: 100, end: 123, runtime: 23, setupFilesEnd: 110 },
    console: ['private output'],
    testResults: [{ title: 'private fixture' }],
  });
  reporter.onTestFileResult({ path: specPath('suite-error') }, {
    perfStats: { start: 0, end: 0, runtime: 0 },
    testExecError: new Error('private exception'),
  });
  for (const path of ['/some/external.spec.ts', 'relative.spec.ts', specPath('newline\n::warning::x'),
    specPath('encoded%0Acommand'), specPath('x'.repeat(512)), specPath('../../outside')]) {
    reporter.onTestFileResult({ path }, {});
  }

  const [run, ...specs] = records;
  assert.equal(run.kind, 'run');
  assert.equal(run.runPid, process.pid);
  assert.equal(run.shard, 0);
  assert.equal(run.maxWorkers, 2);
  assert.ok(run.availableParallelism > 0);
  assert.ok(run.totalMemoryBytes > 0);
  assert.deepEqual(specs, [
    { kind: 'spec', runPid: process.pid, path: 'backend/domain/holiday-review.spec.ts', elapsedMs: 23 },
    { kind: 'spec', runPid: process.pid, path: 'backend/domain/suite-error.spec.ts', elapsedMs: null },
  ]);
});

test('reporter records only effective memory limits in bytes', t => {
  const records = captureRecords(t);
  const reporter = new Reporter({ maxWorkers: 2 }, { shard: 0 });
  const totalMemoryBytes = 1024;
  let limit;
  t.mock.method(os, 'totalmem', () => totalMemoryBytes);
  t.mock.method(process, 'constrainedMemory', () => limit);

  const cases = [
    [512, 512],
    [2 ** 64, null],
    [undefined, null],
    [0, null],
    [-1, null],
    [0.5, null],
    [totalMemoryBytes, null],
    [totalMemoryBytes * 2, null],
  ];
  for (const [value, expected] of cases) {
    limit = value;
    reporter.onRunStart();
    const record = records.pop();
    assert.equal(record.totalMemoryBytes, totalMemoryBytes);
    assert.equal(record.constrainedMemoryBytes, expected, `memory probe returned ${value}`);
  }
});

test('startWorkerSample derives the slot, process identity and start time', () => {
  const before = performance.timeOrigin + performance.now();
  const inBand = telemetry.startWorkerSample(specPath('in-band'), process.pid, '3');
  const after = performance.timeOrigin + performance.now();

  assert.equal(inBand.inBand, true);
  assert.equal(inBand.workerId, 3);
  assert.equal(inBand.pid, process.pid);
  assert.ok(inBand.sampleStartMs >= before && inBand.sampleStartMs <= after);

  const runPid = process.pid + 1;
  const worker = telemetry.startWorkerSample(specPath('worker'), runPid, '2');
  assert.equal(worker.inBand, false);
  assert.equal(worker.workerId, 2);
  assert.equal(worker.runPid, runPid);
  assert.equal(worker.pid, process.pid);
});

test('startWorkerSample skips missing and invalid worker slots', () => {
  const workerSlot = process.env.JEST_WORKER_ID;
  delete process.env.JEST_WORKER_ID;
  try {
    for (const slot of [undefined, '0', 'x']) {
      assert.equal(telemetry.startWorkerSample(specPath('invalid-slot'), process.pid, slot), undefined);
    }
  } finally {
    if (workerSlot !== undefined) process.env.JEST_WORKER_ID = workerSlot;
  }
});

test('worker samples expose CPU deltas, memory snapshots and observable slot replacements', t => {
  const records = captureRecords(t);
  const runPid = 100;
  const cpuBefore = { user: 7, system: 8 };
  const memoryBefore = { rss: 100, heapUsed: 40 };
  t.mock.method(process, 'cpuUsage', before => {
    if (before === undefined) return cpuBefore;
    assert.deepEqual(before, cpuBefore);
    return { user: 15, system: 16 };
  });
  const memoryAfter = { rss: 150, heapUsed: 50, external: 123 };
  const memoryUsage = t.mock.method(process, 'memoryUsage', () => memoryAfter);
  const now = t.mock.method(performance, 'now', () => 100);

  const workers = [[1, 101], [2, 102], [1, 101], [1, 103], [1, runPid]];
  const pid = Object.getOwnPropertyDescriptor(process, 'pid');
  try {
    for (const [index, [workerId, workerPid]] of workers.entries()) {
      Object.defineProperty(process, 'pid', { value: workerPid });
      now.mock.mockImplementationOnce(() => 100 + index);
      memoryUsage.mock.mockImplementationOnce(() => memoryBefore);
      const sample = telemetry.startWorkerSample(specPath(`example-${index}`), runPid, String(workerId));
      telemetry.finishWorkerSample(sample);
    }
  } finally {
    Object.defineProperty(process, 'pid', pid);
  }

  assert.equal(records.length, workers.length);
  assert.deepEqual(records[0], {
    kind: 'worker', path: 'backend/domain/example-0.spec.ts', runPid, workerId: 1, pid: 101,
    inBand: false, sampleStartMs: performance.timeOrigin + 100, cpuUserUs: 15, cpuSystemUs: 16,
    rssBytesBefore: 100, rssBytesAfter: 150, heapUsedBytesBefore: 40, heapUsedBytesAfter: 50,
  });
  assert.equal(records.at(-1).inBand, true);

  // A reducer can use sample time even when logs from different processes arrive out of order.
  const previousPids = new Map();
  const transitions = [];
  for (const { inBand, runPid, workerId, pid } of records.toReversed().sort((a, b) => a.sampleStartMs - b.sampleStartMs)) {
    if (inBand) continue;
    const slot = `${runPid}/${workerId}`;
    const previousPid = previousPids.get(slot);
    if (previousPid && pid !== previousPid) transitions.push([workerId, previousPid, pid]);
    previousPids.set(slot, pid);
  }
  assert.deepEqual(transitions, [[1, 101, 103]]);
});

test('observer ignores invalid paths and tolerates numeric probes and log writes failing', t => {
  const cpuUsage = t.mock.method(process, 'cpuUsage', () => { throw new Error('probe failed'); });
  assert.equal(telemetry.startWorkerSample(specPath('newline\n::warning::x'), process.pid), undefined);
  assert.equal(cpuUsage.mock.callCount(), 0);
  assert.equal(telemetry.startWorkerSample(specPath('probe-error'), process.pid, '1'), undefined);
  assert.equal(cpuUsage.mock.callCount(), 1);
  const reporter = new Reporter({ maxWorkers: 2 }, { shard: 1 });
  const write = t.mock.method(fs, 'writeSync', () => { throw new Error('write failed'); });
  assert.doesNotThrow(() => reporter.onTestFileResult({ path: specPath('write-error') }, {}));
  assert.equal(write.mock.callCount(), 1);
});
