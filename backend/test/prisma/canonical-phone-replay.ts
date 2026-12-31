import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const requestId = 1;
const engineTimeoutMs = 30_000;
const maxResponseBytes = 1024 * 1024;
const engineExitCodes = new Set([1, 2, 101, 126, 127]);
const engineSignals = new Set(["SIGABRT", "SIGBUS", "SIGILL", "SIGKILL", "SIGPIPE", "SIGSEGV", "SIGTERM"]);
const transportCodes = new Set(["EACCES", "EAGAIN", "ECONNRESET", "EMFILE", "ENFILE", "ENOENT", "ENOMEM", "EPERM", "EPIPE"]);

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

function processFailure(details: string): Error {
    return new Error(`Prisma schema engine process failed (${details})`);
}

function transportDiagnostic(error: unknown): string {
    const code = isRecord(error) ? error["code"] : undefined;
    return typeof code === "string" && transportCodes.has(code) ? `transport ${code}` : "transport error";
}

function executeRequest(engine: string, backendDir: string, request: string): Promise<string> {
    let child;
    try {
        child = spawn(engine, [], { cwd: backendDir, stdio: ["pipe", "pipe", "ignore"] });
    } catch (error) {
        return Promise.reject(processFailure(transportDiagnostic(error)));
    }
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        let failure: string | undefined;

        const abort = (reason: string) => {
            if (failure) return;
            failure = reason;
            child.kill("SIGKILL");
        };
        const deadline = setTimeout(() => abort("timeout"), engineTimeoutMs);
        const onError = (error: unknown) => abort(transportDiagnostic(error));
        child.on("error", onError);
        child.stdin.on("error", onError);
        child.stdout.on("error", onError);
        child.stdout.on("data", (chunk: Buffer) => {
            if (failure) return;
            bytes += chunk.length;
            if (bytes > maxResponseBytes) {
                abort("stdout limit");
                return;
            }
            chunks.push(chunk);
            // Like Prisma CLI, keep stdin open until the engine sends a full
            // response line. EOF while the request is in flight can race exit.
            if (!child.stdin.writableEnded && chunk.includes(0x0a)) child.stdin.end();
        });
        child.once("close", (code, signal) => {
            clearTimeout(deadline);
            if (failure || code !== 0 || signal !== null) {
                const details = [];
                if (failure) details.push(failure);
                if (code !== null && code !== 0) details.push(engineExitCodes.has(code) ? `exit ${code}` : "unexpected exit");
                if (signal !== null) details.push(engineSignals.has(signal) ? `signal ${signal}` : "unexpected signal");
                reject(processFailure(details.join(", ") || "unexpected exit"));
                return;
            }
            resolve(Buffer.concat(chunks, bytes).toString("utf8"));
        });
        child.stdin.write(request);
    });
}

function assertExecuted(stdout: string): void {
    const invalidResponse = "Prisma schema engine invalid JSON-RPC response";
    let response: unknown;
    try {
        response = JSON.parse(stdout);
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

export async function createCanonicalPhoneReplay(backendDir: string): Promise<(file: string) => Promise<void>> {
    if (process.env["HOLIDAY_REVIEW_REAL_DB"] !== "1") {
        throw new Error("Refusing real-DB spec without HOLIDAY_REVIEW_REAL_DB=1");
    }
    const url = assertThrowawayTarget();
    const engine = await installedSchemaEngine(backendDir);

    return async (file) => {
        const script = readFileSync(resolve(backendDir, file), "utf8");
        // db execute sends the entire file to one engine connection. Preserve
        // its transaction boundaries and close that connection after this file.
        const request = {
            jsonrpc: "2.0", id: requestId, method: "dbExecute",
            params: { datasourceType: { tag: "url", url }, script },
        };
        const stdout = await executeRequest(engine, backendDir, JSON.stringify(request) + "\n");
        assertExecuted(stdout);
    };
}
