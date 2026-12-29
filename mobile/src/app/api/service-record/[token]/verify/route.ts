import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getUpstreamErrorStatus, parseBody, upstreamJsonErrorResponse, withNoStore } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import {
    isServiceRecordAccessToken,
    isServiceRecordLinkToken,
    serviceRecordBadRequest,
    serviceRecordUpstreamOptions,
    setServiceRecordAccessCookie,
} from "@/lib/api/service-record-auth";

const PHONE_CHALLENGE = z.object({
    phone: z.string().max(64).regex(/^\+?[\d ().-]+$/).refine((value) => value.replace(/\D/g, "").length >= 10),
});
const VERIFICATION_RESULT = z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), accessToken: z.custom<string>(isServiceRecordAccessToken) }),
    z.object({ ok: z.literal(false), reason: z.literal("verification_failed") }),
]);

// Public: the route segment is the sole source of the phone challenge's link.
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    if (!isServiceRecordLinkToken(token)) return serviceRecordBadRequest("Invalid service record link");

    const body = await parseBody(PHONE_CHALLENGE, request);
    if (body.response) return body.response;

    try {
        const response = await serverAPIClient.post("/service-record/verify", {
            linkToken: token,
            phone: body.data.phone,
        }, serviceRecordUpstreamOptions);
        const result = VERIFICATION_RESULT.safeParse(response.data);
        if (!result.success) return withNoStore(upstreamJsonErrorResponse());

        if (!result.data.ok) {
            return withNoStore(NextResponse.json(result.data, { status: response.status }));
        }
        const verifiedResponse = withNoStore(NextResponse.json({ ok: true }, { status: response.status }));
        setServiceRecordAccessCookie(verifiedResponse, token, result.data.accessToken);
        return verifiedResponse;
    } catch (error) {
        return withNoStore(upstreamJsonErrorResponse(getUpstreamErrorStatus(error, 502)));
    }
}
