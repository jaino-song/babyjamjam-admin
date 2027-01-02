import { NextRequest, NextResponse } from "next/server";
import { requestExpiredProblemResponse } from "@/lib/api/problem-responses";
/** Legacy provider refresh path retained as a deterministic tombstone. */
export const POST: (request: NextRequest) => Promise<NextResponse> = async () => {
    return requestExpiredProblemResponse("Raw eformsign credentials are not exposed");
};
