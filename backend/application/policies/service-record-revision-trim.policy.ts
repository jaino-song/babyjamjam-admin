import { serviceRecordSignatureFingerprint } from "application/utils/service-record-signature-fingerprint";
import type { ServiceRecordEditJsonValue } from "domain/repositories/service-record-edit.repository.interface";

type Json = ServiceRecordEditJsonValue;
type JsonObject = { [key: string]: Json };

function isObject(value: Json | undefined): value is JsonObject {
    return value != null && typeof value === "object" && !Array.isArray(value);
}

function isPlainObject(value: Json): value is JsonObject {
    if (!isObject(value)) return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) return true;
    // A plain object cloned into another realm has a different Object.prototype.
    if (typeof prototype !== "object" || Object.getPrototypeOf(prototype) !== null) return false;
    const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
    return typeof constructor === "function"
        && Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object);
}

function sessionIndex(row: Json): number | null {
    const index = isObject(row) ? row["sessionIndex"] : null;
    return typeof index === "number" && Number.isInteger(index) && index >= 1 ? index : null;
}

function snapshotSession(value: Json): JsonObject {
    const row = isObject(value) ? value : {};
    const signature = row["clientSignature"];
    return {
        sessionIndex: row["sessionIndex"] ?? null,
        serviceDate: row["serviceDate"] ?? null,
        answers: row["answers"] ?? null,
        etcService: row["etcService"] ?? null,
        notes: row["notes"] ?? null,
        paymentConfirmed: row["paymentConfirmed"] ?? null,
        employeeId: row["employeeId"] ?? null,
        employeeNameSnapshot: row["employeeNameSnapshot"] ?? null,
        clientSignatureFingerprint: serviceRecordSignatureFingerprint(typeof signature === "string" ? signature : null),
    };
}

export function trimServiceRecordRevision({
    payload, plannedSessions, requiredSessionCount, endDate, previousEndDate,
}: {
    payload: Json;
    plannedSessions: Json;
    requiredSessionCount: number;
    endDate: string;
    previousEndDate: string | null;
}): { payload: Json; plannedSessions: Json; beforeSnapshot: Json } | null {
    if (!isPlainObject(payload) || !Array.isArray(plannedSessions)) return null;
    const vector = Object.prototype.hasOwnProperty.call(payload, "plannedSessions")
        ? payload["plannedSessions"] : payload["sessions"];
    if (!Array.isArray(vector)) return null;

    const retained = new Set<number>();
    for (const row of vector) {
        const index = sessionIndex(row);
        if (index === null) return null;
        if (index > requiredSessionCount) continue;
        if (retained.has(index)) return null;
        retained.add(index);
    }
    if (retained.size !== requiredSessionCount) return null;

    const keep = (row: Json) => {
        const index = sessionIndex(row);
        return index !== null && index <= requiredSessionCount;
    };
    const trimmed: JsonObject = { ...payload, requiredSessionCount, endDate };
    for (const key of ["plannedSessions", "sessions", "newSessions"]) {
        const rows = payload[key];
        if (Array.isArray(rows)) trimmed[key] = rows.filter(keep);
    }
    const metadata = payload["signatureMetadata"];
    if (isObject(metadata) && Array.isArray(metadata["sessions"])) {
        trimmed["signatureMetadata"] = { ...metadata, sessions: metadata["sessions"].filter(keep) };
    }
    const oldSessions = payload["sessions"];
    return {
        payload: trimmed,
        plannedSessions: plannedSessions.filter(keep),
        beforeSnapshot: {
            snapshotVersion: 1,
            startDate: payload["startDate"] ?? null,
            endDate: previousEndDate ?? payload["endDate"] ?? null,
            header: payload["header"] ?? null,
            plannedSessions,
            sessions: Array.isArray(oldSessions) ? oldSessions.map(snapshotSession) : [],
        },
    };
}
