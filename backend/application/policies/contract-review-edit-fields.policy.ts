/**
 * The contract fields a branch may change at the review step ("문서 수정"), and how each
 * one is read from, validated against and written to the vendor document.
 *
 * The list is a server-owned allowlist: a key that is not here, or whose vendor field the
 * document does not carry, is never written. Customer identity, stamps, signatures and
 * consents are deliberately absent. Values are encoded the way generateDocumentOptions
 * sends them: plain integer amounts, two-digit years, zero-padded month and day.
 */
import type { ProblemError } from "@babyjamjam/shared/errors/problem-details";
import { normalizeKoreanWon } from "domain/value-objects/money.vo";

export interface VendorDocumentField {
    id: string;
    value?: unknown;
}

export interface VendorFieldWrite {
    id: string;
    value: string;
}

type AmountField = { kind: "amount"; id: string; copyIds?: readonly string[] };
type TextField = { kind: "text" | "phone"; id: string };
type DateField = { kind: "date"; ids: readonly [year: string, month: string, day: string] };
type ReviewEditField = AmountField | TextField | DateField;

export const CONTRACT_REVIEW_EDIT_FIELDS = {
    // 서비스 가격 is the second print of the total and always receives the same value.
    serviceCost: { kind: "amount", id: "서비스 비용", copyIds: ["서비스 가격"] },
    governmentSupport: { kind: "amount", id: "정부지원금" },
    selfPayment: { kind: "amount", id: "본인부담금" },
    servicePeriod: { kind: "text", id: "서비스 기간" },
    contractStartDate: { kind: "date", ids: ["계약 시작 년도", "계약 시작 월", "계약 시작 일"] },
    contractEndDate: { kind: "date", ids: ["계약 종료 년도", "계약 종료 월", "계약 종료 일"] },
    selfPaymentReceiptDate: {
        kind: "date",
        ids: ["본인부담금 수령 년도", "본인부담금 수령 월", "본인부담금 수령 일"],
    },
    provider1Name: { kind: "text", id: "제공인력 1 성명" },
    provider1Contact: { kind: "phone", id: "제공인력 1 연락처" },
    provider2Name: { kind: "text", id: "제공인력2 성명" },
    provider2Contact: { kind: "phone", id: "제공인력2 연락처" },
    provider2ChangeDate: { kind: "text", id: "제공인력2 변경일" },
} as const satisfies Record<string, ReviewEditField>;

export type ContractReviewEditKey = keyof typeof CONTRACT_REVIEW_EDIT_FIELDS;
export type ContractReviewEditValues = Partial<Record<ContractReviewEditKey, string>>;

const AMOUNT_KEYS = ["serviceCost", "governmentSupport", "selfPayment"] as const;
const TEXT_MAX_LENGTH = 100;
const AMOUNT_PATTERN = /^\d{1,10}$/;
const PHONE_PATTERN = /^\d[\d\- ]{0,19}$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function isEditKey(key: string): key is ContractReviewEditKey {
    return Object.prototype.hasOwnProperty.call(CONTRACT_REVIEW_EDIT_FIELDS, key);
}

function vendorIds(field: ReviewEditField): readonly string[] {
    return field.kind === "date" ? field.ids : [field.id];
}

function fieldValues(fields: readonly VendorDocumentField[], id: string): string[] {
    return fields
        .filter((field) => field.id === id)
        .map((field) => (typeof field.value === "string" || typeof field.value === "number"
            ? String(field.value).trim()
            : ""));
}

function firstValue(fields: readonly VendorDocumentField[], id: string): string {
    return fieldValues(fields, id).find((value) => value !== "") ?? "";
}

function parseAmount(value: string): string | null {
    try {
        return normalizeKoreanWon(value);
    } catch {
        return null;
    }
}

