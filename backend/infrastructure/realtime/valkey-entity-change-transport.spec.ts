import { MessageEvent } from "@nestjs/common";
import Redis from "ioredis";
import { randomBytes } from "node:crypto";
import type { Subscription } from "rxjs";

import { EntityChangeEventBus } from "application/services/entity-change-event-bus.service";
import { RealtimeController } from "interface/controllers/realtime.controller";
import { deriveRealtimeCursorKey } from "./entity-change-cursor-codec";
import type { DeliveredBatch, TransportSignal } from "./entity-change-transport";
import { isReplayBatchSettled, replayAgeCutoff, STREAM_ID_COMPARE_LUA, ValkeyEntityChangeTransport } from "./valkey-entity-change-transport";

type Received = Array<MessageEvent & { id?: string }>;

/**
 * ioredis silently falls back to localhost:6379 for a URL without a port (`redis://127.0.0.1:` or
 * `redis://host`), which is where a developer's or host's own Redis lives; this spec writes streams,
 * trims them and kills client connections, so it must never end up there by accident. An unset URL
 * still just skips the integration tests.
 */
function explicitPortUrl(raw: string | undefined): string | undefined {
    const url = raw?.trim();
    if (!url) return undefined;
    let port = "";
    try {
        port = new URL(url).port;
    } catch {
        // falls through to the error below
    }
    if (port === "") {
        throw new Error(
            "REALTIME_TEST_VALKEY_URL / VALKEY_URL must name an explicit port (e.g. redis://127.0.0.1:56379); " +
                "refusing to let the client default to 6379.",
        );
    }
    return url;
}

const VALKEY_URL = explicitPortUrl(process.env["REALTIME_TEST_VALKEY_URL"] ?? process.env["VALKEY_URL"]);
const STREAM_CURSOR = /^\d+-\d+@[0-9a-f]{16}$/;
const RING_CURSOR = /^[0-9a-f]+:\d+$/;
// The desktop and mobile proxies validate a cursor with exactly this expression.
const CLIENT_CURSOR = /^[0-9A-Za-z:._-]{1,64}$/;
// Every instance derives the same key from the shared JWT secret.
const CURSOR_KEY = deriveRealtimeCursorKey("realtime-test-secret");

async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await predicate())) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function instance(url: string, streamKey: string, extra: { maxLen?: number; cursorKey?: Buffer; blockMs?: number; shutdownFenceMs?: number } = {}) {
    const bus = new EntityChangeEventBus(10);
    const transport = new ValkeyEntityChangeTransport(bus, {
        url,
        streamKey,
        cursorKey: CURSOR_KEY,
        retryDelayMs: 50,
        maxRetryDelayMs: 200,
        blockMs: 500,
        ...extra,
    });
    const controller = new RealtimeController(bus, transport);
    const subscriptions: Subscription[] = [];
    /** `since` is the internal stream/ring cursor; it is turned into the token a client would hold. */
    const subscribe = (branchId: string, since?: string) => {
        const received: Received = [];
        const token = since === undefined ? undefined : transport.cursors.encode(since);
        subscriptions.push(controller.events({ branchId }, token).subscribe((e) => received.push(e)));
        return received;
    };
    /** Internal cursor behind a message id. */
    const cursorOf = (id: string | undefined) => (id === undefined ? undefined : transport.cursors.decode(id));
    const destroy = async () => {
        subscriptions.forEach((s) => s.unsubscribe());
        await transport.onModuleDestroy();
    };
    return { bus, transport, controller, subscribe, cursorOf, destroy };
}

const incarnationOf = (position: string) => position.split("@")[1] as string;
const changes = (received: Received) => received.filter((e) => e.type === "entity-changed");

describe("replay age proof", () => {
    const inc = "0123456789abcdef";
    it.each([
        ["exactly 3000ms", ["10", "123999"], `7123-1@${inc}`, true],
        ["only 2999ms", ["10", "123999"], `7124-0@${inc}`, false],
        ["large exact integer", ["9007199254744", "1000"], `9007199254741001-1@${inc}`, true],
        ["large integer rounded up by Number", ["9007199254744", "3000"], `9007199254741004-1@${inc}`, false],
        ["future row", ["10", "0"], `10001-0@${inc}`, false],
        ["ring cursor", ["10", "0"], "fallback:1", false],
        ["unknown cursor", ["10", "0"], "unknown", false],
        ["wrong incarnation", ["10", "0"], "7000-1@aaaaaaaaaaaaaaaa", false],
        ["stream id beyond uint64", ["10", "0"], `7000-18446744073709551616@${inc}`, false],
    ])("%s", (_name, time, cursor, expected) => {
        expect(isReplayBatchSettled(replayAgeCutoff(time), cursor, inc)).toBe(expected);
    });

    it.each([
        ["nil", null], ["sentinel", ""], ["error", { err: "NOPERM" }],
        ["missing component", ["10"]], ["extra component", ["10", "0", "0"]],
        ["numeric", [10, 0]], ["negative seconds", ["-10", "0"]],
        ["negative micros", ["10", "-1"]], ["bad seconds", ["1e1", "0"]],
        ["whitespace", ["10", " 0"]], ["newline", ["10\n", "0"]],
        ["overflow micros", ["10", "1000000"]],
        ["overflow seconds", ["18446744073709551616", "0"]],
    ])("rejects %s TIME without proof", (_name, time) => {
        const cutoff = replayAgeCutoff(time);
        expect(cutoff).toBeNull();
        expect(isReplayBatchSettled(cutoff, `1000-1@${inc}`, inc)).toBe(false);
    });
});

describe("ValkeyEntityChangeTransport without a reachable Valkey", () => {
    it("never blocks or throws on a write: batches reach local subscribers in-process, ids are ring-cursor tokens", async () => {
        const { bus, transport, subscribe, cursorOf, destroy } = instance("redis://127.0.0.1:1", `rt-test:${randomBytes(4).toString("hex")}`);
        try {
            const received = subscribe("branch-a");
            bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(received).length === 1, "the in-process delivery");

            expect(transport.activeMode).toBe("fallback");
            expect(received[0]).toMatchObject({ type: "ready", data: { resumed: false } });
            expect(changes(received)[0]).toMatchObject({ data: { entities: ["client"] } });
            expect(changes(received)[0]?.id).toMatch(CLIENT_CURSOR);
            expect(cursorOf(changes(received)[0]?.id)).toMatch(RING_CURSOR);
        } finally {
            destroy();
        }
    });
});

const describeWithValkey = VALKEY_URL ? describe : describe.skip;
if (!VALKEY_URL) {
    console.warn("valkey-entity-change-transport integration tests skipped: set REALTIME_TEST_VALKEY_URL (or VALKEY_URL) to run them");
}

