import { act, renderHook, waitFor } from "@testing-library/react";

import { useGetAuthUser, type AuthUser } from "@/hooks/useGetAuthUser";
import { api } from "@/lib/api/client";

import { LEGACY_RECORD_OPT_OUT } from "../first-allocation-gate";
import { useFirstAllocation, type FirstAllocationSaveToken, type UseFirstAllocationInput } from "../use-first-allocation";

jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: jest.fn() }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));

const get = jest.mocked(api.get);
const useAuth = jest.mocked(useGetAuthUser);
const refetch = jest.fn();
const manager: AuthUser = { id: "user-1", name: "QA-user", branchId: "branch-1", role: "staff", branchRole: "manager" };
const staff = { ...manager, branchRole: "staff" };
const caseId = "18c2f310-a2db-4b42-a681-3f6f26969880";
const primary = { scheduleId: 31, employeeId: 11 };
const summary = { caseId, babyId: null, retired: false, status: "IN_PROGRESS", submittedSessions: 1 };
const record = {
    cases: [summary],
    record: {
        id: caseId,
        status: summary.status,
        sessions: [{
            locked: true, hasMomApproval: true, employeeId: primary.employeeId,
            clientSignedAt: "2026-08-04T00:00:00.000Z", clientSignature: "fixture-signature",
        }],
    },
    assignments: [],
    legacyLinkAssignment: primary,
};
const noRecord = { cases: [], assignments: [], record: null };
const overview = "/admin/service-records/client/523";
const editor = `${overview}/editor?caseId=${caseId}`;
const otherClient = "/admin/service-records/client/524";
const input: UseFirstAllocationInput = {
    clientId: 523, isFirstAllocation: true, draftSignature: "opening-form", voucherType: "A가1",
    allocationVersion: "version-1", providerIds: { 0: 11, 1: 12 }, openingSecondaryProviderId: 12,
    periodChanged: false,
    rows: [{ ordinal: 1, providerSlot: 0, employeeId: 11 }, { ordinal: 2, providerSlot: 0, employeeId: 11 }],
    allocationPayload: {
        fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: 2026,
        providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
        babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 0 }],
    },
};

type AuthQuery = ReturnType<typeof useGetAuthUser>;

function auth(
    data: AuthUser = manager,
    status: AuthQuery["status"] = "success",
    fetchStatus: AuthQuery["fetchStatus"] = "idle",
) {
    const snapshot: Pick<AuthQuery, "data" | "status" | "fetchStatus" | "refetch"> = { data, status, fetchStatus, refetch };
    useAuth.mockReturnValue(snapshot as AuthQuery);
}

type Routes = Partial<Record<string, () => Promise<{ data: unknown }>>>;
const response = (data: unknown) => async () => ({ data });

function route(overrides: Routes = {}) {
    const routes: Routes = {
        [overview]: response(record), [editor]: response(record), [otherClient]: response(noRecord), ...overrides,
    };
    get.mockImplementation(async (url) => {
        const reply = routes[url];
        if (!reply) throw new Error(`Unexpected API call to ${url}`);
        return reply();
    });
}

