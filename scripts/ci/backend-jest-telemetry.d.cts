declare const telemetry: {
    jestTelemetryConfig(env: Record<string, string | undefined>): {
        reporters?: ["default", [path: string, options: { shard: number }]];
        testEnvironment?: string;
        testEnvironmentOptions?: { telemetryRunPid: number };
    };
};

export = telemetry;
