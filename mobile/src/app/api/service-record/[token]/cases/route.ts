import type { ServiceRecordLinkCasesResponse } from "@babyjamjam/shared/types/service-record";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { upstreamJsonErrorResponse } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord } from "@/lib/api/service-record-auth";

const CASES_RESPONSE = z.object({
    draftScopeId: z.string(),
    cases: z.array(z.object({
        caseId: z.guid(),
        assignmentVersion: z.number().int(),
        rank: z.number().int(),
        displayName: z.string(),
        progress: z.object({
            submittedSessions: z.number().int(),
            totalSessions: z.number().int(),
        }),
        status: z.enum(["writable", "read_only", "completed"]),
        sameDateContinuations: z.array(z.object({
            serviceDate: z.iso.date(),
            next: z.discriminatedUnion("kind", [
                z.object({ kind: z.literal("header") }),
                z.object({ kind: z.literal("session"), sessionIndex: z.number().int() }),
            ]),
        })),
    })),
}) satisfies z.ZodType<ServiceRecordLinkCasesResponse>;

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    return relayServiceRecord(request, token, "link", "service record cases", async (options) => {
        const response = await serverAPIClient.get("/service-record/cases", options);
        const result = CASES_RESPONSE.safeParse(response.data);
        if (!result.success) return upstreamJsonErrorResponse();
        return { status: response.status, data: result.data };
    });
}
