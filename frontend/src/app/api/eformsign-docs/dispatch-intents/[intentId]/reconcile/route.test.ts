/** @jest-environment node */
import { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";

import { POST } from "./route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { post: jest.fn() } }));

const intentId = "11111111-1111-4111-8111-111111111111";
const jobId = "22222222-2222-4222-8222-222222222222";
const post = jest.mocked(serverAPIClient.post);

function confirm(body: unknown, authenticated = true, target = intentId) {
  return POST(new NextRequest("http://localhost/api/eformsign-docs/dispatch-intents/reconcile", {
    method: "POST",
    headers: authenticated ? { cookie: "auth_token=test" } : {},
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ intentId: target }) });
}

beforeEach(() => post.mockReset());

it("sends only the operator's exact job and attempt with a non-delivery attestation", async () => {
  post.mockResolvedValue({ data: { status: "reconciled_not_delivered" } });
  const response = await confirm({ jobId, attemptCount: 2 });
  expect(response.status).toBe(204);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(post).toHaveBeenCalledWith(`/eformsign-docs/dispatch-intents/${intentId}/reconcile`, {
    jobId, attemptCount: 2, outcome: "not_delivered", reason: expect.any(String),
  }, { headers: { Authorization: "Bearer test" } });
});

it("requires an authenticated request and valid job, attempt and intent identifiers", async () => {
  expect((await confirm({ jobId, attemptCount: 2 }, false)).status).toBe(401);
  expect((await confirm({ jobId, attemptCount: 0 })).status).toBe(400);
  expect((await confirm({ jobId: "invalid", attemptCount: 2 })).status).toBe(400);
  expect((await confirm({ jobId, attemptCount: 2 }, true, "invalid")).status).toBe(400);
  expect((await confirm({ jobId, attemptCount: 2, providerDocumentId: "untrusted" })).status).toBe(400);
  expect(post).not.toHaveBeenCalled();
});