function deferred() {
    let resolve!: (value: { data: unknown }) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<{ data: unknown }>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function setup(initialProps: UseFirstAllocationInput = input) {
    return renderHook(useFirstAllocation, { initialProps });
}

type Hook = Pick<ReturnType<typeof setup>, "result">;

function view(hook: Hook) { return hook.result.current.gate.view; }
function select(hook: Hook, value: string) { act(() => hook.result.current.select(value)); }
function begin(hook: Hook) {
    let token!: FirstAllocationSaveToken;
    act(() => { token = hook.result.current.beginSave(); });
    return token;
}
function end(hook: Hook, token: FirstAllocationSaveToken) { act(() => hook.result.current.endSave(token)); }
function offer(hook: Hook, token: FirstAllocationSaveToken) { act(() => hook.result.current.offerOptOut(token)); }
function retry(hook: Hook) { act(() => hook.result.current.retry()); }
async function recheck(hook: Hook, token: FirstAllocationSaveToken) {
    let outcome!: Awaited<ReturnType<Hook["result"]["current"]["recheck"]>>;
    await act(async () => { outcome = await hook.result.current.recheck(token); });
    return outcome;
}

async function ready<T extends Hook>(hook: T) {
    await waitFor(() => expect(view(hook)).toMatchObject({ kind: "choice", value: "" }));
    return hook;
}

async function chosen() {
    const hook = await ready(setup());
    select(hook, "1");
    expect(hook.result.current.gate.binding).toEqual({ caseId, babyOrdinal: 1 });
    return hook;
}

async function offered() {
    const hook = await chosen();
    const token = begin(hook);
    offer(hook, token);
    end(hook, token);
    expect(view(hook)).toMatchObject({ canOptOut: true, value: "1" });
    return hook;
}

async function withFailedRecord() {
    route({ [overview]: response({ cases: [] }) });
    const hook = setup();
    await waitFor(() => expect(view(hook)).toEqual({ kind: "failed" }));
    return hook;
}

describe("useFirstAllocation", () => {
    beforeEach(() => {
        get.mockReset();
        refetch.mockReset().mockResolvedValue({});
        auth();
        route();
    });

    it.each(["pending", "fetching", "paused"] as const)("waits without reading when auth is %s", (state) => {
        auth(manager, state === "pending" ? "pending" : "success", state === "pending" ? "idle" : state);
        const hook = setup();
        expect(hook.result.current.gate).toMatchObject({
            view: { kind: "loading" }, hold: "attention", draftKey: null, saveKey: null,
        });
        retry(hook);
        expect(get).not.toHaveBeenCalled();
    });

    it("also holds an apparent non-manager while auth is paused offline", () => {
        auth(staff, "success", "paused");
        const hook = setup();
        expect(hook.result.current.gate).toMatchObject({ view: { kind: "loading" }, hold: "attention" });
        expect(get).not.toHaveBeenCalled();
    });

    it.each([false, true])("never reads or becomes busy for an unkeyed save (first allocation: %s)", async (isFirstAllocation) => {
        if (isFirstAllocation) auth(staff);
        const hook = setup({ ...input, isFirstAllocation });
        expect(hook.result.current.gate).toEqual({
            view: { kind: "none" }, hold: null, optsOut: false, draftKey: null, saveKey: null,
        });
        retry(hook);
        const token = begin(hook);
        expect(hook.result.current.isBusy).toBe(false);
        expect(token.saveKey).toBeNull();
        expect(await recheck(hook, token)).toBe("ok");
        expect(get).not.toHaveBeenCalled();
        expect(refetch).not.toHaveBeenCalled();
    });

    it("refetches auth before any record retry, then reads only after manager authority settles", async () => {
        auth(manager, "error", "idle");
        const hook = setup();
        expect(hook.result.current.gate).toMatchObject({ view: { kind: "failed" }, hold: "attention", draftKey: null, saveKey: null });
        retry(hook);
        expect(refetch).toHaveBeenCalledTimes(1);
        expect(get).not.toHaveBeenCalled();
        auth(manager, "error", "fetching");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });
        expect(get).not.toHaveBeenCalled();
        auth();
        hook.rerender(input);
        await ready(hook);
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("retries a failed record read, showing loading without refetching auth", async () => {
        route({ [overview]: response({ cases: [] }) });
        const hook = setup();
        await waitFor(() => expect(view(hook)).toEqual({ kind: "failed" }));
        const next = deferred();
        route({ [overview]: () => next.promise });
        retry(hook);
        expect(view(hook)).toEqual({ kind: "loading" });
        expect(refetch).not.toHaveBeenCalled();
        await act(async () => { next.resolve({ data: record }); });
        await ready(hook);
        expect(get).toHaveBeenCalledTimes(3);
    });

    it("keeps the failed check after an unchanged authority refetch until an explicit retry", async () => {
        route({ [overview]: async () => { throw new Error("network"); } });
        const hook = setup();
        await waitFor(() => expect(view(hook)).toEqual({ kind: "failed" }));
        auth(manager, "success", "fetching");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });
        auth({ ...manager, name: "Updated name" });
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "failed" });
        expect(get).toHaveBeenCalledTimes(1);
    });

    it("preserves the choice and authority revision across refetch and recovery for the same principal", async () => {
        const hook = await chosen();
        const key = hook.result.current.gate.draftKey;
        const token = begin(hook);
        offer(hook, token);
        end(hook, token);
        auth(manager, "success", "fetching");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });
        expect(hook.result.current.isSaveCurrent(token)).toBe(false);
        auth(manager, "error", "idle");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "failed" });
        auth({ ...manager, name: "Different name" });
        hook.rerender(input);
        expect(view(hook)).toMatchObject({ kind: "choice", value: "1", canOptOut: false });
        expect(hook.result.current.gate.draftKey).toBe(key);
        expect(hook.result.current.isSaveCurrent(token)).toBe(true);
        expect(get).toHaveBeenCalledTimes(2);
    });

    it.each([{ id: "user-2" }, { branchId: "branch-2" }, { branchRole: "admin" }])(
        "restarts and forgets consent when settled authority changes (%o)",
        async (change) => {
            const hook = await chosen();
            const token = begin(hook);
            end(hook, token);
            auth({ ...manager, ...change });
            hook.rerender(input);
            await ready(hook);
            expect(hook.result.current.isSaveCurrent(token)).toBe(false);
            const calls = get.mock.calls.length;
            expect(await recheck(hook, token)).toBe("stale");
            expect(get).toHaveBeenCalledTimes(calls);
            const next = begin(hook);
            expect(next.authority?.revision).toBe((token.authority?.revision ?? 0) + 1);
            expect(calls).toBe(4);
        },
    );

    it("drops a manager's binding on settling as staff and does not read as staff", async () => {
        const hook = await offered();
        auth(staff);
        hook.rerender(input);
        retry(hook);
        expect(hook.result.current.gate).toEqual({ view: { kind: "none" }, hold: null, optsOut: false, draftKey: null, saveKey: null });
        expect(get).toHaveBeenCalledTimes(2);

        auth();
        hook.rerender(input);
        await ready(hook);
        expect(get).toHaveBeenCalledTimes(4);
    });

    it("forgets the choice on an allocation draft-key change even when the old draft is restored", async () => {
        const hook = await offered();
        hook.rerender({ ...input, periodChanged: true });
        expect(hook.result.current.gate).toMatchObject({ hold: "period", view: { value: "", canOptOut: false } });
        hook.rerender(input);
        expect(view(hook)).toMatchObject({ value: "", canOptOut: false });
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("forgets the choice outside first allocation, but reuses the check when the draft becomes first allocation again", async () => {
        const hook = await chosen();
        hook.rerender({ ...input, isFirstAllocation: false });
        expect(hook.result.current.gate.draftKey).toBeNull();
        hook.rerender(input);
        expect(view(hook)).toMatchObject({ value: "" });
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("does not read until the draft becomes first allocation", async () => {
        const hook = setup({ ...input, isFirstAllocation: false });
        expect(get).not.toHaveBeenCalled();
        hook.rerender(input);
        await ready(hook);
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("passes the same signal to both endpoints and ignores a late editor response after a client change", async () => {
        const pendingEditor = deferred();
        route({ [editor]: () => pendingEditor.promise });
        const hook = setup();
        await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
        const signal = get.mock.calls[0][1]?.signal;
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(get.mock.calls[0][0]).toBe(overview);
        expect(get.mock.calls[1]).toEqual([editor, { signal }]);
        expect(view(hook)).toEqual({ kind: "loading" });

        hook.rerender({ ...input, clientId: 524 });
        expect(signal?.aborted).toBe(true);
        await waitFor(() => expect(view(hook)).toEqual({ kind: "none" }));
        const newGate = hook.result.current.gate;
        await act(async () => { pendingEditor.resolve({ data: record }); });
        expect(hook.result.current.gate).toEqual(newGate);
        expect(get).toHaveBeenCalledTimes(3);
    });

    it("aborts a pending read when manager authority changes and ignores its rejection", async () => {
        const pendingOverview = deferred();
        route({ [overview]: () => pendingOverview.promise });
        const hook = setup();
        const signal = get.mock.calls[0][1]?.signal;
        route();
        auth({ ...manager, branchRole: "admin" });
        hook.rerender(input);
        await ready(hook);
        await act(async () => { pendingOverview.reject(new Error("aborted network")); });
        expect(signal?.aborted).toBe(true);
        expect(view(hook)).toMatchObject({ kind: "choice", value: "" });
    });

    it("validates the option values and refuses opting out without an offer", async () => {
        const hook = await chosen();
        for (const value of ["01", "missing", "3", LEGACY_RECORD_OPT_OUT]) select(hook, value);
        expect(view(hook)).toMatchObject({ value: "1", canOptOut: false });
        expect(hook.result.current.gate.optsOut).toBe(false);
    });

    it("clears the refused baby and offer on blank selection, without resurrecting the offer on reselect", async () => {
        const hook = await offered();
        select(hook, "");
        expect(view(hook)).toMatchObject({ value: "", canOptOut: false });
        select(hook, "1");
        expect(view(hook)).toMatchObject({ value: "1", canOptOut: false });
    });

    it("keeps the bound choice when opting out, rebinds it on reselect and withdraws the offer for another baby", async () => {
        const hook = await offered();
        const bindingKey = hook.result.current.gate.saveKey;
        select(hook, LEGACY_RECORD_OPT_OUT);
        expect(view(hook)).toMatchObject({ value: LEGACY_RECORD_OPT_OUT, canOptOut: true });
        expect(hook.result.current.gate).toMatchObject({ optsOut: true, hold: null });
        expect(hook.result.current.gate).not.toHaveProperty("binding");
        expect(hook.result.current.gate.saveKey).not.toBe(bindingKey);
        select(hook, "1");
        expect(hook.result.current.gate.saveKey).toBe(bindingKey);
        expect(view(hook)).toMatchObject({ value: "1", canOptOut: true });
        select(hook, "2");
        expect(view(hook)).toMatchObject({ value: "2", canOptOut: false });
        expect(hook.result.current.gate.binding?.babyOrdinal).toBe(2);
    });

    it("honors a refusal after a wizard step change that leaves the draft signature unchanged", async () => {
        const hook = await ready(renderHook(
            ({ draft }: { draft: UseFirstAllocationInput; step: string }) => useFirstAllocation(draft),
            { initialProps: { draft: input, step: "providers" } },
        ));
        select(hook, "1");
        const token = begin(hook);
        hook.rerender({ draft: input, step: "review" });
        offer(hook, token);
        expect(view(hook)).toMatchObject({ canOptOut: true });
    });

    it("rejects a late offer after an intervening draft signature edit that was restored", async () => {
        const hook = await chosen();
        const token = begin(hook);
        hook.rerender({ ...input, draftSignature: "editing" });
        hook.rerender(input);
        expect(hook.result.current.isSaveCurrent(token)).toBe(true);
        offer(hook, token);
        expect(view(hook)).toMatchObject({ canOptOut: false, value: "1" });
    });

    it("withdraws an already selected opt-out on any draft signature edit", async () => {
        const hook = await offered();
        select(hook, LEGACY_RECORD_OPT_OUT);
        hook.rerender({ ...input, draftSignature: "editing" });
        expect(hook.result.current.gate).toMatchObject({ optsOut: false, binding: { babyOrdinal: 1 } });
        hook.rerender(input);
        expect(view(hook)).toMatchObject({ canOptOut: false, value: "1" });
    });

    it("ignores refusal tokens with no key, a different bound baby, or a previous opt-out", async () => {
        const hook = setup({ ...input, isFirstAllocation: false });
        const unkeyed = begin(hook);
        hook.rerender(input);
        await ready(hook);
        select(hook, "1");
        const bound = begin(hook);
        end(hook, bound);
        select(hook, "2");
        offer(hook, unkeyed);
        offer(hook, bound);
        expect(view(hook)).toMatchObject({ canOptOut: false, value: "2" });

        const second = begin(hook);
        offer(hook, second);
        end(hook, second);
        select(hook, LEGACY_RECORD_OPT_OUT);
        const optedOut = begin(hook);
        offer(hook, optedOut);
        expect(view(hook)).toMatchObject({ canOptOut: true, value: LEGACY_RECORD_OPT_OUT });
    });

    it("ignores select and retry while busy, and only the latest token ends busy", async () => {
        const hook = await chosen();
        const first = begin(hook);
        expect(hook.result.current.isBusy).toBe(true);
        expect(first).toEqual({
            clientId: 523, authority: { userId: "user-1", branchId: "branch-1", managerRole: '["staff","manager"]', revision: 0 },
            saveKey: hook.result.current.gate.saveKey, draftRevision: 0, optsOut: false,
        });
        const latest = begin(hook);
        expect(first).toEqual(latest);
        expect(first).not.toBe(latest);

        select(hook, "2");
        expect(view(hook)).toMatchObject({ value: "1" });
        auth(manager, "error", "idle");
        hook.rerender(input);
        retry(hook);
        expect(refetch).not.toHaveBeenCalled();

        end(hook, first);
        expect(hook.result.current.isBusy).toBe(true);
        end(hook, latest);
        expect(hook.result.current.isBusy).toBe(false);
        retry(hook);
        expect(refetch).toHaveBeenCalledTimes(1);
    });

    it("consumes an opted-out attempt even when it is not the latest, and does not consume on bound attempts", async () => {
        const hook = await offered();
        select(hook, LEGACY_RECORD_OPT_OUT);
        const first = begin(hook);
        const latest = begin(hook);
        end(hook, first);
        expect(hook.result.current.isBusy).toBe(true);
        expect(view(hook)).toMatchObject({ value: "1", canOptOut: false });
        end(hook, latest);
        expect(hook.result.current.isBusy).toBe(false);
    });

    it("does not consume a newer opt-out offer with an older draft revision", async () => {
        const hook = await offered();
        select(hook, LEGACY_RECORD_OPT_OUT);
        const oldOffer = begin(hook);
        end(hook, begin(hook));
        hook.rerender({ ...input, draftSignature: "updated" });
        const newer = begin(hook);
        offer(hook, newer);
        end(hook, newer);
        select(hook, LEGACY_RECORD_OPT_OUT);
        end(hook, oldOffer);
        expect(view(hook)).toMatchObject({ value: LEGACY_RECORD_OPT_OUT, canOptOut: true });
    });

    it("resets busy on a client change and returns stale without a recheck read for the prior client", async () => {
        const hook = await chosen();
        const token = begin(hook);
        hook.rerender({ ...input, clientId: 524 });
        expect(hook.result.current.isBusy).toBe(false);
        await waitFor(() => expect(view(hook)).toEqual({ kind: "none" }));
        expect(await recheck(hook, token)).toBe("stale");
        expect(get).toHaveBeenCalledTimes(3);
    });

    it("keeps a remembered token valid after endSave and a new beginSave, checking fresh without changing the view", async () => {
        const hook = await chosen();
        const token = begin(hook);
        end(hook, token);
        expect(hook.result.current.isSaveCurrent(token)).toBe(true);
        begin(hook);
        expect(hook.result.current.isSaveCurrent(token)).toBe(true);
        const fresh = deferred();
        route({ [editor]: () => fresh.promise });

        const checked = hook.result.current.recheck(token);
        await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
        expect(view(hook)).toMatchObject({ kind: "choice", value: "1" });
        fresh.resolve({ data: structuredRecord() });
        await expect(checked).resolves.toBe("ok");
        expect(view(hook)).toMatchObject({ kind: "choice", value: "1" });
    });

    it("compares authority by value as well as save key", async () => {
        const hook = await chosen();
        const token = begin(hook);
        if (!token.authority) throw new Error("Expected a manager token");
        const equivalent = { ...token, authority: { ...token.authority } };
        const different = { ...equivalent, authority: { ...equivalent.authority, branchId: "other" } };
        expect(hook.result.current.isSaveCurrent(equivalent)).toBe(true);
        expect(hook.result.current.isSaveCurrent(different)).toBe(false);
        expect(await recheck(hook, different)).toBe("stale");
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("rechecks equal data without publishing, and publishes a changed result while clearing consent", async () => {
        const hook = await offered();
        const token = begin(hook);
        expect(await recheck(hook, token)).toBe("ok");
        expect(view(hook)).toMatchObject({ value: "1", canOptOut: true });
        route({ [overview]: response(noRecord) });
        expect(await recheck(hook, token)).toBe("changed");
        expect(view(hook)).toEqual({ kind: "none" });
        expect(hook.result.current.isSaveCurrent(token)).toBe(false);
        expect(get).toHaveBeenCalledTimes(5);
    });

    it("returns changed and clears consent when only the primary schedule changes on recheck", async () => {
        const hook = await offered();
        const token = begin(hook);
        const moved = { ...record, legacyLinkAssignment: { ...primary, scheduleId: primary.scheduleId + 1 } };
        route({ [overview]: response(moved), [editor]: response(moved) });

        expect(await recheck(hook, token)).toBe("changed");
        expect(view(hook)).toMatchObject({ kind: "choice", value: "", canOptOut: false });
        expect(hook.result.current.isSaveCurrent(token)).toBe(false);
    });

    it.each(["network rejection", "malformed result"])("publishes failure and forgets consent across retry after %s", async (failure) => {
        const hook = await offered();
        const token = begin(hook);
        route({
            [overview]: failure === "malformed result" ? response({}) : async () => { throw new Error("network"); },
        });
        expect(await recheck(hook, token)).toBe("changed");
        expect(view(hook)).toEqual({ kind: "failed" });
        expect(hook.result.current.gate.saveKey).not.toBe(token.saveKey);
        end(hook, token);
        route();
        retry(hook);
        await ready(hook);
        expect(view(hook)).toMatchObject({ kind: "choice", value: "", canOptOut: false });
        expect(get).toHaveBeenCalledTimes(5);
    });

    it("clears choice and offer without reading on a save-key-only pre-check mismatch", async () => {
        const hook = await offered();
        const bound = begin(hook);
        end(hook, bound);
        select(hook, LEGACY_RECORD_OPT_OUT);
        expect(hook.result.current.isSaveCurrent(bound)).toBe(false);
        expect(await recheck(hook, bound)).toBe("changed");
        expect(view(hook)).toMatchObject({ kind: "choice", value: "", canOptOut: false });
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("uses the current read generation when overlapping rechecks complete out of order", async () => {
        const hook = await chosen();
        const token = begin(hook);
        const earlier = deferred();
        route({ [overview]: () => earlier.promise });
        const pending = hook.result.current.recheck(token);
        expect(get).toHaveBeenCalledTimes(3);
        route();
        expect(await recheck(hook, token)).toBe("ok");

        await act(async () => {
            earlier.resolve({ data: noRecord });
            expect(await pending).toBe("stale");
        });
        expect(view(hook)).toMatchObject({ kind: "choice", value: "1" });
    });

    it("returns stale and publishes nothing when a client change aborts a recheck", async () => {
        const hook = await chosen();
        const token = begin(hook);
        const pendingEditor = deferred();
        route({ [editor]: () => pendingEditor.promise });
        const checking = hook.result.current.recheck(token);
        await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
        const signal = get.mock.calls[3][1]?.signal;
        hook.rerender({ ...input, clientId: 524 });
        expect(signal?.aborted).toBe(true);
        await act(async () => { pendingEditor.resolve({ data: record }); });
        await expect(checking).resolves.toBe("stale");
        expect(view(hook)).toEqual({ kind: "none" });
    });

    it("returns changed and clears consent if only the save key changes during an equal recheck", async () => {
        const hook = await offered();
        const token = begin(hook);
        const pendingEditor = deferred();
        route({ [editor]: () => pendingEditor.promise });
        const checking = hook.result.current.recheck(token);
        await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
        end(hook, token);
        select(hook, LEGACY_RECORD_OPT_OUT);
        await act(async () => {
            pendingEditor.resolve({ data: record });
            expect(await checking).toBe("changed");
        });
        expect(view(hook)).toMatchObject({ kind: "choice", value: "", canOptOut: false });
    });

    it("tracks mount across StrictMode effect replay and aborts outstanding reads on actual unmount", async () => {
        const first = deferred();
        let started = false;
        route({ [overview]: () => {
            if (started) return Promise.resolve({ data: record });
            started = true;
            return first.promise;
        } });
        const hook = renderHook(useFirstAllocation, { initialProps: input, reactStrictMode: true });
        await ready(hook);
        expect(get.mock.calls[0][1]?.signal?.aborted).toBe(true);
        const token = begin(hook);
        expect(hook.result.current.isSaveCurrent(token)).toBe(true);
        const last = deferred();
        route({ [overview]: () => last.promise });
        const checking = hook.result.current.recheck(token);
        const signal = get.mock.calls.at(-1)?.[1]?.signal;

        hook.unmount();
        expect(signal?.aborted).toBe(true);
        expect(hook.result.current.isSaveCurrent(token)).toBe(false);
        last.reject(new Error("aborted"));
        await expect(checking).resolves.toBe("stale");
        const calls = get.mock.calls.length;
        await expect(hook.result.current.recheck(token)).resolves.toBe("stale");
        expect(get).toHaveBeenCalledTimes(calls);
        first.reject(new Error("aborted by effect replay"));
    });

    it("re-reads a failed record once after one auth retry settles as the same manager", async () => {
        const hook = await withFailedRecord();
        const next = deferred();
        route({ [overview]: () => next.promise });
        auth(manager, "error", "idle");
        hook.rerender(input);
        retry(hook);
        expect(refetch).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledTimes(1);

        auth(manager, "error", "fetching");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });
        expect(get).toHaveBeenCalledTimes(1);

        auth();
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });
        expect(get).toHaveBeenCalledTimes(2);
        await act(async () => { next.resolve({ data: record }); });
        expect(view(hook)).toMatchObject({ kind: "choice", value: "" });
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview, overview, editor]);
    });

    it("keeps a failed check after automatic auth recovery without a retry", async () => {
        const hook = await withFailedRecord();
        auth(manager, "error", "idle");
        hook.rerender(input);
        auth(manager, "error", "fetching");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });

        route();
        auth();
        hook.rerender(input);
        expect(get).toHaveBeenCalledTimes(1);
        expect(refetch).not.toHaveBeenCalled();
        expect(view(hook)).toEqual({ kind: "failed" });
    });

    it("keeps a successful check and choice after an auth retry settles as the same manager", async () => {
        const hook = await chosen();
        auth(manager, "error", "idle");
        hook.rerender(input);
        retry(hook);
        expect(refetch).toHaveBeenCalledTimes(1);
        auth(manager, "error", "fetching");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });

        auth();
        hook.rerender(input);
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview, editor]);
        expect(view(hook)).toMatchObject({ kind: "choice", value: "1" });
    });

    it("does not re-read a failed record when an auth retry settles as staff", async () => {
        const hook = await withFailedRecord();
        auth(manager, "error", "idle");
        hook.rerender(input);
        retry(hook);
        expect(refetch).toHaveBeenCalledTimes(1);
        auth(manager, "error", "fetching");
        hook.rerender(input);
        expect(view(hook)).toEqual({ kind: "loading" });

        auth(staff);
        hook.rerender(input);
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview]);
        expect(view(hook)).toEqual({ kind: "none" });
    });

    it("skips the editor GET for a superseded recheck even when its signal was not aborted", async () => {
        const hook = await chosen();
        const token = begin(hook);
        const earlier = deferred();
        route({ [overview]: () => earlier.promise });
        const pending = hook.result.current.recheck(token);
        const signal = get.mock.calls[2]?.[1]?.signal;
        expect(signal).toBeInstanceOf(AbortSignal);

        route();
        expect(await recheck(hook, token)).toBe("ok");
        await act(async () => {
            earlier.resolve({ data: record });
            expect(await pending).toBe("stale");
        });
        expect(signal?.aborted).toBe(false);
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview, editor, overview, overview, editor]);
    });

    it("ignores a blank selection while auth is refetching without a draft key", async () => {
        const hook = await chosen();
        auth(manager, "success", "fetching");
        hook.rerender(input);
        expect(hook.result.current.gate.draftKey).toBeNull();
        select(hook, "");

        auth();
        hook.rerender(input);
        expect(view(hook)).toMatchObject({ kind: "choice", value: "1" });
    });

    it("does not revive busy when returning to the previous client without ending its save", async () => {
        const hook = await chosen();
        begin(hook);
        expect(hook.result.current.isBusy).toBe(true);

        hook.rerender({ ...input, clientId: 524 });
        expect(hook.result.current.isBusy).toBe(false);
        await waitFor(() => expect(view(hook)).toEqual({ kind: "none" }));

        hook.rerender(input);
        expect(hook.result.current.isBusy).toBe(false);
        await ready(hook);
        expect(hook.result.current.isBusy).toBe(false);
    });

    it("defers a new client's read until refetching auth settles", async () => {
        const hook = await ready(setup());
        const nextClient = { ...input, clientId: 524 };
        auth(manager, "success", "fetching");
        hook.rerender(nextClient);
        expect(view(hook)).toEqual({ kind: "loading" });
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview, editor]);

        auth();
        hook.rerender(nextClient);
        await waitFor(() => expect(view(hook)).toEqual({ kind: "none" }));
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview, editor, otherClient]);
    });

    it("ignores retry of a failed check while auth is refetching", async () => {
        const hook = await withFailedRecord();
        auth(manager, "success", "fetching");
        hook.rerender(input);
        retry(hook);
        expect(view(hook)).toEqual({ kind: "loading" });
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview]);
        expect(refetch).not.toHaveBeenCalled();
    });

    it("allows retry and selection for a new client without ending the previous client's save", async () => {
        const hook = await chosen();
        begin(hook);
        route({ [otherClient]: response({ cases: [] }) });
        hook.rerender({ ...input, clientId: 524 });
        await waitFor(() => expect(view(hook)).toEqual({ kind: "failed" }));

        const otherEditor = `${otherClient}/editor?caseId=${caseId}`;
        route({ [otherClient]: response(record), [otherEditor]: response(record) });
        retry(hook);
        expect(get.mock.calls.map(([url]) => url)).toEqual([overview, editor, otherClient, otherClient]);
        await ready(hook);
        select(hook, "2");
        expect(view(hook)).toMatchObject({ kind: "choice", value: "2" });
    });
});

function structuredRecord() {
    return { ...record, legacyLinkAssignment: { ...primary }, record: { ...record.record } };
}
