import { defineConfig, devices } from "@playwright/test";

// Public caregiver routes use test-owned API interception and a fresh browser context.
const port = 3108;
const localOrigin = `http://127.0.0.1:${port}`;

export default defineConfig({
    testDir: "./tests",
    testMatch: /service-record-(final-flow|multi-baby)\.spec\.ts$/,
    fullyParallel: false,
    forbidOnly: true,
    retries: 0,
    workers: 1,
    // Multi-visit flows share this budget with Next.js dev compilation.
    timeout: 60_000,
    reporter: "line",
    use: {
        baseURL: localOrigin,
        storageState: { cookies: [], origins: [] },
        headless: true,
        serviceWorkers: "block",
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
        video: "off",
    },
    projects: [{ name: "chromium-local", use: { ...devices["Desktop Chrome"] } }],
    webServer: {
        command: `NEXT_PUBLIC_E2E_TEST=true NEXT_TELEMETRY_DISABLED=1 NODE_ENV=development pnpm exec next dev --webpack --hostname 127.0.0.1 --port ${port}`,
        url: localOrigin,
        reuseExistingServer: false,
        timeout: 180_000,
    },
});
