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

    it("opens another long window for a write immediately after a long publish", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        expectPublishAfter(bus, events, "b1", 5_000);
        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it("returns to the short window after 2001ms of quiet following a long publish", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        expectPublishAfter(bus, events, "b1", 5_000);
        jest.advanceTimersByTime(2_001);
        expectPublishAfter(bus, events, "b1", 300);
    });

    it("continues the streak when each window opens exactly 2000ms after a publish", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { gapMs: 2_000 });
        jest.advanceTimersByTime(2_000);
        expectPublishAfter(bus, events, "b1", 5_000);
    });

    it("starts a fresh streak after a 2001ms gap between two runs of seven short windows", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events, { count: 7 });
        jest.advanceTimersByTime(2_001);
        publishShortWindows(bus, events, { count: 7 });

        expect(events).toHaveLength(14);
    });

    it("starts a fresh streak when the clock steps backwards", () => {
        const bus = new EntityChangeEventBus();
        const events = collect(bus);

        publishShortWindows(bus, events);
        jest.setSystemTime(Date.now() - 1);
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
