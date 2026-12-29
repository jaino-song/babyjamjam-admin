import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { createCanonicalPhoneReplay } from "./canonical-phone-replay";

jest.mock("node:child_process", () => ({
    ...jest.requireActual<typeof import("node:child_process")>("node:child_process"),
    spawn: jest.fn(),
}));

const backendDir = resolve(__dirname, "../..");
const file = "prisma/migrations/20260829130000_add_canonical_phone_identity/migration.sql";
const url = "postgresql://replay@127.0.0.1:5432/throwaway_replay";
const success = { jsonrpc: "2.0", id: 1, result: null };
const sensitive = "engine details to suppress";
const engineSpawn = jest.mocked(spawn);

function mockEngine() {
    const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill: jest.fn(),
    });
    engineSpawn.mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
    return child;
}

beforeEach(() => {
    engineSpawn.mockReset();
    jest.replaceProperty(process, "env", {
        ...process.env, HOLIDAY_REVIEW_REAL_DB: "1", DATABASE_URL: url, DIRECT_URL: url,
    });
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

it("keeps stdin open through a split response and waits for each fresh engine to close", async () => {
    const run = await createCanonicalPhoneReplay(backendDir);
    const request = JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "dbExecute",
        params: { datasourceType: { tag: "url", url }, script: readFileSync(resolve(backendDir, file), "utf8") },
    }) + "\n";

    for (const attempt of [1, 2]) {
        const child = mockEngine();
        const completion = jest.fn();
        const done = run(file).then(completion);
        expect(engineSpawn).toHaveBeenCalledTimes(attempt);
        const written = child.stdin.read() as Buffer;
        expect(written.toString() === request).toBe(true);
        expect(child.stdin.writableEnded).toBe(false);
        child.stdout.write(JSON.stringify(success));
        expect(child.stdin.writableEnded).toBe(false);
        child.stdout.write("\n");
        expect(child.stdin.writableEnded).toBe(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(completion).not.toHaveBeenCalled();
        child.emit("close", 0, null);
        await done;
        expect(completion).toHaveBeenCalledTimes(1);
        expect(child.kill).not.toHaveBeenCalled();
    }

    for (const [executable, args, options] of engineSpawn.mock.calls) {
        expect(executable).toMatch(/schema-engine-/);
        expect(args).toEqual([]);
        expect(options).toEqual({ cwd: backendDir, stdio: ["pipe", "pipe", "ignore"] });
    }
});

it.each([
    ["an RPC error at exit zero", JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: sensitive } }), "dbExecute failed"],
    ["a non-integer RPC error code", JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: "x", message: sensitive } }), "invalid JSON-RPC response"],
    ["a fractional RPC error code", JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000.5, message: sensitive } }), "invalid JSON-RPC response"],
    ["missing stdout", "", "invalid JSON-RPC response"],
    ["malformed stdout", sensitive, "invalid JSON-RPC response"],
    ["two replies", JSON.stringify(success) + "\n" + JSON.stringify(success), "invalid JSON-RPC response"],
    ["a wrong id", JSON.stringify({ ...success, id: 2 }), "invalid JSON-RPC response"],
    ["a string id", JSON.stringify({ ...success, id: "1" }), "invalid JSON-RPC response"],
    ["a wrong protocol version", JSON.stringify({ ...success, jsonrpc: "1.0" }), "invalid JSON-RPC response"],
    ["a missing result", JSON.stringify({ jsonrpc: "2.0", id: 1 }), "invalid JSON-RPC response"],
    ["an unexpected result", JSON.stringify({ ...success, result: {} }), "invalid JSON-RPC response"],
    ["a malformed RPC error", JSON.stringify({ jsonrpc: "2.0", id: 1, error: sensitive }), "invalid JSON-RPC response"],
    ["a success and error together", JSON.stringify({ ...success, error: { code: -32000, message: sensitive } }), "invalid JSON-RPC response"],
] as const)("rejects %s with a fixed diagnostic and no retry", async (_name, stdout, diagnostic) => {
    const run = await createCanonicalPhoneReplay(backendDir);
    const child = mockEngine();
    const result = run(file);
    if (stdout) child.stdout.write(stdout + "\n");
    child.emit("close", 0, null);
    await expect(result).rejects.toThrow(new Error("Prisma schema engine " + diagnostic));
    expect(engineSpawn).toHaveBeenCalledTimes(1);
});

