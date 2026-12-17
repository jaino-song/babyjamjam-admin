import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const frontend = resolve(__dirname, "..");
const frontendPort = 43170;
const backendPort = 43171;
const frontendUrl = `http://127.0.0.1:${frontendPort}`;
const backendUrl = `http://127.0.0.1:${backendPort}`;

// Keep Next from loading real local settings into the synthetic smoke.
for (const file of [".env", ".env.local", ".env.development", ".env.development.local"]) {
  if (existsSync(resolve(frontend, file))) {
    throw new Error("Run the Windows compatibility smoke from a checkout without local frontend env files");
  }
}

export default defineConfig({
  testDir: ".",
  testMatch: "windows-compatibility.spec.ts",
  workers: 1,
  forbidOnly: true,
  reporter: "list",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: frontendUrl,
    channel: "msedge",
    locale: "ko-KR",
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  },
  webServer: [
    {
      command: `node scripts/windows-compatibility-backend.mjs ${backendPort}`,
      cwd: frontend,
      url: `${backendUrl}/health`,
      timeout: 15_000,
      reuseExistingServer: false,
    },
    {
      command: `pnpm run dev --port ${frontendPort}`,
      cwd: frontend,
      url: `${frontendUrl}/favicon.ico`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        DEVELOPMENT_API_BASE_URL: backendUrl,
        NEXT_PUBLIC_API_BASE_URL: backendUrl,
        NEXT_PUBLIC_E2E_TEST: "false",
        LOCAL_AUTO_LOGIN_EMAIL: "",
        LOCAL_AUTO_LOGIN_PASSWORD: "",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
