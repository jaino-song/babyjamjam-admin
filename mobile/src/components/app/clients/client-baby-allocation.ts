import {
    PROVIDER_SLOT_LABELS,
    resolveBabyRecordAllocation,
    type BabyRecordAllocation,
    type BabyRecordAssignment,
    type ExistingBaby,
    type FetalType,
    type FetalTypeOption,
    type ProblemError,
    type ProviderSlot,
} from "@babyjamjam/shared";

import type { Client, ClientAllocationWrite, ClientProvider } from "@/features/clients/types";

// Mirror of frontend/src/components/app/clients/client-baby-allocation.ts.
// The adjacent parity test compares both apps against the same shared allocation rules.

export const CLIENT_PROVIDER_SLOTS = [0, 1, 2, 3] as const;
export const CLIENT_PROVIDER_FIELDS = ["primaryEmployeeId", "secondaryEmployeeId", "provider-2", "provider-3"] as const;
const CLIENT_JSON_BODY_LIMIT_BYTES = 1024 * 1024; // backend/main.ts JSON parser's 1mb limit.
// Each baby requires a serialized assignment. Beyond this lower bound the full body
// cannot fit within the API's 1 MiB JSON parser limit, even with the shortest rows.
export const MAX_CLIENT_BABY_COUNT = Math.floor(CLIENT_JSON_BODY_LIMIT_BYTES / ('{"ordinal":1,"providerSlot":0},'.length));
export const CLIENT_BABY_COUNT_LIMIT_MESSAGE = "실제 아기 수를 확인해 주세요.";

export function isClientAllocationBodyTooLarge(body: ClientAllocationWrite): boolean {
    return new Blob([JSON.stringify(body)]).size > CLIENT_JSON_BODY_LIMIT_BYTES;
}
export type ClientProviderField = typeof CLIENT_PROVIDER_FIELDS[number];
export type ClientBabyField = `baby-${string}`;
export type ClientProviderIds = Record<ProviderSlot, number | null>;

export interface ClientBabyDraft {
    fetalType: FetalType | null;
    count: string;
    extraProviders: Pick<ClientProviderIds, 2 | 3>;
    owners: Partial<Record<ClientBabyField, ProviderSlot>>;
}

// ClientFormDialog.tsx:1710–1713. Hidden slots retain their drafts but are not candidates.
export function getClientProviderExcludeIds(
    slot: ProviderSlot, ids: ClientProviderIds, capacity: number,
): number[] {
    return CLIENT_PROVIDER_SLOTS.flatMap((other) => {
        const id = ids[other];
        return other !== slot && other < capacity && id !== null ? [id] : [];
    });
}

// ClientFormDialog.tsx:1498–1508. Slots 0/1 are stored separately from the baby draft.
export function changeClientProvider(
    slot: ProviderSlot, employeeId: number | null, ids: ClientProviderIds, draft: ClientBabyDraft, capacity: number,
): { ids: ClientProviderIds; draft: ClientBabyDraft } | undefined {
    if (slot >= capacity || (employeeId !== null && getClientProviderExcludeIds(slot, ids, capacity).includes(employeeId))) {
        return undefined;
    }
    return {
        ids: { ...ids, [slot]: employeeId },
        draft: slot < 2 ? draft : { ...draft, extraProviders: { ...draft.extraProviders, [slot]: employeeId } },
    };
}

export function babyField(baby: { babyId?: string | null; ordinal?: number }): ClientBabyField {
    return `baby-${baby.babyId ?? baby.ordinal}`;
}

type ClientBabyDraftSnapshot = Pick<Client, "fetalConfirmation" | "fetalType" | "babyCount" | "providers" | "babyAssignments">;

export function hasClientAllocationProjection(client: ClientBabyDraftSnapshot & Pick<Client, "babies" | "historicalMaxOrdinal" | "allocationVersion">): boolean {
    return client.fetalConfirmation !== undefined || client.fetalType !== undefined || client.babyCount !== undefined
        || client.providers !== undefined || client.babyAssignments !== undefined || client.babies !== undefined
        || client.historicalMaxOrdinal !== undefined || client.allocationVersion !== undefined;
}

