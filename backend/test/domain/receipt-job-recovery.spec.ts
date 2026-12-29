import { readReceiptObservation } from "domain/constants/receipt-job-recovery";

describe("readReceiptObservation reopening counter", () => {
    const observation = { event: "SERVICE_END", slot: "rule:synthetic", documentId: 1 };
    const read = (extra: Record<string, unknown>) => readReceiptObservation({ receiptRecovery: { ...observation, ...extra } });

    it.each([{}, { reopenings: 0 }, { reopenings: 5 }])("accepts %j", extra => {
        expect(read(extra)).toEqual({ ...observation, ...extra });
    });

    it.each([-1, 1.5, "1"])("rejects a count of %j", reopenings => {
        expect(read({ reopenings })).toBeNull();
    });
});
