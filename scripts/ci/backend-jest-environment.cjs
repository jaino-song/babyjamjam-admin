const { createRequire } = require('node:module');
const { finishWorkerSample, startWorkerSample } = require('./backend-jest-telemetry.cjs');

// Resolve Jest's stock Node environment through its dependency chain under pnpm.
const fromBackend = createRequire(`${__dirname}/../../backend/jest.config.ts`);
const fromJest = createRequire(fromBackend.resolve('jest'));
const fromCore = createRequire(fromJest.resolve('@jest/core'));
const fromConfig = createRequire(fromCore.resolve('jest-config'));
const { TestEnvironment } = fromConfig('jest-environment-node');

module.exports = class TelemetryEnvironment extends TestEnvironment {
  #sample;

  constructor(config, context) {
    const { projectConfig } = config;
    const { telemetryRunPid, ...testEnvironmentOptions } = projectConfig.testEnvironmentOptions;
    // Start before Node creates the suite's VM. Process CPU includes native threads.
    const sample = startWorkerSample(context.testPath, telemetryRunPid);
    // The Node environment exposes its options as VM globals, so remove the observer's option.
    super({ ...config, projectConfig: { ...projectConfig, testEnvironmentOptions } }, context);
    this.#sample = sample;
  }

  async teardown() {
    try {
      await super.teardown();
    } finally {
      // Point-in-time byte counts after teardown. No forced GC or peak sampling.
      finishWorkerSample(this.#sample);
    }
  }
};