type ClientStaffSnapshot = Pick<Client, "providers" | "primaryEmployee" | "secondaryEmployee">;

// ClientFormDialog.tsx:1124–1127. When present, even an empty projection supersedes legacy staff.
export function getInitialClientProviderIds(client: ClientStaffSnapshot): Pick<ClientProviderIds, 0 | 1> {
    if (client.providers === undefined) {
        return { 0: client.primaryEmployee?.id ?? null, 1: client.secondaryEmployee?.id ?? null };
    }
    return {
        0: client.providers.find(({ slot }) => slot === 0)?.employeeId ?? null,
        1: client.providers.find(({ slot }) => slot === 1)?.employeeId ?? null,
    };
}

// ClientFormDialog.tsx:1326–1328. Historical staff are labels, not provider inputs.
export function getHistoricalClientStaff(client?: ClientStaffSnapshot & Pick<Client, "serviceStatus">) {
    if (client?.serviceStatus === "terminated" && client.providers?.length === 0) {
        return [client.primaryEmployee, client.secondaryEmployee] as const;
    }
}

export function openClientBabyDraft(client?: ClientBabyDraftSnapshot | null): ClientBabyDraft {
    const fetalType = client?.fetalConfirmation === "CONFIRMED" ? client.fetalType ?? null : null;
    const hasExplicitCount = fetalType === "SEVERE_TRIPLETS_PLUS" || fetalType === "QUADRUPLETS_PLUS";
    return {
        fetalType,
        count: hasExplicitCount && client?.babyCount != null ? String(client.babyCount) : "",
        extraProviders: {
            2: client?.providers?.find(({ slot }) => slot === 2)?.employeeId ?? null,
            3: client?.providers?.find(({ slot }) => slot === 3)?.employeeId ?? null,
        },
        owners: Object.fromEntries((client?.babyAssignments ?? []).flatMap((row) =>
            row.providerSlot === null ? [] : [[babyField(row), row.providerSlot]],
        )),
    };
}

export function listClientProviders(ids: ClientProviderIds, capacity: number): ClientProvider[] {
    return CLIENT_PROVIDER_SLOTS.flatMap((slot) => {
        const employeeId = ids[slot];
        return slot < capacity && employeeId !== null ? [{ slot, employeeId }] : [];
    });
}

export interface ClientBabyRow extends BabyRecordAssignment {
    field: ClientBabyField;
    needsReplacement: boolean;
}

function orderClientBabies(babies: readonly ExistingBaby[]): ExistingBaby[] {
    return [...babies].sort((left, right) => left.ordinal - right.ordinal);
}

export function getSavedClientBabyRows(client: Pick<Client, "babies" | "babyAssignments">): Pick<ClientBabyRow, "field" | "providerSlot">[] {
    const slots = new Map(client.babyAssignments?.map(({ babyId, providerSlot }) => [babyId, providerSlot]));
    return orderClientBabies(client.babies ?? []).map((baby) => ({
        field: babyField(baby),
        providerSlot: slots.get(baby.babyId) ?? null,
    }));
}

export function getClientBabyRows(
    allocation: BabyRecordAllocation,
    owners: ClientBabyDraft["owners"],
): ClientBabyRow[] {
    if (allocation.status !== "resolved") return [];

    return Array.from({ length: allocation.babyCount }, (_, index) => {
        // The shared resolver guarantees an assignment at every rank from 1 to babyCount.
        const assignment = allocation.assignmentAtRank(index + 1)!;
        const field = babyField(assignment);
        const preferred = owners[field];
        // Fixed primary follows slot 0, including when its employee changes.
        const isFixedPrimary = !assignment.canChangeProvider && preferred === 0;
        const needsReplacement = preferred !== undefined && !isFixedPrimary &&
            !assignment.availableProviderSlots.includes(preferred);
        const providerSlot = needsReplacement ? null
            : preferred === undefined || isFixedPrimary ? assignment.providerSlot : preferred;
        return {
            ...assignment,
            field,
            needsReplacement,
            providerSlot,
            employeeId: providerSlot === null ? null : allocation.providerSlots[providerSlot].employeeId,
        };
    });
}

