"use client";

import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import { FormDialogShell } from "@/components/app/ui/FormDialogShell";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { missingSessionApi, type MissingSessionDetails, type MissingSessionPreview } from "@/features/service-records/api/missing-session.api";
import { AdminServiceRecordEditApiError } from "@/features/service-records/types";

import { formatMissingSessionDate, MissingSessionChanges } from "./MissingSessionChanges";
import { ServiceDayCalendar } from "./ServiceDayCalendar";

type MissingSessionDialogProps = {
    "data-component": string;
    clientId: string;
    caseId: string;
    sourceVersion: number;
    triggerRef: RefObject<HTMLButtonElement | null>;
    onClose: () => void;
    onReloadRequired: (message: string) => void;
    onConfirm: (preview: MissingSessionPreview, expectedVersion: number, signal: AbortSignal) => Promise<void>;
};

type Eligibility =
    | { kind: "loading" }
    | { kind: "error"; message: string }
    | { kind: "ready"; details: MissingSessionDetails };

const CONFLICT = "기록이 변경되었거나 지금은 회차를 삽입할 수 없어요. 최신 기록을 불러와 주세요.";

function failureMessage(error: unknown, fallback: string) {
    if (!(error instanceof AdminServiceRecordEditApiError)) return fallback;
    if (error.status === 401) return "로그인이 필요합니다.";
    if (error.status === 403 || error.status === 404) return "이 기록의 누락 회차를 조회하거나 삽입할 권한이 없어요.";
    if (error.status === 409) return "현재 이 기록에 삽입할 수 있는 누락 회차가 없어요.";
    return fallback;
}

function monthIndex(iso: string) {
    return Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
}

function checkPreview(preview: MissingSessionPreview, details: MissingSessionDetails) {
    const suffix = details.sessions.filter((session) => session.sessionIndex >= preview.sessionIndex);
    const moves = new Map(preview.moves.map((move) => [move.from, move]));
    return preview.sessionIndex <= details.totalSessions
        && suffix.some((session) => session.sessionIndex === preview.sessionIndex)
        && moves.size === preview.moves.length && moves.size === suffix.length
        && suffix.every((session) => {
            const move = moves.get(session.sessionIndex);
            return move?.serviceDate === session.serviceDate && move.to === move.from + 1 && move.to <= details.totalSessions;
        });
}

