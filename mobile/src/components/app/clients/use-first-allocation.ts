"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useGetAuthUser, type AuthUser } from "@/hooks/useGetAuthUser";
import { canManageBranch } from "@/lib/auth/branch-role-policy";

import {
    LEGACY_RECORD_OPT_OUT,
    resolveFirstAllocationGate,
    type FirstAllocationAuthority,
    type FirstAllocationCheckState,
    type FirstAllocationChoice,
    type FirstAllocationGate,
    type FirstAllocationGateInput,
    type FirstAllocationOptOut,
    type FirstAllocationRecordResult,
} from "./first-allocation-gate";
import { readFirstAllocationRecord } from "./first-allocation-record";

export type UseFirstAllocationInput = Omit<FirstAllocationGateInput, "auth" | "check" | "choice" | "optOut"> & {
    draftSignature: string;
};

export type FirstAllocationSaveToken = Readonly<{
    clientId: number | null;
    authority: FirstAllocationAuthority | null;
    saveKey: string | null;
    draftRevision: number;
    optsOut: boolean;
}>;

type RecheckResult = "ok" | "changed" | "stale";
type SettledCheck = { status: "success"; result: FirstAllocationRecordResult } | { status: "failed" };

interface FirstAllocationHook {
    gate: FirstAllocationGate;
    select: (value: string) => void;
    retry: () => void;
    beginSave: () => FirstAllocationSaveToken;
    isSaveCurrent: (token: FirstAllocationSaveToken) => boolean;
    recheck: (token: FirstAllocationSaveToken) => Promise<RecheckResult>;
    offerOptOut: (token: FirstAllocationSaveToken) => void;
    endSave: (token: FirstAllocationSaveToken) => void;
    isBusy: boolean;
}

interface Principal {
    userId: string | null;
    branchId: string | null;
    managerRole: string | null;
}

function getPrincipal(user: AuthUser | null | undefined): Principal {
    return {
        userId: user?.id ?? null,
        branchId: user?.branchId ?? null,
        managerRole: user && canManageBranch(user) ? JSON.stringify([user.role, user.branchRole]) : null,
    };
}

function samePrincipal(a: Principal | null, b: Principal | null): boolean {
    return a === b || (a !== null && b !== null &&
        a.userId === b.userId && a.branchId === b.branchId && a.managerRole === b.managerRole);
}

function sameAuthority(a: FirstAllocationAuthority | null, b: FirstAllocationAuthority | null): boolean {
    return a === b || (a !== null && b !== null && a.revision === b.revision && samePrincipal(a, b));
}

function sameRecord(a: FirstAllocationRecordResult, b: FirstAllocationRecordResult): boolean {
    return a === b || (a !== null && b !== null && a.caseId === b.caseId &&
        a.currentPrimary?.employeeId === b.currentPrimary?.employeeId &&
        a.currentPrimary?.scheduleId === b.currentPrimary?.scheduleId);
}

const LOADING: FirstAllocationCheckState = { status: "loading" };
type Offer = FirstAllocationOptOut & { draftRevision: number };

interface CommittedDraft {
    clientId: number | null;
    authority: FirstAllocationAuthority | null;
    scopeKey: string;
    draftRevision: number;
    canRead: boolean;
    isFirstAllocation: boolean;
    authFailed: boolean;
    refetchAuth: ReturnType<typeof useGetAuthUser>["refetch"];
    gate: FirstAllocationGate;
    check: FirstAllocationCheckState;
    choice: FirstAllocationChoice | null;
}

function inScope(draft: CommittedDraft, token: FirstAllocationSaveToken): boolean {
    return token.clientId === draft.clientId && sameAuthority(token.authority, draft.authority);
}

