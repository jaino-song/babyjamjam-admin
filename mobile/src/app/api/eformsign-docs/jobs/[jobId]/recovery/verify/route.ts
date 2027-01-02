import type { NextRequest, NextResponse } from "next/server";

import { documentJobPost, type JobRouteContext } from "../../../proxy";

export function POST(request: NextRequest, context: JobRouteContext): Promise<NextResponse> {
  return documentJobPost(request, context, "recovery/verify");
}
