import { EventEmitter } from "events";

import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

import { AgentActionSweepLockService } from "infrastructure/locking/agent-action-sweep-lock.service";

jest.mock("ioredis", () => jest.fn());

function setupClient(status: Redis["status"] = "wait") {
    const client = Object.assign(new EventEmitter(), {
        status,
        connect: jest.fn<Promise<void>, []>(),
        set: jest.fn().mockResolvedValue(null),
        eval: jest.fn().mockResolvedValue(1),
    });
    jest.mocked(Redis).mockImplementation(() => client as unknown as Redis);
    const config = { get: () => "redis://127.0.0.1:6379" } as unknown as ConfigService;
    return { client, service: new AgentActionSweepLockService(config) };
}

function deferredConnect() {
    // The Promise executor assigns both callbacks synchronously.
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((onReady, onError) => {
        resolve = onReady;
        reject = onError;
    });
    return { promise, resolve, reject };
}

describe("AgentActionSweepLockService", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("handles Valkey client error events instead of leaving them unhandled", () => {
        const client = new EventEmitter();
        jest.mocked(Redis).mockImplementation(() => client as unknown as Redis);
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const config = { get: () => "redis://127.0.0.1:6379" } as unknown as ConfigService;

        const service = new AgentActionSweepLockService(config);

        expect(service.isAvailable()).toBe(true);
        expect(client.listenerCount("error")).toBeGreaterThan(0);
        expect(() => client.emit("error", new Error("connect ECONNREFUSED 127.0.0.1:6379"))).not.toThrow();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("connect ECONNREFUSED"));
    });

    it("does not create a client when VALKEY_URL is unset", () => {
        const config = { get: () => undefined } as unknown as ConfigService;

        expect(new AgentActionSweepLockService(config).isAvailable()).toBe(false);
    });

    it("shares one pending cold connection and runs both callers' work", async () => {
        const { client, service } = setupClient();
        const connection = deferredConnect();
        client.connect.mockImplementation(() => {
            client.status = "connecting";
            return connection.promise;
        });
        client.set.mockResolvedValueOnce("OK");
        const firstWork = jest.fn().mockResolvedValue("first");
        const secondWork = jest.fn().mockResolvedValue("second");

        const results = Promise.all([service.runExclusive(firstWork), service.runExclusive(secondWork)]);
        client.status = "ready";
        connection.resolve();

        await expect(results).resolves.toEqual(["first", "second"]);
        expect(client.connect).toHaveBeenCalledTimes(1);
        expect(firstWork).toHaveBeenCalledTimes(1);
        expect(secondWork).toHaveBeenCalledTimes(1);
    });

    it("rejects both callers on failed connect and starts a new connect on a later call", async () => {
        const { client, service } = setupClient();
        const connection = deferredConnect();
        const error = new Error("connection failed");
        client.connect.mockImplementationOnce(() => {
            client.status = "connecting";
            return connection.promise;
        });
        const work = jest.fn().mockResolvedValue("retried");

        const rejections = Promise.all([
            expect(service.runExclusive(work)).rejects.toBe(error),
            expect(service.runExclusive(work)).rejects.toBe(error),
        ]);
        connection.reject(error);
        await rejections;
        expect(work).not.toHaveBeenCalled();
        expect(client.connect).toHaveBeenCalledTimes(1);

        client.status = "wait";
        client.connect.mockImplementationOnce(async () => { client.status = "ready"; });

        await expect(service.runExclusive(work)).resolves.toBe("retried");
        expect(client.connect).toHaveBeenCalledTimes(2);
    });

    it("rejects a connecting client when there is no connect in flight", async () => {
        const { client, service } = setupClient("connecting");
        const work = jest.fn();

        await expect(service.runExclusive(work)).rejects.toThrow("Valkey connection is connecting");
        expect(client.connect).not.toHaveBeenCalled();
        expect(work).not.toHaveBeenCalled();
    });
});
