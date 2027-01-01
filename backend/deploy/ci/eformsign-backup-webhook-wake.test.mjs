import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

import { pollReadyEvents } from '../eformsign-backup/ready-events.mjs';
import { createReadyWorkQueue } from '../eformsign-backup/ready-wake.mjs';
import { baseTime, fixture, pair, put, v1 } from './eformsign-backup-ready-event.test.mjs';

const exec = promisify(execFile);

async function eventually(read, description, timeout = 20_000) {
    const deadline = performance.now() + timeout;
    do {
        const value = await read();
        if (value) return value;
        await wait(20);
    } while (performance.now() < deadline);
    assert.fail('Timed out waiting for ' + description);
}

async function bounded(promise, milliseconds) {
    const timer = new AbortController();
    try { return await Promise.race([promise, wait(milliseconds, null, { signal: timer.signal })]); }
    finally { timer.abort(); }
}

function observeDaemon(f, now) {
    const child = f.startWake(now);
    const stopped = once(child, 'close');
    const reports = [];
    const stderr = [];
    const delivered = () => reports.reduce((count, { readyEvents }) => count + (readyEvents?.delivered ?? 0), 0);
    createInterface({ input: child.stdout }).on('line', (line) => reports.push(JSON.parse(line)));
    child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
    return { reports, delivered, async stop({ exitTimeout = 3_000, socketTimeout = 1_000 } = {}) {
        const signalled = child.kill('SIGTERM');
        const exit = await bounded(stopped, exitTimeout);
        if (!exit) {
            child.kill('SIGKILL');
            assert.ok(await bounded(stopped, 2_000), 'could not reap fixture daemon after SIGKILL');
            assert.fail('fixture daemon required SIGKILL after SIGTERM');
        }
        assert.equal(signalled, true, 'fixture daemon exited before SIGTERM');
        assert.deepEqual([...exit, stderr], [0, null, []]);
        await eventually(() => f.wake.connections === 0, 'notification socket close', socketTimeout);
    } };
}

test('the installed daemon renews a quiet stream and shuts down idle on Node without AbortSignal.any', async (t) => {
    const f = await fixture(t, false);
    await appendFile(join(f.root, 'clock.mjs'), `
AbortSignal.any = undefined;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => realSetTimeout(callback, ms === 45_000 ? 400 : ms, ...args);
`);
    const daemon = observeDaemon(f);
    try {
        await eventually(() => f.wake.openings === 2 && f.wake.connections === 1, 'renewed quiet stream', 5_000);
        assert.deepEqual(f.calls, []);
    } finally {
        await daemon.stop();
    }
});

test('the installed daemon turns an in-flight wake into targeted signed-original and raster delivery', async (t) => {
    const f = await fixture(t);
    await appendFile(join(f.root, 'clock.mjs'), '\nAbortSignal.any = undefined;\n');
    const daemon = observeDaemon(f);
    const deliveryTimeout = 60_000;
    const inspection = { timeout: 15_000 };
    let heartbeat;
    let failure;
    try {
        await eventually(() => f.wake.connections === 1, 'notification connection');
        f.wake.send('heartbeat');
        assert.deepEqual(f.calls, []);
        f.wake.send('ready');
        await eventually(async () => {
            const checkpoint = await f.queue().catch((error) => {
                if (error.code !== 'ENOENT') throw error;
            });
            return checkpoint?.watermark === baseTime;
        }, 'startup catch-up checkpoint');
        // Keep the subscribed stream alive while the real tools process both pairs.
        heartbeat = setInterval(() => f.wake.send('heartbeat'), 5_000);
        const alpha = 'First synthetic document';
        const beta = 'Second synthetic document';
        f.targets.set('first', f.target(v1, f.doc('first', [101, 102], { title: alpha })));
        f.targets.set('second', f.target(v1, f.doc('second', [103, 104], { title: beta })));
        f.wake.cutoff = baseTime + 5_000; // The archive clock is behind the database.
        f.event(501, 'first', true, v1, f.wake.cutoff - 1);
        f.wake.afterPage = () => {
            f.wake.afterPage = undefined;
            f.event(502, 'second', true, v1, f.wake.cutoff);
            f.wake.cutoff++;
            f.wake.send('wake');
        };
        f.wake.send('wake');
        await eventually(() => daemon.delivered() >= 1, 'first targeted delivery', deliveryTimeout);
        await eventually(() => daemon.delivered() >= 2, 'both targeted deliveries without a third wake', deliveryTimeout);
        assert.equal(daemon.delivered(), 2);
        await f.checkCopies(pair('기타', alpha), [[101], [102]], inspection);
        await f.checkCopies(pair('기타', beta), [[103], [104]], inspection);
        assert.deepEqual(f.calls.filter(([route]) => route === 'file').map(([, id]) => id),
            ['first-0-101', 'first-1-102', 'second-0-103', 'second-1-104']);
        assert.ok(f.calls.every(([route]) => ['cutoff', 'ready-events', 'ready-documents', 'file'].includes(route)));

        const before = await f.remoteUploads();
        f.event(503, 'second', true, v1, f.wake.cutoff);
        f.wake.cutoff++;
        f.wake.send('wake');
        await eventually(() => daemon.delivered() >= 3, 'duplicate processing', deliveryTimeout);
        assert.equal(daemon.delivered(), 3);
        assert.equal(await f.remoteUploads(), before);
        assert.equal(f.calls.filter(([route]) => route === 'file').length, 4);
        await exec('/usr/bin/flock', ['-n', f.lock, '/usr/bin/true'], inspection);
        assert.equal(f.wake.connections, 1);
        assert.equal(f.wake.openings, 1);
    } catch (error) {
        failure = error;
        throw error;
    } finally {
        clearInterval(heartbeat);
        try {
            await daemon.stop({ exitTimeout: 10_000, socketTimeout: 5_000 });
        } catch (error) {
            if (!failure) throw error;
            t.diagnostic(`Daemon cleanup also failed: ${error}`);
        }
    }
});

