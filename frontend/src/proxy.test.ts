/**
 * @jest-environment node
 */
import { jwtDecode } from "jwt-decode";
import { tryToParsePath } from "next/dist/lib/try-to-parse-path";
import { NextRequest } from "next/server";

import { getMobileGatewayRedirectUrl, isMobileUserAgent } from "@/lib/gateway/mobile-redirect";
import { config, proxy } from "@/proxy";

jest.mock("jwt-decode", () => ({
  jwtDecode: jest.fn(),
}));

const mockJwtDecode = jwtDecode as jest.Mock;

const IPHONE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

describe("admin proxy matcher", () => {
  // Next compiles matcher sources with its bundled path-to-regexp parser.
  const matchers = config.matcher.map((source) => {
    const { regexStr, error } = tryToParsePath(source);
    if (!regexStr) {
      throw error ?? new Error(`Invalid proxy matcher: ${source}`);
    }
    return new RegExp(regexStr);
  });

  it.each(["/monitoring", "/monitoring?o=1&p=2", "/monitoring/"])(
    "excludes the Sentry tunnel from the auth proxy (%s)", (path) => {
      expect(matchers.some((matcher) => matcher.test(path))).toBe(false);
    },
  );

  it.each(["/contracts", "/clients/7", "/login", "/monitoringx", "/api/documents/x"])(
    "continues to proxy application routes (%s)", (path) => {
      expect(matchers.some((matcher) => matcher.test(path))).toBe(true);
    },
  );

  it.each(["/_next/static/a.js", "/_next/image", "/favicon.ico", "/logo.png"])(
    "continues to exclude static assets (%s)", (path) => {
      expect(matchers.some((matcher) => matcher.test(path))).toBe(false);
    },
  );
});

