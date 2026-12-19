import {
    SERVICE_RECORD_HEADER_FIELD_IDS as HEADER,
    SERVICE_RECORD_TEMPLATE_SESSIONS_PER_DOCUMENT as SLOT_COUNT,
    serviceRecordDayFieldIds,
} from "../usecases/eformsign-doc/service-record-field-ids";
import {
    buildServiceRecordDocumentFields,
    chunkSessions,
    groupServiceRecordDaysByCaregiver,
    type EformsignField,
    type ServiceRecordDayInput,
    type ServiceRecordHeaderInput,
} from "../usecases/eformsign-doc/service-record-field-mapper";

export interface ServiceRecordFormDay {
    scheduleId: number | null;
    employeeId: number | null;
    employeeNameSnapshot: string | null;
    serviceDate: Date;
    caseSessionIndex: number | null;
    answers: unknown;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
    clientSignature: string | null;
}

type GroupingSource = Parameters<typeof groupServiceRecordDaysByCaregiver<ServiceRecordFormDay>>[0];

export interface ServiceRecordFormSource extends GroupingSource {
    header: ServiceRecordHeaderInput;
    providerName: string;
}

export interface ServiceRecordFormSession {
    slot: number;
    sessionIndex: number | null;
    month: string;
    day: string;
}

export interface ServiceRecordFormPage {
    withHeader: boolean;
    runFirstSessionIndex: number | null;
    fields: EformsignField[];
    sessions: ServiceRecordFormSession[];
}

const MULTI_SELECT_KEYS: ReadonlySet<string> = new Set(["perineum", "breast", "excretion"]);
const HEADER_IDS: ReadonlySet<string> = new Set(Object.values(HEADER));

function reduceAnswers(answers: unknown): Record<string, unknown> {
    const result: Record<string, unknown> = Object.create(null);
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) return result;

    for (const [key, value] of Object.entries(answers)) {
        if (MULTI_SELECT_KEYS.has(key)) {
            if (Array.isArray(value)) {
                result[key] = value.filter((item: unknown): item is string => typeof item === "string");
            }
        } else if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
            result[key] = value;
        }
    }
    return result;
}

function makeFormPage(
    source: ServiceRecordFormSource,
    rows: ServiceRecordFormDay[],
    employeeName: string,
    withHeader: boolean,
    runFirstSessionIndex: number | null,
): ServiceRecordFormPage {
    const days = rows.map((row): ServiceRecordDayInput => ({
        ...row,
        sessionIndex: row.caseSessionIndex ?? 0,
        answers: reduceAnswers(row.answers),
        momApproval: null,
    }));
    const mappedFields = buildServiceRecordDocumentFields({
        header: source.header,
        providerName: source.providerName,
        employeeName,
        days,
        slotCount: SLOT_COUNT,
    });
    // The vendor mapper trims input. Signatures must reach R3 byte-for-byte as stored.
    const signatures = new Map(rows.map((row, i) => [serviceRecordDayFieldIds(i + 1).momApproval, row.clientSignature]));
    const fields = mappedFields
        .filter(({ id }) => withHeader || !HEADER_IDS.has(id))
        .map((field) => {
            if (signatures.has(field.id)) return { ...field, value: signatures.get(field.id) ?? "" };
            if (source.header.deliveryType === null && (field.id === HEADER.deliveryNatural || field.id === HEADER.deliveryCSection)) {
                return { ...field, value: "" };
            }
            return field;
        });

    const sessions = rows.map((row, index): ServiceRecordFormSession => ({
        slot: index + 1,
        sessionIndex: row.caseSessionIndex,
        month: String(row.serviceDate.getUTCMonth() + 1).padStart(2, "0"),
        day: String(row.serviceDate.getUTCDate()).padStart(2, "0"),
    }));
    return { withHeader, runFirstSessionIndex, fields, sessions };
}

export function buildServiceRecordFormPages(source: ServiceRecordFormSource): ServiceRecordFormPage[] {
    const groups = groupServiceRecordDaysByCaregiver(source);
    if (groups.length === 0) return [makeFormPage(source, [], "", true, null)];
    return groups.flatMap(({ days, employeeName }) => {
        const runFirstSessionIndex = days[0]?.caseSessionIndex ?? null;
        return chunkSessions(days, SLOT_COUNT).map((slice, pageIndex) =>
            makeFormPage(source, slice, employeeName, pageIndex === 0, runFirstSessionIndex));
    });
}
