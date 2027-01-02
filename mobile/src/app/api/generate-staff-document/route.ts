import { NextRequest, NextResponse } from "next/server";
import { requestExpiredProblemResponse } from "@/lib/api/problem-responses";
/** Browser provider primitives are retired in favour of finalize-headless. */
export const POST: (request: NextRequest) => Promise<NextResponse> = async () => {
    return requestExpiredProblemResponse("Use the server-mediated eformsign finalize operation");
};