describe("admin gateway proxy", () => {
  beforeEach(() => {
    mockJwtDecode.mockReset();
  });

  it("detects mobile browser user agents", () => {
    expect(isMobileUserAgent(IPHONE_USER_AGENT)).toBe(true);
    expect(isMobileUserAgent(DESKTOP_USER_AGENT)).toBe(false);
    expect(isMobileUserAgent(null)).toBe(false);
  });

  it("redirects mobile admin traffic to the mobile host while preserving route state", () => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL("https://admin.babyjamjam.com/dashboard?tab=messages"),
      IPHONE_USER_AGENT
    );

    expect(redirectUrl?.href).toBe("https://m.admin.babyjamjam.com/dashboard?tab=messages");
  });

  it("does not redirect desktop browser traffic", () => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL("https://admin.babyjamjam.com/dashboard"),
      DESKTOP_USER_AGENT
    );

    expect(redirectUrl).toBeNull();
  });

  it("does not redirect non-gateway hosts", () => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL("https://babyjamjam-admin-git-dev-jaino-songs-projects.vercel.app/dashboard"),
      IPHONE_USER_AGENT
    );

    expect(redirectUrl).toBeNull();
  });

  it("does not redirect API routes", () => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL("https://admin.babyjamjam.com/api/auth/login"),
      IPHONE_USER_AGENT
    );

    expect(redirectUrl).toBeNull();
  });

  it("keeps the authenticated desktop editor path on the desktop host for mobile browsers", () => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL("https://admin.babyjamjam.com/service-record-admin/client-1"),
      IPHONE_USER_AGENT,
    );

    expect(redirectUrl).toBeNull();
  });

  it.each([
    "/login?returnTo=%2Fservice-record-admin%2Fclient-1",
    "/select-branch?returnTo=%2Fservice-record-admin%2Fclient-1",
    "/onboarding?returnTo=%2Fservice-record-admin%2Fclient-1",
    "/kakao/onboarding?returnTo=%2Fservice-record-admin%2Fclient-1",
  ])("keeps a desktop-host auth handoff route when it carries a safe return path (%s)", (path) => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL(`https://admin.babyjamjam.com${path}`),
      IPHONE_USER_AGENT,
    );

    expect(redirectUrl).toBeNull();
  });

  it("keeps the OAuth callback on the desktop host for session-storage continuity", () => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL("https://admin.babyjamjam.com/callback?code=oauth-code"),
      IPHONE_USER_AGENT,
    );

    expect(redirectUrl).toBeNull();
  });

  it("continues mobile gateway routing for an unsafe return path", () => {
    const redirectUrl = getMobileGatewayRedirectUrl(
      new URL("https://admin.babyjamjam.com/login?returnTo=https%3A%2F%2Fevil.example"),
      IPHONE_USER_AGENT,
    );

    expect(redirectUrl?.href).toBe(
      "https://m.admin.babyjamjam.com/login?returnTo=https%3A%2F%2Fevil.example",
    );
  });

  it.each(["/onboarding", "/kakao/onboarding"])("keeps normal and unsafe onboarding on the mobile gateway (%s)", (path) => {
    for (const query of ["", "?returnTo=https%3A%2F%2Fevil.example"]) {
      expect(getMobileGatewayRedirectUrl(new URL(`https://admin.babyjamjam.com${path}${query}`), IPHONE_USER_AGENT)?.origin).toBe("https://m.admin.babyjamjam.com");
    }
  });

  it("carries an unauthenticated editor request through the desktop login route", async () => {
    const response = await proxy(new NextRequest(
      "https://admin.babyjamjam.com/service-record-admin/client-1",
      { headers: { "user-agent": IPHONE_USER_AGENT } },
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://admin.babyjamjam.com/login?returnTo=%2Fservice-record-admin%2Fclient-1",
    );
  });

  it("carries an unauthenticated branch-selection handoff through login", async () => {
    const response = await proxy(new NextRequest(
      "https://admin.babyjamjam.com/select-branch?returnTo=%2Fservice-record-admin%2Fclient-1",
      { headers: { "user-agent": IPHONE_USER_AGENT } },
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://admin.babyjamjam.com/login?returnTo=%2Fservice-record-admin%2Fclient-1",
    );
  });

  it("carries an editor return path through branch selection", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "admin",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const response = await proxy(new NextRequest(
      "https://admin.babyjamjam.com/service-record-admin/client-1",
      {
        headers: {
          cookie: "auth_token=valid",
          "user-agent": IPHONE_USER_AGENT,
        },
      },
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://admin.babyjamjam.com/select-branch?returnTo=%2Fservice-record-admin%2Fclient-1",
    );
  });

  it("does not carry an encoded or malformed editor path to login", async () => {
    const response = await proxy(new NextRequest(
      "https://admin.babyjamjam.com/service-record-admin/client-1%2F..%2Fother",
      { headers: { "user-agent": DESKTOP_USER_AGENT } },
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://admin.babyjamjam.com/login",
    );
  });

  describe("desktop branch hint recovery", () => {
    const branchId = "branch-1";
    const documentHeaders = { "sec-fetch-dest": "document" };

    const scopedSession = () => ({
      sid: "session-1",
      role: "manager",
      branchId,
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    beforeEach(() => {
      mockJwtDecode.mockReturnValue(scopedSession());
    });

    function requestClients(headers: HeadersInit, cookie = "auth_token=valid", method = "GET", path = "/clients") {
      const requestHeaders = new Headers(headers);
      requestHeaders.set("cookie", cookie);
      return proxy(new NextRequest(`https://admin.babyjamjam.com${path}`, { method, headers: requestHeaders }));
    }

    it.each([
      ["missing hints", "auth_token=valid", documentHeaders],
      ["stale hints", "auth_token=valid; selected_branch_id=old; selected_organization_id=old",
        { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8" }],
    ])("repairs %s on a protected document request", async (_case, cookie, headers) => {
      const response = await requestClients(headers, cookie);

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      for (const name of ["selected_branch_id", "selected_organization_id"]) {
        expect(response.cookies.get(name)).toMatchObject({ value: branchId, httpOnly: false });
      }
      expect(response.cookies.has("auth_token")).toBe(false);
      expect(response.cookies.has("refresh_token")).toBe(false);
    });

    it("only repairs the hint that is stale", async () => {
      const response = await requestClients(documentHeaders,
        "auth_token=valid; selected_branch_id=branch-1; selected_organization_id=old");

      expect(response.cookies.getAll().map(({ name, value }) => [name, value])).toEqual([
        ["selected_organization_id", branchId],
      ]);
    });

    it("leaves already aligned hints alone", async () => {
      const response = await requestClients(documentHeaders,
        "auth_token=valid; selected_branch_id=branch-1; selected_organization_id=branch-1");

      expect(response.headers.get("set-cookie")).toBeNull();
    });

    const skippedRequests: Array<[string, HeadersInit, string?, string?]> = [
      ["ordinary RSC", { "sec-fetch-dest": "empty", accept: "text/x-component" }],
      ["RSC without a fetch destination", { accept: "text/x-component" }],
      ["non-document destination", { "sec-fetch-dest": "empty", accept: "text/html" }],
      ["wildcard Accept", { accept: "*/*" }],
      ["disabled HTML Accept", { accept: "text/html;q=0,*/*;q=1" }],
      ["unrelated media type", { accept: "application/example; type=text/html" }],
      ["prefetch with Purpose", { ...documentHeaders, purpose: "prefetch" }],
      ["prefetch with Sec-Purpose", { accept: "text/html", "sec-purpose": "prefetch;prerender" }],
      ["server action", { ...documentHeaders, "next-action": "action-id" }, "POST"],
      ["HEAD", documentHeaders, "HEAD"],
      ["public page", documentHeaders, "GET", "/login"],
      ["API", documentHeaders, "GET", "/api/auth/token"],
      ["branch selection", documentHeaders, "GET", "/select-branch"],
    ];

    it.each(skippedRequests)("skips hint recovery for %s", async (_case, headers, method = "GET", path = "/clients") => {
      const response = await requestClients(headers, "auth_token=valid", method, path);

      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("repairs hints when the protected session has only the legacy claim", async () => {
      mockJwtDecode.mockReturnValue({ ...scopedSession(), branchId: undefined, organizationId: branchId });
      const response = await requestClients(documentHeaders);

      expect(response.status).toBe(200);
      expect(response.cookies.get("selected_branch_id")?.value).toBe(branchId);
      expect(response.cookies.get("selected_organization_id")?.value).toBe(branchId);
    });

    it("keeps the branch selection redirect when only the hint cookies imply a branch", async () => {
      mockJwtDecode.mockReturnValue({ ...scopedSession(), branchId: undefined });
      const response = await requestClients(documentHeaders,
        "auth_token=valid; selected_branch_id=branch-1; selected_organization_id=branch-1");

      expect(response.headers.get("location")).toBe("https://admin.babyjamjam.com/select-branch");
      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("does not mirror an unsafe claim on an otherwise allowed document request", async () => {
      mockJwtDecode.mockReturnValue({ ...scopedSession(), branchId: "branch;unsafe" });
      const response = await requestClients(documentHeaders);

      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toBeNull();
    });
  });

  it("rotates an expired desktop auth session with the new branch hints instead of forcing login", async () => {
    mockJwtDecode.mockImplementation((token: string) => token === "new-access"
      ? {
        sub: "user-1",
        sid: "session-1",
        role: "admin",
        branchId: "branch-1",
        type: "access",
        exp: Math.floor(Date.now() / 1000) + 60,
      }
      : {
        sub: "user-1",
        sid: "session-1",
        role: "admin",
        type: "access",
        exp: Math.floor(Date.now() / 1000) - 60,
      });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        accessToken: "new-access",
        refreshToken: "next-refresh",
      }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await proxy(new NextRequest("http://localhost/dashboard", {
      headers: {
        cookie: "auth_token=expired; refresh_token=current; selected_branch_id=old-branch",
        "sec-fetch-dest": "document",
      },
    }));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/dashboard");
    expect(response.headers.get("set-cookie")).toContain("auth_token=new-access");
    expect(response.headers.get("set-cookie")).toContain("refresh_token=next-refresh");
    expect(response.cookies.get("selected_branch_id")?.value).toBe("branch-1");
    expect(response.cookies.get("selected_organization_id")?.value).toBe("branch-1");
    fetchMock.mockRestore();
  });

  it("refreshes an expired session when navigating to login", async () => {
    mockJwtDecode.mockImplementation((token: string) => token === "new-access"
      ? {
        sub: "user-1",
        sid: "session-1",
        role: "admin",
        branchId: "branch-1",
        type: "access",
        exp: Math.floor(Date.now() / 1000) + 60,
      }
      : {
        sub: "user-1",
        sid: "session-1",
        role: "admin",
        type: "access",
        exp: Math.floor(Date.now() / 1000) - 60,
      });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        accessToken: "new-access",
        refreshToken: "next-refresh",
      }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await proxy(new NextRequest("http://localhost/login", {
      method: "GET",
      headers: {
        cookie: "auth_token=expired; refresh_token=current",
      },
    }));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/");
    expect(response.headers.get("set-cookie")).toContain("auth_token=new-access");
    fetchMock.mockRestore();
  });

  it("returns to the editor after refreshing an expired session on a login handoff", async () => {
    mockJwtDecode.mockImplementation((token: string) => token === "new-access"
      ? {
        sub: "user-1",
        sid: "session-1",
        role: "admin",
        branchId: "branch-1",
        type: "access",
        exp: Math.floor(Date.now() / 1000) + 60,
      }
      : {
        sub: "user-1",
        sid: "session-1",
        role: "admin",
        type: "access",
        exp: Math.floor(Date.now() / 1000) - 60,
      });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        accessToken: "new-access",
        refreshToken: "next-refresh",
      }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await proxy(new NextRequest(
      "https://admin.babyjamjam.com/login?returnTo=%2Fservice-record-admin%2Fclient-1",
      {
        method: "GET",
        headers: {
          cookie: "auth_token=expired; refresh_token=current",
          "user-agent": IPHONE_USER_AGENT,
        },
      },
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://admin.babyjamjam.com/service-record-admin/client-1",
    );
    fetchMock.mockRestore();
  });

  it("allows login Server Action posts through without refreshing the previous session", async () => {
    mockJwtDecode.mockReturnValue({
      sub: "user-1",
      sid: "session-1",
      role: "admin",
      type: "access",
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const fetchMock = jest.spyOn(global, "fetch");

    const response = await proxy(new NextRequest("http://localhost/login", {
      method: "POST",
      headers: {
        cookie: "auth_token=expired; refresh_token=current",
        "next-action": "login-action",
      },
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });

  it.each([
    ["/onboarding", "pending_kakao_signup"],
    ["/kakao/onboarding", "pending_account_onboarding"],
  ])("rejects %s with only the other pending cookie %s", async (path, cookie) => {
    const response = await proxy(new NextRequest(`http://localhost${path}`, { headers: { cookie: `${cookie}=pending` } }));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/login");
  });

  it("allows pending Kakao onboarding with only its pending cookie", async () => {
    const response = await proxy(new NextRequest("http://localhost/kakao/onboarding", {
      headers: { cookie: "pending_kakao_signup=pending-token" },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("protects Kakao onboarding without its pending cookie", async () => {
    const response = await proxy(new NextRequest("http://localhost/kakao/onboarding"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/login");
  });

  it("allows pending account onboarding navigation without an auth session", async () => {
    const response = await proxy(new NextRequest("http://localhost/onboarding", {
      method: "GET",
      headers: {
        cookie: "pending_account_onboarding=pending-token",
      },
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("allows pending account onboarding Server Action posts", async () => {
    const response = await proxy(new NextRequest("http://localhost/onboarding", {
      method: "POST",
      headers: {
        cookie: "pending_account_onboarding=pending-token",
        "next-action": "complete-onboarding-action",
      },
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("keeps onboarding protected when the pending token is missing", async () => {
    const response = await proxy(new NextRequest("http://localhost/onboarding"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/login");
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

      const response = await proxy(new NextRequest("http://localhost/dashboard", {
        headers: {
          cookie: "auth_token=expired; refresh_token=current; selected_branch_id=branch-1",
        },
      }));

      expect(response.status).toBe(503);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("retry-after")).not.toBeNull();
      await expect(response.text()).resolves.toContain("서버에 연결할 수 없어요");
      fetchMock.mockRestore();
    });

    it("keeps the session when the access cookie is already gone and only the refresh cookie is left", async () => {
      const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed"));

      const response = await proxy(new NextRequest("http://localhost/dashboard", {
        headers: { cookie: "refresh_token=current; selected_branch_id=branch-1" },
      }));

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

        const response = await proxy(new NextRequest("http://localhost/dashboard", {
          headers: {
            cookie: "auth_token=expired; refresh_token=current; selected_branch_id=branch-1",
          },
        }));

        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe("http://localhost/login");
        const setCookie = response.headers.get("set-cookie") ?? "";
        expect(setCookie).toContain("auth_token=;");
        expect(setCookie).toContain("refresh_token=;");
        fetchMock.mockRestore();
      },
    );

    it("keeps the session cookies when the login page cannot refresh because the backend is unavailable", async () => {
      expiredAccessToken();
      const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed"));

      const response = await proxy(new NextRequest("http://localhost/login", {
        method: "GET",
        headers: { cookie: "auth_token=expired; refresh_token=current" },
      }));

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
      fetchMock.mockRestore();
    });
  });
});
