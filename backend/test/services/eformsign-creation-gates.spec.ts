import type { FrameLocator, Locator, Page } from "playwright-core";

import { EformsignIdleCreationGateTimeout, runEformsignCreationGates } from "../../infrastructure/automation/eformsign-creation-gates";

describe("runEformsignCreationGates", () => {
    function visibleLocator(overrides: Partial<Locator> = {}): Locator {
        return {
            isVisible: jest.fn().mockResolvedValue(true),
            isEnabled: jest.fn().mockResolvedValue(true),
            getAttribute: jest.fn().mockResolvedValue(null),
            click: jest.fn().mockResolvedValue(undefined),
            ...overrides,
        } as unknown as Locator;
    }

    function locatorList(items: Locator[]): Locator {
        return {
            count: jest.fn().mockResolvedValue(items.length),
            nth: jest.fn((index: number) => items[index]),
        } as unknown as Locator;
    }

    it.each([
        ["idle", undefined],
        ["confirm", "확인"],
        ["next", "다음"],
        ["start", "입력 시작"],
        ["ambiguous click", "입력 시작"],
        ["callback read failure", undefined],
        ["callback read failure after a successful read", undefined],
    ])("uses the idle proof only without any attempted click or callback read error (%s)", async (scenario, label) => {
        const gate = visibleLocator();
        if (scenario === "ambiguous click") jest.mocked(gate.click).mockRejectedValueOnce(new Error("Timeout"));
        const requestSendDialog = visibleLocator({
            isVisible: jest.fn().mockResolvedValue(false),
            getByRole: jest.fn().mockReturnValue(locatorList([])),
        });
        const frame = {
            locator: jest.fn(selector => selector === "body"
                ? { evaluate: jest.fn().mockResolvedValue({}) } : requestSendDialog),
            getByRole: jest.fn((_role, options) => locatorList(options.name === label ? [gate] : [])),
            getByText: jest.fn().mockReturnValue(locatorList([])),
        } as unknown as FrameLocator;
        let now = Date.now();
        const noCallback = { hasSuccess: false, hasError: false };
        const evaluate = jest.fn().mockResolvedValue(noCallback);
        const waitForTimeout = jest.fn<Promise<void>, [number]>(async () => { now += 71_000; });
        const transientReadFailure = scenario === "callback read failure after a successful read";
        if (scenario === "callback read failure") {
            evaluate.mockRejectedValue(new Error("Execution context lost"));
        }
        if (transientReadFailure) {
            evaluate.mockResolvedValueOnce(noCallback).mockRejectedValueOnce(new Error("Execution context lost"));
            waitForTimeout.mockImplementationOnce(async (delay) => { now += delay; });
        }
        const page = { evaluate, waitForTimeout } as unknown as Page;
        const clock = jest.spyOn(Date, "now").mockImplementation(() => now);
        const beforeGateClick = jest.fn().mockResolvedValue(undefined);
        try {
            const run = runEformsignCreationGates(page, frame, { log: jest.fn() } as unknown as Console, undefined, beforeGateClick);
            if (scenario === "idle") await expect(run).rejects.toBeInstanceOf(EformsignIdleCreationGateTimeout);
            else await expect(run).rejects.not.toBeInstanceOf(EformsignIdleCreationGateTimeout);
            if (transientReadFailure) {
                await expect(run).rejects.toThrow("eformsign gate timed out");
                expect(evaluate).toHaveBeenCalledTimes(2);
            }
            expect(gate.click).toHaveBeenCalledTimes(label ? 1 : 0);
            expect(beforeGateClick).toHaveBeenCalledTimes(label ? 1 : 0);
            if (label) expect(beforeGateClick.mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(gate.click).mock.invocationCallOrder[0]!);
        } finally {
            clock.mockRestore();
        }
    });

    it("stops for iframe fallback after two pre-send click timeouts", async () => {
        const startButton = visibleLocator({
            click: jest.fn().mockRejectedValue(new Error("Timeout 2000ms exceeded")),
        });
        const requestSendDialog = visibleLocator({
            isVisible: jest.fn().mockResolvedValue(false),
            getByRole: jest.fn().mockReturnValue(locatorList([])),
        });
        const body = { evaluate: jest.fn().mockResolvedValue({ visibleButtons: ["입력 시작"] }) };
        const eformsignFrame = {
            locator: jest.fn().mockImplementation((selector: string) =>
                selector === "body" ? body : requestSendDialog,
            ),
            getByRole: jest.fn().mockImplementation(
                (_role: string, options: { name: string }) =>
                    options.name === "입력 시작"
                        ? locatorList([startButton])
                        : locatorList([]),
            ),
            getByText: jest.fn().mockReturnValue(locatorList([])),
        } as unknown as FrameLocator;
        const page = {
            evaluate: jest.fn().mockImplementation((fn: unknown) => {
                const source = String(fn);
                if (source.includes("__eformsignSuccess") && source.includes("__eformsignError")) {
                    return Promise.resolve({ hasSuccess: false, hasError: false });
                }
                if (source.includes("__eformsignSuccess")) return Promise.resolve(false);
                if (source.includes("__eformsignDiagnostics")) {
                    return Promise.resolve({
                        actionPresent: false,
                        actionType: "unknown",
                        actionCode: "unknown",
                        successCountBucket: "0",
                        successCode: "unknown",
                        errorPresent: false,
                        bootErrorPresent: false,
                    });
                }
                return Promise.resolve(undefined);
            }),
            waitForTimeout: jest.fn().mockResolvedValue(undefined),
        } as unknown as Page;

        await expect(runEformsignCreationGates(page, eformsignFrame)).rejects.toThrow(
            "Pre-send eformsign creation click timed out twice; opening iframe fallback",
        );
        expect(startButton.click).toHaveBeenCalledTimes(2);
    });

    it("treats a missing confirmation popup as an ambiguous direct send without clicking twice", async () => {
        const topLevelSendButton = visibleLocator();
        const requestSendDialog = visibleLocator({
            isVisible: jest.fn().mockResolvedValue(false),
            getByRole: jest.fn().mockReturnValue(locatorList([])),
        });
        const eformsignFrame = {
            locator: jest.fn().mockReturnValue(requestSendDialog),
            getByRole: jest.fn().mockImplementation(
                (_role: string, options: { name: string }) =>
                    options.name === "전송"
                        ? locatorList([topLevelSendButton])
                        : locatorList([]),
            ),
            getByText: jest.fn().mockReturnValue(locatorList([])),
        } as unknown as FrameLocator;
        const page = {
            evaluate: jest.fn().mockResolvedValue(false),
            waitForTimeout: jest.fn().mockResolvedValue(undefined),
        } as unknown as Page;
        const onProgress = jest.fn();

        await expect(
            runEformsignCreationGates(page, eformsignFrame, console, onProgress),
        ).resolves.toBe("request-send-attempted");
        expect(topLevelSendButton.click).toHaveBeenCalledTimes(1);
        expect(onProgress.mock.calls.map(([step]) => step)).toEqual(["creating"]);
    });

    it("treats a timed-out popup send click as attempted without clicking twice", async () => {
        const popupSendButton = visibleLocator({
            click: jest
                .fn()
                .mockRejectedValueOnce(new Error("Timeout 2000ms exceeded"))
                .mockResolvedValueOnce(undefined),
        });
        const requestSendDialog = visibleLocator({
            getByRole: jest.fn().mockReturnValue(locatorList([popupSendButton])),
        });
        const frameGetByRole = jest.fn().mockReturnValue(locatorList([]));
        const eformsignFrame = {
            locator: jest.fn().mockReturnValue(requestSendDialog),
            getByRole: frameGetByRole,
        } as unknown as FrameLocator;
        const page = {
            evaluate: jest.fn().mockImplementation((fn: unknown) => {
                const source = String(fn);
                if (source.includes("__eformsignSuccess") && source.includes("__eformsignError")) {
                    return Promise.resolve({ hasSuccess: false, hasError: false });
                }
                if (source.includes("__eformsignSuccess")) return Promise.resolve(false);
                if (source.includes("__eformsignDiagnostics")) return new Promise(() => undefined);
                return Promise.resolve(undefined);
            }),
            waitForTimeout: jest.fn().mockResolvedValue(undefined),
        } as unknown as Page;
        const log = jest.fn();
        const logger = { log } as unknown as Console;

        const result = await runEformsignCreationGates(page, eformsignFrame, logger);

        expect(result).toBe("request-send-attempted");
        expect((eformsignFrame as unknown as { locator: jest.Mock }).locator).toHaveBeenCalledWith(
            "#requestWithInputCommentPopup",
        );
        expect(popupSendButton.click).toHaveBeenCalledTimes(1);
        expect(frameGetByRole).not.toHaveBeenCalledWith("button", { name: "전송" });
        expect(log).toHaveBeenCalledTimes(2);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"action":"send_popup"'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"candidateCount":1'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"selectedIndex":0'));
        expect(log).toHaveBeenCalledWith(
            "[creation-gate] popup 전송 click outcome is ambiguous; reconciling without retry",
        );
    });

    it("records an ambiguous top-level click and advances to popup without retrying it", async () => {
        const topLevelSendButton = visibleLocator({
            click: jest.fn().mockRejectedValue(new Error("Timeout 2000ms exceeded")),
        });
        const popupSendButton = visibleLocator();
        let popupLookupCount = 0;
        const requestSendDialog = visibleLocator({
            isVisible: jest.fn().mockResolvedValue(false),
            getByRole: jest.fn().mockImplementation(() => {
                popupLookupCount += 1;
                return popupLookupCount === 1 ? locatorList([]) : locatorList([popupSendButton]);
            }),
        });
        const eformsignFrame = {
            locator: jest.fn().mockReturnValue(requestSendDialog),
            getByRole: jest.fn().mockImplementation(
                (_role: string, options: { name: string }) =>
                    options.name === "전송" ? locatorList([topLevelSendButton]) : locatorList([]),
            ),
            getByText: jest.fn().mockReturnValue(locatorList([])),
        } as unknown as FrameLocator;
        const page = {
            evaluate: jest.fn().mockImplementation((fn: unknown) => {
                const source = String(fn);
                if (source.includes("__eformsignSuccess") && source.includes("__eformsignError")) {
                    return Promise.resolve({ hasSuccess: false, hasError: false });
                }
                if (source.includes("__eformsignSuccess")) return Promise.resolve(false);
                if (source.includes("__eformsignDiagnostics")) return new Promise(() => undefined);
                return Promise.resolve(undefined);
            }),
            waitForTimeout: jest.fn().mockResolvedValue(undefined),
        } as unknown as Page;
        const log = jest.fn();
        const logger = { log } as unknown as Console;

        const result = await runEformsignCreationGates(page, eformsignFrame, logger);

        expect(result).toBe("request-send-clicked");
        expect(topLevelSendButton.click).toHaveBeenCalledTimes(1);
        expect(popupSendButton.click).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"action":"send_top_level"'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"action":"send_popup"'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"candidateCount":1'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('"selectedIndex":0'));
    });

    it("keeps advancing to popup send when the SDK latches success after top-level send", async () => {
        const popupSendButton = visibleLocator({
            isVisible: jest
                .fn()
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(true),
        });
        const requestSendDialog = visibleLocator({
            isVisible: jest.fn().mockResolvedValue(false),
            getByRole: jest.fn().mockReturnValue(locatorList([popupSendButton])),
        });
        const topLevelSendButton = visibleLocator();
        const frameGetByRole = jest.fn().mockImplementation(
            (_role: string, options: { name: string }) =>
                options.name === "전송"
                    ? locatorList([topLevelSendButton])
                    : locatorList([]),
        );
        const eformsignFrame = {
            locator: jest.fn().mockReturnValue(requestSendDialog),
            getByRole: frameGetByRole,
            getByText: jest.fn().mockReturnValue(locatorList([])),
        } as unknown as FrameLocator;
        let callbackStateReads = 0;
        let successLatchReads = 0;
        const page = {
            evaluate: jest.fn().mockImplementation((fn: unknown) => {
                const source = String(fn);
                if (source.includes("document_id")) return Promise.resolve(false);
                if (source.includes("__eformsignDiagnostics")) {
                    return Promise.resolve({
                        actionPresent: false,
                        actionType: "unknown",
                        actionCode: "unknown",
                        successCountBucket: "0",
                        successCode: "unknown",
                        errorPresent: false,
                        bootErrorPresent: false,
                    });
                }
                if (source.includes("__eformsignSuccess") && source.includes("__eformsignError")) {
                    callbackStateReads += 1;
                    return Promise.resolve({ hasSuccess: callbackStateReads > 1, hasError: false });
                }
                if (source.includes("__eformsignSuccess")) {
                    successLatchReads += 1;
                    return Promise.resolve(successLatchReads > 1);
                }
                return Promise.resolve(undefined);
            }),
            waitForTimeout: jest.fn().mockResolvedValue(undefined),
        } as unknown as Page;
        const log = jest.fn();
        const logger = { log } as unknown as Console;

        const result = await runEformsignCreationGates(page, eformsignFrame, logger);

        expect(result).toBe("request-send-clicked");
        expect(topLevelSendButton.click).toHaveBeenCalledTimes(1);
        expect(popupSendButton.click).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(
            "[creation-gate] ignoring SDK success latched before popup 전송",
        );
    });

    it("accepts a direct-send template only when the terminal callback has a document id", async () => {
        const topLevelSendButton = visibleLocator();
        const requestSendDialog = visibleLocator({
            isVisible: jest.fn().mockResolvedValue(false),
            getByRole: jest.fn().mockReturnValue(locatorList([])),
        });
        const eformsignFrame = {
            locator: jest.fn().mockReturnValue(requestSendDialog),
            getByRole: jest.fn().mockImplementation(
                (_role: string, options: { name: string }) =>
                    options.name === "전송"
                        ? locatorList([topLevelSendButton])
                        : locatorList([]),
            ),
            getByText: jest.fn().mockReturnValue(locatorList([])),
        } as unknown as FrameLocator;
        const page = {
            evaluate: jest.fn()
                .mockResolvedValueOnce({ hasSuccess: false, hasError: false })
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce({
                    actionPresent: false,
                    actionType: "unknown",
                    actionCode: "unknown",
                    successCountBucket: "0",
                    successCode: "unknown",
                    errorPresent: false,
                    bootErrorPresent: false,
                })
                .mockResolvedValueOnce({ hasSuccess: true, hasError: false })
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(true),
            waitForTimeout: jest.fn().mockResolvedValue(undefined),
        } as unknown as Page;

        await expect(runEformsignCreationGates(page, eformsignFrame)).resolves.toBe(
            "success-latched",
        );
        expect(topLevelSendButton.click).toHaveBeenCalledTimes(1);
    });

    it("waits through a disabled top-level send before clicking the dialog send", async () => {
        const topLevelSendButton = visibleLocator({
            isEnabled: jest
                .fn()
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(false),
        });
        const popupSendButton = visibleLocator();
        const requestSendDialog = visibleLocator({
            isVisible: jest
                .fn()
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(true),
            getByRole: jest
                .fn()
                .mockReturnValueOnce(locatorList([]))
                .mockReturnValueOnce(locatorList([]))
                .mockReturnValueOnce(locatorList([popupSendButton])),
        });
        const frameGetByRole = jest.fn().mockImplementation(
            (_role: string, options: { name: string }) =>
                options.name === "전송"
                    ? locatorList([topLevelSendButton])
                    : locatorList([]),
        );
        const eformsignFrame = {
            locator: jest.fn().mockReturnValue(requestSendDialog),
            getByRole: frameGetByRole,
            getByText: jest.fn().mockReturnValue(locatorList([])),
        } as unknown as FrameLocator;
        const page = {
            evaluate: jest
                .fn()
                .mockResolvedValueOnce({ hasSuccess: false, hasError: false })
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce({
                    actionPresent: false,
                    actionType: "unknown",
                    actionCode: "unknown",
                    successCountBucket: "0",
                    successCode: "unknown",
                    errorPresent: false,
                    bootErrorPresent: false,
                })
                .mockResolvedValueOnce({ hasSuccess: false, hasError: false })
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce({ hasSuccess: false, hasError: false })
                .mockResolvedValueOnce(false),
            waitForTimeout: jest.fn().mockResolvedValue(undefined),
        } as unknown as Page;

        await expect(runEformsignCreationGates(page, eformsignFrame)).resolves.toBe(
            "request-send-clicked",
        );
        expect(topLevelSendButton.click).toHaveBeenCalledTimes(1);
        expect(popupSendButton.click).toHaveBeenCalledTimes(1);
        expect(page.waitForTimeout).toHaveBeenNthCalledWith(1, 250);
        expect(page.waitForTimeout).toHaveBeenNthCalledWith(2, 500);
    });

    it("adds a gate snapshot when an SDK error aborts creation", async () => {
        const snapshot = {
            visibleButtonCount: 1,
            guideButtonVisible: false,
            headerButtonVisible: false,
            requestSendDialogVisible: true,
            inputCommentDialogVisible: false,
            anyDialogVisible: true,
        };
        const body = {
            evaluate: jest.fn().mockResolvedValue(snapshot),
        };
        const eformsignFrame = {
            locator: jest.fn().mockImplementation((selector: string) => {
                if (selector === "body") return body;
                return visibleLocator();
            }),
        } as unknown as FrameLocator;
        const page = {
            evaluate: jest.fn().mockResolvedValue({
                hasSuccess: false,
                hasError: true,
                error: { message: "request rejected" },
            }),
        } as unknown as Page;

        await expect(runEformsignCreationGates(page, eformsignFrame)).rejects.toThrow(
            `Snapshot: ${JSON.stringify(snapshot)}`,
        );
        expect(body.evaluate).toHaveBeenCalledWith(
            expect.any(Function),
            expect.objectContaining({
                requestDialogSelector: "#requestWithInputCommentPopup",
            }),
            { timeout: 3_000 },
        );
    });
});
