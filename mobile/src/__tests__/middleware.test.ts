/**
 * @jest-environment node
 */
import { jwtDecode } from "jwt-decode";
import { NextRequest } from "next/server";

import { middleware } from "../middleware";

jest.mock("jwt-decode", () => ({
  jwtDecode: jest.fn(),
}));

const mockJwtDecode = jwtDecode as jest.Mock;

function createRequest(pathname: string, cookie?: string, method = "GET"): NextRequest {
  return new NextRequest(`http://localhost${pathname}`, {
    headers: {
      host: "localhost",
      ...(cookie ? { cookie } : {}),
    },
    method,
  });
}

describe("middleware API route protection", () => {
  beforeEach(() => {
    mockJwtDecode.mockReset();
  });

  afterEach(() => {
    Object.defineProperty(process.env, "NODE_ENV", {
      value: "test",
      configurable: true,
    });
    delete process.env.LOCAL_AUTO_LOGIN_EMAIL;
    delete process.env.LOCAL_AUTO_LOGIN_PASSWORD;
    jest.restoreAllMocks();
  });

  it.each(["/privacy", "/terms"])("allows unauthenticated visitors to %s", async (path) => {
    const fetchMock = jest.spyOn(global, "fetch");
    const response = await middleware(createRequest(path));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redirects legacy feedback links to service records", async () => {
    const response = await middleware(createRequest("/feedback/abc"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/service-record/abc");
    expect(response.headers.get("cache-control")).toBeNull();
  });

  it("still redirects an unauthenticated visitor away from protected pages", async () => {
    const response = await middleware(createRequest("/clients"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/login");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("creates a local development session before rendering the login page", async () => {
    Object.defineProperty(process.env, "NODE_ENV", {
      value: "development",
      configurable: true,
    });
    process.env.LOCAL_AUTO_LOGIN_EMAIL = "developer@example.test";
    process.env.LOCAL_AUTO_LOGIN_PASSWORD = "test-fixture";
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      branchId: "branch-1",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({
      success: true,
      accessToken: "local-access-token",
      refreshToken: "local-refresh-token",
      requiresBranchSelection: false,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/");
    expect(response.cookies.get("auth_token")).toMatchObject({
      value: "local-access-token",
      httpOnly: true,
    });
    expect(response.cookies.get("refresh_token")).toMatchObject({
      value: "local-refresh-token",
      httpOnly: true,
    });
    expect(response.cookies.get("auto_login")?.value).toBe("1");
    expect(response.cookies.get("selected_branch_id")?.value).toBe("branch-1");
  });

  it("replaces a stale branch cookie with the branch authorized by the local session", async () => {
    Object.defineProperty(process.env, "NODE_ENV", {
      value: "development",
      configurable: true,
    });
    process.env.LOCAL_AUTO_LOGIN_EMAIL = "developer@example.test";
    process.env.LOCAL_AUTO_LOGIN_PASSWORD = "test-fixture";
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      branchId: "branch-new",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({
      success: true,
      accessToken: "local-access-token",
      refreshToken: "local-refresh-token",
      requiresBranchSelection: false,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    const response = await middleware(createRequest(
      "/login",
      "selected_branch_id=branch-stale",
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/");
    expect(response.cookies.get("selected_branch_id")?.value).toBe("branch-new");
  });

  it("clears a stale branch cookie when the local session requires branch selection", async () => {
    Object.defineProperty(process.env, "NODE_ENV", {
      value: "development",
      configurable: true,
    });
    process.env.LOCAL_AUTO_LOGIN_EMAIL = "developer@example.test";
    process.env.LOCAL_AUTO_LOGIN_PASSWORD = "test-fixture";
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({
      success: true,
      accessToken: "local-access-token",
      refreshToken: "local-refresh-token",
      requiresBranchSelection: true,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    const response = await middleware(createRequest(
      "/clients",
      "selected_branch_id=branch-stale",
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/select-branch");
    expect(response.cookies.get("selected_branch_id")?.value).toBe("");
  });

  it("never creates a local session for protected API requests", async () => {
    Object.defineProperty(process.env, "NODE_ENV", {
      value: "development",
      configurable: true,
    });
    process.env.LOCAL_AUTO_LOGIN_EMAIL = "developer@example.test";
    process.env.LOCAL_AUTO_LOGIN_PASSWORD = "test-fixture";
    const fetchMock = jest.spyOn(global, "fetch");

    const response = await middleware(createRequest("/api/clients"));

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the regular login page in production", async () => {
    Object.defineProperty(process.env, "NODE_ENV", {
      value: "production",
      configurable: true,
    });
    process.env.LOCAL_AUTO_LOGIN_EMAIL = "developer@example.test";
    process.env.LOCAL_AUTO_LOGIN_PASSWORD = "test-fixture";
    const fetchMock = jest.spyOn(global, "fetch");

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redirects the login page to home when a valid access token exists", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const response = await middleware(createRequest("/login", "auth_token=session-token"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("allows an authenticated login POST to complete its server action response", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const response = await middleware(
      createRequest("/login", "auth_token=session-token", "POST"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it("redirects an authenticated login HEAD request to home", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const response = await middleware(
      createRequest("/login", "auth_token=session-token", "HEAD"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["/clients", "http://localhost/clients"],
    ["/login", "http://localhost/"],
  ])("redirects %s with rotated cookies after a successful refresh", async (path, location) => {
    const accessToken = "refreshed-access";
    const refreshToken = "refreshed-refresh";
    const now = Math.floor(Date.now() / 1000);
    mockJwtDecode.mockImplementation((token: string) => ({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: token === accessToken ? now + 60 : now - 60,
    }));
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ accessToken, refreshToken }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await middleware(createRequest(
      path,
      "auth_token=expired; refresh_token=current; selected_branch_id=branch-1",
    ));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(location);
    expect(response.cookies.get("auth_token")?.value).toBe(accessToken);
    expect(response.cookies.get("refresh_token")?.value).toBe(refreshToken);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("allows the login page without a valid access token", async () => {
    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("allows explicitly public auth API routes without a session", async () => {
    const response = await middleware(createRequest("/api/auth/login"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("allows the receipt status BFF route without a session", async () => {
    const response = await middleware(createRequest("/api/receipt/efr_x/status"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("allows the public receipt page without a session", async () => {
    const response = await middleware(createRequest("/receipt/efr_x"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("allows the offline fallback to be precached without a session", async () => {
    const response = await middleware(createRequest("/offline.html"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("does not treat the receipt-links send route as public — it requires a session", async () => {
    // Regression guard for a mutant that simplifies isRouteMatch() to a bare
    // `pathname.startsWith(route)`: "/api/receipt-links/send".startsWith("/api/receipt")
    // is true, which would wrongly make this protected admin route public. The real
    // isRouteMatch() requires an exact match or a "/" boundary after the route prefix.
    const response = await middleware(createRequest("/api/receipt-links/send"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ code: "AUTH_REQUIRED", error: "Authentication required" });
  });

  it("does not allow the legacy token callback as a public API route", async () => {
    const response = await middleware(createRequest("/api/auth/callback"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ code: "AUTH_REQUIRED", error: "Authentication required" });
  });

  it("rejects protected API routes without a session", async () => {
    const response = await middleware(createRequest("/api/clients"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ code: "AUTH_REQUIRED", error: "Authentication required" });
  });

  it("rejects protected API routes when the session has no selected branch", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const response = await middleware(createRequest("/api/clients", "auth_token=session-token"));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ code: "BRANCH_SELECTION_REQUIRED", error: "Branch selection required" });
  });

  it("redirects a protected page to branch selection when the session has no selected branch", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const response = await middleware(createRequest("/clients", "auth_token=session-token"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/select-branch");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("allows protected API routes with auth and selected branch", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const response = await middleware(createRequest(
      "/api/clients",
      "auth_token=session-token; selected_branch_id=branch-1",
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("delegates an expired protected API session to the client refresh coordinator", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const fetchMock = jest.spyOn(global, "fetch");

    const response = await middleware(createRequest(
      "/api/clients",
      "auth_token=expired; refresh_token=current; selected_branch_id=branch-1",
    ));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      code: "AUTH_REFRESH_REQUIRED",
      error: "Session refresh required",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });

  it("does not clear cookies when another request is already rotating refresh", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "manager",
      type: "access",
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        code: "AUTH_REFRESH_REPLAY_CONCURRENT",
      }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await middleware(createRequest(
      "/clients",
      "auth_token=expired; refresh_token=current; selected_branch_id=branch-1",
    ));

    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("retry-after")).toBe("1");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).toContain('http-equiv="refresh"');
    expect(body).toContain("로그인 상태를 확인하고 있어요");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockRestore();
  });

  it("returns the waiting page for a protected page POST during concurrent refresh", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "AUTH_REFRESH_REPLAY_CONCURRENT" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await middleware(createRequest(
      "/clients",
      "refresh_token=current; selected_branch_id=branch-1",
      "POST",
    ));

    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();
    await expect(response.text()).resolves.toContain('http-equiv="refresh" content="1"');
  });

  describe("backend unavailable during session refresh", () => {
    const expiredAccessToken = () => mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "admin",
      branchId: "branch-1",
      type: "access",
      exp: Math.floor(Date.now() / 1000) - 60,
    });

    it.each([
      ["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
      ["a timeout", () => Promise.reject(new DOMException("timeout", "TimeoutError"))],
      ["a 502 answer", () => Promise.resolve(new Response("{}", { status: 502 }))],
      ["a 503 answer", () => Promise.resolve(new Response("{}", { status: 503 }))],
      ["an unreadable 2xx answer", () => Promise.resolve(new Response("<html>", { status: 201 }))],
    ])("keeps the session and does not redirect to /login after %s", async (_name, answer) => {
      expiredAccessToken();
      const fetchMock = jest.spyOn(global, "fetch").mockImplementation(answer);

      const response = await middleware(createRequest("/clients", "auth_token=expired; refresh_token=current; selected_branch_id=branch-1"));

      expect(response.status).toBe(503);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("retry-after")).not.toBeNull();
      await expect(response.text()).resolves.toContain("서버에 연결할 수 없어요");
      fetchMock.mockRestore();
    });

    it("keeps the session when the access cookie is already gone and only the refresh cookie is left", async () => {
      const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed"));

      const response = await middleware(createRequest("/clients", "refresh_token=current; selected_branch_id=branch-1"));

      expect(response.status).toBe(503);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
      fetchMock.mockRestore();
    });

    it.each([401, 403])(
      "still signs the user out when the refresh endpoint rejects the token with %i",
      async (status) => {
        expiredAccessToken();
        const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
          new Response(JSON.stringify({ code: "AUTH_REFRESH_INVALID" }), { status }),
        );

        const response = await middleware(createRequest("/clients", "auth_token=expired; refresh_token=current; selected_branch_id=branch-1"));

        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe("http://localhost/login");
        expect(response.headers.get("cache-control")).toBe("no-store");
        const setCookie = response.headers.get("set-cookie") ?? "";
        expect(setCookie).toContain("auth_token=;");
        expect(setCookie).toContain("refresh_token=;");
        fetchMock.mockRestore();
      },
    );

    it("signs the user out when the refresh endpoint rejects a reused token", async () => {
      expiredAccessToken();
      jest.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ code: "AUTH_REFRESH_REUSED" }), { status: 401 }),
      );

      const response = await middleware(createRequest("/clients", "auth_token=expired; refresh_token=current; selected_branch_id=branch-1"));

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("http://localhost/login");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const setCookie = response.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("auth_token=;");
      expect(setCookie).toContain("refresh_token=;");
    });

    it("keeps the session cookies when the login page cannot refresh because the backend is unavailable", async () => {
      expiredAccessToken();
      const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed"));

      const response = await middleware(createRequest("/login", "auth_token=expired; refresh_token=current"));

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
      fetchMock.mockRestore();
    });
  });
});


describe("pending onboarding route gates", () => {
  it.each([
    ["/onboarding", "pending_account_onboarding"],
    ["/kakao/onboarding", "pending_kakao_signup"],
  ])("allows %s only with its pending cookie", async (path, cookie) => {
    const allowed = await middleware(createRequest(path, `${cookie}=pending`));
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("set-cookie")).toBeNull();
  });
  it.each(["/onboarding", "/kakao/onboarding"])("rejects %s without pending cookie", async path => {
    expect((await middleware(createRequest(path))).headers.get("location")).toBe("http://localhost/login");
  });
  it.each([
    ["/onboarding", "pending_kakao_signup"],
    ["/kakao/onboarding", "pending_account_onboarding"],
  ])("rejects %s with only the other pending cookie %s", async (path, cookie) => {
    const response = await middleware(createRequest(path, `${cookie}=pending`));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/login");
  });

  it("allows registration link verification without a session", async () => {
    expect((await middleware(createRequest("/api/auth/register/link/verify", undefined, "POST"))).status).toBe(200);
  });
});
