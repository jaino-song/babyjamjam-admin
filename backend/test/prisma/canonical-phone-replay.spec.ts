import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createCanonicalPhoneReplay } from "./canonical-phone-replay";

jest.mock("node:child_process", () => ({
    ...jest.requireActual<typeof import("node:child_process")>("node:child_process"),
    spawnSync: jest.fn(),
}));

const backendDir = resolve(__dirname, "../..");
const file = "prisma/migrations/20260829130000_add_canonical_phone_identity/migration.sql";
const url = "postgresql://replay@127.0.0.1:5432/throwaway_replay";
const success = { jsonrpc: "2.0", id: 1, result: null };
const sensitive = "engine details to suppress";
const spawn = jest.mocked(spawnSync);

function reply(stdout: string, overrides: Partial<SpawnSyncReturns<string>> = {}): SpawnSyncReturns<string> {
    return { status: 0, signal: null, pid: 1, output: [], stdout, stderr: sensitive, ...overrides };
}

beforeEach(() => {
    spawn.mockReset();
    jest.replaceProperty(process, "env", {
        ...process.env, HOLIDAY_REVIEW_REAL_DB: "1", DATABASE_URL: url, DIRECT_URL: url,
    });
});

afterEach(() => {
    jest.restoreAllMocks();
});

it("passes the entire patch over stdin and starts a fresh bounded process on every call", async () => {
    spawn.mockReturnValue(reply(JSON.stringify(success)));
    const run = await createCanonicalPhoneReplay(backendDir);
    run(file);
    run(file);

    const input = JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "dbExecute",
        params: { datasourceType: { tag: "url", url }, script: readFileSync(resolve(backendDir, file), "utf8") },
    }) + "\n";
    expect(spawn).toHaveBeenCalledTimes(2);
    for (const [executable, args, options] of spawn.mock.calls) {
        expect(executable).toMatch(/schema-engine-/);
        expect(args).toEqual([]);
        expect(options).toMatchObject({
            cwd: backendDir, encoding: "utf8", stdio: "pipe", killSignal: "SIGKILL",
        });
        expect(options?.timeout).toBeGreaterThan(0);
        expect(options?.timeout).toBeLessThanOrEqual(30_000);
        expect(options?.maxBuffer).toBeGreaterThan(0);
        expect(options?.maxBuffer).toBeLessThanOrEqual(1024 * 1024);
        expect(options?.input === input).toBe(true);
    }
});

it.each([
    ["an RPC error at exit zero", reply(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: sensitive } })), "dbExecute failed"],
    ["a nonzero exit with a success payload", reply(JSON.stringify(success), { status: 1 }), "process failed"],
    ["a killed process", reply(JSON.stringify(success), { status: null, signal: "SIGKILL" }), "process failed"],
    ["a process error", reply(JSON.stringify(success), { error: new Error(sensitive) }), "process failed"],
    ["missing stdout", reply(""), "invalid JSON-RPC response"],
    ["malformed stdout", reply(sensitive), "invalid JSON-RPC response"],
    ["two replies", reply(`${JSON.stringify(success)}\n${JSON.stringify(success)}`), "invalid JSON-RPC response"],
    ["a wrong id", reply(JSON.stringify({ ...success, id: 2 })), "invalid JSON-RPC response"],
    ["a string id", reply(JSON.stringify({ ...success, id: "1" })), "invalid JSON-RPC response"],
    ["a wrong protocol version", reply(JSON.stringify({ ...success, jsonrpc: "1.0" })), "invalid JSON-RPC response"],
    ["a missing result", reply(JSON.stringify({ jsonrpc: "2.0", id: 1 })), "invalid JSON-RPC response"],
    ["an unexpected result", reply(JSON.stringify({ ...success, result: {} })), "invalid JSON-RPC response"],
    ["a malformed RPC error", reply(JSON.stringify({ jsonrpc: "2.0", id: 1, error: sensitive })), "invalid JSON-RPC response"],
    ["a success and error together", reply(JSON.stringify({ ...success, error: { code: -32000, message: sensitive } })), "invalid JSON-RPC response"],
] as const)("rejects %s with a fixed diagnostic and no retry", async (_name, result, diagnostic) => {
    spawn.mockReturnValue(result);
    const run = await createCanonicalPhoneReplay(backendDir);
    expect(() => run(file)).toThrow(new Error(`Prisma schema engine ${diagnostic}`));
    expect(spawn).toHaveBeenCalledTimes(1);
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
    expect(spawn).not.toHaveBeenCalled();
});
