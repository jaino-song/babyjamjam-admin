export const SERVICE_RECORD_FORM_SOURCE_REPOSITORY = Symbol("SERVICE_RECORD_FORM_SOURCE_REPOSITORY");

export interface ServiceRecordFormSource {
    header: {
        momName: string | null;
        momBirth: string | null;
        babyName: string | null;
        babyBirth: string | null;
        deliveryType: string | null;
        babyWeight: string | null;
    };
    providerName: string;
    assignments: ReadonlyArray<{
        id: string;
        scheduleId: number | null;
        employeeId: number | null;
        employeeNameSnapshot: string | null;
        startDate: Date;
        endDate: Date;
    }>;
    days: ReadonlyArray<{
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
    }>;
}

export interface ServiceRecordFormSourceRepository {
    find(branchId: string, clientId: number, caseId: string): Promise<ServiceRecordFormSource | null>;
}