describeWithValkey("ValkeyEntityChangeTransport (integration, real Valkey)", () => {
    let admin: Redis;
    let streamKey: string;
    let a: ReturnType<typeof instance>;
    let b: ReturnType<typeof instance>;

    beforeAll(() => {
        admin = new Redis(VALKEY_URL as string, { maxRetriesPerRequest: 2 });
    });

    afterAll(async () => {
        admin.disconnect();
    });

    beforeEach(async () => {
        streamKey = `rt-test:${randomBytes(6).toString("hex")}`;
        a = instance(VALKEY_URL as string, streamKey);
        b = instance(VALKEY_URL as string, streamKey);
        await waitFor(() => a.transport.activeMode === "valkey" && b.transport.activeMode === "valkey", "both transports on the stream");
    });

    afterEach(async () => {
        await a.destroy();
        await b.destroy();
        await admin.del(streamKey, `${streamKey}:incarnation`);
    });

    it("an emit on A reaches the subscriber on A and the one on B exactly once, with the same underlying stream-id cursor", async () => {
        const onA = a.subscribe("branch-a");
        const onB = b.subscribe("branch-a");

        a.bus.emit({ branchId: "branch-a", kind: "client" });
        a.bus.emit({ branchId: "branch-a", kind: "message" });
        await waitFor(() => changes(onA).length >= 1 && changes(onB).length >= 1, "delivery on both instances");
        await pause(300); // a duplicate, if there were one, would land by now

        expect(changes(onA)).toHaveLength(1);
        expect(changes(onB)).toHaveLength(1);
        expect(changes(onA)[0]?.data).toEqual({ entities: ["client", "message"] });
        expect(changes(onB)[0]?.data).toEqual({ entities: ["client", "message"] });
        expect(changes(onA)[0]?.id).toMatch(CLIENT_CURSOR);
        expect(a.cursorOf(changes(onA)[0]?.id)).toMatch(STREAM_CURSOR);
        // Both instances derive the same key, and the tokens still differ (fresh IV per issue).
        expect(b.cursorOf(changes(onB)[0]?.id)).toBe(a.cursorOf(changes(onA)[0]?.id));
        expect(changes(onB)[0]?.id).not.toBe(changes(onA)[0]?.id);
        // The stream is the single source: one entry, not one per instance.
        expect(await admin.xlen(streamKey)).toBe(1);
    });

    it("a token issued by A resumes on B (same derived key on every instance)", async () => {
        const onA = a.subscribe("branch-a");
        a.bus.emit({ branchId: "branch-a", kind: "client" });
        await waitFor(() => changes(onA).length === 1, "first batch");
        const tokenFromA = changes(onA)[0]?.id as string;
        a.bus.emit({ branchId: "branch-a", kind: "message" });
        await waitFor(() => changes(onA).length === 2, "second batch");

        const received: Received = [];
        const sub = b.controller.events({ branchId: "branch-a" }, tokenFromA).subscribe((e) => received.push(e));
        await waitFor(() => changes(received).length === 1, "replay on B");
        sub.unsubscribe();

        expect(received[0]?.data).toEqual({ resumed: true });
        expect(changes(received)[0]?.data).toEqual({ entities: ["message"] });
    });

    it("a token under a different key (another deployment's secret) is not honoured", async () => {
        const stranger = instance(VALKEY_URL as string, streamKey, { cursorKey: deriveRealtimeCursorKey("someone-elses-secret") });
        try {
            const onStranger = stranger.subscribe("branch-a");
            stranger.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onStranger).length === 1, "the stranger's batch");
            const foreignToken = changes(onStranger)[0]?.id as string;

            const received: Received = [];
            const sub = b.controller.events({ branchId: "branch-a" }, foreignToken).subscribe((e) => received.push(e));
            await waitFor(() => received.length >= 1, "ready");
            sub.unsubscribe();

            expect(received[0]?.data).toEqual({ resumed: false });
        } finally {
            stranger.destroy();
        }
    });

    it("a batch for another branch reaches only that branch's subscribers and leaves the other branch's ids untouched", async () => {
        const branchA = b.subscribe("branch-a");
        const branchB = b.subscribe("branch-b");

        a.bus.emit({ branchId: "branch-b", kind: "employee" });
        await waitFor(() => changes(branchB).length === 1, "branch-b delivery");

        expect(changes(branchA)).toHaveLength(0);
        expect(branchA.map((e) => e.type)).toEqual(["ready"]);
        expect(changes(branchB)[0]?.data).toEqual({ entities: ["employee"] });
        expect(b.cursorOf(changes(branchB)[0]?.id)).toBe(b.transport.position());
    });

    it("only branch B writing across instances: A's connection id never changes and a reconnect with it resumes without B batches", async () => {
        const onA = a.subscribe("branch-a");
        const oldToken = onA[0]?.id as string;

        for (let i = 0; i < 3; i += 1) {
            b.bus.emit({ branchId: "branch-b", kind: "employee" });
            await waitFor(() => b.transport.position() !== (a.transport.cursors.decode(oldToken) ?? ""), "B batch to land");
            await pause(40);
        }
        await waitFor(() => a.transport.position() === b.transport.position(), "A's reader to see every batch");

        expect(onA.map((e) => e.type)).toEqual(["ready"]);
        const resumed: Received = [];
        const sub = a.controller.events({ branchId: "branch-a" }, oldToken).subscribe((e) => resumed.push(e));
        await waitFor(() => resumed.length >= 1, "ready");
        await pause(100);
        sub.unsubscribe();

        expect(resumed.map((e) => [e.type, e.data])).toEqual([["ready", { resumed: true }]]);
        expect(resumed[0]?.id).not.toBe(oldToken);
    });

    async function seedOnA(): Promise<string[]> {
        const cursors: string[] = [];
        let previous = b.transport.position();
        for (const [branchId, kind] of [["branch-a", "client"], ["branch-b", "employee"], [null, "settings"], ["branch-a", "document"]] as const) {
            a.bus.emit({ branchId, kind });
            await waitFor(() => b.transport.position() !== previous, "batch to land");
            previous = b.transport.position();
            cursors.push(previous);
            await pause(30);
        }
        return cursors;
    }

    it.each(["mid-history", "origin"])("retains raw order and merges visible replay from %s before live delivery", async (from) => {
        const origin = `0-0@${incarnationOf(b.transport.position())}`;
        const [first, second, third, fourth] = await seedOnA();
        const atOrigin = from === "origin";
        const since = atOrigin ? origin : first as string;
        const expectedRaw = [
            { cursor: first, branchId: "branch-a", entities: ["client"] },
            { cursor: second, branchId: "branch-b", entities: ["employee"] },
            { cursor: third, branchId: null, entities: ["settings"] },
            { cursor: fourth, branchId: "branch-a", entities: ["document"] },
        ];
        expect(await b.transport.replayAfter(since)).toMatchObject({
            honoured: true,
            batches: atOrigin ? expectedRaw : expectedRaw.slice(1),
        });

        const replayed = b.subscribe("branch-a", since);
        await waitFor(() => changes(replayed).length === 1, "merged replay");
        const expectedReplay = { entities: atOrigin ? ["client", "settings", "document"] : ["settings", "document"] };
        expect(replayed[0]?.type).toBe("ready");
        expect(b.cursorOf(replayed[0]?.id)).toBe(since);
        expect(replayed[0]?.data).toEqual({ resumed: true });
        expect(changes(replayed).map((e) => [b.cursorOf(e.id), e.data])).toEqual([[fourth, expectedReplay]]);

        a.bus.emit({ branchId: "branch-a", kind: "call" });
        await waitFor(() => changes(replayed).length === 2, "live batch after replay");
        expect(changes(replayed).map((e) => [b.cursorOf(e.id), e.data])).toEqual([
            [fourth, expectedReplay],
            [b.transport.position(), { entities: ["call"] }],
        ]);
        expect(b.transport.position()).not.toBe(fourth);
    });

    it("marks an aged XADD * replay and still replays normally when TIME is denied", async () => {
        const origin = `0-0@${incarnationOf(b.transport.position())}`;
        const live = b.subscribe("branch-a");
        a.bus.emit({ branchId: "branch-a", kind: "document" });
        await waitFor(() => changes(live).length === 1, "XADD * delivered live");
        const documentCursor = b.cursorOf(changes(live)[0]?.id);
        expect(changes(live)[0]?.data).toEqual({ entities: ["document"] });
        await pause(3100);

        a.bus.emit({ branchId: "branch-b", kind: "employee" });
        await waitFor(() => b.transport.position() !== documentCursor, "other branch delivered");
        const replayed = b.subscribe("branch-a", origin);
        await waitFor(() => changes(replayed).length === 1, "aged replay");
        expect(replayed[0]?.data).toEqual({ resumed: true });
        expect(b.cursorOf(changes(replayed)[0]?.id)).toBe(documentCursor);
        expect(changes(replayed)[0]?.data).toEqual({ entities: ["document"], replaySettled: true });

        const user = `rt${randomBytes(4).toString("hex")}`;
        const url = new URL(VALKEY_URL as string);
        url.username = user;
        url.password = "pw";
        await admin.call("ACL", "SETUSER", user, "on", ">pw", "~*", "&*", "+@all", "-time");
        const c = instance(url.toString(), streamKey);
        try {
            await waitFor(() => c.transport.activeMode === "valkey", "transport without TIME");
            const unproved = c.subscribe("branch-a", origin);
            await waitFor(() => changes(unproved).length === 1, "replay without TIME");
            expect(unproved[0]?.data).toEqual({ resumed: true });
            expect(c.cursorOf(changes(unproved)[0]?.id)).toBe(documentCursor);
            expect(changes(unproved)[0]?.data).toEqual({ entities: ["document"] });
        } finally {
            await c.destroy();
            await admin.call("ACL", "DELUSER", user);
        }
    });

    it("resuming from the newest cursor is honoured with an empty replay", async () => {
        const cursors = await seedOnA();

        const received = b.subscribe("branch-a", cursors.at(-1));
        await pause(150);

        expect(received.map((e) => [e.type, e.data])).toEqual([["ready", { resumed: true }]]);
        expect(b.cursorOf(received[0]?.id)).toBe(cursors.at(-1));
    });

    it("after a trim, a cursor older than the oldest retained entry is not honoured, the oldest retained entry's own cursor is", async () => {
        const cursors = await seedOnA();
        await admin.xtrim(streamKey, "MAXLEN", 1); // keeps only the newest entry

        const expired = b.subscribe("branch-a", cursors[0]);
        const justBeforeOldest = b.subscribe("branch-a", cursors[2]);
        const atOldest = b.subscribe("branch-a", cursors[3]);
        await waitFor(() => expired.length >= 1 && justBeforeOldest.length >= 1 && atOldest.length >= 1, "ready messages");
        await pause(100);

        expect(expired.map((e) => [e.type, e.data])).toEqual([["ready", { resumed: false }]]);
        expect(b.cursorOf(expired[0]?.id)).toBe(b.transport.position());
        // Its successor gap is invisible once trimmed, so the safe answer is "not honoured".
        expect(justBeforeOldest[0]?.data).toEqual({ resumed: false });
        expect(atOldest.map((e) => [e.type, e.data])).toEqual([["ready", { resumed: true }]]);
        expect(b.cursorOf(atOldest[0]?.id)).toBe(cursors[3]);
    });

    it("a stream trimmed to nothing proves nothing: no cursor is honoured, not even its newest id", async () => {
        // An empty stream has no entry left to show which incarnation it belongs to, so after writes the
        // transport refuses to vouch for it (the decision documented in SETTLE_SCRIPT) and starts a new one.
        const cursors = await seedOnA();
        const before = incarnationOf(cursors[3] as string);
        await admin.xtrim(streamKey, "MAXLEN", 0);

        const older = b.subscribe("branch-a", cursors[2]);
        const newest = b.subscribe("branch-a", cursors[3]);
        const origin = b.subscribe("branch-a", `0-0@${before}`);
        await waitFor(() => older.length >= 1 && newest.length >= 1 && origin.length >= 1, "ready messages");

        expect(older[0]?.data).toEqual({ resumed: false });
        expect(origin[0]?.data).toEqual({ resumed: false });
        expect(newest[0]?.data).toEqual({ resumed: false });

        // ...and the stream is usable again under the new incarnation.
        const onA = a.subscribe("branch-a");
        await waitFor(() => incarnationOf(a.transport.position()) !== before, "a new incarnation after the emptying");
        a.bus.emit({ branchId: "branch-a", kind: "message" });
        await waitFor(() => changes(onA).length === 1, "batch on the emptied stream");
    });

    it("a cursor from the future of the stream, a ring cursor and a raw (unencrypted) id are not honoured", async () => {
        await seedOnA();

        const future = b.subscribe("branch-a", `99999999999999-0@${incarnationOf(b.transport.position())}`);
        const ring = b.subscribe("branch-a", "abcdef012345:1");
        const raw: Received = [];
        const sub = b.controller.events({ branchId: "branch-a" }, "1793326101367-0").subscribe((e) => raw.push(e));
        await waitFor(() => future.length >= 1 && ring.length >= 1 && raw.length >= 1, "ready messages");
        sub.unsubscribe();

        expect(future[0]?.data).toEqual({ resumed: false });
        expect(ring[0]?.data).toEqual({ resumed: false });
        expect(raw[0]?.data).toEqual({ resumed: false });
    });

    it("a fresh connect starts at the reader's position, which is the stream's newest id", async () => {
        const cursors = await seedOnA();

        const fresh = b.subscribe("branch-a");

        expect(fresh.map((e) => [e.type, e.data])).toEqual([["ready", { resumed: false }]]);
        expect(b.cursorOf(fresh[0]?.id)).toBe(cursors.at(-1));
    });

    it("a transport that starts after entries exist begins at the newest id, not at the origin", async () => {
        const cursors = await seedOnA();
        const late = instance(VALKEY_URL as string, streamKey);
        try {
            await waitFor(() => late.transport.activeMode === "valkey", "late transport on the stream");

            expect(late.transport.position()).toBe(cursors.at(-1));
        } finally {
            late.destroy();
        }
    });

    /** Connects with a token and returns what the connection said first (and anything replayed). */
    async function reconnect(instanceUnderTest: ReturnType<typeof instance>, branchId: string, token: string, settleMs = 150) {
        const received: Received = [];
        const sub = instanceUnderTest.controller.events({ branchId }, token).subscribe((e) => received.push(e));
        await waitFor(() => received.length >= 1, "ready");
        await pause(settleMs);
        sub.unsubscribe();
        return received;
    }

    /**
     * A real token for branch-a, then a document hint for branch-a that only the stream knows about (what a
     * resume must not lose). The pause keeps the two ids at least a few ms apart so fixtures can place ids
     * between them.
     */
    async function tokenThenOwnBranchHint(): Promise<string> {
        const onB = b.subscribe("branch-a");
        a.bus.emit({ branchId: "branch-a", kind: "client" });
        await waitFor(() => changes(onB).length === 1, "first batch");
        const token = changes(onB)[0]?.id as string;
        await pause(40);
        const before = b.transport.position();
        a.bus.emit({ branchId: "branch-a", kind: "document" });
        await waitFor(() => b.transport.position() !== before, "document hint delivered");
        return token;
    }

    describe("stream incarnation (a deleted and recreated stream)", () => {
        it("DEL + raw XADD: a token from the destroyed history is not honoured (the document hint is not silently skipped)", async () => {
            const oldToken = await tokenThenOwnBranchHint();

            await admin.del(streamKey);
            await admin.xadd(streamKey, "*", "b", "branch-b", "e", '["employee"]');

            const received = await reconnect(b, "branch-a", oldToken);
            // (the reader may add its own reset a moment later; what matters is the first answer and no replay)
            expect([received[0]?.type, received[0]?.data]).toEqual(["ready", { resumed: false }]);
            expect(changes(received)).toEqual([]);
        });

        it("DEL + an XADD through the transport: same outcome", async () => {
            const oldToken = await tokenThenOwnBranchHint();

            await admin.del(streamKey);
            a.bus.emit({ branchId: "branch-b", kind: "employee" });
            await waitFor(() => admin.exists(streamKey).then((n) => n === 1), "stream recreated");

            const received = await reconnect(b, "branch-a", oldToken);
            expect(received[0]?.data).toEqual({ resumed: false });
        });

        it("DEL alone (stream absent): a token from the destroyed history is not honoured", async () => {
            const oldToken = await tokenThenOwnBranchHint();

            await admin.del(streamKey);

            const received = await reconnect(b, "branch-a", oldToken);
            expect(received[0]?.data).toEqual({ resumed: false });
        });

        it("tokens issued after the recreation are the current history and still resume", async () => {
            await tokenThenOwnBranchHint();
            const onA = a.subscribe("branch-a");
            await admin.del(streamKey);
            await admin.xadd(streamKey, "*", "b", "branch-b", "e", '["employee"]');
            await waitFor(() => onA.some((e) => e.type === "reset"), "the reset that follows the recreation");

            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(onA).length === 1, "batch after the recreation");
            const freshToken = changes(onA)[0]?.id as string;
            a.bus.emit({ branchId: "branch-a", kind: "call" });
            await waitFor(() => changes(onA).length === 2, "second batch");

            const received = await reconnect(b, "branch-a", freshToken);
            expect(received[0]?.data).toEqual({ resumed: true });
            expect(changes(received).map((e) => e.data)).toEqual([{ entities: ["call"] }]);
        });

        it("the reader notices a recreation on its own and resets connections, then keeps delivering", async () => {
            const onB = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "first batch");

            await admin.del(streamKey);
            await admin.xadd(streamKey, "*", "b", "branch-b", "e", '["employee"]');
            await waitFor(() => onB.some((e) => e.type === "reset"), "a reset after the recreation");

            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(onB).length === 2, "delivery on the new stream");
            expect(changes(onB)[1]?.data).toEqual({ entities: ["message"] });
        });

        it("fresh origin: a token taken while the stream does not exist yet still resumes once the first batch creates it", async () => {
            expect(await admin.exists(streamKey)).toBe(0);
            const onB = b.subscribe("branch-a");
            const originToken = onB[0]?.id as string;
            expect(b.cursorOf(originToken)).toMatch(/^0-0@[0-9a-f]{16}$/);

            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "first batch creating the stream");

            const received = await reconnect(b, "branch-a", originToken);
            expect(received[0]?.data).toEqual({ resumed: true });
            expect(changes(received).map((e) => e.data)).toEqual([{ entities: ["client"] }]);
        });

        it("every transport (also ones racing at start-up) converges on one incarnation", async () => {
            const racing = [instance(VALKEY_URL as string, `${streamKey}:race`), instance(VALKEY_URL as string, `${streamKey}:race`), instance(VALKEY_URL as string, `${streamKey}:race`)];
            try {
                await waitFor(() => racing.every((r) => r.transport.activeMode === "valkey"), "racing transports on the stream");

                expect(new Set(racing.map((r) => incarnationOf(r.transport.position()))).size).toBe(1);
                // and the two from beforeEach, which also started together
                expect(incarnationOf(a.transport.position())).toBe(incarnationOf(b.transport.position()));
            } finally {
                racing.forEach((r) => r.destroy());
                await admin.del(`${streamKey}:race`, `${streamKey}:race:incarnation`);
            }
        });
    });

    describe("identity from evidence in the stream (`g`)", () => {
        // One atomic script, so nothing (no reader, no writer) runs in between: the destroyed stream is
        // recreated and holds MORE entries (3) than the 2 the companion record last saw. Counter growth
        // used to be taken as proof of identity.
        const REFILL = `
            redis.call('DEL', KEYS[1])
            for i = 1, 3 do
              redis.call('XADD', KEYS[1], '*', 'b', 'branch-b', 'e', '["employee"]')
            end
            return 1
        `;

        it("an atomic DEL + 3 raw XADD (more entries than recorded) does not honour the old token, and the document hint is not skipped", async () => {
            const oldToken = await tokenThenOwnBranchHint();
            const oldInternal = b.cursorOf(oldToken) as string;

            expect(await admin.eval(REFILL, 1, streamKey)).toBe(1);

            // Straight at the replay path, immediately after the refill (a live reader may already have discarded
            // the refilled stream, which is the same outcome)...
            expect(await b.transport.replayAfter(oldInternal)).toEqual({ honoured: false });
            // ...and through the connection a client would open.
            const received = await reconnect(b, "branch-a", oldToken);
            expect([received[0]?.type, received[0]?.data]).toEqual(["ready", { resumed: false }]);
            expect(changes(received)).toEqual([]);
        });

        it("the same refill while a reader is live makes the reader send a reset", async () => {
            const onB = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "reader positioned on the stream");
            const before = incarnationOf(b.transport.position());
            const seen = onB.length;

            await admin.eval(REFILL, 1, streamKey);
            await waitFor(() => onB.slice(seen).some((e) => e.type === "reset"), "a reset after the refill");

            const reset = onB.slice(seen).find((e) => e.type === "reset");
            expect(incarnationOf(b.cursorOf(reset?.id) as string)).not.toBe(before); // a new incarnation
            expect(onB.slice(seen).filter((e) => e.type === "entity-changed")).toEqual([]);
            // delivery continues on the new incarnation
            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(onB).length === 2, "delivery after the reset");
            expect(changes(onB)[1]?.data).toEqual({ entities: ["message"] });
        });

        it("a raw entry appended on top of a healthy stream is a foreign writer: reset, old tokens refused, new ones resume", async () => {
            const oldToken = await tokenThenOwnBranchHint();
            const onB = b.subscribe("branch-a");
            const seen = onB.length;

            await admin.xadd(streamKey, "*", "b", "branch-a", "e", '["call"]'); // no `g`
            await waitFor(() => onB.slice(seen).some((e) => e.type === "reset"), "a reset after the foreign entry");
            expect(onB.slice(seen).filter((e) => e.type === "entity-changed")).toEqual([]); // the foreign entry is never delivered

            const refused = await reconnect(b, "branch-a", oldToken);
            expect(refused[0]?.data).toEqual({ resumed: false });

            const onA = a.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(onA).length === 1, "batch under the new incarnation");
            const token = changes(onA)[0]?.id as string;
            a.bus.emit({ branchId: "branch-a", kind: "call" });
            await waitFor(() => changes(onA).length === 2, "second batch");
            const resumed = await reconnect(b, "branch-a", token);
            expect(resumed[0]?.data).toEqual({ resumed: true });
            expect(changes(resumed).map((e) => e.data)).toEqual([{ entities: ["call"] }]);
        });

        // A foreign entry in the MIDDLE of the stream, with stamped entries at both ends: the boundary entries
        // vouch for the stream, only the per-row check on the rows a caller is handed can tell.
        const FOREIGN_IN_THE_MIDDLE = `
            local g = redis.call('HGET', KEYS[2], 'inc')
            redis.call('XADD', KEYS[1], '*', 'b', 'branch-b', 'e', '["employee"]', 'g', g)
            redis.call('XADD', KEYS[1], '*', 'b', ARGV[1], 'e', '["call"]')
            redis.call('XADD', KEYS[1], '*', 'b', 'branch-b', 'e', '["employee"]', 'g', g)
            return 1
        `;

        it("a replay range that contains an entry without our `g` is not honoured, even though both ends of the stream are ours", async () => {
            const oldToken = await tokenThenOwnBranchHint();
            const oldInternal = b.cursorOf(oldToken) as string;

            await admin.eval(FOREIGN_IN_THE_MIDDLE, 2, streamKey, `${streamKey}:incarnation`, "branch-a");

            expect(await b.transport.replayAfter(oldInternal)).toEqual({ honoured: false });
            const received = await reconnect(b, "branch-a", oldToken);
            expect(received[0]?.data).toEqual({ resumed: false });
            expect(changes(received)).toEqual([]);
        });

        it("an entry with a duplicated `g` is as foreign as one with none", async () => {
            const oldToken = await tokenThenOwnBranchHint();
            const g = (await admin.hget(`${streamKey}:incarnation`, "inc")) as string;
            const duplicated = `
                redis.call('XADD', KEYS[1], '*', 'b', 'branch-b', 'e', '["employee"]', 'g', ARGV[1])
                redis.call('XADD', KEYS[1], '*', 'b', 'branch-a', 'e', '["call"]', 'g', ARGV[1], 'g', ARGV[1])
                redis.call('XADD', KEYS[1], '*', 'b', 'branch-b', 'e', '["employee"]', 'g', ARGV[1])
                return 1
            `;
            await admin.eval(duplicated, 1, streamKey, g);

            expect(await b.transport.replayAfter(b.cursorOf(oldToken) as string)).toEqual({ honoured: false });
        });

        it("fresh origin still resumes (a token taken before the stream existed, once the first batch creates it)", async () => {
            expect(await admin.exists(streamKey)).toBe(0);
            const onB = b.subscribe("branch-a");
            const originToken = onB[0]?.id as string;

            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "first batch creating the stream");
            const rows = await admin.xrange(streamKey, "-", "+");
            expect(rows[0]?.[1]).toContain(incarnationOf(b.transport.position())); // the first entry carries `g`

            const received = await reconnect(b, "branch-a", originToken);
            expect(received[0]?.data).toEqual({ resumed: true });
            expect(changes(received).map((e) => e.data)).toEqual([{ entities: ["client"] }]);
        });

        it("normal trimming of the transport's own entries keeps tokens at or after the oldest retained entry resumable, under the same incarnation", async () => {
            const cursors = await seedOnA();
            const before = incarnationOf(cursors[3] as string);
            await admin.xtrim(streamKey, "MAXLEN", 2); // oldest retained is cursors[2]'s successor, i.e. cursors[2]+1
            const rows = await admin.xrange(streamKey, "-", "+");
            expect(rows).toHaveLength(2);
            const oldestRetained = `${rows[0]?.[0]}@${before}`;

            const atOldest = await reconnect(b, "branch-a", b.transport.cursors.encode(oldestRetained));
            const atNewest = await reconnect(b, "branch-a", b.transport.cursors.encode(cursors[3] as string));
            expect(atOldest[0]?.data).toEqual({ resumed: true });
            expect(atNewest[0]?.data).toEqual({ resumed: true });
            expect(incarnationOf(b.transport.position())).toBe(before); // trimming alone never rotates
            expect(changes(atNewest)).toEqual([]);
        });

        it("a stream written before `g` existed is discarded, not adopted: nothing of it is replayed, and resumption works from the new incarnation on", async () => {
            const legacyKey = `${streamKey}:legacy`;
            await admin.xadd(legacyKey, "*", "b", "branch-a", "e", '["client"]');
            await admin.xadd(legacyKey, "*", "b", "branch-a", "e", '["document"]');
            const c = instance(VALKEY_URL as string, legacyKey);
            try {
                await waitFor(() => c.transport.activeMode === "valkey", "transport on the legacy stream");
                expect(await admin.exists(legacyKey)).toBe(0); // no record vouched for it
                const onC = c.subscribe("branch-a");
                c.bus.emit({ branchId: "branch-a", kind: "message" });
                await waitFor(() => changes(onC).length === 1, "first batch of ours");
                const token = changes(onC)[0]?.id as string;
                c.bus.emit({ branchId: "branch-a", kind: "call" });
                await waitFor(() => changes(onC).length === 2, "second batch of ours");

                const received = await reconnect(c, "branch-a", token);
                expect(received[0]?.data).toEqual({ resumed: true });
                expect(changes(received).map((e) => e.data)).toEqual([{ entities: ["call"] }]);
                expect(await admin.xlen(legacyKey)).toBe(2); // only ours
                expect(onC.filter((e) => e.type === "reset")).toEqual([]);
            } finally {
                c.destroy();
                await admin.del(legacyKey, `${legacyKey}:incarnation`);
            }
        });
    });

    describe("lost or rolled back state is never honoured (an old disconnected cursor and an active reader)", () => {
        type Id = [bigint, bigint];
        const parseId = (id: string): Id => {
            const [ms, seq] = id.split("-") as [string, string];
            return [BigInt(ms), BigInt(seq)];
        };
        interface Fixture {
            oldToken: string;
            /** Raw stream id of the client batch the token names. */
            tokenId: Id;
            /** Raw stream id of the newest batch (the document hint the token does not cover). */
            newestId: Id;
        }
        const recordKey = () => `${streamKey}:incarnation`;

        /** Damages the stream, then checks a cursor from before it AND a reader that was listening through it. */
        async function expectNeverHonoured(damage: (fixture: Fixture) => Promise<void>): Promise<void> {
            const oldToken = await tokenThenOwnBranchHint();
            const oldInternal = b.cursorOf(oldToken) as string;
            const live = b.subscribe("branch-a");
            const seen = live.length;

            await damage({
                oldToken,
                tokenId: parseId(oldInternal.split("@")[0] as string),
                newestId: parseId(b.transport.position().split("@")[0] as string),
            });

            // The old disconnected cursor, straight at the replay path and through a connection a client would open.
            expect(await b.transport.replayAfter(oldInternal)).toEqual({ honoured: false });
            const received = await reconnect(b, "branch-a", oldToken);
            expect([received[0]?.type, received[0]?.data]).toEqual(["ready", { resumed: false }]);
            expect(changes(received)).toEqual([]);

            // The active reader is told, and nothing of the lost history reaches it first.
            await waitFor(() => live.slice(seen).some((e) => e.type === "reset"), "a reset for the active reader");
            expect(live.slice(seen).filter((e) => e.type === "entity-changed")).toEqual([]);
        }

        it("stream key deleted", () => expectNeverHonoured(async () => void (await admin.del(streamKey))));
        it("record (hash) key deleted", () => expectNeverHonoured(async () => void (await admin.del(recordKey()))));
        it("both keys deleted", () => expectNeverHonoured(async () => void (await admin.del(streamKey, recordKey()))));

        // DEL + explicit-id refill in one atomic script, so no reader or writer runs in between.
        const REFILL_IDS = `
            redis.call('DEL', KEYS[1])
            for i = 1, #ARGV do redis.call('XADD', KEYS[1], ARGV[i], 'b', 'branch-b', 'e', '["employee"]') end
            return 1
        `;
        const REFILL_STAMPED = `
            redis.call('DEL', KEYS[1])
            for i = 2, #ARGV do redis.call('XADD', KEYS[1], ARGV[i], 'b', 'branch-b', 'e', '["employee"]', 'g', ARGV[1]) end
            return 1
        `;
        /** `count` ids with strictly increasing ms, the last one being exactly `newest`. */
        const idsEndingAt = (count: number, newest: Id): string[] => [
            ...Array.from({ length: count - 1 }, (_, i) => `${newest[0] - BigInt(count - 1 - i)}-0`),
            `${newest[0]}-${newest[1]}`,
        ];

        it("the R3 fixture: after a lost document hint, an atomic DEL + 4 unstamped entries whose last id is exactly the client's token id", () =>
            expectNeverHonoured(async ({ tokenId }) => {
                await admin.eval(REFILL_IDS, 1, streamKey, ...idsEndingAt(4, tokenId));
            }));

        const positions = ["below", "equal to", "above"] as const;
        it.each(
            [1, 2, 4].flatMap((count) => positions.map((where) => [count, where] as const)),
        )("a refill of %i unstamped entries whose newest id is %s the recorded newest id", (count, where) =>
            expectNeverHonoured(async ({ newestId }) => {
                const target: Id = where === "below" ? [newestId[0] - 1n, 0n] : where === "equal to" ? newestId : [newestId[0] + 1000n, 0n];
                await admin.eval(REFILL_IDS, 1, streamKey, ...idsEndingAt(count, target));
            }),
        );

        // Coherent in every other way (the current `g` on every entry, record and F untouched, the cursor still inside
        // the retained range): only the high-water mark says the stream went backwards. Defence in depth, since a live
        // overwrite of a single key is not a supported recovery path (A5).
        it.each([1, 2, 4])("a refill of %i entries stamped with the current g whose newest id is below the recorded newest id", (count) =>
            expectNeverHonoured(async ({ newestId }) => {
                const g = (await admin.hget(recordKey(), "inc")) as string;
                await admin.eval(REFILL_STAMPED, 1, streamKey, g, ...idsEndingAt(count, [newestId[0] - 1n, 0n]));
            }),
        );

        it("the stream key alone rolled back in place (DUMP, publish more, RESTORE REPLACE): refused through the high-water mark alone", async () => {
            const onB = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "first batch");
            const token = changes(onB)[0]?.id as string;
            const dump = await admin.callBuffer("DUMP", streamKey);
            await pause(40);
            const before = b.transport.position();
            a.bus.emit({ branchId: "branch-a", kind: "document" }); // the hint the rolled-back stream no longer has
            await waitFor(() => b.transport.position() !== before, "document hint delivered");
            const seen = onB.length;

            await admin.call("RESTORE", streamKey, "0", dump as Buffer, "REPLACE");

            // Every entry of the restored stream carries the current g, the record and F are current, and the token's id
            // is still inside the stream: nothing but the stream's `last-generated-id` going backwards shows it.
            expect(await b.transport.replayAfter(b.cursorOf(token) as string)).toEqual({ honoured: false });
            const received = await reconnect(b, "branch-a", token);
            expect(received[0]?.data).toEqual({ resumed: false });
            await waitFor(() => onB.slice(seen).some((e) => e.type === "reset"), "a reset for the active reader");
        });
    });

    describe("stream ids are compared exactly (both halves are uint64 and may exceed 2^53)", () => {
        it.each<[string, string, number, number]>([
            ["9007199254740993-0", "9007199254740992-0", 1, -1], // doubles cannot tell these apart
            ["0-18446744073709551615", "0-18446744073709551614", 1, -1],
            ["18446744073709551615-0", "9007199254740993-0", 1, -1],
            ["9007199254740993-5", "9007199254740993-5", 0, 0],
            ["9-0", "10-0", -1, 1], // by length first, not lexicographically
            ["10-9", "10-10", -1, 1],
        ])("%s vs %s", async (x, y, forward, backward) => {
            const reply = await admin.eval(`${STREAM_ID_COMPARE_LUA} return { cmpid(ARGV[1], ARGV[2]), cmpid(ARGV[2], ARGV[1]) }`, 0, x, y);
            expect(reply).toEqual([forward, backward]);
        });

        // One atomic script: stream with one stamped entry of an explicit id, and the record's high-water mark.
        const FORGE = `
            redis.call('DEL', KEYS[1])
            redis.call('XADD', KEYS[1], ARGV[1], 'b', 'branch-b', 'e', '["employee"]', 'g', ARGV[3])
            redis.call('HSET', KEYS[2], 'h', ARGV[2])
            return 1
        `;
        it.each<[string, string, string, boolean]>([
            ["newest one below the recorded, ms beyond 2^53", "9007199254740993-0", "9007199254740992-0", false],
            ["newest one above the recorded, ms beyond 2^53", "9007199254740992-0", "9007199254740993-0", true],
            ["newest below the recorded, seq at the uint64 edge", "0-18446744073709551615", "0-18446744073709551614", false],
            ["newest above the recorded, seq at the uint64 edge", "0-18446744073709551614", "0-18446744073709551615", true],
            ["newest equal to the recorded", "9007199254740993-5", "9007199254740993-5", true],
        ])("high-water mark, %s: honoured = %s", async (_label, recorded, newest, honoured) => {
            a.bus.emit({ branchId: "branch-a", kind: "client" }); // a record, F and g exist (history written)
            await waitFor(() => admin.exists(streamKey).then((n) => n === 1), "first batch");
            const g = (await admin.hget(`${streamKey}:incarnation`, "inc")) as string;

            await admin.eval(FORGE, 2, streamKey, `${streamKey}:incarnation`, newest, recorded, g);

            // (An id this large cannot be carried in a 64-char token, so the batch itself is skipped; the verdict is what counts.)
            expect((await b.transport.replayAfter(`0-0@${g}`)).honoured).toBe(honoured);
        });
    });

    describe("bounded replay and paged reader", () => {
        // `count` stamped entries for another branch, then optionally one stamped call hint for branch-a, in one script.
        const FLOOD = `
            local g = redis.call('HGET', KEYS[2], 'inc')
            for i = 1, tonumber(ARGV[1]) do
              redis.call('XADD', KEYS[1], '*', 'b', 'branch-b', 'e', '["employee"]', 'g', g)
            end
            if ARGV[2] == 'own' then redis.call('XADD', KEYS[1], '*', 'b', 'branch-a', 'e', '["call"]', 'g', g) end
            return 1
        `;

        async function tokenAfterFirstBatch(): Promise<string> {
            const onB = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "first batch");
            return changes(onB)[0]?.id as string;
        }

        it.each<[number, boolean]>([
            // Literal on purpose: the contract (A6) says 2000 rows, and a fixture derived from the constant would follow it wherever it moved.
            [2000, true],
            [2001, false],
        ])("a resume with %i retained rows after the cursor: honoured = %s (the bound is 2000 raw rows)", async (count, honoured) => {
            const token = await tokenAfterFirstBatch();
            await admin.eval(FLOOD, 2, streamKey, `${streamKey}:incarnation`, String(count), "other");

            const result = await b.transport.replayAfter(b.cursorOf(token) as string);
            expect(result.honoured).toBe(honoured);
            if (result.honoured) expect(result.batches).toHaveLength(count);
            const received = await reconnect(b, "branch-a", token);
            expect(received[0]?.data).toEqual({ resumed: honoured });
        });

        it("the live reader pages through a backlog beyond the resume bound: no refusal, no reset, nothing lost", async () => {
            const onB = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "first batch");

            await admin.eval(FLOOD, 2, streamKey, `${streamKey}:incarnation`, "2500", "own");
            await waitFor(() => changes(onB).length === 2, "the hint behind the backlog", 15000);

            expect(changes(onB)[1]?.data).toEqual({ entities: ["call"] });
            expect(onB.filter((e) => e.type === "reset")).toEqual([]);
        });
    });

    describe("rotation while something is in flight", () => {
        it("racing a replay: the answer is the complete replay or a refusal, never a mix", async () => {
            for (let i = 0; i < 6; i += 1) {
                const before = incarnationOf(b.transport.position());
                const token = await tokenThenOwnBranchHint();
                const racing = (async () => {
                    await pause(i);
                    await admin.del(`${streamKey}:incarnation`);
                })();
                const [result] = await Promise.all([b.transport.replayAfter(b.cursorOf(token) as string), racing]);

                if (result.honoured) expect(result.batches.map((batch) => batch.entities)).toEqual([["document"]]);
                await waitFor(() => incarnationOf(b.transport.position()) !== before, "the rotation to be noticed");
            }
        });

        it("during a blocked read: a reset comes first, then only batches of the new generation", async () => {
            const live = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(live).length === 1, "first batch");
            const before = incarnationOf(b.transport.position());
            const seen = live.length;

            await admin.del(`${streamKey}:incarnation`); // the generation is lost while the reader sits in XREAD
            await waitFor(() => live.slice(seen).some((e) => e.type === "reset"), "a reset");
            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(live).length === 2, "a batch of the new generation");

            const after = live.slice(seen);
            expect(after[0]?.type).toBe("reset");
            const generations = after.map((e) => incarnationOf(b.cursorOf(e.id) as string));
            expect(generations[0]).not.toBe(before);
            expect(new Set(generations).size).toBe(1); // no message from the old generation after the reset, none mixed in
            expect(changes(after)[0]?.data).toEqual({ entities: ["message"] });
        });

        it("tokens issued after a recovery resume, and the recovery does not repeat", async () => {
            const live = b.subscribe("branch-a");
            await admin.del(streamKey, `${streamKey}:incarnation`);
            await waitFor(() => live.some((e) => e.type === "reset"), "the reset");
            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(live).length === 1, "batch after the recovery");
            const token = changes(live)[0]?.id as string;
            a.bus.emit({ branchId: "branch-a", kind: "call" });
            await waitFor(() => changes(live).length === 2, "second batch");

            const received = await reconnect(b, "branch-a", token);
            expect(received[0]?.data).toEqual({ resumed: true });
            await pause(1300); // more than two idle reader timeouts
            expect(live.filter((e) => e.type === "reset")).toHaveLength(1);
            expect(incarnationOf(a.transport.position())).toBe(incarnationOf(b.transport.position()));
        });
    });

    it("a healthy backend restart against unchanged Valkey keeps history: a token from before it resumes and replays", async () => {
        const oldToken = await tokenThenOwnBranchHint();
        const before = incarnationOf(b.transport.position());
        a.destroy();
        b.destroy();

        const restarted = instance(VALKEY_URL as string, streamKey);
        try {
            await waitFor(() => restarted.transport.activeMode === "valkey", "the restarted transport on the stream");
            const received = await reconnect(restarted, "branch-a", oldToken);

            expect(received[0]?.data).toEqual({ resumed: true });
            expect(changes(received).map((e) => e.data)).toEqual([{ entities: ["document"] }]);
            expect(incarnationOf(restarted.transport.position())).toBe(before);
        } finally {
            restarted.destroy();
        }
    });

    describe("INFO is needed for the runtime identity (an ACL user without it)", () => {
        it("a refused INFO is an outage, never proof: replay refused, writes delivered in-process, and the stream path returns once INFO is allowed", async () => {
            const user = `rt${randomBytes(4).toString("hex")}`;
            const url = new URL(VALKEY_URL as string);
            url.username = user;
            url.password = "pw";
            const key = `${streamKey}:acl`;
            await admin.call("ACL", "SETUSER", user, "on", ">pw", "~*", "&*", "+@all");
            const c = instance(url.toString(), key);
            try {
                await waitFor(() => c.transport.activeMode === "valkey", "transport on the stream");
                const onC = c.subscribe("branch-a");
                c.bus.emit({ branchId: "branch-a", kind: "client" });
                await waitFor(() => changes(onC).length === 1, "first batch");
                const token = changes(onC)[0]?.id as string;
                const resets = onC.filter((e) => e.type === "reset").length;

                await admin.call("ACL", "SETUSER", user, "-info");
                // The reader has not noticed yet: the replay itself has to refuse.
                expect(c.transport.activeMode).toBe("valkey");
                expect(await c.transport.replayAfter(c.cursorOf(token) as string)).toEqual({ honoured: false });
                await waitFor(() => c.transport.activeMode === "fallback", "the transport to fall back");
                await waitFor(() => onC.filter((e) => e.type === "reset").length > resets, "a reset");

                c.bus.emit({ branchId: "branch-a", kind: "message" });
                await waitFor(() => changes(onC).length === 2, "in-process delivery");
                expect(c.cursorOf(changes(onC)[1]?.id)).toMatch(RING_CURSOR);
                expect(await admin.xlen(key)).toBe(1); // the second batch never reached the stream

                await admin.call("ACL", "SETUSER", user, "+info");
                await waitFor(() => c.transport.activeMode === "valkey", "the stream path to return");
                c.bus.emit({ branchId: "branch-a", kind: "call" });
                await waitFor(() => changes(onC).length === 3, "delivery on the stream again");
                expect(c.cursorOf(changes(onC)[2]?.id)).toMatch(STREAM_CURSOR);
            } finally {
                c.destroy();
                await admin.call("ACL", "DELUSER", user);
                await admin.del(key, `${key}:incarnation`);
            }
        });
    });

    describe("hints that only the in-process fallback delivered are a gap in the stream", () => {
        const publisherOf = (t: ReturnType<typeof instance>) => (t.transport as unknown as { publisher: Redis }).publisher;
        const resetsOf = (received: Received) => received.filter((e) => e.type === "reset").length;

        /** A saved cursor, then the publisher's connection drops and a document hint is published before it is back. */
        async function cursorThenHintDuringOutage(t: ReturnType<typeof instance>, onT: Received) {
            t.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onT).length === 1, "first batch");
            const token = changes(onT)[0]?.id as string;
            const resets = resetsOf(onT);
            await pause(40);

            publisherOf(t).disconnect(true);
            t.bus.emit({ branchId: "branch-a", kind: "document" });
            await waitFor(() => changes(onT).length === 2, "local delivery of the hint the stream never saw");
            expect(t.cursorOf(changes(onT)[1]?.id)).toMatch(RING_CURSOR);
            // Loss, then recovery: two resets, and the stream path is back on the same Valkey runtime.
            await waitFor(() => resetsOf(onT) >= resets + 2 && t.transport.activeMode === "valkey", "the transport to recover");
            return token;
        }

        it("a cursor saved before the publisher dropped is not honoured after the transport recovers on the same Valkey (the hint only the fallback saw)", async () => {
            const onA = a.subscribe("branch-a");
            const before = incarnationOf(a.transport.position());
            const token = await cursorThenHintDuringOutage(a, onA);

            expect(await a.transport.replayAfter(a.cursorOf(token) as string)).toEqual({ honoured: false });
            const received = await reconnect(a, "branch-a", token);
            expect([received[0]?.type, received[0]?.data]).toEqual(["ready", { resumed: false }]);
            expect(changes(received)).toEqual([]);
            expect(incarnationOf(a.transport.position())).not.toBe(before);
        });

        it("only one instance fell back: the other instance's clients, holding cursors it issued, are not resumed across the gap either, and its reader is told", async () => {
            const onA = a.subscribe("branch-a");
            const onB = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "first batch on B");
            const tokenFromB = changes(onB)[0]?.id as string;
            const seen = onB.length;
            await pause(40);

            publisherOf(a).disconnect(true);
            a.bus.emit({ branchId: "branch-a", kind: "document" });
            await waitFor(() => changes(onA).length === 2, "local delivery on A");
            await waitFor(() => a.transport.activeMode === "valkey" && resetsOf(onA) >= 2, "A back on the stream");

            expect(changes(onB)).toHaveLength(1); // B never heard of the document hint, and cannot be resumed across it
            expect(await b.transport.replayAfter(b.cursorOf(tokenFromB) as string)).toEqual({ honoured: false });
            const received = await reconnect(b, "branch-a", tokenFromB);
            expect(received[0]?.data).toEqual({ resumed: false });
            await waitFor(() => onB.slice(seen).some((e) => e.type === "reset"), "a reset for B's active reader");

            // After the fence everything is one history again: a new token resumes and nothing repeats the fence.
            const incarnation = incarnationOf(b.transport.position());
            b.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(onB).length === 2, "a batch after the fence");
            const fresh = changes(onB)[1]?.id as string;
            b.bus.emit({ branchId: "branch-a", kind: "call" });
            await waitFor(() => changes(onB).length === 3, "the next batch");
            const resumed = await reconnect(b, "branch-a", fresh);
            expect(resumed[0]?.data).toEqual({ resumed: true });
            expect(changes(resumed).map((e) => e.data)).toEqual([{ entities: ["call"] }]);
            expect(incarnationOf(a.transport.position())).toBe(incarnation);
        });

        it("positive control: a drop and recovery with no hint delivered locally keeps the history, and the saved cursor still resumes", async () => {
            const onA = a.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onA).length === 1, "first batch");
            const token = changes(onA)[0]?.id as string;
            const before = incarnationOf(a.transport.position());

            await admin.call("CLIENT", "KILL", "TYPE", "normal", "SKIPME", "yes"); // drops every transport connection
            await waitFor(() => resetsOf(onA) >= 2, "a reset on loss and another on recovery");
            await waitFor(() => a.transport.activeMode === "valkey" && b.transport.activeMode === "valkey", "both back on the stream");
            expect(incarnationOf(a.transport.position())).toBe(before);

            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(onA).length === 2, "a batch after the recovery");
            const received = await reconnect(b, "branch-a", token);
            expect(received[0]?.data).toEqual({ resumed: true });
            expect(changes(received).map((e) => e.data)).toEqual([{ entities: ["message"] }]);
        });

        it("a hint delivered locally while the fence itself is in flight is covered by a second fence", async () => {
            const onA = a.subscribe("branch-a");
            type Settle = (client: Redis, options?: { fence?: boolean }) => Promise<{ incarnation: string }>;
            const target = a.transport as unknown as { settle: Settle };
            const realSettle = target.settle.bind(a.transport);
            const fences: string[] = [];
            const spy = jest.spyOn(target, "settle").mockImplementation(async (client, options) => {
                const state = await realSettle(client, options);
                if (options?.fence) {
                    fences.push(state.incarnation);
                    // The first fence has been applied; a hint reaches only local subscribers before the switch back.
                    if (fences.length === 1) a.transport.publish({ branchId: "branch-a", entities: ["call"] });
                }
                return state;
            });
            try {
                publisherOf(a).disconnect(true);
                a.bus.emit({ branchId: "branch-a", kind: "document" });
                await waitFor(() => a.transport.activeMode === "valkey" && fences.length >= 2, "the transport to recover through a second fence");

                expect(fences).toHaveLength(2);
                expect(fences[1]).not.toBe(fences[0]);
                expect(incarnationOf(a.transport.position())).toBe(fences[1]);
                expect(changes(onA).map((e) => e.data)).toEqual([{ entities: ["document"] }, { entities: ["call"] }]);
            } finally {
                spy.mockRestore();
            }
        });

        describe("shutdown and a fence that keeps being overtaken", () => {
            it("graceful shutdown in fallback with a hint, Valkey reachable again but the retry not yet fired: the hook fences, so a pre-outage cursor is refused afterwards", async () => {
                // A long XREAD block keeps the reader from retrying: the publisher is back, the stream path is not.
                const c = instance(VALKEY_URL as string, streamKey, { blockMs: 30_000 });
                try {
                    await waitFor(() => c.transport.activeMode === "valkey", "transport on the stream");
                    const onC = c.subscribe("branch-a");
                    c.bus.emit({ branchId: "branch-a", kind: "client" });
                    await waitFor(() => changes(onC).length === 1, "a batch on the stream");
                    const token = changes(onC)[0]?.id as string;
                    await pause(40);

                    const publisher = publisherOf(c);
                    publisher.disconnect(true);
                    c.bus.emit({ branchId: "branch-a", kind: "document" });
                    await waitFor(() => changes(onC).length === 2, "local delivery of the hint the stream never saw");
                    await waitFor(() => publisher.status === "ready", "the publisher to be back");
                    expect(c.transport.activeMode).toBe("fallback");
                    // Nothing has fenced yet: another instance's view of the old cursor is unchanged.
                    expect(await b.transport.replayAfter(b.cursorOf(token) as string)).toMatchObject({ honoured: true });

                    await c.transport.onModuleDestroy();

                    expect(await b.transport.replayAfter(b.cursorOf(token) as string)).toEqual({ honoured: false });
                    const received = await reconnect(b, "branch-a", token);
                    expect(received[0]?.data).toEqual({ resumed: false });
                } finally {
                    await c.destroy();
                }
            });

            it("shutdown without any locally delivered hint fences nothing", async () => {
                const c = instance(VALKEY_URL as string, streamKey);
                await waitFor(() => c.transport.activeMode === "valkey", "transport on the stream");
                const onC = c.subscribe("branch-a");
                c.bus.emit({ branchId: "branch-a", kind: "client" });
                await waitFor(() => changes(onC).length === 1, "a batch on the stream");
                const token = changes(onC)[0]?.id as string;

                await c.destroy();

                expect(await b.transport.replayAfter(b.cursorOf(token) as string)).toMatchObject({ honoured: true });
            });

            it("a fence that never returns does not hold shutdown past its bound, and nothing is thrown", async () => {
                const c = instance(VALKEY_URL as string, streamKey, { shutdownFenceMs: 300 });
                try {
                    await waitFor(() => c.transport.activeMode === "valkey", "transport on the stream");
                    // As if a hint had been delivered only locally (the transport is on the stream, so set the count directly).
                    (c.transport as unknown as { localHints: number }).localHints = 1;
                    const settle = jest.spyOn(c.transport as unknown as { settle: () => Promise<never> }, "settle").mockImplementation(() => new Promise(() => undefined));
                    const started = Date.now();

                    await expect(c.transport.onModuleDestroy()).resolves.toBeUndefined();

                    expect(Date.now() - started).toBeLessThan(1500);
                    expect(settle).toHaveBeenCalled();
                } finally {
                    await c.destroy();
                }
            });

            it("with Valkey unreachable the shutdown hook still returns within its bound", async () => {
                const c = instance("redis://127.0.0.1:1", `rt-test:${randomBytes(4).toString("hex")}`, { shutdownFenceMs: 500 });
                const onC = c.subscribe("branch-a");
                c.bus.emit({ branchId: "branch-a", kind: "client" });
                await waitFor(() => changes(onC).length === 1, "in-process delivery");
                const started = Date.now();

                await expect(c.destroy()).resolves.toBeUndefined();

                expect(Date.now() - started).toBeLessThan(2500);
            });

            it("a fence overtaken by a local hint on every round stops after the cap, stays in fallback and retries, and recovers once hints stop", async () => {
                const c = instance(VALKEY_URL as string, streamKey);
                try {
                    await waitFor(() => c.transport.activeMode === "valkey", "transport on the stream");
                    const onC = c.subscribe("branch-a");
                    type Settle = (client: Redis, options?: { fence?: boolean }) => Promise<unknown>;
                    const target = c.transport as unknown as { settle: Settle };
                    const realSettle = target.settle.bind(c.transport);
                    let overtake = true;
                    let fences = 0;
                    let attempts = 0;
                    const realRecover = (c.transport as unknown as { recover: () => Promise<void> }).recover.bind(c.transport);
                    const recoverSpy = jest.spyOn(c.transport as unknown as { recover: () => Promise<void> }, "recover").mockImplementation(() => {
                        attempts += 1;
                        return realRecover();
                    });
                    const spy = jest.spyOn(target, "settle").mockImplementation(async (client, options) => {
                        const state = await realSettle(client, options);
                        if (options?.fence) {
                            fences += 1;
                            if (overtake) c.transport.publish({ branchId: "branch-a", entities: ["call"] });
                        }
                        return state;
                    });
                    try {
                        publisherOf(c).disconnect(true);
                        c.bus.emit({ branchId: "branch-a", kind: "document" });
                        // 5 rounds per attempt: two full attempts prove it retries on the normal schedule instead of giving up.
                        await waitFor(() => fences >= 10, "two capped attempts");
                        expect(c.transport.activeMode).toBe("fallback");
                        expect(attempts).toBeGreaterThanOrEqual(2); // each attempt gave up after the cap and the schedule started another

                        overtake = false;
                        await waitFor(() => c.transport.activeMode === "valkey", "the transport to recover once hints stop", 15000);
                        expect(fences).toBeLessThan(20);
                        c.bus.emit({ branchId: "branch-a", kind: "message" });
                        await waitFor(() => changes(onC).some((e) => JSON.stringify(e.data) === JSON.stringify({ entities: ["message"] })), "delivery on the stream again");
                        expect(c.cursorOf(changes(onC).at(-1)?.id)).toMatch(STREAM_CURSOR);
                    } finally {
                        spy.mockRestore();
                        recoverSpy.mockRestore();
                    }
                } finally {
                    await c.destroy();
                }
            });
        });

        describe("fallback intervals of one instance", () => {
            it("an in-process cursor from one fallback interval is refused in a later one (publications between would be skipped); a cursor of the current interval resumes", async () => {
                const user = `rt${randomBytes(4).toString("hex")}`;
                const url = new URL(VALKEY_URL as string);
                url.username = user;
                url.password = "pw";
                const key = `${streamKey}:rings`;
                await admin.call("ACL", "SETUSER", user, "on", ">pw", "~*", "&*", "+@all");
                const c = instance(url.toString(), key);
                try {
                    await waitFor(() => c.transport.activeMode === "valkey", "transport on the stream");
                    const onC = c.subscribe("branch-a");
                    c.bus.emit({ branchId: "branch-a", kind: "client" });
                    await waitFor(() => changes(onC).length === 1, "a batch on the stream");
                    const streamToken = changes(onC)[0]?.id as string;

                    // Interval 1: INFO refused, so everything is delivered in-process.
                    await admin.call("ACL", "SETUSER", user, "-info");
                    await waitFor(() => c.transport.activeMode === "fallback", "the first fallback interval");
                    c.bus.emit({ branchId: "branch-a", kind: "message" });
                    await waitFor(() => changes(onC).length === 2, "in-process delivery in interval 1");
                    const ringOne = changes(onC)[1]?.id as string;
                    expect(c.cursorOf(ringOne)).toMatch(RING_CURSOR);

                    await admin.call("ACL", "SETUSER", user, "+info");
                    await waitFor(() => c.transport.activeMode === "valkey", "the stream path to return");
                    // The cursor taken before interval 1 does not cover its hint, and the retries on the way back did not forget it.
                    expect(await c.transport.replayAfter(c.cursorOf(streamToken) as string)).toEqual({ honoured: false });
                    c.bus.emit({ branchId: "branch-a", kind: "inquiry" });
                    await waitFor(() => changes(onC).length === 3, "a batch published on the stream between the intervals");

                    // Interval 2.
                    await admin.call("ACL", "SETUSER", user, "-info");
                    await waitFor(() => c.transport.activeMode === "fallback", "the second fallback interval");
                    c.bus.emit({ branchId: "branch-a", kind: "document" });
                    await waitFor(() => changes(onC).length === 4, "in-process delivery in interval 2");
                    const ringTwo = changes(onC)[3]?.id as string;
                    c.bus.emit({ branchId: "branch-a", kind: "call" });
                    await waitFor(() => changes(onC).length === 5, "a second in-process batch in interval 2");
                    expect(c.transport.activeMode).toBe("fallback");

                    // Interval 1's cursor skipped the stream publication of `inquiry`: refused.
                    const stale = await reconnect(c, "branch-a", ringOne);
                    expect([stale[0]?.type, stale[0]?.data]).toEqual(["ready", { resumed: false }]);
                    expect(changes(stale)).toEqual([]);
                    // This interval's own cursor is honoured and replays what followed it.
                    const current = await reconnect(c, "branch-a", ringTwo);
                    expect(current[0]?.data).toEqual({ resumed: true });
                    expect(changes(current).map((e) => e.data)).toEqual([{ entities: ["call"] }]);
                } finally {
                    c.destroy();
                    await admin.call("ACL", "DELUSER", user);
                    await admin.del(key, `${key}:incarnation`);
                }
            });
        });
    });

    describe("reader overrunning retention", () => {
        // One atomic script: an own-branch document hint, then 10,200 other-branch batches (the stream trims
        // the hint away), then an own-branch call hint that survives. The reader cannot run in between.
        // The entries carry the stream's own incarnation (`g`), as a writer of ours would stamp them.
        const OVERRUN = `
            local g = redis.call('HGET', KEYS[2], 'inc')
            redis.call('XADD', KEYS[1], '*', 'b', 'branch-a', 'e', '["document"]', 'g', g)
            for i = 1, 10200 do
              redis.call('XADD', KEYS[1], 'MAXLEN', '~', '10000', '*', 'b', 'branch-b', 'e', '["employee"]', 'g', g)
            end
            redis.call('XADD', KEYS[1], 'MAXLEN', '~', '10000', '*', 'b', 'branch-a', 'e', '["call"]', 'g', g)
            return 1
        `;

        it("sends a reset before the surviving batch, never delivers the trimmed hint, and a resume from the post-reset token is honoured", async () => {
            const onB = b.subscribe("branch-a");
            a.bus.emit({ branchId: "branch-a", kind: "client" });
            await waitFor(() => changes(onB).length === 1, "reader is positioned on the stream");
            const messagesBefore = onB.length;

            await admin.eval(OVERRUN, 2, streamKey, `${streamKey}:incarnation`);
            const rows = await admin.xrange(streamKey, "-", "+");
            expect(rows.some(([, fields]) => fields.includes('["document"]'))).toBe(false); // really trimmed away
            await waitFor(() => changes(onB).some((e) => JSON.stringify(e.data) === '{"entities":["call"]}'), "the surviving call batch", 15000);

            const after = onB.slice(messagesBefore);
            const resetIndex = after.findIndex((e) => e.type === "reset");
            const callIndex = after.findIndex((e) => e.type === "entity-changed");
            expect(resetIndex).toBeGreaterThanOrEqual(0);
            expect(resetIndex).toBeLessThan(callIndex); // the client is told before it sees survivors
            expect(after.some((e) => e.type === "entity-changed" && JSON.stringify(e.data).includes("document"))).toBe(false);

            const resetToken = after[resetIndex]?.id as string;
            const callToken = after[callIndex]?.id as string;
            const fromReset = await reconnect(b, "branch-a", resetToken);
            const fromCall = await reconnect(b, "branch-a", callToken);
            expect(fromReset[0]?.data).toEqual({ resumed: true });
            expect(fromCall[0]?.data).toEqual({ resumed: true });
            expect(changes(fromCall)).toHaveLength(0);
        });

        it("a reader that has kept up is not reset by normal trimming", async () => {
            const onB = b.subscribe("branch-a");
            for (let i = 0; i < 3; i += 1) {
                a.bus.emit({ branchId: "branch-a", kind: "client" });
                await waitFor(() => changes(onB).length === i + 1, "batch");
                await pause(30);
            }
            await admin.xtrim(streamKey, "MAXLEN", 1);
            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => changes(onB).length === 4, "batch after the trim");

            expect(onB.filter((e) => e.type === "reset")).toEqual([]);
        });
    });

    it("keeps null, empty-string and real branch ids apart across the stream", async () => {
        const seen: DeliveredBatch[] = [];
        const sub = b.transport.signals$.subscribe((s: TransportSignal) => {
            if (s.type === "batch") seen.push(s);
        });
        try {
            a.bus.emit({ branchId: null, kind: "settings" });
            await waitFor(() => seen.length === 1, "broadcast batch");
            a.bus.emit({ branchId: "", kind: "client" });
            await waitFor(() => seen.length === 2, "empty-branch batch");
            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => seen.length === 3, "scoped batch");

            expect(seen.map((s) => s.branchId)).toEqual([null, "", "branch-a"]);
            // What is physically on the stream: no `b` field for the broadcast.
            const rows = await admin.xrange(streamKey, "-", "+");
            // Every entry also carries the incarnation (`g`) that proves it was written by this transport.
            const g = incarnationOf(b.transport.position());
            expect(rows.map(([, fields]) => fields)).toEqual([
                ["e", '["settings"]', "g", g],
                ["b", "", "e", '["client"]', "g", g],
                ["b", "branch-a", "e", '["message"]', "g", g],
            ]);
        } finally {
            sub.unsubscribe();
        }
    });

    it("skips an entry of ours whose body is malformed instead of delivering or crashing, and keeps reading", async () => {
        const seen: DeliveredBatch[] = [];
        const sub = b.transport.signals$.subscribe((s: TransportSignal) => {
            if (s.type === "batch") seen.push(s);
        });
        try {
            // One batch through the transport first: a stream nobody has written to yet ("origin") that suddenly
            // holds entries is somebody else's doing, so the raw fixtures below only count as ours after this.
            a.bus.emit({ branchId: "branch-a", kind: "call" });
            await waitFor(() => seen.length === 1, "the transport's own batch");
            const g = incarnationOf(b.transport.position());
            await admin.xadd(streamKey, "*", "b", "x", "unexpected", "1", "e", '["client"]', "g", g);
            await admin.xadd(streamKey, "*", "e", '["not-a-kind"]', "g", g);
            a.bus.emit({ branchId: "branch-a", kind: "message" });
            await waitFor(() => seen.length === 2, "the well-formed batch");

            expect(seen[1]).toMatchObject({ branchId: "branch-a", entities: ["message"] });
            expect(incarnationOf(b.transport.position())).toBe(g); // our own bad entries are not a foreign writer
        } finally {
            sub.unsubscribe();
        }
    });

    it("reader reconnects after its connection drops: connections get a reset, then batches flow again", async () => {
        const onB = b.subscribe("branch-a");
        a.bus.emit({ branchId: "branch-a", kind: "client" });
        await waitFor(() => changes(onB).length === 1, "delivery before the drop");

        await admin.call("CLIENT", "KILL", "TYPE", "normal", "SKIPME", "yes"); // drops every transport connection
        const resets = () => onB.filter((e) => e.type === "reset");
        await waitFor(() => resets().length >= 2, "a reset on loss and another on recovery");
        await waitFor(() => a.transport.activeMode === "valkey" && b.transport.activeMode === "valkey", "both back on the stream");

        a.bus.emit({ branchId: "branch-a", kind: "message" });
        await waitFor(() => changes(onB).length === 2, "delivery after the recovery");
        expect(changes(onB)[1]?.data).toEqual({ entities: ["message"] });
        expect(b.cursorOf(changes(onB)[1]?.id)).toMatch(STREAM_CURSOR);
        expect(resets()[0]?.data).toEqual({});
        expect(resets()[0]?.id).toMatch(CLIENT_CURSOR);
    });

    it("an XADD that fails during an outage still reaches local subscribers, then resets, and the stream path resumes", async () => {
        const onA = a.subscribe("branch-a");
        const onB = b.subscribe("branch-a");
        // Drop A's publishing connection and write straight away, before it has reconnected.
        (a.transport as unknown as { publisher: Redis }).publisher.disconnect(true);

        a.bus.emit({ branchId: "branch-a", kind: "client" });
        await waitFor(() => changes(onA).length === 1, "local delivery of the unpublished batch");

        expect(a.cursorOf(changes(onA)[0]?.id)).toMatch(RING_CURSOR);
        expect(onA.some((e) => e.type === "reset")).toBe(true);
        expect(changes(onB)).toHaveLength(0); // never reached the stream, so B cannot have it

        await waitFor(() => a.transport.activeMode === "valkey", "A back on the stream");
        expect(onA.filter((e) => e.type === "reset").length).toBeGreaterThanOrEqual(2);

        // A delivered a hint only locally, so on its way back it fenced: B's reader finds a new generation and tells its
        // connections to start over. Whether B still sees the batch published right after that, or the reset's position
        // already covers it, depends on which of the two it reads first; both are correct, so the check is on what follows.
        a.bus.emit({ branchId: "branch-a", kind: "message" });
        await waitFor(() => changes(onA).length === 2, "delivery on the stream path again");
        expect(a.cursorOf(changes(onA)[1]?.id)).toMatch(STREAM_CURSOR);
        await waitFor(() => onB.some((e) => e.type === "reset"), "B's reset for the new generation");

        a.bus.emit({ branchId: "branch-a", kind: "call" });
        await waitFor(() => changes(onA).length === 3 && JSON.stringify(changes(onB).at(-1)?.data) === JSON.stringify({ entities: ["call"] }), "the next batch on both");
        expect(b.cursorOf(changes(onB).at(-1)?.id)).toBe(a.cursorOf(changes(onA)[2]?.id));
    });

    it("closes its Valkey connections on destroy", async () => {
        const before = Number(/connected_clients:(\d+)/.exec(await admin.info("clients"))?.[1]);
        const extra = instance(VALKEY_URL as string, streamKey);
        await waitFor(() => extra.transport.activeMode === "valkey", "extra transport connected");
        const during = Number(/connected_clients:(\d+)/.exec(await admin.info("clients"))?.[1]);
        expect(during).toBeGreaterThanOrEqual(before + 2); // publisher + reader

        extra.destroy();
        await pause(200);

        const after = Number(/connected_clients:(\d+)/.exec(await admin.info("clients"))?.[1]);
        expect(after).toBe(before);
    });
});
