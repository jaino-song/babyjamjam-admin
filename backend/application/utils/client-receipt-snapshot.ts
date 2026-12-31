import type { StandaloneReceiptSnapshot } from "domain/entities/standalone-receipt-request";
import { isoDateInKorea } from "domain/utils/business-days";
import { normalizeKoreanWon } from "domain/value-objects/money.vo";
import { STANDALONE_RECEIPT_MAX_KRW, validateStandaloneReceiptSnapshot } from "infrastructure/pdf/standalone-receipt-renderer";

export interface ReceiptClientFields {
    name: string;
    startDate: Date | null;
    endDate: Date | null;
    fullPrice: string | null;
    grant: string | null;
    actualPrice: string | null;
}

export function receiptAmount(value: string | null): number {
    const normalized = normalizeKoreanWon(value);
    if (normalized === null || BigInt(normalized) > BigInt(STANDALONE_RECEIPT_MAX_KRW)) {
        throw new RangeError("Invalid receipt amount");
    }
    return Number(normalized);
}

export function receiptServiceDate(date: Date | null): string {
    try {
        return date?.toISOString().slice(0, 10) ?? "";
    } catch {
        return "";
    }
}

/** The receipt printed from the client's own record. Throws when any printed value is missing or invalid. */
export function buildClientReceiptSnapshot(client: ReceiptClientFields, receivedDate: string, at: Date): StandaloneReceiptSnapshot {
    const receipt = {
        customerName: client.name,
        serviceStartDate: receiptServiceDate(client.startDate),
        endDate: receiptServiceDate(client.endDate),
        receivedDate,
        issueDate: isoDateInKorea(at),
        fullPrice: receiptAmount(client.fullPrice),
        grant: receiptAmount(client.grant),
        actualPrice: receiptAmount(client.actualPrice),
    };
    validateStandaloneReceiptSnapshot(receipt);
    return receipt;
}
