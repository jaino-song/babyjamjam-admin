"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
    isClientEndDateChangeDecisionKind,
    type ClientEndDateChangeDecision,
    type ClientEndDateChangePreview,
} from "@babyjamjam/shared/types/service-record";

import { clientsApi } from "@/features/clients/api/clients.api";
import type { Locale } from "@/lib/i18n/translations";
import { describeBlockingReasons } from "../service-record/service-record-schedule-messages";

export interface PendingClientEndDateChange {
    endDate: string;
    answer: ClientEndDateChangePreview;
}

export type EndDateDecision = ClientEndDateChangeDecision & {
    endDate: string;
    sessionCut?: ClientEndDateChangePreview["sessionCut"];
};

interface PreviewInput {
    clientId: number;
    endDate: string;
    expectedEndDate: string | null;
    locale: Locale;
    isCurrent?: () => boolean;
    getConfirmationBlock?: (answer: ClientEndDateChangePreview) => string | undefined;
}

type PreviewResult =
    | { status: "none" }
    | { status: "pending" }
    | { status: "refused"; message: string }
    | { status: "failed"; reason: "preview"; error: unknown }
    | { status: "failed"; reason: "stale"; error: unknown }
    | { status: "superseded" };

export function useClientEndDateChange() {
    const [pending, setPending] = useState<PendingClientEndDateChange | null>(null);
    const [isChecking, setIsChecking] = useState(false);
    const pendingRef = useRef<PendingClientEndDateChange | null>(null);
    const staleRef = useRef<{ decisionKey: string; cause: unknown } | null>(null);
    // Only the request with the current generation may publish an answer or stop the loading state.
    const generation = useRef(0);

    useLayoutEffect(() => () => { generation.current += 1; }, []);

    const updatePending = useCallback((value: PendingClientEndDateChange | null) => {
        pendingRef.current = value;
        setPending(value);
    }, []);

    const request = useCallback(async ({
        clientId, endDate, expectedEndDate, locale, isCurrent, getConfirmationBlock,
    }: PreviewInput): Promise<PreviewResult> => {
        const activeGeneration = ++generation.current;
        const stale = staleRef.current;
        staleRef.current = null;
        updatePending(null);
        setIsChecking(true);

        try {
            const { data: answer } = await clientsApi.previewEndDateChange(clientId, { endDate, expectedEndDate });
            if (generation.current !== activeGeneration) return { status: "superseded" };
            if (isCurrent?.() === false) return { status: "superseded" };
            if (stale && (answer.kind === "NONE" || answer.decisionKey === stale.decisionKey)) {
                return { status: "failed", reason: "stale", error: stale.cause };
            }
            if (answer.kind === "NONE") return { status: "none" };
            if (answer.kind === "REFUSED") {
                if (!answer.refusal) throw new Error("Preview refusal is missing its problem details");
                const { title, detail } = answer.refusal;
                const reasons = answer.preview?.blockingReasons;
                const suffix = reasons?.length ? ` ${describeBlockingReasons(locale, reasons)}` : "";
                return { status: "refused", message: `${title}. ${detail}${suffix}` };
            }

            if (!isClientEndDateChangeDecisionKind(answer.kind) || answer.decisionKey === null) {
                throw new Error("Preview is missing a confirmable decision");
            }
            const blockMessage = getConfirmationBlock?.(answer);
            if (blockMessage) return { status: "refused", message: blockMessage };
            updatePending({ endDate, answer });
            return { status: "pending" };
        } catch (error) {
            if (generation.current !== activeGeneration) return { status: "superseded" };
            if (isCurrent?.() === false) return { status: "superseded" };
            return { status: "failed", reason: "preview", error };
        } finally {
            if (generation.current === activeGeneration) setIsChecking(false);
        }
    }, [updatePending]);

    const takeDecision = useCallback((): EndDateDecision | null => {
        const value = pendingRef.current;
        if (!value) return null;
        updatePending(null);
        const { kind, decisionKey, sessionCut } = value.answer;
        return isClientEndDateChangeDecisionKind(kind) && decisionKey !== null
            ? { kind, decisionKey, endDate: value.endDate, ...(sessionCut && { sessionCut }) }
            : null;
    }, [updatePending]);

    const dismiss = useCallback(() => {
        generation.current += 1;
        updatePending(null);
        setIsChecking(false);
    }, [updatePending]);

    const markStale = useCallback((decisionKey: string, cause: unknown) => {
        staleRef.current = { decisionKey, cause };
    }, []);

    return { pending, isChecking, request, takeDecision, dismiss, markStale };
}