export interface ResolvedClientBabyDraft {
    rules: BabyRecordAllocation["rules"];
    option: FetalTypeOption | undefined;
    minimumCount: number | undefined;
    exceedsRequestLimit: boolean;
    allocation: BabyRecordAllocation;
    providers: ClientProvider[];
    rows: ClientBabyRow[];
    payload: ClientAllocationWrite | undefined;
    retiringBabies: (ExistingBaby & { rank: number })[];
}

export function getVoucherTypeProviderCapacity(
    type: string,
): NonNullable<BabyRecordAllocation["rules"]>["providerCapacity"] | undefined {
    // Use a self-admitting catalog to read capacity without a real issuance year.
    const catalogYear = 1;
    return resolveBabyRecordAllocation({
        service: "voucher", mode: "submission", code: type,
        issuanceYear: catalogYear, catalog: { [catalogYear]: [type] },
    }).rules?.providerCapacity;
}

export function resolveClientBabyDraft({
    type, year, catalogCodes, draft, ids, babies, historicalMaxOrdinal,
}: {
    type: string;
    year: number;
    catalogCodes: readonly string[];
    draft: ClientBabyDraft;
    ids: ClientProviderIds;
    babies: readonly ExistingBaby[];
    historicalMaxOrdinal: number | undefined;
}): ResolvedClientBabyDraft {
    const voucher = { service: "voucher", mode: "submission", code: type, issuanceYear: year, catalog: { [year]: catalogCodes } } as const;
    const { rules } = resolveBabyRecordAllocation(voucher);
    const option = rules?.fetalTypeOptions.find(({ fetalType }) => fetalType ===
        (rules.voucher.family === "A" ? "SINGLETON" : draft.fetalType));
    const minimumCount = option && "minimumBabyCount" in option ? option.minimumBabyCount : undefined;
    const babyCount = option && "babyCount" in option ? option.babyCount
        : minimumCount !== undefined && /^\d+$/.test(draft.count) ? Number(draft.count) : undefined;
    const exceedsRequestLimit = babyCount !== undefined && babyCount > MAX_CLIENT_BABY_COUNT;
    const retained = babyCount === undefined || exceedsRequestLimit ? babies.length : Math.min(babies.length, babyCount);
    const orderedBabies = orderClientBabies(babies);
    const providers = listClientProviders(ids, rules?.providerCapacity ?? 0);
    const allocation = resolveBabyRecordAllocation({
        ...voucher,
        fetalType: option?.fetalType,
        babyCount: exceedsRequestLimit ? undefined : babyCount,
        providers,
        babies: orderedBabies.slice(0, retained),
        historicalMaxOrdinal,
    });
    const rows = getClientBabyRows(allocation, draft.owners);
    // Build only allocation keys. The backend rejects legacy employee keys even when null.
    const payload: ClientAllocationWrite | undefined = allocation.status === "resolved" &&
        rows.every(({ needsReplacement }) => !needsReplacement) ? {
            fetalType: allocation.fetalType,
            babyCount: allocation.babyCount,
            providers,
            voucherIssuanceYear: year,
            babyAssignments: rows.map(({ babyId, ordinal, providerSlot }) =>
                babyId === null ? { ordinal, providerSlot } : { babyId, providerSlot }),
        } : undefined;
    const retiringBabies = orderedBabies.slice(retained).map((baby, index) => ({ ...baby, rank: retained + index + 1 }));
    return { rules, option, minimumCount, exceedsRequestLimit, allocation, providers, rows, payload, retiringBabies };
}

// Record labels are copied from frontend/src/texts/ko.json (clients.form.baby-record).
// The stale message uses mobile-specific wording.
const RECORD_RANK_LABELS = ["첫째 기록지", "둘째 기록지", "셋째 기록지", "넷째 기록지", "다섯째 기록지", "여섯째 기록지"];
const RECORD_RANK_TEMPLATE = "{rank}번째 기록지";
export const CLIENT_ALLOCATION_STALE_MESSAGE =
    "담당 배정 정보가 바뀌었어요. 이전 화면으로 돌아갔다가 다시 열어 주세요.";
