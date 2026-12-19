import type { Cookie } from "@playwright/test";

// Match the synthetic user returned by useGetAuthUser.
const SYNTHETIC_BRANCH_ID = "e2e-branch";

export function syntheticSessionCookies(baseURL: string): Cookie[] {
  const url = new URL(baseURL);
  const options = {
    domain: url.hostname,
    path: "/",
    expires: -1,
    secure: url.protocol === "https:",
    sameSite: "Lax" as const,
  };
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    sub: "e2e-user",
    role: "admin",
    branchId: SYNTHETIC_BRANCH_ID,
    branchRole: "admin",
    type: "access",
    sid: "agent-e2e",
    exp: 4_102_444_800,
  })).toString("base64url");

  return [
    { ...options, name: "auth_token", value: `${header}.${payload}.`, httpOnly: true },
    { ...options, name: "selected_branch_id", value: SYNTHETIC_BRANCH_ID, httpOnly: false },
    { ...options, name: "selected_organization_id", value: SYNTHETIC_BRANCH_ID, httpOnly: false },
    { ...options, name: "e2e_auth", value: "1", httpOnly: true },
  ];
}
