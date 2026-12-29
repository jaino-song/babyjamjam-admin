import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getUpstreamErrorStatus, upstreamJsonErrorResponse, withNoStore } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { isServiceRecordLinkToken, serviceRecordUpstreamOptions } from "@/lib/api/service-record-auth";

const LINK_STATUS = z.discriminatedUnion("valid", [
    z.object({ valid: z.literal(true) }),
    z.object({ valid: z.literal(false), reason: z.enum(["not_found", "unavailable"]) }),
]);

// Public: this route exposes only whether the link can be used.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    if (!isServiceRecordLinkToken(token)) {
        return withNoStore(NextResponse.json({ valid: false, reason: "not_found" }));
    }

    try {
        const response = await serverAPIClient.get(`/service-record/link/${token}`, serviceRecordUpstreamOptions);
        const result = LINK_STATUS.safeParse(response.data);
        if (!result.success) return withNoStore(upstreamJsonErrorResponse());
        return withNoStore(NextResponse.json(result.data, { status: response.status }));
    } catch (error) {
        return withNoStore(upstreamJsonErrorResponse(getUpstreamErrorStatus(error, 502)));
    }
}