test('SIGTERM cancels an active target response and releases the ready holder lock', async (t) => {
    const f = await fixture(t);
    f.event(501, 'held', true, v1);
    let response;
    let closed = false;
    f.wake.holdTarget = (res) => {
        response = res;
        res.writeHead(200, { 'Content-Type': 'application/json' }).flushHeaders();
        res.once('close', () => { closed = true; });
    };
    const daemon = observeDaemon(f);
    try {
        await eventually(() => f.wake.connections === 1, 'notification connection');
        f.wake.send('ready');
        await eventually(() => response, 'target response headers');
        assert.ok((await f.queue()).pending.held);
        await assert.rejects(exec('/usr/bin/flock', ['-n', f.lock, '/usr/bin/true']), { code: 1 });
    } finally {
        await daemon.stop();
    }
    await eventually(() => closed, 'target socket close', 1_000);
    await exec('/usr/bin/flock', ['-n', f.lock, '/usr/bin/true']);
    assert.ok((await f.queue()).pending.held);
});

test('the running holder reaps a slow converter before daily handoff and recovers pending work on restart', async (t) => {
    const f = await fixture(t);
    const handoff = Date.parse('2026-11-24T17:56:00Z');
    const start = handoff - 10_000;
    f.wake.cutoff = start - 1;
    f.event(501, 'slow', true, v1, f.wake.cutoff - 1);
    f.targets.set('slow', f.target(v1, f.doc('slow', [105, 106])));
    const startedPath = join(f.root, 'converter.json');
    const gsBin = join(f.root, 'slow-gs.cjs');
    await put(gsBin, `#!${process.execPath}
const { writeFileSync } = require('node:fs');
process.on('SIGTERM', () => {});
setInterval(() => {}, 1_000);
writeFileSync(${JSON.stringify(startedPath)}, JSON.stringify({ pid: process.pid, holder: process.ppid }));
`, 0o700);
    await f.config({ ...f.settings, gsBin });
    const elapsed = performance.now();
    const daemon = observeDaemon(f, start);
    try {
        await eventually(() => f.wake.connections === 1, 'notification connection');
        f.wake.send('ready');
        const { pid, holder } = await eventually(async () => {
            const bytes = await readFile(startedPath, 'utf8').catch((error) => {
                if (error.code !== 'ENOENT') throw error;
            });
            return bytes && JSON.parse(bytes);
        }, 'slow converter start', 8_000);
        const gone = (id) => {
            try { process.kill(id, 0); return false; }
            catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        };
        try {
            f.wake.disconnect();
            await eventually(() => f.wake.openings === 2, 'reconnected notifications while processing', 3_000);
            assert.equal(gone(pid), false, 'stream disconnect must not interrupt the running holder');
            await assert.rejects(exec('/usr/bin/flock', ['-n', f.lock, '/usr/bin/true']), { code: 1 });
            await eventually(() => gone(pid) && gone(holder), 'converter and holder reap', 10_500 - (performance.now() - elapsed));
            assert.equal(daemon.delivered(), 0);
            await exec('/usr/bin/flock', ['-n', f.lock, '/usr/bin/true']);
            assert.ok((await f.queue()).pending.slow);
        } finally {
            if (!gone(pid)) process.kill(pid, 'SIGKILL');
        }
    } finally {
        await daemon.stop();
    }

    await f.config();
    const recovered = observeDaemon(f, handoff + 6 * 60_000);
    try {
        await eventually(() => f.wake.connections === 1, 'notification connection after restart');
        f.wake.send('ready');
        await eventually(() => recovered.delivered() === 1, 'recovered archive delivery');
        await f.checkCopies(pair('기타', 'Synthetic name'), [[105], [106]]);
        assert.deepEqual((await f.queue()).pending, {});
    } finally {
        await recovered.stop();
    }
});