it.each([
    [101, null, "exit 101"],
    [null, "SIGKILL", "signal SIGKILL"],
    [3, null, "unexpected exit"],
] as const)("rejects a success response followed by exit %s and signal %s", async (code, signal, diagnostic) => {
    const run = await createCanonicalPhoneReplay(backendDir);
    const child = mockEngine();
    const result = run(file);
    child.stdout.write(JSON.stringify(success) + "\n");
    child.emit("close", code, signal);
    await expect(result).rejects.toThrow(new Error("Prisma schema engine process failed (" + diagnostic + ")"));
    expect(engineSpawn).toHaveBeenCalledTimes(1);
});

it.each([
    ["process", "EAGAIN", "transport EAGAIN"],
    ["stdin", "EPIPE", "transport EPIPE"],
    ["stdout", sensitive, "transport error"],
] as const)("sanitizes %s errors and closes the failed engine without retrying", async (source, code, diagnostic) => {
    const run = await createCanonicalPhoneReplay(backendDir);
    const child = mockEngine();
    const result = run(file);
    const emitter = source === "process" ? child : child[source];
    emitter.emit("error", Object.assign(new Error(sensitive), { code }));
    expect(child.kill.mock.calls).toEqual([["SIGKILL"]]);
    child.emit("close", null, "SIGKILL");
    await expect(result).rejects.toThrow(new Error("Prisma schema engine process failed (" + diagnostic + ", signal SIGKILL)"));
    expect(engineSpawn).toHaveBeenCalledTimes(1);
});

it.each([
    ["no response", ""],
    ["a success response without process exit", JSON.stringify(success) + "\n"],
] as const)("kills the process at the deadline with %s", async (_name, stdout) => {
    const run = await createCanonicalPhoneReplay(backendDir);
    jest.useFakeTimers();
    const child = mockEngine();
    const result = run(file);
    if (stdout) child.stdout.write(stdout);
    await jest.advanceTimersByTimeAsync(29_999);
    expect(child.kill).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(child.kill.mock.calls).toEqual([["SIGKILL"]]);
    child.emit("close", null, "SIGKILL");
    await expect(result).rejects.toThrow(new Error("Prisma schema engine process failed (timeout, signal SIGKILL)"));
    expect(engineSpawn).toHaveBeenCalledTimes(1);
});

it("kills the process when stdout exceeds the byte limit", async () => {
    const run = await createCanonicalPhoneReplay(backendDir);
    const child = mockEngine();
    const result = run(file);
    child.stdout.write(Buffer.alloc(1024 * 1024));
    expect(child.kill).not.toHaveBeenCalled();
    child.stdout.write(Buffer.alloc(1));
    expect(child.kill.mock.calls).toEqual([["SIGKILL"]]);
    child.emit("close", null, "SIGKILL");
    await expect(result).rejects.toThrow(new Error("Prisma schema engine process failed (stdout limit, signal SIGKILL)"));
    expect(engineSpawn).toHaveBeenCalledTimes(1);
});

it.each([
    ["disabled opt-in", { HOLIDAY_REVIEW_REAL_DB: "0" }],
    ["missing URL", { DIRECT_URL: "" }],
    ["different URLs", { DIRECT_URL: url + "_other" }],
    ["non-loopback host", { DATABASE_URL: url.replace("127.0.0.1", "192.0.2.1"), DIRECT_URL: url.replace("127.0.0.1", "192.0.2.1") }],
    ["non-throwaway database", { DATABASE_URL: url.replace("throwaway_", ""), DIRECT_URL: url.replace("throwaway_", "") }],
] as const)("rejects %s before spawning or resolving Prisma", async (_name, override) => {
    Object.assign(process.env, override);
    await expect(createCanonicalPhoneReplay("/not-a-backend")).rejects.toThrow(/Refusing real-DB spec/);
    expect(engineSpawn).not.toHaveBeenCalled();
});
