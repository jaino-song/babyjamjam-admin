/**
 * @jest-environment node
 */
import { createProblemDetails } from "@babyjamjam/shared";
import { NextRequest } from "next/server";

import { serverAPIClient } from "@/lib/api/server";
import { GET } from "../route";

jest.mock("@/lib/api/server", () => ({ serverAPIClient: { get: jest.fn() } }));

const get = jest.mocked(serverAPIClient.get);

function request(search = "", authenticated = true) {
  return new NextRequest(`http://localhost/api/dashboard/due${search}`, {
    headers: authenticated ? { cookie: "auth_token=test-token" } : undefined,
  });
}

beforeEach(() => {
  get.mockReset();
});

it("requires authentication before calling the backend", async () => {
  const response = await GET(request("", false));
  expect(response.status).toBe(401);
  await expect(response.json()).resolves.toMatchObject({ code: "AUTH_REQUIRED" });
  expect(get).not.toHaveBeenCalled();
});

it("forwards page and limit to the authenticated backend endpoint", async () => {
  const data = { page: 2, limit: 100, totalPages: 2, data: [] };
  get.mockResolvedValue({ status: 200, data });

  const response = await GET(request("?page=2&limit=100"));
  expect(get).toHaveBeenCalledWith("/clients/dashboard-due", {
    params: { page: "2", limit: "100" },
    headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
  });
  expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
  await expect(response.json()).resolves.toEqual(data);
});

it("leaves pagination defaults and validation to the backend", async () => {
  get.mockResolvedValue({ status: 200, data: [] });
  await GET(request());
  await GET(request("?page=&limit=invalid"));

  expect(get).toHaveBeenNthCalledWith(1, "/clients/dashboard-due", expect.objectContaining({ params: {} }));
  expect(get).toHaveBeenNthCalledWith(2, "/clients/dashboard-due", expect.objectContaining({
    params: { page: "", limit: "invalid" },
  }));
});

it("passes through a registered upstream problem response", async () => {
  const problem = createProblemDetails({ code: "VALIDATION_FAILED", requestId: "req-dashboard-due" });
  get.mockRejectedValue({ response: { status: problem.status, data: problem } });

  const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await GET(request());
    expect(response.status).toBe(problem.status);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    await expect(response.json()).resolves.toMatchObject(problem);
  } finally {
    consoleError.mockRestore();
  }
});
