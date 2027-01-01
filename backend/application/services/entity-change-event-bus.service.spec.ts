import { EntityChangeEventBus, type EntityChangedEvent } from "./entity-change-event-bus.service";

describe("EntityChangeEventBus", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    function collect(bus: EntityChangeEventBus): EntityChangedEvent[] {
        const events: EntityChangedEvent[] = [];
        bus.events$.subscribe((e) => events.push(e));
        return events;
    }

    it("publishes nothing until the 300ms trailing window elapses, then exactly one event", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        bus.emit({ branchId: "b1", kind: "client" });
        jest.advanceTimersByTime(299);
        expect(events).toEqual([]);

        jest.advanceTimersByTime(1);
        expect(events).toEqual([{ branchId: "b1", entities: ["client"] }]);

        jest.advanceTimersByTime(5000);
        expect(events).toHaveLength(1);
    });

    it("collapses a burst for one branch into one event with the distinct kinds", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        bus.emit({ branchId: "b1", kind: "message" });
        bus.emit({ branchId: "b1", kind: "message" });
        jest.advanceTimersByTime(100);
        bus.emit({ branchId: "b1", kind: "client" });
        bus.emit({ branchId: "b1", kind: "message" });
        bus.emit({ branchId: "b1", kind: "document" });
        jest.advanceTimersByTime(200);

        expect(events).toEqual([{ branchId: "b1", entities: ["message", "client", "document"] }]);
    });

    it("keeps branches (and the null broadcast) in separate batches", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        bus.emit({ branchId: "b1", kind: "client" });
        bus.emit({ branchId: "b2", kind: "employee" });
        bus.emit({ branchId: null, kind: "message" });
        jest.advanceTimersByTime(300);

        expect(events).toEqual(
            expect.arrayContaining([
                { branchId: "b1", entities: ["client"] },
                { branchId: "b2", entities: ["employee"] },
                { branchId: null, entities: ["message"] },
            ]),
        );
        expect(events).toHaveLength(3);
    });

    it("joins a branch's fixed window despite unrelated branch and broadcast hints", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        bus.emit({ branchId: "b1", kind: "client" });
        bus.emit({ branchId: "b2", kind: "document" });
        bus.emit({ branchId: null, kind: "message" });
        jest.advanceTimersByTime(299);
        bus.emitBranchIfUncovered("b1", "document");
        expect(events).toEqual([]);

        jest.advanceTimersByTime(1);
        expect(events).toEqual([
            { branchId: "b1", entities: ["client", "document"] },
            { branchId: "b2", entities: ["document"] },
            { branchId: null, entities: ["message"] },
        ]);
    });

    it("queues a branch hint after the covering broadcast flushes", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        bus.emit({ branchId: null, kind: "document" });
        bus.emitBranchIfUncovered("b1", "document");
        jest.advanceTimersByTime(300);
        expect(events).toEqual([{ branchId: null, entities: ["document"] }]);

        bus.emitBranchIfUncovered("b1", "document");
        jest.advanceTimersByTime(300);
        expect(events).toEqual([
            { branchId: null, entities: ["document"] },
            { branchId: "b1", entities: ["document"] },
        ]);
    });

    it("starts a fresh window after a flush", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        bus.emit({ branchId: "b1", kind: "client" });
        jest.advanceTimersByTime(300);
        bus.emit({ branchId: "b1", kind: "employee" });
        jest.advanceTimersByTime(300);

        expect(events).toEqual([
            { branchId: "b1", entities: ["client"] },
            { branchId: "b1", entities: ["employee"] },
        ]);
    });

    it("honours an injected window", () => {
        const bus = new EntityChangeEventBus(50);
        const events = collect(bus);

        bus.emit({ branchId: "b1", kind: "client" });
        jest.advanceTimersByTime(50);

        expect(events).toHaveLength(1);
    });

    function expectPublishAfter(
        bus: EntityChangeEventBus,
        events: EntityChangedEvent[],
        branchId: string | null,
        windowMs: number,
    ): void {
        const count = events.length;
        bus.emit({ branchId, kind: "client" });
        jest.advanceTimersByTime(windowMs - 1);
        expect(events).toHaveLength(count);

        jest.advanceTimersByTime(1);
        expect(events.slice(count)).toEqual([{ branchId, entities: ["client"] }]);
    }

    function publishShortWindows(
        bus: EntityChangeEventBus,
        events: EntityChangedEvent[],
        { branchId = "b1", count = 8, gapMs = 0, windowMs = 300 }: {
            branchId?: string | null;
            count?: number;
            gapMs?: number;
            windowMs?: number;
        } = {},
    ): void {
        for (let index = 0; index < count; index += 1) {
            if (index > 0) jest.advanceTimersByTime(gapMs);
            expectPublishAfter(bus, events, branchId, windowMs);
        }
    }

    it("opens a fixed 5000ms window after eight short publishes and emits the distinct kinds", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { gapMs: 700 });
        jest.advanceTimersByTime(700);
        bus.emit({ branchId: "b1", kind: "message" });
        jest.advanceTimersByTime(300);
        expect(events).toHaveLength(8);

        bus.emit({ branchId: "b1", kind: "client" });
        bus.emit({ branchId: "b1", kind: "message" });
        jest.advanceTimersByTime(4_699);
        expect(events).toHaveLength(8);

        bus.emit({ branchId: "b1", kind: "document" });
        jest.advanceTimersByTime(1);
        expect(events.slice(8)).toEqual([{ branchId: "b1", entities: ["message", "client", "document"] }]);
    });

    it("opens another long window 2000ms after a write joined the previous long window", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        bus.emit({ branchId: "b1", kind: "client" });
        jest.advanceTimersByTime(3_000);
        bus.emit({ branchId: "b1", kind: "document" });
        jest.advanceTimersByTime(2_000);
        expect(events.slice(8)).toEqual([{ branchId: "b1", entities: ["client", "document"] }]);

        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it("returns to the short window 2001ms after the last write in a long window", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        bus.emit({ branchId: "b1", kind: "client" });
        jest.advanceTimersByTime(3_000);
        bus.emit({ branchId: "b1", kind: "document" });
        jest.advanceTimersByTime(2_000);
        expect(events.slice(8)).toEqual([{ branchId: "b1", entities: ["client", "document"] }]);

        jest.advanceTimersByTime(1);
        expectPublishAfter(bus, events, "b1", 300);
    });

    it("publishes three isolated writes 6500ms apart after 300ms each after reaching the long window", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        expectPublishAfter(bus, events, "b1", 5_000);
        jest.advanceTimersByTime(1_500);
        expectPublishAfter(bus, events, "b1", 300);
        for (let index = 0; index < 2; index += 1) {
            jest.advanceTimersByTime(6_200);
            expectPublishAfter(bus, events, "b1", 300);
        }
    });

    it("opens a long window when the previous window's last write was exactly 0ms ago", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { count: 7 });
        // Register the joining write first so it runs at the same time as, but before, the flush.
        setTimeout(() => bus.emit({ branchId: "b1", kind: "document" }), 300);
        bus.emit({ branchId: "b1", kind: "client" });
        jest.advanceTimersByTime(300);
        expect(events).toHaveLength(8);
        expect(events[7]).toEqual({ branchId: "b1", entities: ["client", "document"] });

        bus.emit({ branchId: "b1", kind: "message" });
        jest.advanceTimersByTime(300);
        expect(events).toHaveLength(8);

        jest.advanceTimersByTime(4_699);
        expect(events).toHaveLength(8);
        jest.advanceTimersByTime(1);
        expect(events).toHaveLength(9);
        expect(events[8]).toEqual({ branchId: "b1", entities: ["message"] });
    });

    it("continues the streak when each window opens exactly 2000ms after the last write", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { gapMs: 1_700 });
        jest.advanceTimersByTime(1_700);
        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it.each([2_001, 2_200])("opens a short window %ims after the last write", (writeGapMs) => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        jest.advanceTimersByTime(writeGapMs - 300);
        expectPublishAfter(bus, events, "b1", 300);
    });

    it("continues the streak 2200ms after a window opens when a write joined it 2000ms ago", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { count: 7 });
        bus.emit({ branchId: "b1", kind: "client" });
        jest.advanceTimersByTime(200);
        bus.emit({ branchId: "b1", kind: "document" });
        jest.advanceTimersByTime(100);
        expect(events.slice(7)).toEqual([{ branchId: "b1", entities: ["client", "document"] }]);

        jest.advanceTimersByTime(1_900);
        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it("starts a fresh streak after a 2001ms gap between two runs of seven short windows", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { count: 7 });
        jest.advanceTimersByTime(1_701);
        publishShortWindows(bus, events, { count: 7 });

        expect(events).toHaveLength(14);
    });

    it("opens the long window only after eight publishes even when short windows carry twenty writes", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        for (let publish = 0; publish < 7; publish += 1) {
            for (let write = 0; write < 20; write += 1) {
                bus.emit({ branchId: "b1", kind: "client" });
            }
            jest.advanceTimersByTime(299);
            expect(events).toHaveLength(publish);

            jest.advanceTimersByTime(1);
            expect(events.slice(publish)).toEqual([{ branchId: "b1", entities: ["client"] }]);
        }

        expectPublishAfter(bus, events, "b1", 300);
        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it("starts a fresh streak when the clock steps backwards", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        jest.setSystemTime(Date.now() - 301);
        publishShortWindows(bus, events);
        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it("publishes another branch and the broadcast after 300ms while b1 has a long window", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        bus.emit({ branchId: "b1", kind: "document" });
        bus.emit({ branchId: "b2", kind: "employee" });
        bus.emit({ branchId: null, kind: "message" });
        jest.advanceTimersByTime(299);
        expect(events).toHaveLength(8);

        jest.advanceTimersByTime(1);
        expect(events.slice(8)).toEqual([
            { branchId: "b2", entities: ["employee"] },
            { branchId: null, entities: ["message"] },
        ]);

        jest.advanceTimersByTime(4_700);
        expect(events.slice(10)).toEqual([{ branchId: "b1", entities: ["document"] }]);
    });

    it("opens a long window for the null broadcast after eight short publishes", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { branchId: null });
        expectPublishAfter(bus, events, null, 5_000);
    });

    it("uses the injected 50ms normal window and the fixed 5000ms long window", () => {
        const bus = new EntityChangeEventBus(50);
        const events = collect(bus);

        publishShortWindows(bus, events, { windowMs: 50 });
        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it("publishes at most 20 hints for 60 writes one second apart and includes the final write within 5000ms", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        for (let index = 0; index < 59; index += 1) {
            bus.emit({ branchId: "b1", kind: "client" });
            jest.advanceTimersByTime(1_000);
        }
        bus.emit({ branchId: "b1", kind: "document" });
        jest.advanceTimersByTime(5_000);

        expect(events.length).toBeLessThanOrEqual(20);
        expect(events[events.length - 1]).toEqual({
            branchId: "b1",
            entities: expect.arrayContaining(["document"]),
        });
    });
});
