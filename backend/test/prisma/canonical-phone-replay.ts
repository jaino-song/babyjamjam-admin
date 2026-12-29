import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const requestId = 1;

export function assertThrowawayTarget(databaseUrl = process.env["DATABASE_URL"], directUrl = process.env["DIRECT_URL"]): string {
    if (!databaseUrl || !directUrl) throw new Error("Refusing real-DB spec without DATABASE_URL and DIRECT_URL");
    if (databaseUrl !== directUrl) throw new Error("Refusing real-DB spec: DATABASE_URL and DIRECT_URL differ");
    if (!/^postgresql:\/\/[A-Za-z0-9_.-]+@(localhost|127\.0\.0\.1)(:\d+)?\/[A-Za-z0-9_]*throwaway[A-Za-z0-9_]*$/.test(databaseUrl)) {
        throw new Error("Refusing real-DB spec: target must be a loopback throwaway database");
    }
    return directUrl;
}

async function installedSchemaEngine(backendDir: string): Promise<string> {
    // Resolve through the CLI, not Prisma Client or pnpm's hoisted dependencies.
    const backendRequire = createRequire(resolve(backendDir, "package.json"));
    const prismaRequire = createRequire(backendRequire.resolve("prisma/package.json"));
    const enginesRequire = createRequire(prismaRequire.resolve("@prisma/engines/package.json"));
    const { getEnginesPath } = prismaRequire("@prisma/engines") as { getEnginesPath(): string };
    const { getBinaryTargetForCurrentPlatform } = enginesRequire("@prisma/get-platform") as {
        getBinaryTargetForCurrentPlatform(): Promise<string>;
    };
    const target = await getBinaryTargetForCurrentPlatform();
    const suffix = target === "windows" ? ".exe" : "";
    const binary = resolve(getEnginesPath(), `schema-engine-${target}${suffix}`);
    accessSync(binary, constants.X_OK);
    return binary;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertExecuted(run: SpawnSyncReturns<string>): void {
    if (run.error || run.status !== 0 || run.signal !== null) {
        throw new Error("Prisma schema engine process failed");
    }
    const invalidResponse = "Prisma schema engine invalid JSON-RPC response";
    let response: unknown;
    try {
        response = JSON.parse(run.stdout);
    } catch {
        throw new Error(invalidResponse);
    }
    if (!isRecord(response) || response["jsonrpc"] !== "2.0" || response["id"] !== requestId || Object.keys(response).length !== 3) {
        throw new Error(invalidResponse);
    }
    // The Prisma 6 native engine returns null for a completed dbExecute.
    if (response["result"] === null) return;
    const error = response["error"];
    if (isRecord(error) && Number.isInteger(error["code"]) && typeof error["message"] === "string") {
        throw new Error("Prisma schema engine dbExecute failed");
    }
    throw new Error(invalidResponse);
}

export async function createCanonicalPhoneReplay(backendDir: string): Promise<(file: string) => void> {
    if (process.env["HOLIDAY_REVIEW_REAL_DB"] !== "1") {
        throw new Error("Refusing real-DB spec without HOLIDAY_REVIEW_REAL_DB=1");
    }
    const url = assertThrowawayTarget();
    const engine = await installedSchemaEngine(backendDir);

    return (file) => {
        const script = readFileSync(resolve(backendDir, file), "utf8");
        // db execute sends the entire file to one engine connection. Preserve
        // its transaction boundaries and close that connection after this file.
        const request = {
            jsonrpc: "2.0", id: requestId, method: "dbExecute",
            params: { datasourceType: { tag: "url", url }, script },
        };
        const run = spawnSync(engine, [], {
            cwd: backendDir,
            input: JSON.stringify(request) + "\n",
            encoding: "utf8",
            stdio: "pipe",
            timeout: 30_000,
            killSignal: "SIGKILL",
            maxBuffer: 1024 * 1024,
        });
        assertExecuted(run);
    };
}
