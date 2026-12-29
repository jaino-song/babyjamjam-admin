import { z } from "zod";

import { AdminServiceRecordEditApiError } from "../types";

const serviceDate = z.iso.date();
const sessionIndex = z.number().int().positive();
const moves = z.array(z.object({ serviceDate, from: sessionIndex, to: sessionIndex }));
const insertion = z.object({ serviceDate, sessionIndex, moves });

const detailsSchema = z.object({
    caseId: z.string().min(1),
    expectedVersion: z.number().int().nonnegative(),
    eligibleDates: z.array(serviceDate),
    sessions: z.array(z.object({ sessionIndex, serviceDate, locked: z.boolean() })),
    totalSessions: z.number().int().nonnegative(),
    history: z.array(insertion.extend({
        id: z.string().min(1),
        createdAt: z.iso.datetime({ offset: true }),
        actorName: z.string().nullable(),
    })),
});

const previewSchema = insertion.extend({ caseId: z.string().min(1), fingerprint: z.string().min(1) });

export type MissingSessionDetails = z.infer<typeof detailsSchema>;
export type MissingSessionHistory = MissingSessionDetails["history"][number];
export type MissingSessionPreview = z.infer<typeof previewSchema>;
type MissingSessionRequest = { serviceDate: string; expectedVersion: number } & (
    { confirm: false } | { confirm: true; fingerprint: string }
);

async function request(
    clientId: string,
    caseId: string,
    signal: AbortSignal,
    input?: MissingSessionRequest,
): Promise<unknown> {
    const response = await fetch(
        `/api/admin/service-records/client/${encodeURIComponent(clientId)}/cases/${encodeURIComponent(caseId)}/missing-session`,
        {
            cache: "no-store",
            signal,
            ...(input ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            } : { method: "GET" }),
        },
    );
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new AdminServiceRecordEditApiError(response.status, body);
    return body;
}

export const missingSessionApi = {
    async get(clientId: string, caseId: string, signal: AbortSignal): Promise<MissingSessionDetails> {
        const result = detailsSchema.parse(await request(clientId, caseId, signal));
        if (result.caseId !== caseId) throw new Error("Unexpected service record case");
        return result;
    },

    async submit(clientId: string, caseId: string, input: MissingSessionRequest, signal: AbortSignal): Promise<MissingSessionPreview> {
        const result = previewSchema.parse(await request(clientId, caseId, signal, input));
        if (result.caseId !== caseId || result.serviceDate !== input.serviceDate) {
            throw new Error("Unexpected missing session scope");
        }
        return result;
    },
};
