import type { NextRequest } from "next/server";
import { z } from "zod";

import { serverAPIClient } from "@/lib/api/server";
import { relayServiceRecord, serviceRecordBadRequest } from "@/lib/api/service-record-auth";

const YEAR = z.string().regex(/^\d{4}$/).transform(Number).pipe(z.number().min(2000).max(2100));

// The branch comes from the authenticated link on the backend.
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    return relayServiceRecord(request, token, "link", "service record holidays", async (options) => {
        const years = request.nextUrl.searchParams.getAll("year");
        if (years.length !== 1 || !YEAR.safeParse(years[0]).success) {
            return serviceRecordBadRequest("Supply one year between 2000 and 2100");
        }
        return serverAPIClient.get("/service-record/holidays", { ...options, params: { year: years[0] } });
    });
}