export function MissingSessionDialog({
    "data-component": root, clientId, caseId, sourceVersion, triggerRef, onClose, onReloadRequired, onConfirm,
}: MissingSessionDialogProps) {
    const [eligibility, setEligibility] = useState<Eligibility>({ kind: "loading" });
    const [attempt, setAttempt] = useState(0);
    const [choice, setChoice] = useState<string | null>(null);
    const [month, setMonth] = useState(0);
    const [preview, setPreview] = useState<MissingSessionPreview | null>(null);
    const [action, setAction] = useState<"preview" | "confirm" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const request = useRef<AbortController | null>(null);
    const submitting = useRef(false);
    const previewHeading = useRef<HTMLParagraphElement>(null);
    const returnToPicker = useRef<HTMLButtonElement>(null);
    const returning = useRef(false);
    const onStaleEligibility = useEffectEvent(() => onReloadRequired(CONFLICT));

    useEffect(() => {
        const controller = new AbortController();
        request.current = controller;
        void missingSessionApi.get(clientId, caseId, controller.signal).then((details) => {
            if (controller.signal.aborted) return;
            if (details.expectedVersion !== sourceVersion) {
                onStaleEligibility();
                return;
            }
            const first = details.eligibleDates.toSorted()[0];
            if (first) setMonth(monthIndex(first));
            setEligibility({ kind: "ready", details });
        }).catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                setEligibility({ kind: "error", message: failureMessage(failure, "삽입할 수 있는 날짜를 불러오지 못했어요.") });
            }
        });
        return () => controller.abort();
    }, [clientId, caseId, sourceVersion, attempt]);

    useEffect(() => {
        if (preview) previewHeading.current?.focus();
        else if (returning.current) {
            returning.current = false;
            returnToPicker.current?.focus();
        }
    }, [preview]);

    const details = eligibility.kind === "ready" ? eligibility.details : null;
    const persistedDays = new Map(details?.sessions.map((session) => [session.serviceDate, session]));
    const enabledDates = new Set(details?.eligibleDates.filter((date) => !persistedDays.has(date)));
    const months = [...enabledDates, ...persistedDays.keys()].map(monthIndex);
    const chosenSuffix = choice ? details?.sessions.filter((day) => day.serviceDate > choice) ?? [] : [];
    const chosenIndex = Math.min(...chosenSuffix.map((day) => day.sessionIndex));

    const submit = async () => {
        const signal = request.current?.signal;
        if (!details || !choice || !enabledDates.has(choice) || !signal || signal.aborted || submitting.current) return;
        submitting.current = true;
        setAction(preview ? "confirm" : "preview");
        setError(null);
        try {
            if (preview) {
                await onConfirm(preview, details.expectedVersion, signal);
            } else {
                const result = await missingSessionApi.submit(clientId, caseId, {
                    serviceDate: choice, expectedVersion: details.expectedVersion, confirm: false,
                }, signal);
                if (!signal.aborted) {
                    if (result.sessionIndex === chosenIndex && checkPreview(result, details)) setPreview(result);
                    else onReloadRequired(CONFLICT);
                }
            }
        } catch (failure) {
            if (signal.aborted) return;
            if (failure instanceof AdminServiceRecordEditApiError && failure.status === 409) {
                onReloadRequired(CONFLICT);
            } else if (preview && (!(failure instanceof AdminServiceRecordEditApiError) || failure.status >= 500)) {
                onReloadRequired("삽입 결과를 확인하지 못했어요. 최신 기록에서 결과를 확인해 주세요.");
            } else {
                setPreview(null);
                setError(failureMessage(failure, "변경 내용을 확인하지 못했어요. 다시 시도해 주세요."));
            }
        } finally {
            submitting.current = false;
            if (!signal.aborted) setAction(null);
        }
    };
    const close = () => { if (!submitting.current || !preview) onClose(); };
    const back = () => {
        returning.current = true;
        setPreview(null);
        setError(null);
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
            <FormDialogShell
                data-component={root}
                title={preview ? "누락된 회차를 삽입할까요?" : "누락 회차 삽입"}
                description={preview ? "회차 번호 변경 내용을 확인해 주세요." : "기록이 누락된 서비스 제공일을 선택해 주세요."}
                size="compact"
                mobileSheet
                showCloseButton={action !== "confirm"}
                onCloseAutoFocus={(event) => { event.preventDefault(); triggerRef.current?.focus(); }}
                contentClassName="bg-white px-4 py-4 sm:px-6"
                footerClassName="grid grid-cols-2 gap-2"
                footer={
                    <>
                        <Button type="button" variant="neutral" data-component={`${root}_actions_back`} disabled={action === "confirm"} onClick={preview ? back : close}>
                            {preview ? "이전" : "취소"}
                        </Button>
                        <Button type="button" variant="positive" ref={returnToPicker} data-component={`${root}_actions_confirm`}
                            loading={action !== null} loadingLabel={action === "confirm" ? "삽입 중" : "변경 내용 확인 중"}
                            disabled={!choice || !enabledDates.has(choice)} onClick={() => void submit()}>
                            {preview ? "삽입하기" : "변경 내용 확인"}
                        </Button>
                    </>
                }
            >
                {eligibility.kind === "loading" ? <LoadingState data-component={`${root}_content_loading`} label="삽입 가능한 날짜 불러오는 중" /> : null}
                {eligibility.kind === "error" ? (
                    <div data-component={`${root}_content_load-error`} data-slot="load-error" className="flex flex-col items-start gap-2">
                        <p role="alert" className="text-sm text-v3-burgundy">{eligibility.message}</p>
                        <Button type="button" variant="outline" size="sm" data-component={`${root}_content_load-error_retry`}
                            onClick={() => { setEligibility({ kind: "loading" }); setAttempt(attempt + 1); }}>
                            다시 시도
                        </Button>
                    </div>
                ) : null}
                {details && enabledDates.size === 0 ? (
                    <p data-component={`${root}_content_empty`} role="status" className="text-sm text-v3-text-muted">삽입할 수 있는 누락 회차가 없어요.</p>
                ) : null}
                {details && enabledDates.size > 0 && !preview ? (
                    <>
                        <p data-component={`${root}_content_intro`} className="text-sm text-v3-dark">기록이 누락된 서비스 제공일을 선택해 주세요.</p>
                        <ServiceDayCalendar
                            data-component={`${root}_content_calendar`}
                            variant="missing-session"
                            year={Math.floor(month / 12)}
                            month={month % 12 + 1}
                            canGoPrevious={action === null && month > Math.min(...months)}
                            canGoNext={action === null && month < Math.max(...months)}
                            onPrevious={() => setMonth(month - 1)}
                            onNext={() => setMonth(month + 1)}
                            onSelectDay={(iso) => {
                                if (!submitting.current && enabledDates.has(iso)) {
                                    setChoice(choice === iso ? null : iso);
                                    setError(null);
                                }
                            }}
                            describeDay={(iso) => {
                                const persisted = persistedDays.get(iso);
                                return {
                                    state: persisted?.locked ? "fixed" : !enabledDates.has(iso) ? "unavailable" : iso === choice ? "selected" : "available",
                                    order: persisted?.locked ? persisted.sessionIndex : null,
                                    extra: false,
                                    holiday: false,
                                };
                            }}
                        />
                        <Alert data-component={`${root}_content_selection`} role="status" variant="info">
                            <AlertDescription>
                                {choice ? <><strong>{formatMissingSessionDate(choice)}{Number.isFinite(chosenIndex) ? ` · ${chosenIndex}회차` : ""}</strong><span className="block">이후 기록 {chosenSuffix.length}건의 회차 번호가 바뀝니다.</span></> : "제출된 기록 사이의 빈 날짜만 선택할 수 있어요."}
                            </AlertDescription>
                        </Alert>
                    </>
                ) : null}
                {details && preview ? (
                    <>
                        <p ref={previewHeading} tabIndex={-1} data-component={`${root}_content_intro`} className="text-sm text-v3-dark">
                            <strong>{formatMissingSessionDate(preview.serviceDate)}</strong>에 <strong>{preview.sessionIndex}회차</strong>를 삽입하고
                            이후 기록 {preview.moves.length}건의 회차 번호를 한 칸씩 뒤로 옮깁니다.
                        </p>
                        <MissingSessionChanges data-component={`${root}_content_changes`} insertion={preview} preview />
                        <Alert data-component={`${root}_content_assurance`}>
                            <AlertDescription>기존 제공일, 작성 내용, 산모 서명은 유지됩니다. 계약 회차는 총 {details.totalSessions}회로 동일합니다.</AlertDescription>
                        </Alert>
                    </>
                ) : null}
                {error ? <p data-component={`${root}_content_error`} role="alert" className="text-sm text-v3-burgundy">{error}</p> : null}
            </FormDialogShell>
        </Dialog>
    );
}
