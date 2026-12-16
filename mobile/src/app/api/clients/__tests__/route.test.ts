/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";

import { createProblemDetails } from "@babyjamjam/shared";
import { serverAPIClient } from "@/lib/api/server";
import { getErrorMessage } from "@/lib/errors/api-error-mapper";
import { GET as getClients, POST as createClient } from "../route";
import { GET as getClient, PATCH as updateClient, DELETE as deleteClient } from "../[id]/route";
import { PATCH as terminateClient } from "../[id]/terminate/route";
import { POST as previewTermination } from "../[id]/terminate/preview/route";
import { PATCH as requestReplacement } from "../[id]/request-replacement/route";
import { PATCH as completeReplacement } from "../[id]/complete-replacement/route";
import { GET as checkClientPhone } from "../check-phone/route";

jest.mock("@/lib/api/server", () => ({
  serverAPIClient: {
    delete: jest.fn(),
    get: jest.fn(),
    patch: jest.fn(),
    post: jest.fn(),
  },
}));

const mockGet = serverAPIClient.get as jest.Mock;
const mockPatch = serverAPIClient.patch as jest.Mock;
const mockPost = serverAPIClient.post as jest.Mock;
const mockDelete = serverAPIClient.delete as jest.Mock;

function createRequest(path: string, init: { method?: string; body?: BodyInit; headers?: Record<string, string> } = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: init.method,
    headers: {
      cookie: "auth_token=auth-token",
      ...init.headers,
    },
    body: init.body,
  });
}

async function expectLocalValidationResponse(response: Response, legacyError: string) {
  expect(response.status).toBe(400);
  expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
  expect(response.headers.get("Content-Type")).toBe("application/problem+json");
  expect(response.headers.get("Content-Language")).toBe("ko-KR");

  const body = await response.json();
  expect(body).toEqual(expect.objectContaining({
    code: "VALIDATION_FAILED",
    status: 400,
    outcome: "NOT_APPLIED",
    error: legacyError,
    requestId: response.headers.get("X-Request-Id"),
  }));
  expect(body.requestId).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
  expect(Array.isArray(body.errors)).toBe(true);
  expect(Array.isArray(body.issues)).toBe(true);
  return body;
}

