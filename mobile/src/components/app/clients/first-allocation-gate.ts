import type { NormalizedApiError } from "@babyjamjam/shared/errors/problem-details";

import type { ClientAllocationWrite } from "@/lib/client/types";

import { clientProviderLabel, clientRecordRankLabel, type ClientBabyRow, type ClientProviderIds } from "./client-baby-allocation";
import { hasServicePeriodChange, type ClientUpdateFormFields } from "./client-update-payload";
import type { FirstAllocationRecordResult } from "./first-allocation-record";

export type { FirstAllocationRecord, FirstAllocationRecordResult } from "./first-allocation-record";

export const LEGACY_RECORD_FIELD_ID = "legacy-record-baby";
export const LEGACY_RECORD_OPT_OUT = "leave-unlinked";
export const LEGACY_RECORD_FIELD_LABEL = "기존 제공기록지를 이어 쓸 아기";
export const LEGACY_RECORD_VALIDATION_MESSAGE = "아기를 선택해 주세요";
export const LEGACY_PERIOD_UNCHANGED_MESSAGE = "기존 기록지는 서비스 기간, 상태, 서비스 요일을 유지한 상태에서 연결할 수 있어요.";
export const LEGACY_RECORD_CHANGED_MESSAGE = "기존 제공기록지나 배정이 바뀌었어요. 연결할 아기를 다시 확인해 주세요.";

export type FirstAllocationView =
    | { kind: "none" } | { kind: "loading" } | { kind: "failed" } | { kind: "unlinked" }
    | { kind: "no-option"; reason: "primary-required" | "secondary-unchanged" }
    | { kind: "choice"; options: { value: string; label: string }[]; value: string; canOptOut: boolean };

export interface FirstAllocationGate {
    view: FirstAllocationView;
    hold: null | "period" | "attention";
    binding?: { caseId: string; babyOrdinal: number };
    optsOut: boolean;
    draftKey: string | null;
    saveKey: string | null;
}

export interface FirstAllocationAuthority {
    branchId: string | null;
    userId: string;
    /** Identity of the user's global and selected-branch roles, not just canManageBranch. */
    managerRole: string;
    revision: number;
}

export interface FirstAllocationAuthState {
    status: "pending" | "error" | "success";
    fetchStatus: "idle" | "fetching" | "paused";
    /** Null for a non-manager. Ignored until auth settles successfully. */
    authority: FirstAllocationAuthority | null;
}

export type FirstAllocationCheckState =
    | { status: "loading" | "failed"; result?: FirstAllocationRecordResult }
    | { status: "success"; result: FirstAllocationRecordResult };

export interface FirstAllocationChoice {
    key: string;
    ordinal: number;
}

export interface FirstAllocationOptOut {
    key: string;
    ordinal: number;
    selected: boolean;
}

export interface FirstAllocationGateInput {
    isFirstAllocation: boolean;
    clientId: number | null;
    auth: FirstAllocationAuthState;
    check: FirstAllocationCheckState;
    allocationVersion: string | undefined;
    voucherType: string | null | undefined;
    providerIds: Pick<ClientProviderIds, 0 | 1>;
    openingSecondaryProviderId: number | null | undefined;
    periodChanged: boolean;
    rows: readonly Pick<ClientBabyRow, "ordinal" | "providerSlot" | "employeeId">[];
    allocationPayload: ClientAllocationWrite | undefined;
    /** Clear on the first draft key mismatch so restoring a draft cannot restore an old choice. */
    choice: FirstAllocationChoice | null;
    /** Supply only for a refusal of the still-current draft. Retain the refused choice when selected. */
    optOut: FirstAllocationOptOut | null;
}

export function resolveFirstAllocationGate(input: FirstAllocationGateInput): FirstAllocationGate {
    const { auth, check, choice, optOut, providerIds } = input;
    const inactive: FirstAllocationGate = { view: { kind: "none" }, hold: null, optsOut: false, draftKey: null, saveKey: null };
    if (!input.isFirstAllocation) return inactive;
    if (auth.status === "error" && auth.fetchStatus === "idle") {
        return { ...inactive, view: { kind: "failed" }, hold: "attention" };
    }
    if (auth.status !== "success" || auth.fetchStatus !== "idle") {
        return { ...inactive, view: { kind: "loading" }, hold: "attention" };
    }
    if (!auth.authority) return inactive;

    const { branchId, userId, managerRole, revision } = auth.authority;
    const checkedRecord = check.result ?? null;
    const primary = checkedRecord?.currentPrimary;
    const periodChanged = Boolean(primary && input.periodChanged);
    const draftKey = JSON.stringify([
        input.clientId, branchId, userId, managerRole, revision, input.allocationVersion,
        input.voucherType, periodChanged, checkedRecord, input.allocationPayload,
    ]);
    const secondaryChanged = providerIds[1] !== input.openingSecondaryProviderId;
    const options = primary?.employeeId === providerIds[0] && !secondaryChanged
        ? input.rows.flatMap((row, index) => row.providerSlot === 0 && row.employeeId === providerIds[0]
            ? [{ value: String(row.ordinal), label: `${clientRecordRankLabel(index + 1)} · ${clientProviderLabel(0)}` }]
            : [])
        : [];
    const boundOrdinal = choice?.key === draftKey && options.some(({ value }) => value === String(choice.ordinal))
        ? choice.ordinal : undefined;
    const canOptOut = check.status === "success" && !periodChanged && boundOrdinal !== undefined
        && optOut?.key === draftKey && optOut.ordinal === boundOrdinal;
    const optsOut = canOptOut && optOut.selected;
    const binding = !optsOut && checkedRecord && boundOrdinal !== undefined
        ? { caseId: checkedRecord.caseId, babyOrdinal: boundOrdinal }
        : undefined;
    const saveKey = `${draftKey}:${optsOut ? LEGACY_RECORD_OPT_OUT : binding?.babyOrdinal ?? ""}`;

    if (check.status !== "success") {
        return { view: { kind: check.status }, hold: "attention", optsOut: false, draftKey, saveKey };
    }

    const view: FirstAllocationView = !checkedRecord ? { kind: "none" }
        : !primary ? { kind: "unlinked" }
        : options.length === 0 ? { kind: "no-option", reason: secondaryChanged ? "secondary-unchanged" : "primary-required" }
        : { kind: "choice", options, value: optsOut ? LEGACY_RECORD_OPT_OUT : String(boundOrdinal ?? ""), canOptOut };
    const hold = periodChanged ? "period" : primary && !binding && !optsOut ? "attention" : null;
    return { view, hold, ...(binding ? { binding } : {}), optsOut, draftKey, saveKey };
}

export function hasLegacyLinkPeriodChange(opening: ClientUpdateFormFields, current: ClientUpdateFormFields): boolean {
    return hasServicePeriodChange(opening, current) || opening.serviceStatus !== current.serviceStatus ||
        opening.allowSaturdayService !== current.allowSaturdayService ||
        opening.allowSundayService !== current.allowSundayService ||
        opening.allowHolidayService !== current.allowHolidayService;
}

export function isDefiniteLegacyBindingRejection(normalized: NormalizedApiError): boolean {
    const errors = normalized.problem?.errors ?? [];
    return normalized.problem?.status === 409 &&
        !errors.some(({ pointer }) => pointer === "/expectedAllocationVersion") &&
        !normalized.canceled && normalized.outcome !== "UNKNOWN" && normalized.outcome !== "PARTIALLY_APPLIED" &&
        normalized.recovery?.action !== "CHECK_STATUS" &&
        errors.some(({ pointer }) => pointer === "/legacyRecordBinding");
}
