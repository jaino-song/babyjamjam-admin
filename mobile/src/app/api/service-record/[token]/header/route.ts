import type { NextRequest } from "next/server";

import { readJsonObjectBody } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord } from "@/lib/api/service-record-auth";

export async function PUT(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    return relayServiceRecord(request, token, "case", "save service record header", async (options) =>
        serverAPIClient.put("/service-record/header", await readJsonObjectBody(request), options),
    );
}
