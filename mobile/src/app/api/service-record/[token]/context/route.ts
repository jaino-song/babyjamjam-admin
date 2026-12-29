import type { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord } from "@/lib/api/service-record-auth";

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    return relayServiceRecord(request, token, "case", "service record context", async (options) =>
        serverAPIClient.get("/service-record/context", options),
    );
}
