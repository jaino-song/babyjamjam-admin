import { NextRequest, NextResponse } from "next/server";
import { requestExpiredProblemResponse } from "@/lib/api/problem-responses";
/** Provider credentials are server-custodied; this legacy path is a tombstone. */
export const POST: (request: NextRequest) => Promise<NextResponse> = async () => {
    return requestExpiredProblemResponse("Raw eformsign credentials are not exposed");
};
