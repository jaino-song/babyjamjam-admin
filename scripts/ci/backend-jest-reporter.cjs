const os = require('node:os');
const { emit, specPath } = require('./backend-jest-telemetry.cjs');

module.exports = class BackendJestReporter {
  constructor(globalConfig, { shard }) {
    this.maxWorkers = globalConfig.maxWorkers;
    this.shard = shard;
  }

  onRunStart() {
    try {
      const totalMemoryBytes = os.totalmem();
      const memoryLimit = process.constrainedMemory?.();
      // Node can report an out-of-range sentinel when memory is unconstrained.
      const constrainedMemoryBytes =
        Number.isSafeInteger(memoryLimit) && memoryLimit > 0 && memoryLimit < totalMemoryBytes
          ? memoryLimit : null;
      emit({
        kind: 'run',
        runPid: process.pid,
        shard: this.shard,
        maxWorkers: this.maxWorkers,
        logicalCpuCount: os.cpus().length || null,
        availableParallelism: os.availableParallelism(),
        totalMemoryBytes,
        constrainedMemoryBytes,
      });
    } catch {
      // Runner context is optional when an OS probe fails.
    }
  }

  onTestFileResult(test, result) {
    const path = specPath(test.path);
    if (!path) return;
    const { start, runtime } = result.perfStats ?? {};
    // Jest's elapsed time includes its setup and test framework. A suite load error can have zeroed perfStats.
    const elapsedMs = start > 0 && Number.isSafeInteger(runtime) && runtime >= 0 ? runtime : null;
    emit({ kind: 'spec', runPid: process.pid, path, elapsedMs });
  }
};
