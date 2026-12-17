import { setAuthSessionCookies } from "@/lib/auth/session-cookies";
import {
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  SESSION_MAX_AGE_SECONDS_BY_ROLE,
} from "@/lib/auth/session-policy";

interface RecordedCookie {
  name: string;
  value: string;
  options: {
    maxAge?: number;
  };
}

function createAccessToken(role: string | null, claims: Record<string, unknown> = {}): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ role, ...claims })).toString("base64url");
  return `${header}.${payload}.`;
}

function createCookieStore() {
  const cookies: RecordedCookie[] = [];

  return {
    cookies,
    set(name: string, value: string, options: RecordedCookie["options"]) {
      cookies.push({ name, value, options });
    },
    delete() {},
  };
}

describe("setAuthSessionCookies", () => {
  it.each([
    { role: "owner", maxAge: SESSION_MAX_AGE_SECONDS_BY_ROLE.owner },
    { role: "admin", maxAge: SESSION_MAX_AGE_SECONDS_BY_ROLE.admin },
    { role: "manager", maxAge: SESSION_MAX_AGE_SECONDS_BY_ROLE.manager },
    { role: "user", maxAge: SESSION_MAX_AGE_SECONDS_BY_ROLE.default },
  ])("sets auth and refresh cookies for $role with maxAge $maxAge", ({ role, maxAge }) => {
    const store = createCookieStore();

    setAuthSessionCookies(store, {
      accessToken: createAccessToken(role),
      refreshToken: "refresh-token",
      autoLogin: true,
    });

    expect(store.cookies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "auth_token",
          options: expect.objectContaining({ maxAge: ACCESS_TOKEN_MAX_AGE_SECONDS }),
        }),
        expect.objectContaining({ name: "refresh_token", options: expect.objectContaining({ maxAge }) }),
        expect.objectContaining({ name: "auto_login", value: "1", options: expect.objectContaining({ maxAge }) }),
      ]),
    );
  });

  it("keeps browser-session cookies when auto-login is disabled", () => {
    const store = createCookieStore();

    setAuthSessionCookies(store, {
      accessToken: createAccessToken("owner"),
      refreshToken: "refresh-token",
      autoLogin: false,
    });

    expect(store.cookies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "auth_token", options: expect.not.objectContaining({ maxAge: expect.any(Number) }) }),
        expect.objectContaining({ name: "refresh_token", options: expect.not.objectContaining({ maxAge: expect.any(Number) }) }),
        expect.objectContaining({ name: "auto_login", value: "0", options: expect.not.objectContaining({ maxAge: expect.any(Number) }) }),
      ]),
    );
  });

  it.each([true, false])("sets both hints for a single-branch manager with autoLogin=%s", (autoLogin) => {
    const env = jest.replaceProperty(process, "env", { ...process.env, VERCEL_ENV: "preview" });
    const store = createCookieStore();
    try {
      setAuthSessionCookies(store, {
        accessToken: createAccessToken("manager", { branchId: "Branch_1-x", organizationId: "old-branch" }),
        refreshToken: "refresh-token",
        autoLogin,
      });

      const options = { httpOnly: false, secure: true, sameSite: "lax", path: "/", maxAge: 30 * 24 * 60 * 60 };
      expect(store.cookies.filter(({ name }) => name.startsWith("selected_"))).toEqual([
        { name: "selected_branch_id", value: "Branch_1-x", options },
        { name: "selected_organization_id", value: "Branch_1-x", options },
      ]);
    } finally {
      env.restore();
    }
  });

  it("sets both hints from the legacy organization claim when branchId is absent", () => {
    const store = createCookieStore();
    const organizationId = "a".repeat(128);
    setAuthSessionCookies(store, {
      accessToken: createAccessToken("manager", { organizationId }),
      refreshToken: "refresh-token",
    });

    expect(store.cookies.filter(({ name }) => name.startsWith("selected_"))).toEqual([
      expect.objectContaining({ name: "selected_branch_id", value: organizationId }),
      expect.objectContaining({ name: "selected_organization_id", value: organizationId }),
    ]);
  });

  it.each([
    ["unscoped", createAccessToken("manager")],
    ["undecodable", "invalid-token"],
    ["empty branchId with a legacy claim", createAccessToken("manager", { branchId: "", organizationId: "legacy" })],
    ["non-string branchId", createAccessToken("manager", { branchId: 123 })],
    ["overlong branchId", createAccessToken("manager", { branchId: "a".repeat(129) })],
    ["invalid legacy organizationId", createAccessToken("manager", { organizationId: "branch-1\n" })],
  ])("still issues auth cookies without writing hints for a %s token", (_case, accessToken) => {
    const store = createCookieStore();
    setAuthSessionCookies(store, { accessToken, refreshToken: "refresh-token" });

    expect(store.cookies.map(({ name }) => name)).toEqual(["auth_token", "refresh_token", "auto_login"]);
  });
});
