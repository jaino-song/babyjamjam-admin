import { SERVICE_RECORD_CASE_ID_HEADER, type ServiceRecordLinkCasesResponse, type ServiceRecordLinkCaseSummary } from "@babyjamjam/shared/types/service-record";
import { z } from "zod";

const positiveInteger = z.number().int().positive();
const continuationSchema = z.object({
    serviceDate: z.iso.date(),
    next: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("header") }),
        z.object({ kind: z.literal("session"), sessionIndex: positiveInteger }),
    ]),
});

export const bundleCasesSchema = z.object({
    draftScopeId: z.string().regex(/^[\w-]{1,128}$/).refine((scope) => !/^ef[la]_/.test(scope)),
    cases: z.array(z.object({
        caseId: z.guid().transform((id) => id.toLowerCase()),
        assignmentVersion: positiveInteger,
        rank: positiveInteger,
        displayName: z.string(),
        progress: z.object({
            submittedSessions: z.number().int().nonnegative(),
            totalSessions: z.number().int().nonnegative(),
        }),
        status: z.enum(["writable", "read_only", "completed"]),
        sameDateContinuations: z.array(continuationSchema),
    })).superRefine((cases, issue) => {
        const ids = new Set<string>();
        const ranks = new Set<number>();
        for (const item of cases) {
            if (ids.has(item.caseId) || ranks.has(item.rank)
                || item.progress.submittedSessions > item.progress.totalSessions
                || item.sameDateContinuations.some(({ next }) =>
                    next.kind === "session" && next.sessionIndex > item.progress.totalSessions)) {
                issue.addIssue({ code: "custom", message: "Invalid bundle case summary" });
            }
            ids.add(item.caseId);
            ranks.add(item.rank);
        }
    }),
}) satisfies z.ZodType<ServiceRecordLinkCasesResponse>;

export type BundleSelection = Pick<ServiceRecordLinkCaseSummary, "caseId" | "assignmentVersion">;

export function sameAssignment(first: BundleSelection | undefined, second: BundleSelection | undefined): boolean {
    return first !== undefined && second !== undefined
        && first.caseId === second.caseId && first.assignmentVersion === second.assignmentVersion;
}

export function isCaseRequest(path: string): boolean {
    return /^\/(?:context|header|finalize|missing-session|sessions\/\d+(?:\/submit)?)$/.test(path);
}

export function caregiverHeaders(path: string, caseId: string | undefined, json: boolean): HeadersInit {
    return {
        ...(json ? { "Content-Type": "application/json" } : {}),
        ...(caseId && isCaseRequest(path) ? { [SERVICE_RECORD_CASE_ID_HEADER]: caseId } : {}),
    };
}

export function pickBundleCase(cases: ServiceRecordLinkCaseSummary[], preferred?: BundleSelection) {
    return cases.find((item) => sameAssignment(item, preferred))
        ?? cases.find((item) => item.status === "writable" && !isCaseComplete(item))
        ?? cases.find((item) => !isCaseComplete(item))
        ?? cases[0];
}

export function isCaseComplete({ progress }: ServiceRecordLinkCaseSummary): boolean {
    return progress.totalSessions > 0 && progress.submittedSessions === progress.totalSessions;
}

export type CaseContinuation = {
    target: ServiceRecordLinkCaseSummary;
    next: ServiceRecordLinkCaseSummary["sameDateContinuations"][number]["next"] | null;
};

export function getCaseContinuation(
    cases: ServiceRecordLinkCaseSummary[],
    submittedCase: BundleSelection,
    serviceDate: string,
): CaseContinuation | null {
    const eligible = cases.filter((item) =>
        item.caseId !== submittedCase.caseId && item.status === "writable" && !isCaseComplete(item));
    for (const target of eligible) {
        const matches = target.sameDateContinuations.filter((item) => item.serviceDate === serviceDate);
        if (matches.length === 1) return { target, next: matches[0].next };
    }
    return eligible[0] ? { target: eligible[0], next: null } : null;
}
