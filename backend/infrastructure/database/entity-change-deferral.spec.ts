import { Logger } from "@nestjs/common";

import type { EntityChangeInput } from "application/services/entity-change-event-bus.service";

import {
    collectDeferredEntityChangeHint,
    deferEntityChangeHints,
    isEntityChangeHintsDeferred,
} from "./entity-change-deferral";

function gate() {
    let release = () => {};
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return { promise, release };
}

describe("deferEntityChangeHints", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("does not collect outside a deferral", () => {
        const bus = { emit: jest.fn() };

        expect(isEntityChangeHintsDeferred()).toBe(false);
        expect(collectDeferredEntityChangeHint(bus, null, "document")).toBe(false);
        expect(bus.emit).not.toHaveBeenCalled();
    });

    it("emits distinct bus, branch and kind combinations in first-collected order after resolution", async () => {
        const emitted: Array<[string, EntityChangeInput]> = [];
        const firstBus = { emit: (input: EntityChangeInput) => { emitted.push(["first", input]); } };
        const secondBus = { emit: (input: EntityChangeInput) => { emitted.push(["second", input]); } };
        const finish = gate();

        const deferred = deferEntityChangeHints(async () => {
            expect(isEntityChangeHintsDeferred()).toBe(true);
            expect([
                collectDeferredEntityChangeHint(firstBus, null, "document"),
                collectDeferredEntityChangeHint(secondBus, null, "document"),
                collectDeferredEntityChangeHint(firstBus, "branch-a", "document"),
                collectDeferredEntityChangeHint(firstBus, null, "client"),
                collectDeferredEntityChangeHint(firstBus, null, "document"),
                collectDeferredEntityChangeHint(secondBus, null, "document"),
            ]).toEqual([true, true, true, true, true, true]);
            await finish.promise;
            expect(emitted).toEqual([]);
        });

        expect(emitted).toEqual([]);
        finish.release();
        await deferred;
        expect(emitted).toEqual([
            ["first", { branchId: null, kind: "document" }],
            ["second", { branchId: null, kind: "document" }],
            ["first", { branchId: "branch-a", kind: "document" }],
            ["first", { branchId: null, kind: "client" }],
        ]);
    });

    it("settles before draining so a hint offered during flush is emitted immediately", async () => {
        const bus = { emit: jest.fn<void, [EntityChangeInput]>() };
        const duringFlush: EntityChangeInput = { branchId: "branch-b", kind: "employee" };
        let collectedDuringFlush: boolean | undefined;
        bus.emit.mockImplementationOnce(() => {
            collectedDuringFlush = collectDeferredEntityChangeHint(bus, duringFlush.branchId, duringFlush.kind);
            if (!collectedDuringFlush) bus.emit(duringFlush);
        });

        await deferEntityChangeHints(async () => {
            expect(collectDeferredEntityChangeHint(bus, null, "document")).toBe(true);
            expect(collectDeferredEntityChangeHint(bus, "branch-a", "client")).toBe(true);
            expect(bus.emit).not.toHaveBeenCalled();
        });

        expect(collectedDuringFlush).toBe(false);
        expect(bus.emit.mock.calls).toEqual([
            [{ branchId: null, kind: "document" }],
            [duringFlush],
            [{ branchId: "branch-a", kind: "client" }],
        ]);
    });

    it("flushes before rethrowing the original error", async () => {
        const bus = { emit: jest.fn() };
        const failure = new Error("page failed");

        await expect(deferEntityChangeHints(async () => {
            expect(collectDeferredEntityChangeHint(bus, null, "document")).toBe(true);
            expect(bus.emit).not.toHaveBeenCalled();
            throw failure;
        })).rejects.toBe(failure);

        expect(bus.emit.mock.calls).toEqual([[{ branchId: null, kind: "document" }]]);
    });

    it.each(["resolves", "rejects"] as const)("continues flushing after an emit fails when fn %s", async (outcome) => {
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const bus = {
            emit: jest.fn().mockImplementationOnce(() => { throw new Error("bus unavailable"); }),
        };
        const failure = new Error("page failed");
        const result = { persisted: 1 };

        const deferred = deferEntityChangeHints(async () => {
            collectDeferredEntityChangeHint(bus, null, "document");
            collectDeferredEntityChangeHint(bus, "branch-a", "client");
            if (outcome === "rejects") throw failure;
            return result;
        });

        if (outcome === "rejects") {
            await expect(deferred).rejects.toBe(failure);
        } else {
            await expect(deferred).resolves.toBe(result);
        }
        expect(bus.emit.mock.calls).toEqual([
            [{ branchId: null, kind: "document" }],
            [{ branchId: "branch-a", kind: "client" }],
        ]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("deferred entity-change emit failed for document: bus unavailable");
    });

    it("joins a nested deferral without flushing until the outer one ends", async () => {
        const bus = { emit: jest.fn() };

        await deferEntityChangeHints(async () => {
            expect(collectDeferredEntityChangeHint(bus, null, "document")).toBe(true);
            await deferEntityChangeHints(async () => {
                expect(isEntityChangeHintsDeferred()).toBe(true);
                expect(collectDeferredEntityChangeHint(bus, null, "document")).toBe(true);
                expect(collectDeferredEntityChangeHint(bus, null, "client")).toBe(true);
            });
            expect(bus.emit).not.toHaveBeenCalled();
            expect(isEntityChangeHintsDeferred()).toBe(true);
        });

        expect(bus.emit.mock.calls).toEqual([
            [{ branchId: null, kind: "document" }],
            [{ branchId: null, kind: "client" }],
        ]);
    });

    it("does not collect interleaved work started outside the deferral", async () => {
        const bus = { emit: jest.fn() };
        const outsideCanRun = gate();
        const outside = (async () => {
            await outsideCanRun.promise;
            expect(isEntityChangeHintsDeferred()).toBe(false);
            expect(collectDeferredEntityChangeHint(bus, null, "client")).toBe(false);
        })();

        await deferEntityChangeHints(async () => {
            expect(collectDeferredEntityChangeHint(bus, null, "document")).toBe(true);
            outsideCanRun.release();
            await outside;
            expect(bus.emit).not.toHaveBeenCalled();
        });

        expect(bus.emit.mock.calls).toEqual([[{ branchId: null, kind: "document" }]]);
    });

    it("does not collect from a detached continuation after the deferral settles", async () => {
        const bus = { emit: jest.fn() };
        const resume = gate();
        const { detached } = await deferEntityChangeHints(async () => {
            const detached = (async () => {
                expect(isEntityChangeHintsDeferred()).toBe(true);
                await resume.promise;
                expect(isEntityChangeHintsDeferred()).toBe(false);
                expect(collectDeferredEntityChangeHint(bus, null, "client")).toBe(false);
            })();
            expect(collectDeferredEntityChangeHint(bus, null, "document")).toBe(true);
            return { detached };
        });

        resume.release();
        await detached;
        expect(bus.emit.mock.calls).toEqual([[{ branchId: null, kind: "document" }]]);
    });
});
