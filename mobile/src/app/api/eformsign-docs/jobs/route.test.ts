/** @jest-environment node */
import { jwtDecode } from "jwt-decode";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

import { serverAPIClient } from "@/lib/api/server";
import { DOCUMENT_JOBS_BRANCH_HEADER, DOCUMENT_JOBS_PATH } from "@/lib/eformsign/document-jobs-contract";
import { config, middleware } from "@/middleware";

import { POST as cancel } from "./[jobId]/cancel/route";
import { POST as open } from "./[jobId]/recovery/open/route";
import { POST as verify } from "./[jobId]/recovery/verify/route";
import { POST as retry } from "./[jobId]/retry/route";
import { GET } from "./route";

jest.mock("jwt-decode", () => ({ jwtDecode: jest.fn() }));
jest.mock("@/lib/api/server", () => ({ serverAPIClient: { get: jest.fn(), post: jest.fn() } }));
const getBackend = jest.mocked(serverAPIClient.get);
const postBackend = jest.mocked(serverAPIClient.post);
const jobId = "e9226841-8628-41b2-85c3-d3e716dc7500";
const replacementId = "e9226841-8628-41b2-85c3-d3e716dc7501";
const branchId = "branch-1";
const time = "2026-12-30T05:30:00.000Z";
const job = {
  jobId, status: "requires_attention", source: "staff", documentKind: "service_contract",
  jobType: "create_document", clientName: "테스트 고객", attempts: 3, createdAt: time,
  startedAt: time, completedAt: time, updatedAt: time, recoveryKind: "verify_result",
  recoveryPresentation: "iframe", failureReasonCode: "PROVIDER_STATE_UNAVAILABLE", cancellable: false, retryable: false,
};
const upstreamJob = { ...job, progressStep: "manual_in_progress:private-holder:1", lastErrorCode: "private provider details" };
const claim = { jobId, claimEpoch: "3", claimExpiresAt: time };

function request(path = "", options: { method?: string; cookie?: string; branch?: string; body?: string } = {}) {
  const {
    method = "GET", cookie = `auth_token=test-session; selected_branch_id=${branchId}`,
    branch = branchId, body,
  } = options;
  return new NextRequest(`https://mobile.example.test${DOCUMENT_JOBS_PATH}${path}?target=discard`, {
    method, headers: { cookie, [DOCUMENT_JOBS_BRANCH_HEADER]: branch }, body,
  });
}

function post(action: string, body?: string) {
  return request(`/${jobId}/${action}`, { method: "POST", body });
}

const context = (id = jobId) => ({ params: Promise.resolve({ jobId: id }) });

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(jwtDecode).mockReturnValue({ type: "access", sid: "test-session-id", exp: Math.floor(Date.now() / 1000) + 60 });
});

it.each(["/eformsign-recovery-bridge.html", "/eformsign-recovery-bridge.js", DOCUMENT_JOBS_PATH,
  `${DOCUMENT_JOBS_PATH}/${jobId}/recovery/open`, `${DOCUMENT_JOBS_PATH}/${jobId}/recovery/verify`,
  `${DOCUMENT_JOBS_PATH}/${jobId}/retry`, `${DOCUMENT_JOBS_PATH}/${jobId}/cancel`])(
  "middleware matches %s and only lets an authenticated selected branch through",
  async path => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
    const makeRequest = (cookie: string) => new NextRequest(`https://mobile.example.test${path}`, { headers: { cookie } });
    const authenticated = await middleware(makeRequest(`auth_token=test-session; selected_branch_id=${branchId}`));
    expect(authenticated.headers.get("x-middleware-next")).toBe("1");
    for (const cookie of ["", "auth_token=test-session"]) {
      const unauthenticated = await middleware(makeRequest(cookie));
      expect(unauthenticated.headers.get("x-middleware-next")).toBeNull();
      expect(unauthenticated.status).toBe(path.startsWith("/api/") ? (cookie ? 403 : 401) : 307);
    }
  },
);

it("projects and serves only staff contract attention jobs with a no-store policy", async () => {
  getBackend.mockResolvedValue({ status: 200, data: {
    active: [upstreamJob], recent: [upstreamJob],
    requiresAttention: [
      upstreamJob,
      { ...upstreamJob, documentKind: "service_record" },
      { ...upstreamJob, source: "auto_finalize" },
      { ...upstreamJob, status: "completed" },
    ],
  } });
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({ requiresAttention: [{ ...job, claimed: true }] });
  expect(getBackend).toHaveBeenCalledWith("/eformsign-docs/jobs", expect.objectContaining({
    headers: { Authorization: "Bearer test-session" }, maxRedirects: 0,
  }));
});

it("rejects missing JWTs and branch changes before contacting upstream", async () => {
  const unauthenticated = await GET(request("", { cookie: "" }));
  const wrongBranch = await open(request(`/${jobId}/recovery/open`, { method: "POST", branch: "branch-2" }), context());
  expect(unauthenticated.status).toBe(401);
  expect(wrongBranch.status).toBe(403);
  expect(wrongBranch.headers.get("cache-control")).toContain("no-store");
  expect(getBackend).not.toHaveBeenCalled();
  expect(postBackend).not.toHaveBeenCalled();
});