export function useFirstAllocation(input: UseFirstAllocationInput): FirstAllocationHook {
    const { clientId, draftSignature, isFirstAllocation } = input;
    const { data: user, status, fetchStatus, refetch: refetchAuth } = useGetAuthUser();
    const settled = status === "success" && fetchStatus === "idle";
    const authFailed = status === "error" && fetchStatus === "idle";

    // Keep the checked scope through transient auth states. The gate still blocks while auth is unsettled.
    const principal = settled ? getPrincipal(user) : null;
    const [seenAuthority, setSeenAuthority] = useState({ principal, revision: 0 });
    if (principal && !samePrincipal(principal, seenAuthority.principal)) {
        setSeenAuthority({ principal, revision: seenAuthority.revision + 1 });
    }
    const previousPrincipal = seenAuthority.principal;
    const authority: FirstAllocationAuthority | null =
        previousPrincipal?.managerRole != null && previousPrincipal.userId !== null
            ? { branchId: previousPrincipal.branchId, userId: previousPrincipal.userId,
                managerRole: previousPrincipal.managerRole, revision: seenAuthority.revision }
            : null;
    const scopeKey = JSON.stringify([clientId, authority]);
    const canRead = isFirstAllocation && settled && authority !== null && clientId !== null;

    const [seenDraft, setSeenDraft] = useState({ signature: draftSignature, revision: 0 });
    if (draftSignature !== seenDraft.signature) {
        setSeenDraft({ signature: draftSignature, revision: seenDraft.revision + 1 });
    }
    const draftRevision = seenDraft.revision;

    const [checked, setChecked] = useState({ scopeKey, check: LOADING });
    const check = checked.scopeKey === scopeKey ? checked.check : LOADING;
    if (checked.scopeKey !== scopeKey) setChecked({ scopeKey, check: LOADING });

    const [choice, setChoice] = useState<FirstAllocationChoice | null>(null);
    const [optOut, setOptOut] = useState<Offer | null>(null);
    const gate = resolveFirstAllocationGate({
        ...input,
        auth: { status, fetchStatus, authority: settled ? authority : null },
        check,
        choice,
        optOut: optOut?.draftRevision === draftRevision ? optOut : null,
    });

    // Forget consent on the first mismatch, not just while the new draft is displayed.
    const forgetChoice = choice !== null && (gate.draftKey === null
        ? !isFirstAllocation || settled
        : choice.key !== gate.draftKey);
    if (forgetChoice) setChoice(null);
    if (optOut && (gate.view.kind !== "choice" || !gate.view.canOptOut)) setOptOut(null);

    const [busyToken, setBusyToken] = useState<FirstAllocationSaveToken | null>(null);
    if (busyToken && busyToken.clientId !== clientId) setBusyToken(null);

    const mounted = useRef(false);
    const committed = useRef<CommittedDraft | null>(null);
    const generation = useRef(0);
    const controllers = useRef(new Set<AbortController>());
    const initialStarted = useRef(false);
    const latestToken = useRef<FirstAllocationSaveToken | null>(null);

    const invalidateReads = useCallback(() => {
        generation.current += 1;
        initialStarted.current = false;
        for (const controller of controllers.current) controller.abort();
        controllers.current.clear();
    }, []);

    useLayoutEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            invalidateReads();
        };
    }, [invalidateReads]);

    useLayoutEffect(() => {
        if (committed.current?.scopeKey !== scopeKey) invalidateReads();
        if (committed.current?.clientId !== clientId) latestToken.current = null;
        committed.current = { clientId, authority, scopeKey, draftRevision, canRead, isFirstAllocation, authFailed,
            refetchAuth, gate, check, choice };
    });

    const readRecord = useCallback(async (
        draft: CommittedDraft,
        publish: (outcome: SettledCheck, now: CommittedDraft) => "ok" | "changed",
    ): Promise<RecheckResult> => {
        if (draft.clientId === null) return "stale";
        const controller = new AbortController();
        controllers.current.add(controller);
        // A newer read supersedes older results independently of the save token's identity.
        const activeGeneration = ++generation.current;
        const currentScope = () => {
            const now = committed.current;
            return mounted.current && now && !controller.signal.aborted &&
                generation.current === activeGeneration && now.clientId === draft.clientId &&
                sameAuthority(now.authority, draft.authority) ? now : null;
        };

        let outcome: SettledCheck;
        try {
            const result = await readFirstAllocationRecord(draft.clientId, () => {
                if (!currentScope()) throw new Error("First allocation scope changed");
            }, controller.signal);
            outcome = { status: "success", result };
        } catch (error) {
            if (!currentScope() || (error instanceof Error && error.name === "AbortError")) return "stale";
            outcome = { status: "failed" };
        } finally {
            controllers.current.delete(controller);
        }
        const now = currentScope();
        return now ? publish(outcome, now) : "stale";
    }, []);

    const startInitialRead = useCallback((draft: CommittedDraft) => {
        initialStarted.current = true;
        void readRecord(draft, (next) => {
            setChecked({ scopeKey: draft.scopeKey, check: next });
            return "ok";
        });
    }, [readRecord]);

    useEffect(() => {
        const draft = committed.current;
        if (canRead && draft?.scopeKey === scopeKey && !initialStarted.current) startInitialRead(draft);
    }, [canRead, scopeKey, startInitialRead]);

    const retry = useCallback(() => {
        const draft = committed.current;
        if (!mounted.current || !draft?.isFirstAllocation || latestToken.current?.saveKey != null) return;
        if (draft.authFailed) {
            if (draft.check.status === "failed") {
                // Only an explicit retry re-arms a failed read for the next settled auth state.
                setChecked({ scopeKey: draft.scopeKey, check: LOADING });
                initialStarted.current = false;
            }
            void draft.refetchAuth();
        } else if (draft.canRead && draft.check.status === "failed") {
            setChecked({ scopeKey: draft.scopeKey, check: LOADING });
            startInitialRead(draft);
        }
    }, [startInitialRead]);

    const select = useCallback((value: string) => {
        const draft = committed.current;
        if (!mounted.current || !draft || latestToken.current?.saveKey != null) return;
        const { gate, choice } = draft;
        if (gate.draftKey === null) return;
        if (value === "") {
            setChoice(null);
            setOptOut(null);
            return;
        }
        if (gate.view.kind !== "choice") return;
        if (value === LEGACY_RECORD_OPT_OUT) {
            if (!gate.view.canOptOut || !choice) return;
            setOptOut({ key: gate.draftKey, ordinal: choice.ordinal, selected: true, draftRevision: draft.draftRevision });
            return;
        }
        if (!gate.view.options.some((option) => option.value === value)) return;
        const ordinal = Number(value);
        setChoice({ key: gate.draftKey, ordinal });
        setOptOut((current) => current?.ordinal === ordinal ? { ...current, selected: false } : null);
    }, []);

    const beginSave = useCallback((): FirstAllocationSaveToken => {
        const draft = committed.current;
        const token = {
            clientId: draft?.clientId ?? null,
            authority: draft?.authority ?? null,
            saveKey: draft?.gate.saveKey ?? null,
            draftRevision: draft?.draftRevision ?? 0,
            optsOut: draft?.gate.optsOut ?? false,
        };
        if (mounted.current) {
            latestToken.current = token;
            setBusyToken(token.saveKey === null ? null : token);
        }
        return token;
    }, []);

    const isSaveCurrent = useCallback((token: FirstAllocationSaveToken) => {
        const draft = committed.current;
        return mounted.current && draft !== null && inScope(draft, token) && token.saveKey === draft.gate.saveKey;
    }, []);

    const recheck = useCallback(async (token: FirstAllocationSaveToken): Promise<RecheckResult> => {
        if (token.saveKey === null) return "ok";
        const draft = committed.current;
        if (!mounted.current || !draft || !inScope(draft, token)) return "stale";
        if (token.saveKey !== draft.gate.saveKey) {
            setChoice(null);
            setOptOut(null);
            return "changed";
        }
        return readRecord(draft, (outcome, now) => {
            const unchanged = outcome.status === "success" && draft.check.status === "success" &&
                sameRecord(outcome.result, draft.check.result);
            if (unchanged && isSaveCurrent(token)) return "ok";
            if (!unchanged) setChecked({ scopeKey: now.scopeKey, check: outcome });
            setChoice(null);
            setOptOut(null);
            return "changed";
        });
    }, [isSaveCurrent, readRecord]);

    const offerOptOut = useCallback((token: FirstAllocationSaveToken) => {
        const draft = committed.current;
        if (!draft || token.optsOut || token.saveKey === null || !isSaveCurrent(token) ||
            token.draftRevision !== draft.draftRevision) return;
        const { binding, draftKey } = draft.gate;
        if (binding && draftKey !== null) {
            setOptOut({ key: draftKey, ordinal: binding.babyOrdinal, selected: false, draftRevision: draft.draftRevision });
        }
    }, [isSaveCurrent]);

    const endSave = useCallback((token: FirstAllocationSaveToken) => {
        if (!mounted.current) return;
        if (token.optsOut) {
            setOptOut((current) => current && token.draftRevision === current.draftRevision &&
                token.saveKey === `${current.key}:${LEGACY_RECORD_OPT_OUT}` ? null : current);
        }
        if (latestToken.current === token) {
            latestToken.current = null;
            setBusyToken(null);
        }
    }, []);

    return { gate, select, retry, beginSave, isSaveCurrent, recheck, offerOptOut, endSave,
        isBusy: busyToken !== null && busyToken.clientId === clientId };
}