describe("client API routes", () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockGet.mockReset();
    mockPatch.mockReset();
    mockPost.mockReset();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it.each([true, false])("uses the dedicated phone check and preserves exists=%s", async (exists) => {
    mockGet.mockResolvedValue({ data: { exists } });

    const response = await checkClientPhone(createRequest("/api/clients/check-phone?phone=010-1234-5678"));

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith("/clients/check-phone", {
      params: { phone: "01012345678" },
      headers: { Authorization: "Bearer auth-token" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
    await expect(response.json()).resolves.toEqual({ exists });
  });

  it.each(["", "?phone=abc", "?phone=010123"])("does not query the backend for incomplete phone input %s", async (query) => {
    const response = await checkClientPhone(createRequest(`/api/clients/check-phone${query}`));

    expect(mockGet).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({ exists: false });
  });

  it.each([undefined, null, {}, { exists: "false" }])("rejects a malformed phone check response %p", async (data) => {
    mockGet.mockResolvedValue({ data });

    const response = await checkClientPhone(createRequest("/api/clients/check-phone?phone=01012345678"));

    expect(response.status).toBe(502);
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
    expect(await response.json()).not.toHaveProperty("exists");
  });

  it("does not mark a failed phone check as available or log request secrets", async () => {
    const error = Object.assign(new Error("Request failed with status code 400"), {
      config: { headers: { Authorization: "Bearer private-test-token" }, params: { phone: "01012345678" } },
    });
    mockGet.mockRejectedValue(error);

    const response = await checkClientPhone(createRequest("/api/clients/check-phone?phone=01012345678"));

    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).not.toHaveProperty("exists");
    expect(body.error).toContain("확인하지 못했습니다");
    expect(consoleErrorSpy).toHaveBeenCalledWith("[API] Error checking phone");
    expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain("private-test-token");
    expect(JSON.stringify(body)).not.toContain("01012345678");
  });

  it("preserves backend status and payload when listing clients", async () => {
    mockGet.mockResolvedValue({
      status: 403,
      data: { error: "branch access denied" },
    });

    const response = await getClients(createRequest("/api/clients?page=2&limit=10"));

    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
    await expect(response.json()).resolves.toEqual({ error: "branch access denied" });
  });

  it("rejects malformed create JSON before proxying", async () => {
    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      }),
    );

    await expectLocalValidationResponse(response, "Request body must be valid JSON");
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("rejects create bodies missing required fields before proxying", async () => {
    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // missing the required booleans careCenter/voucherClient/breastPump
        body: JSON.stringify({ name: "Baby Kim" }),
      }),
    );

    expect(response.status).toBe(400);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("forwards the validated create body to the backend", async () => {
    mockPost.mockResolvedValue({ status: 201, data: { id: 7 } });

    const payload = {
      name: "Baby Kim",
      careCenter: false,
      voucherClient: true,
      breastPump: false,
      primaryEmployeeId: 12,
    };

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ id: 7 });
    expect(mockPost).toHaveBeenCalledWith("/clients", payload, expect.any(Object));
  });

  it("routes confirmed employee activation through the protected backend endpoint", async () => {
    mockPost.mockResolvedValue({ status: 201, data: { id: 8 } });

    const payload = {
      name: "Baby Kim",
      careCenter: false,
      voucherClient: true,
      breastPump: false,
      primaryEmployeeId: 12,
      confirmedUnavailableEmployeeIds: [12],
    };

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );

    expect(response.status).toBe(201);
    expect(mockPost).toHaveBeenCalledWith(
      "/clients/with-employee-activation",
      payload,
      expect.any(Object),
    );
  });

  it("preserves a validated server-authoritative employee confirmation response", async () => {
    const confirmation = {
      code: "EMPLOYEE_ACTIVATION_CONFIRMATION_REQUIRED",
      unavailableEmployees: [{ id: 12, name: "김관리" }],
    };
    mockPost.mockRejectedValue({ response: { status: 409, data: confirmation } });

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Baby Kim",
          careCenter: false,
          voucherClient: true,
          breastPump: false,
          primaryEmployeeId: 12,
        }),
      }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual(confirmation);
    expect(mockPost).toHaveBeenCalledWith("/clients", expect.any(Object), expect.any(Object));
  });

  it("surfaces a safe backend validation message through the client error mapper", async () => {
    const message = "duration must equal the Korean business-day count (15) for the submitted service period";
    mockPost.mockRejectedValue({
      response: {
        status: 400,
        data: { message, error: "Bad Request" },
      },
    });

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Baby Kim",
          careCenter: false,
          voucherClient: true,
          breastPump: false,
        }),
      }),
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual({ error: "서비스 기간의 실제 이용일 수는 15일이에요. 입력한 이용일 수를 확인해 주세요." });
    expect(getErrorMessage({ response: { status: 400, data: body } }, "ko")).toBe(body.error);
  });

  it("preserves the safe duplicate-client conflict payload", async () => {
    mockPost.mockRejectedValue({
      response: {
        status: 409,
        data: {
          message: "이미 같은 전화번호의 고객이 있습니다.",
          clientId: 73,
          internal: "discarded",
        },
      },
    });

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Baby Kim",
          careCenter: false,
          voucherClient: true,
          breastPump: false,
        }),
      }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      message: "이미 같은 전화번호의 고객이 있습니다.",
      clientId: 73,
    });
  });

  it("passes a converted duplicate-phone problem body through with its code intact", async () => {
    const problem = createProblemDetails({
      code: "CLIENT_PHONE_ALREADY_REGISTERED",
      requestId: "req-duplicate-phone",
      outcome: "NOT_APPLIED",
      errors: [{
        pointer: "/phone",
        code: "INVALID_VALUE",
        detail: "같은 전화번호의 고객이 이미 등록되어 있습니다.",
        location: "body",
      }],
    });
    // 백엔드 경계는 구버전 호환으로 message/error를 실어 보낸다.
    mockPost.mockRejectedValue({
      response: {
        status: 409,
        data: { ...problem, statusCode: problem.status, message: problem.detail, error: problem.detail },
      },
    });

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Baby Kim",
          careCenter: false,
          voucherClient: true,
          breastPump: false,
        }),
      }),
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body).toEqual(expect.objectContaining({
      code: "CLIENT_PHONE_ALREADY_REGISTERED",
      status: 409,
      requestId: "req-duplicate-phone",
      outcome: "NOT_APPLIED",
    }));
  });

  it.each([
    [400, "SELECT 1 FROM clients"],
    [409, "SELECT id + 1 FROM clients"],
    [422, "SELECT CASE WHEN id = 1 THEN 'one' ELSE 'other' END FROM clients"],
    [400, "SELECT u.id FROM users u"],
    [409, "SELECT u.id FROM users u WHERE u.id = 1"],
    [422, "SELECT u.id FROM users AS u WHERE u.id = 1"],
    [400, "SELECT u.id FROM users u JOIN teams t ON t.id = u.team_id"],
  ] as const)("does not expose SQL diagnostics in a %i BFF response", async (status, message) => {
    mockGet.mockRejectedValue({
      response: {
        status,
        data: { message },
      },
    });

    const response = await getClients(createRequest("/api/clients"));

    expect(response.status).toBe(status);
    const body = await response.json();
    const expected = {
      400: "입력 정보가 요청 조건에 맞지 않아요. 입력 내용을 확인해 주세요.",
      409: "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.",
      422: "입력 정보가 처리 조건에 맞지 않아요.",
    };
    expect(body).toEqual({ error: expected[status] });
    expect(JSON.stringify(body)).not.toContain(message);
  });

  it.each([
    {
      message: "Bearer upstream-secret",
      clientId: 73,
      internal: "should not reach the client",
    },
    {
      message: "SELECT * FROM Client WHERE id = 73",
      clientId: 73,
      diagnostics: { query: "SELECT * FROM Client WHERE id = 73" },
    },
    {
      message: "SELECT phone FROM Client WHERE id = 73",
      clientId: 73,
    },
    {
      message: "SELECT phone FROM Client",
      clientId: 73,
    },
    {
      message: "SELECT phone FROM Client;",
      clientId: 73,
    },
    {
      message: 'SELECT "phone", "email" FROM "Client" WHERE "id" = 73',
      clientId: 73,
    },
    {
      message: "SELECT count(*) FROM Client WHERE id = 73;",
      clientId: 73,
    },
    {
      message: "SELECT COUNT(*) FROM Client",
      clientId: 73,
    },
    {
      message: "SELECT 1 FROM clients",
      clientId: 73,
    },
    {
      message: "SELECT id + 1 FROM clients",
      clientId: 73,
    },
    {
      message: "SELECT 'client' AS label FROM clients",
      clientId: 73,
    },
    {
      message: "SELECT CASE WHEN id = 1 THEN 'one' ELSE 'other' END FROM clients",
      clientId: 73,
    },
    {
      message: "SELECT CAST(id AS TEXT) AS label FROM clients",
      clientId: 73,
    },
    {
      message: "SELECT (COALESCE(id, 0) + 1) AS next_id FROM clients",
      clientId: 73,
    },
    {
      message: "SELECT u.id FROM users u WHERE u.id = 1",
      clientId: 73,
    },
    {
      error: "Internal stack trace at /workspace/apps/api/client.service.ts:73",
      clientId: 73,
      internal: "should not reach the client",
    },
  ])("suppresses unsafe non-Prisma 409 conflict payloads (%o)", async (data) => {
    mockPost.mockRejectedValue({
      response: {
        status: 409,
        data,
      },
    });

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Baby Kim",
          careCenter: false,
          voucherClient: true,
          breastPump: false,
        }),
      }),
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body).toEqual({ error: expect.stringMatching(/[가-힣].*요[.!]?$/) });
    expect(JSON.stringify(body)).not.toContain("upstream-secret");
    expect(JSON.stringify(body)).not.toContain("SELECT * FROM Client");
    expect(JSON.stringify(body)).not.toContain("clientId");
    expect(JSON.stringify(body)).not.toContain("internal");
    expect(JSON.stringify(body)).not.toContain("/workspace/apps/api");
  });

  it("preserves Prisma metadata for a message-less phone conflict", async () => {
    mockPost.mockRejectedValue({
      response: {
        status: 409,
        data: {
          code: "P2002",
          error: "Conflict",
          field: "phone",
        },
      },
    });

    const response = await createClient(
      createRequest("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Baby Kim",
          careCenter: false,
          voucherClient: true,
          breastPump: false,
        }),
      }),
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body).toEqual({
      error: expect.stringMatching(/[가-힣].*요[.!]?$/),
      code: "P2002",
      field: "phone",
    });
    expect(getErrorMessage({ response: { status: 409, data: body } }, "ko")).toBe(
      "연락처 정보가 이미 등록돼 있어요.",
    );
  });

  it("rejects invalid client detail IDs before proxying", async () => {
    const response = await getClient(
      createRequest("/api/clients/not-a-number"),
      { params: Promise.resolve({ id: "not-a-number" }) },
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      code: "VALIDATION_FAILED",
      status: 400,
      outcome: "NOT_APPLIED",
      error: "Invalid client id",
      errors: [{ pointer: "/id", code: "INVALID_FORMAT", detail: "입력 형식이 올바르지 않아요.", location: "path" }],
    }));
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("rejects malformed request-replacement JSON before proxying", async () => {
    const response = await requestReplacement(
      createRequest("/api/clients/12/request-replacement", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    await expectLocalValidationResponse(response, "Request body must be valid JSON");
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("rejects malformed update-client JSON before proxying", async () => {
    const response = await updateClient(
      createRequest("/api/clients/12", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    await expectLocalValidationResponse(response, "Request body must be valid JSON");
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("rejects update-client bodies with wrong field types before proxying", async () => {
    const response = await updateClient(
      createRequest("/api/clients/12", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // careCenter must be a boolean per UpdateClientDto
        body: JSON.stringify({ careCenter: "yes" }),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    await expectLocalValidationResponse(response, "Invalid request body");
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("forwards the validated update-client body to the backend", async () => {
    mockPatch.mockResolvedValue({ status: 200, data: { id: 12 } });

    const payload = { name: "Baby Lee", careCenter: true, primaryEmployeeId: 3 };

    const response = await updateClient(
      createRequest("/api/clients/12", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ id: 12 });
    expect(mockPatch).toHaveBeenCalledWith("/clients/12", payload, expect.any(Object));
  });

  it("forwards a nullable primary employee id when an edit clears the assignment", async () => {
    mockPatch.mockResolvedValue({ status: 200, data: { id: 12, primaryEmployeeId: null } });

    const payload = { primaryEmployeeId: null };
    const response = await updateClient(
      createRequest("/api/clients/12", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ id: 12, primaryEmployeeId: null });
    expect(mockPatch).toHaveBeenCalledWith("/clients/12", payload, expect.any(Object));
  });

  it("rejects malformed terminate JSON before proxying", async () => {
    const response = await terminateClient(
      createRequest("/api/clients/12/terminate", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    await expectLocalValidationResponse(response, "Request body must be valid JSON");
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("forwards an authenticated termination preview POST without a body", async () => {
    const preview = { state: "estimate", recordWindowClosesAt: null };
    mockPost.mockResolvedValueOnce({ status: 200, data: preview });

    const response = await previewTermination(
      createRequest("/api/clients/12/terminate/preview", { method: "POST" }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith("/clients/12/terminate/preview", undefined, {
      headers: { Authorization: "Bearer auth-token" },
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(preview);
  });

  it("rejects terminate bodies with a wrong reason type before proxying", async () => {
    const response = await terminateClient(
      createRequest("/api/clients/12/terminate", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // reason must be a string per TerminateServiceDto
        body: JSON.stringify({ reason: 42 }),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(response.status).toBe(400);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("forwards the validated terminate body to the backend", async () => {
    mockPatch.mockResolvedValue({ status: 200, data: { status: "terminated" } });

    const payload = { reason: "client moved" };

    const response = await terminateClient(
      createRequest("/api/clients/12/terminate", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "terminated" });
    expect(mockPatch).toHaveBeenCalledWith("/clients/12/terminate", payload, expect.any(Object));
  });

  it("rejects request-replacement bodies missing the required primary employee id", async () => {
    const response = await requestReplacement(
      createRequest("/api/clients/12/request-replacement", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // newPrimaryEmployeeId is @IsInt (required) per RequestReplacementDto
        body: JSON.stringify({ newSecondaryEmployeeId: 5 }),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(response.status).toBe(400);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("forwards the validated request-replacement body to the backend", async () => {
    mockPatch.mockResolvedValue({ status: 200, data: { status: "replacement_requested" } });

    const payload = { newPrimaryEmployeeId: 8, newSecondaryEmployeeId: null };

    const response = await requestReplacement(
      createRequest("/api/clients/12/request-replacement", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "replacement_requested" });
    expect(mockPatch).toHaveBeenCalledWith(
      "/clients/12/request-replacement",
      payload,
      expect.any(Object),
    );
  });

  it("rejects malformed complete-replacement JSON before proxying", async () => {
    const response = await completeReplacement(
      createRequest("/api/clients/12/complete-replacement", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    await expectLocalValidationResponse(response, "Request body must be valid JSON");
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("forwards an empty complete-replacement body to the backend", async () => {
    mockPatch.mockResolvedValue({ status: 200, data: { status: "active" } });

    const response = await completeReplacement(
      createRequest("/api/clients/12/complete-replacement", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: "12" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "active" });
    expect(mockPatch).toHaveBeenCalledWith(
      "/clients/12/complete-replacement",
      {},
      expect.any(Object),
    );
  });
});

describe("client API routes auth rejection", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
    mockPost.mockReset();
  });

  function noAuthRequest(path: string, method = "GET"): NextRequest {
    return new NextRequest(`http://localhost${path}`, { method });
  }

  it("rejects client detail GET without auth_token", async () => {
    const response = await getClient(noAuthRequest("/api/clients/12"), {
      params: Promise.resolve({ id: "12" }),
    });
    expect(response.status).toBe(401);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("rejects client update without auth_token", async () => {
    const response = await updateClient(noAuthRequest("/api/clients/12", "PATCH"), {
      params: Promise.resolve({ id: "12" }),
    });
    expect(response.status).toBe(401);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("rejects client delete without auth_token", async () => {
    const response = await deleteClient(noAuthRequest("/api/clients/12", "DELETE"), {
      params: Promise.resolve({ id: "12" }),
    });
    expect(response.status).toBe(401);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("rejects terminate without auth_token", async () => {
    const response = await terminateClient(noAuthRequest("/api/clients/12/terminate", "PATCH"), {
      params: Promise.resolve({ id: "12" }),
    });
    expect(response.status).toBe(401);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("rejects request-replacement without auth_token", async () => {
    const response = await requestReplacement(
      noAuthRequest("/api/clients/12/request-replacement", "PATCH"),
      { params: Promise.resolve({ id: "12" }) },
    );
    expect(response.status).toBe(401);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("rejects complete-replacement without auth_token", async () => {
    const response = await completeReplacement(
      noAuthRequest("/api/clients/12/complete-replacement", "PATCH"),
      { params: Promise.resolve({ id: "12" }) },
    );
    expect(response.status).toBe(401);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("rejects check-phone without auth_token", async () => {
    const response = await checkClientPhone(noAuthRequest("/api/clients/check-phone?phone=01000000000"));
    expect(response.status).toBe(401);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