function fakeClock(start) {
    let now = start;
    const timers = new Map();
    return {
        now: () => now,
        setTimer(callback, delay) {
            const handle = Symbol();
            timers.set(handle, { at: now + delay, callback });
            return handle;
        },
        clearTimer: (handle) => timers.delete(handle),
        get pending() { return timers.size; },
        async advanceTo(end) {
            for (let step = 0; step < 100; step++) {
                const next = [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
                if (!next || next[1].at > end) {
                    now = end;
                    return;
                }
                const [handle, { at, callback }] = next;
                timers.delete(handle);
                now = at;
                await callback();
            }
            assert.fail('excessive ready work timers');
        },
    };
}

test('continues pages and the per-run cap, retries due targets locally, and stays quiet while idle', async (t) => {
    const stateDir = await mkdtemp(join(tmpdir(), 'wake-queue-'));
    t.after(() => rm(stateDir, { recursive: true, force: true }));
    const clock = fakeClock(baseTime);
    const targets = Array.from({ length: 101 }, (_, index) => ({
        id: index + 1, docId: 'fixture-' + index, sourceUpdatedAt: v1, completed: true,
        createdAt: new Date(baseTime - 1).toISOString(),
    }));
    const calls = [];
    const batches = [];
    const queue = createReadyWorkQueue({
        ...clock,
        async work(refresh) {
            const report = await pollReadyEvents({
                stateDir, binding: {}, now: clock.now(), resumeOnly: !refresh,
                refreshUntil: refresh ? () => baseTime : undefined,
                async request(path) {
                    const { searchParams } = new URL(path, 'http://127.0.0.1');
                    const afterId = Number(searchParams.get('afterId'));
                    calls.push(afterId);
                    const items = targets.filter(({ id }) => id > afterId).slice(0, 50);
                    return Response.json({ items, nextCursor: items.length === 50 ? items.at(-1).id : null });
                },
                deliver(docId, expected) {
                    return docId === 'fixture-0' && expected.tries === 0 ? 'pending' : 'delivered';
                },
            });
            batches.push(report);
            return report;
        },
    });
    t.after(() => queue.stop());
    queue.wake();
    await clock.advanceTo(baseTime + 29_999);
    assert.deepEqual(calls, [0, 50, 100]);
    assert.ok(batches.every(({ delivered, retried }) => delivered + retried <= 8));
    assert.equal(batches.reduce((total, { delivered }) => total + delivered, 0), 100);
    assert.equal(batches.at(-1).pending, 1);
    await clock.advanceTo(baseTime + 30_000);
    assert.equal(batches.at(-1).delivered, 1);
    assert.deepEqual(calls, [0, 50, 100]);
    const settled = batches.length;
    await clock.advanceTo(baseTime + 120_000);
    assert.equal(batches.length, settled);
    assert.equal(clock.pending, 0);

    queue.wake();
    await clock.advanceTo(baseTime + 120_000);
    assert.deepEqual(calls, [0, 50, 100, 0, 50]);
    await clock.advanceTo(baseTime + 120_100);
    assert.deepEqual(calls, [0, 50, 100, 0, 50, 100]);
    assert.equal(batches.at(-1).events, 0);
});

test('defers for the daily owner and backs off only while work is outstanding', async (t) => {
    const handoff = Date.parse('2026-11-24T17:56:00Z');
    const release = Date.parse('2026-11-24T18:01:00Z');
    const clock = fakeClock(handoff);
    const attempts = [];
    const queue = createReadyWorkQueue({
        ...clock,
        async work(refresh) {
            attempts.push([clock.now(), refresh]);
            if (attempts.length === 1) throw new Error('fixture flock contention');
            return { startedWindow: true, continueIntake: false, pendingAt: null, intakeFailed: false };
        },
    });
    t.after(() => queue.stop());
    queue.wake();
    await clock.advanceTo(release - 1);
    assert.deepEqual(attempts, []);
    await clock.advanceTo(release + 30_000);
    assert.deepEqual(attempts, [[release, true], [release + 1_000, true]]);
    assert.equal(clock.pending, 0);
});

test('expires an aged retry without rescanning the feed or requesting its target', async (t) => {
    const stateDir = await mkdtemp(join(tmpdir(), 'wake-expiry-'));
    t.after(() => rm(stateDir, { recursive: true, force: true }));
    await put(join(stateDir, 'ready-events.json'), JSON.stringify({
        version: 1, binding: {}, watermark: baseTime, window: null, newest: baseTime, seen: [],
        pending: { stale: { revision: v1, completed: true, at: baseTime, next: baseTime + 30_000, tries: 1 } },
    }));
    let requests = 0;
    const report = await pollReadyEvents({
        stateDir, binding: {}, now: baseTime + 91 * 86_400_000, resumeOnly: true,
        request() { requests++; },
        deliver() { requests++; },
    });
    assert.equal(requests, 0);
    assert.equal(report.expired, 1);
    assert.equal(report.pendingAt, null);
});