it.each([
  ["open object", open, "recovery/open", "{}"],
  ["retry object", retry, "retry", "{}"],
  ["cancel object", cancel, "cancel", "{}"],
  ["verify unknown field", verify, "recovery/verify", '{"claimEpoch":"3","documentId":"other"}'],
  ["verify noncanonical epoch", verify, "recovery/verify", '{"claimEpoch":"03"}'],
  ["verify no body", verify, "recovery/verify", undefined],
] as const)("rejects %s and invalid job ids locally", async (_label, handler, action, body) => {
  expect((await handler(post(action, body), context())).status).toBe(400);
  expect((await handler(post(action), context("../retry"))).status).toBe(400);
  expect(postBackend).not.toHaveBeenCalled();
});

it.each(["editable", "verify_only"] as const)("opens a bound %s recovery with no request body", async kind => {
  const data = { ...claim, kind, ...(kind === "editable" ? { document: { companyId: "company", templateId: "template", documentId: "doc" } } : {}) };
  postBackend.mockResolvedValue({ status: 200, data });
  const response = await open(post("recovery/open"), context());
  expect(await response.json()).toEqual(data);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(postBackend).toHaveBeenCalledWith(`/eformsign-docs/jobs/${jobId}/recovery/open`, undefined, expect.objectContaining({ maxRedirects: 0 }));
});

it("opts in to compose only on the empty upstream open and rejects extra response data", async () => {
  const data = { ...claim, kind: "compose", document: {
    companyId: "company", templateId: "template", prefill: {
      document_name: `계약서 [${"a".repeat(32)}]`,
      fields: [{ id: "이용자 성명", value: "테스트 고객" }],
      recipients: [{ step_idx: "2", step_type: "05", name: "테스트 고객", id: "", use_sms: true, use_mail: false }],
    },
  } };
  postBackend.mockResolvedValueOnce({ status: 200, data });
  const response = await open(post("recovery/open"), context());
  expect(await response.json()).toEqual(data);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(postBackend).toHaveBeenCalledWith(`/eformsign-docs/jobs/${jobId}/recovery/open`, undefined, expect.objectContaining({
    headers: { Authorization: "Bearer test-session", "x-eformsign-editor": "embedded-create-v1" },
  }));
  postBackend.mockResolvedValueOnce({ status: 200, data: { ...data, document: {
    ...data.document, prefill: { ...data.document.prefill, quick_processing: true },
  } } });
  const invalid = await open(post("recovery/open"), context());
  expect(invalid.status).toBe(502);
  expect(await invalid.json()).toEqual({ code: "RECOVERY_UNAVAILABLE" });
});

it("only forwards the verification epoch and rejects mismatched or extra response data", async () => {
  const req = () => post("recovery/verify", '{"claimEpoch":"3"}');
  postBackend.mockResolvedValueOnce({ status: 200, data: { kind: "verified", jobId, claimEpoch: "3" } });
  expect(await (await verify(req(), context())).json()).toEqual({ kind: "verified", jobId, claimEpoch: "3" });
  expect(postBackend).toHaveBeenCalledWith(`/eformsign-docs/jobs/${jobId}/recovery/verify`, { claimEpoch: "3" }, expect.objectContaining({
    headers: { Authorization: "Bearer test-session" },
  }));
  for (const data of [
    { kind: "verified", jobId: replacementId, claimEpoch: "3" },
    { kind: "verified", jobId, claimEpoch: "4" },
    { kind: "verified", jobId, claimEpoch: "3", payload: "private" },
  ]) {
    postBackend.mockResolvedValueOnce({ status: 200, data });
    const response = await verify(req(), context());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ code: "RECOVERY_UNAVAILABLE" });
  }
  postBackend.mockResolvedValueOnce({ status: 200, data: { ...claim, jobId: replacementId, kind: "verify_only" } });
  expect((await open(post("recovery/open"), context())).status).toBe(502);
  postBackend.mockResolvedValueOnce({ status: 200, data: { ...claim, kind: "verify_only", document: { documentId: "wrong" } } });
  expect((await open(post("recovery/open"), context())).status).toBe(502);
});

it("sanitizes conflicts, unexpected statuses, network failures and malformed lists", async () => {
  postBackend.mockResolvedValueOnce({ status: 409, data: {
    code: "MANUAL_RECOVERY_CLAIMED", reason: "claim_conflict", expiresAt: time, message: "private",
  } });
  const response = await open(post("recovery/open"), context());
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ code: "MANUAL_RECOVERY_CLAIMED", reason: "claim_conflict", expiresAt: time });
  postBackend.mockResolvedValueOnce({ status: 302, data: { message: "private" } });
  expect((await retry(post("retry"), context())).status).toBe(502);
  postBackend.mockRejectedValueOnce(new Error("private"));
  expect(await (await cancel(post("cancel"), context())).json()).toEqual({ code: "RECOVERY_UNAVAILABLE" });
  getBackend.mockResolvedValueOnce({ status: 200, data: { requiresAttention: [upstreamJob, upstreamJob] } });
  expect((await GET(request())).status).toBe(502);
});

it("accepts a queued replacement ID on retry and requires the original job ID on cancellation", async () => {
  postBackend.mockResolvedValueOnce({ status: 200, data: { jobId: replacementId, status: "queued" } });
  expect(await (await retry(post("retry"), context())).json()).toEqual({ jobId: replacementId, status: "queued" });
  postBackend.mockResolvedValueOnce({ status: 200, data: { jobId: replacementId, outcome: "cancelled" } });
  expect((await cancel(post("cancel"), context())).status).toBe(502);
  postBackend.mockResolvedValueOnce({ status: 200, data: { jobId, outcome: "already_cancelled" } });
  expect(await (await cancel(post("cancel"), context())).json()).toEqual({ jobId, outcome: "already_cancelled" });
});
