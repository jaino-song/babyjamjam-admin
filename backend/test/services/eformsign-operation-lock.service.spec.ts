import {
    EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER,
    EformsignOperationAlreadyRunningError,
    EformsignOperationLockService,
    EformsignOperationLockUnavailableError,
} from "infrastructure/locking/eformsign-operation-lock.service";

describe("EformsignOperationLockService", () => {
    it("serializes the same operation key when Valkey is unavailable locally", async () => {
        const service = new EformsignOperationLockService(null);
        let releaseFirst: (() => void) | undefined;
        const blocker = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const first = service.runExclusive("create:branch-1:client-1", async (lease) => {
            expect(lease.isHeld()).toBe(true);
            await blocker;
            return "first";
        });

        await expect(service.runExclusive(
            "create:branch-1:client-1",
            async () => "duplicate",
        )).rejects.toBeInstanceOf(EformsignOperationAlreadyRunningError);

        releaseFirst?.();
        await expect(first).resolves.toBe("first");
        await expect(service.runExclusive(
            "create:branch-1:client-1",
            async () => "next",
        )).resolves.toBe("next");
    });

    it("allows unrelated operation keys to run independently", async () => {
        const service = new EformsignOperationLockService(null);

        await expect(Promise.all([
            service.runExclusive("create:branch-1:client-1", async () => "create"),
            service.runExclusive("finalize:doc-1", async () => "finalize"),
        ])).resolves.toEqual(["create", "finalize"]);
    });

    it("rejects a duplicate operation held by another server", async () => {
        const redis = {
            status: "ready",
            connect: jest.fn(),
            disconnect: jest.fn(),
            set: jest.fn().mockResolvedValue(null),
            get: jest.fn().mockResolvedValue(null),
            eval: jest.fn(),
        };
        const service = new EformsignOperationLockService(redis);

        await expect(service.runExclusive(
            "finalize:doc-1",
            async () => "duplicate",
        )).rejects.toBeInstanceOf(EformsignOperationAlreadyRunningError);
    });

    it("fails closed when the distributed lock cannot be acquired", async () => {
        const redis = {
            status: "ready",
            connect: jest.fn(),
            disconnect: jest.fn(),
            set: jest.fn().mockRejectedValue(new Error("connection reset")),
            get: jest.fn(),
            eval: jest.fn(),
        };
        const service = new EformsignOperationLockService(redis);

        await expect(service.runExclusive(
            "create:branch-1:client-1",
            async () => "unsafe-create",
        )).rejects.toBeInstanceOf(EformsignOperationLockUnavailableError);
    });

    // A finalize waits for a 문서 수정 differently from another finalize, so the refusal names it.
    describe("who holds a taken lock", () => {
        const holderOf = async (service: EformsignOperationLockService) => {
            const error = await service.runExclusive("finalize:doc-1", async () => "duplicate").then(
                () => { throw new Error("expected a refusal"); },
                (caught: unknown) => caught,
            );
            expect(error).toBeInstanceOf(EformsignOperationAlreadyRunningError);
            return (error as EformsignOperationAlreadyRunningError).holder;
        };

        it.each([
            [EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER, EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER],
            [undefined, null],
        ])("reports %s on this server", async (holder, reported) => {
            const service = new EformsignOperationLockService(null);
            let release: () => void = () => undefined;
            const first = service.runExclusive(
                "finalize:doc-1",
                () => new Promise<void>((resolve) => { release = resolve; }),
                holder,
            );

            await expect(holderOf(service)).resolves.toBe(reported);

            release();
            await first;
        });

        const redisHolding = (get: jest.Mock) => ({
            status: "ready",
            connect: jest.fn(),
            disconnect: jest.fn(),
            set: jest.fn().mockResolvedValue(null),
            get,
            eval: jest.fn(),
        });

        it.each([
            ["a tagged token", jest.fn().mockResolvedValue("review-edit:0b7c"), "review-edit"],
            ["an untagged token", jest.fn().mockResolvedValue("0b7c-11aa"), null],
            ["a lock released in between", jest.fn().mockResolvedValue(null), null],
            ["an unreadable lock", jest.fn().mockRejectedValue(new Error("connection reset")), null],
        ])("reads another server's holder from %s", async (_label, get, reported) => {
            await expect(holderOf(new EformsignOperationLockService(redisHolding(get)))).resolves.toBe(reported);
        });

        it("stores the holder in the token it later releases", async () => {
            const redis = redisHolding(jest.fn());
            redis.set.mockResolvedValue("OK");
            redis.eval.mockResolvedValue(1);
            const service = new EformsignOperationLockService(redis);

            await service.runExclusive("finalize:doc-1", async () => "done", EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER);

            const token = redis.set.mock.calls[0]![1] as string;
            expect(token).toMatch(/^review-edit:.+/);
            expect(redis.eval.mock.calls.at(-1)![3]).toBe(token);
        });
    });
});
