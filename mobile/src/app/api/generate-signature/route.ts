import { NextRequest, NextResponse } from "next/server";
import { requestExpiredProblemResponse } from "@/lib/api/problem-responses";
/** Browser provider primitives are retired in favour of server-mediated jobs. */
export const POST: (request: NextRequest) => Promise<NextResponse> = async () => {
    return requestExpiredProblemResponse("eformsign provider operations are server-only");
};