// 서버 문구는 다른 화면의 용어인 '주 담당 인력'을 쓰므로 이 폼의 용어로 안내한다.
export const CLIENT_ALLOCATION_PRIMARY_PROVIDER_REQUIRED_MESSAGE =
    "배정을 만들려면 주 제공인력이 필요해요.";

export function clientRecordRankLabel(rank: number): string {
    return rank <= RECORD_RANK_LABELS.length
        ? RECORD_RANK_LABELS[rank - 1] ?? `clients.form.baby-record.record-${rank}`
        : RECORD_RANK_TEMPLATE.replace("{rank}", String(rank));
}

// ClientBabyRecordOwners.tsx:53.
export function clientRecordLabel(rank: number, rowCount: number): string {
    return rowCount === 1 ? "아기 기록지" : clientRecordRankLabel(rank);
}

// ClientBabyRecordOwners.tsx:59–60.
export function showsClientRecordOwnerSelect(
    row: Pick<ClientBabyRow, "needsReplacement" | "canChangeProvider" | "providerSlot" | "availableProviderSlots">,
    changeable: boolean,
    hasMessage: boolean,
): boolean {
    return changeable && (row.needsReplacement || (row.canChangeProvider
        && (row.providerSlot === null || row.availableProviderSlots.length > 1 || hasMessage)));
}

export function clientProviderLabel(slot: ProviderSlot): string {
    return PROVIDER_SLOT_LABELS[slot];
}

interface ClientAllocationIntentFields {
    voucherClient: boolean;
    type?: string | null;
    primaryEmployeeId: number | null;
    secondaryEmployeeId?: number | null;
}

// ClientFormDialog.tsx:1352–1367. Mobile can only edit clients in the token's branch.
export function resolveClientAllocationIntent({
    isEditMode, fetalConfirmation, current, baseline, draft, baselineDraft, voucherYear,
}: {
    isEditMode: boolean;
    fetalConfirmation?: Client["fetalConfirmation"];
    current: ClientAllocationIntentFields;
    baseline: ClientAllocationIntentFields;
    draft: ClientBabyDraft;
    baselineDraft: ClientBabyDraft;
    /** Explicit override, not the year inferred from service dates. GET has no stored year. */
    voucherYear: number | null;
}): boolean {
    if (!current.voucherClient) return false;
    if (!isEditMode) return Boolean(current.type);

    const hasBabyDraftChanges = JSON.stringify(draft) !== JSON.stringify(baselineDraft);
    if (fetalConfirmation !== "CONFIRMED") return hasBabyDraftChanges;
    return hasBabyDraftChanges
        || current.primaryEmployeeId !== baseline.primaryEmployeeId
        || current.secondaryEmployeeId !== baseline.secondaryEmployeeId
        || current.type !== baseline.type
        || current.voucherClient !== baseline.voucherClient
        || voucherYear !== null;
}

export type ClientAllocationField = ClientProviderField | ClientBabyField
    | "type" | "voucherIssuanceYear" | "fetalType" | "babyCount";
type ClientProblemField = ClientAllocationField | "serviceStatus" | "name" | "phone" | "legacy-record-baby";

// ClientFormDialog.tsx:1454–1474.
export function getClientAllocationProblem({
    shouldWriteAllocation, resolvedDraft, isEditMode, allocationVersion,
}: {
    shouldWriteAllocation: boolean;
    resolvedDraft: ResolvedClientBabyDraft;
    isEditMode: boolean;
    allocationVersion?: string;
}): { field: ClientAllocationField; text: string } | undefined {
    if (!shouldWriteAllocation) return;
    if (!resolvedDraft.rules) return { field: "type", text: "해당 연도에 등록된 바우처 유형을 선택해 주세요." };
    if (!resolvedDraft.option) return { field: "fetalType", text: "태아 유형 선택" };
    if (resolvedDraft.exceedsRequestLimit) return { field: "babyCount", text: CLIENT_BABY_COUNT_LIMIT_MESSAGE };

    const { allocation, minimumCount, providers, rows } = resolvedDraft;
    if (allocation.status !== "resolved") {
        const issue = "issue" in allocation ? allocation.issue : undefined;
        if (issue?.field === "providers") {
            return { field: CLIENT_PROVIDER_FIELDS[providers[issue.index].slot], text: "제공인력 배정을 확인해 주세요." };
        }
        return minimumCount === undefined
            ? { field: "fetalType", text: CLIENT_ALLOCATION_STALE_MESSAGE }
            : { field: "babyCount", text: "실제 아기 수를 {min}명 이상 입력해 주세요.".replace("{min}", String(minimumCount)) };
    }

    const missingOwner = rows.find(({ needsReplacement }) => needsReplacement);
    if (missingOwner) return { field: missingOwner.field, text: "담당 제공인력을 다시 선택해 주세요." };
    if (isEditMode && !allocationVersion) return { field: "fetalType", text: CLIENT_ALLOCATION_STALE_MESSAGE };
}

