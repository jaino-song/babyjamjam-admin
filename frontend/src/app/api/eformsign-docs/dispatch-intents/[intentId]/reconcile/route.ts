import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { serverAPIClient } from "@/lib/api/server";
import {
  authRequiredResponse,
  errorResponse,
  getAuthHeaders,
  getAuthToken,
  invalidJsonResponse,
  localValidationProblemResponse,
  readJsonObjectBody,
  withNoStore,
} from "@/lib/api/route-utils";

const confirmationSchema = z.object({
  jobId: z.string().uuid(),
  attemptCount: z.number().int().positive().max(2_147_483_647),
}).strict();

export async function POST(request: NextRequest, { params }: { params: Promise<{ intentId: string }> }) {
  const token = getAuthToken(request);
  if (!token) return authRequiredResponse();

  try {
    const { intentId } = await params;
    const input = confirmationSchema.safeParse(await readJsonObjectBody(request));
    if (!z.string().uuid().safeParse(intentId).success || !input.success) {
      return localValidationProblemResponse([{
        pointer: "",
        code: "INVALID_FORMAT",
        detail: "작업과 시도 식별자를 확인해 주세요.",
        location: "body",
      }]);
    }
    await serverAPIClient.post(`/eformsign-docs/dispatch-intents/${encodeURIComponent(intentId)}/reconcile`, {
      ...input.data,
      outcome: "not_delivered",
      reason: "이폼사인에서 이 작업으로 생성되거나 발송된 계약서가 없음을 확인했습니다.",
    }, { headers: getAuthHeaders(token) });
    return withNoStore(new NextResponse(null, { status: 204 }));
  } catch (error) {
    return invalidJsonResponse(error) ?? errorResponse(error, "confirm contract non-delivery", "mutation");
  }
}
