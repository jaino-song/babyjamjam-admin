import type { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord } from "@/lib/api/service-record-auth";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    return relayServiceRecord(request, token, "case", "finalize service record", async (options) =>
        serverAPIClient.post("/service-record/finalize", {}, options),
    );
}