function isRealDate(year: number, month: number, day: number): boolean {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The vendor's year/month/day parts as YYYY-MM-DD, or "" when they are not a real date. */
function readDate(fields: readonly VendorDocumentField[], ids: DateField["ids"]): string {
    const [rawYear, rawMonth, rawDay] = ids.map((id) => firstValue(fields, id));
    if (!/^(\d{2}|\d{4})$/.test(rawYear!) || !/^\d{1,2}$/.test(rawMonth!) || !/^\d{1,2}$/.test(rawDay!)) {
        return "";
    }
    const year = rawYear!.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
    if (!isRealDate(year, Number(rawMonth), Number(rawDay))) return "";
    return `${year}-${rawMonth!.padStart(2, "0")}-${rawDay!.padStart(2, "0")}`;
}

/** The editable values the document carries. A field the document lacks has no key. */
export function readContractReviewEditValues(
    fields: readonly VendorDocumentField[],
): ContractReviewEditValues {
    const present = new Set(fields.map((field) => field.id));
    const values: ContractReviewEditValues = {};
    for (const [key, field] of Object.entries(CONTRACT_REVIEW_EDIT_FIELDS) as Array<
        [ContractReviewEditKey, ReviewEditField]
    >) {
        if (!vendorIds(field).every((id) => present.has(id))) continue;
        if (field.kind === "date") {
            values[key] = readDate(fields, field.ids);
        } else if (field.kind === "amount") {
            const raw = firstValue(fields, field.id);
            values[key] = parseAmount(raw) ?? raw;
        } else {
            values[key] = firstValue(fields, field.id);
        }
    }
    return values;
}

function fieldError(key: string, code: ProblemError["code"]): ProblemError {
    return { pointer: `/changes/${key}`, code, detail: "invalid contract field change", location: "body" };
}

function validateValue(field: ReviewEditField, value: string): ProblemError["code"] | null {
    // Clearing a field is not offered: an empty prefill has never been shown to reach the document.
    if (value === "") return "REQUIRED";
    switch (field.kind) {
        case "amount":
            return AMOUNT_PATTERN.test(value) ? null : "INVALID_FORMAT";
        case "date": {
            const match = ISO_DATE_PATTERN.exec(value);
            if (!match) return "INVALID_FORMAT";
            const year = Number(match[1]);
            if (year < 2000 || year > 2099) return "OUT_OF_RANGE";
            return isRealDate(year, Number(match[2]), Number(match[3])) ? null : "INVALID_VALUE";
        }
        case "phone":
            return PHONE_PATTERN.test(value) ? null : "INVALID_FORMAT";
        case "text":
            if (value.length > TEXT_MAX_LENGTH) return "OUT_OF_RANGE";
            return CONTROL_CHARACTERS.test(value) ? "INVALID_FORMAT" : null;
    }
}

export type ContractReviewEditPlan =
    | { ok: false; errors: ProblemError[] }
    | { ok: true; writes: VendorFieldWrite[] };

/**
 * Validates the requested changes against the live document and returns the vendor fields to
 * write. Values equal to the current ones are dropped, so `writes` may be empty.
 */
export function planContractReviewEdit(
    fields: readonly VendorDocumentField[],
    changes: Readonly<Record<string, unknown>>,
): ContractReviewEditPlan {
    const current = readContractReviewEditValues(fields);
    const present = new Set(fields.map((field) => field.id));
    const errors: ProblemError[] = [];
    const accepted: ContractReviewEditValues = {};

    for (const [key, raw] of Object.entries(changes)) {
        if (!isEditKey(key) || current[key] === undefined) {
            errors.push(fieldError(key, "UNEXPECTED_FIELD"));
            continue;
        }
        if (typeof raw !== "string") {
            errors.push(fieldError(key, "INVALID_FORMAT"));
            continue;
        }
        const value = raw.trim();
        if (value === current[key]) continue;
        const code = validateValue(CONTRACT_REVIEW_EDIT_FIELDS[key], value);
        if (code) errors.push(fieldError(key, code));
        else accepted[key] = value;
    }
    if (errors.length > 0) return { ok: false, errors };

    const merged: ContractReviewEditValues = { ...current, ...accepted };
    const changedAmounts = AMOUNT_KEYS.filter((key) => accepted[key] !== undefined);
    if (changedAmounts.length > 0 && AMOUNT_KEYS.every((key) => merged[key] !== undefined)) {
        const [total, support, self] = AMOUNT_KEYS.map((key) =>
            AMOUNT_PATTERN.test(merged[key]!) ? Number(merged[key]) : Number.NaN);
        if (support! + self! !== total) {
            return { ok: false, errors: changedAmounts.map((key) => fieldError(key, "INVALID_VALUE")) };
        }
    }
    const periodChanged = accepted.contractStartDate !== undefined || accepted.contractEndDate !== undefined;
    if (periodChanged && merged.contractStartDate && merged.contractEndDate
        && merged.contractEndDate < merged.contractStartDate) {
        const key = accepted.contractEndDate !== undefined ? "contractEndDate" : "contractStartDate";
        return { ok: false, errors: [fieldError(key, "INVALID_VALUE")] };
    }

    const writes: VendorFieldWrite[] = [];
    for (const [key, value] of Object.entries(accepted) as Array<[ContractReviewEditKey, string]>) {
        const field: ReviewEditField = CONTRACT_REVIEW_EDIT_FIELDS[key];
        if (field.kind === "date") {
            const [year, month, day] = value.split("-");
            writes.push(
                { id: field.ids[0], value: year!.slice(-2) },
                { id: field.ids[1], value: month! },
                { id: field.ids[2], value: day! },
            );
            continue;
        }
        writes.push({ id: field.id, value });
        if (field.kind === "amount") {
            for (const id of field.copyIds ?? []) {
                if (present.has(id)) writes.push({ id, value });
            }
        }
    }
    return { ok: true, writes };
}

const AMOUNT_VENDOR_IDS: ReadonlySet<string> = new Set(
    Object.values(CONTRACT_REVIEW_EDIT_FIELDS).flatMap((field: ReviewEditField) =>
        field.kind === "amount" ? [field.id, ...(field.copyIds ?? [])] : []),
);

/** True only when every written field reads back holding the requested value. */
export function contractReviewEditWasApplied(
    fields: readonly VendorDocumentField[],
    writes: readonly VendorFieldWrite[],
): boolean {
    return writes.every(({ id, value }) => {
        const actual = fieldValues(fields, id);
        return actual.length > 0 && actual.every((candidate) =>
            candidate === value
            || (AMOUNT_VENDOR_IDS.has(id) && parseAmount(candidate) === value));
    });
}