// ClientFormDialog.tsx:296–334. Use the submitted row, not the live draft's order.
export function allocationFieldForPointer(
    { pointer, location, code }: Pick<ProblemError, "pointer" | "location"> & Partial<Pick<ProblemError, "code">>,
    submitted?: ClientAllocationWrite,
): ClientProblemField | undefined {
    if (location !== undefined && location !== "body") return undefined;
    const provider = /^\/providers\/(\d+)\/(employeeId|slot)$/.exec(pointer);
    if (provider) {
        const row = submitted?.providers[Number(provider[1])];
        return row && CLIENT_PROVIDER_FIELDS[row.slot];
    }
    const baby = /^\/babyAssignments\/(\d+)\/(providerSlot|babyId|ordinal)$/.exec(pointer);
    if (baby) {
        const row = submitted?.babyAssignments[Number(baby[1])];
        return row && babyField(row);
    }
    switch (pointer) {
        case "/serviceStatus":
            return "serviceStatus";
        case "/name":
            return "name";
        case "/phone":
            return "phone";
        case "/providers":
            return code === "REQUIRED" && submitted?.providers.length === 0 ? "primaryEmployeeId" : undefined;
        case "/primaryEmployeeId":
        case "/newPrimaryEmployeeId":
            return "primaryEmployeeId";
        case "/secondaryEmployeeId":
        case "/newSecondaryEmployeeId":
            return "secondaryEmployeeId";
        case "/type":
            return "type";
        case "/voucherIssuanceYear":
            return "voucherIssuanceYear";
        case "/fetalType":
            return "fetalType";
        case "/babyCount":
            return "babyCount";
        case "/legacyRecordBinding":
            return "legacy-record-baby";
        default:
            return undefined;
    }
}

// ClientFormDialog.tsx:1355–1356,1698–1701 without the desktop's branch/read-only modes.
export function getProviderSlotView({
    slot, capacity, hasHistoricalEmployee = false, hasMessage = false,
}: {
    slot: ProviderSlot;
    capacity: NonNullable<BabyRecordAllocation["rules"]>["providerCapacity"] | null;
    hasHistoricalEmployee?: boolean;
    hasMessage?: boolean;
}): "hidden" | "autocomplete" | "disabled" {
    const providerCapacity = capacity ?? 2;
    if (slot >= Math.max(2, providerCapacity) && !hasMessage) return "hidden";

    const showsHistoricalEmployee = slot < 2 && hasHistoricalEmployee;
    return slot < providerCapacity && !showsHistoricalEmployee ? "autocomplete" : "disabled";
}

// ClientFormDialog.tsx:1372–1376. The caller supplies the snapshot of the initialized edit.
export function isFirstMultiBabyAllocation({
    isEditMode, client, shouldWriteAllocation, allocation,
}: {
    isEditMode: boolean;
    client?: Pick<Client, "bookingConfirmedAt" | "serviceStatus" | "fetalConfirmation"> | null;
    shouldWriteAllocation: boolean;
    allocation: BabyRecordAllocation;
}): boolean {
    return isEditMode
        && Boolean(client?.bookingConfirmedAt)
        && client?.serviceStatus === "active"
        && client.fetalConfirmation !== "CONFIRMED"
        && shouldWriteAllocation
        && allocation.status === "resolved"
        && allocation.babyCount > 1;
}
