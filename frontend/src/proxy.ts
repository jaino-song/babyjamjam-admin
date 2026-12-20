import { tryLocalAutoLogin } from "@/lib/auth/local-auto-login";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { jwtDecode } from "jwt-decode";

import { createServerApiUrl } from "@/lib/api/server-base-url";
import { createAuthServiceUnavailableResponse } from "@/lib/auth/service-unavailable-response";
import { setAuthSessionCookies, setBranchHintCookies } from "@/lib/auth/session-cookies";
import { getMobileGatewayRedirectUrl } from "@/lib/gateway/mobile-redirect";
import {
  getSafeReturnPathFromSearchParams,
  getSafeServiceRecordAdminReturnPath,
  RETURN_TO_QUERY_PARAM,
} from "@/lib/auth/safe-return-path";

interface TokenPayload {
  sub: string;
  sid?: string;
  role: string | null;
  branchId?: string;
  branchRole?: string;
  organizationId?: string;
  orgRole?: string;
  type: "access" | "refresh";
  exp?: number;
}

interface RefreshResponse {
  accessToken?: string;
  refreshToken?: string;
}

type RefreshAttempt =
  | {
    kind: "success";
    accessToken: string;
    refreshToken: string;
  }
  | { kind: "concurrent" }
  // The backend answered 401/403: the refresh token is really invalid.
  | { kind: "rejected" }
  // Timeout, network failure, 5xx or an unreadable answer: the session is NOT
  // known to be invalid, so it must never be cleared or redirected to /login.
  | { kind: "unavailable" };

// Routes that don't require authentication
const PUBLIC_ROUTES = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/callback",
  "/logout",
  "/auth",
  "/api",
  "/_next",
  "/vendor",
  "/favicon.ico",
  "/manifest.json",
  "/sw.js",
];

// Routes that require auth but NOT branch selection
const AUTH_ONLY_ROUTES = [
  "/select-branch",
];

const PENDING_ACCOUNT_ONBOARDING_COOKIE = "pending_account_onboarding";

function isAccessTokenExpiredOrInvalid(token: string): boolean {
  try {
    const decoded = jwtDecode<TokenPayload>(token);
    return decoded.type !== "access"
      || !decoded.sid
      || typeof decoded.exp !== "number"
      || decoded.exp * 1000 <= Date.now();
  } catch {
    return true;
  }
}

function clearAuthCookies(response: NextResponse): void {
  response.cookies.delete("auth_token");
  response.cookies.delete("refresh_token");
  response.cookies.delete("selected_branch_id");
  response.cookies.delete("auto_login");
}

function getSafeReturnPathForRequest(request: NextRequest): string | null {
  const directReturnPath = getSafeServiceRecordAdminReturnPath(request.nextUrl.pathname);
  if (directReturnPath) {
    return directReturnPath;
  }

  if (request.nextUrl.pathname === "/login" || request.nextUrl.pathname === "/select-branch") {
    return getSafeReturnPathFromSearchParams(request.nextUrl.searchParams);
  }

  return null;
}

function createLoginUrl(request: NextRequest): URL {
  const loginUrl = new URL("/login", request.url);
  const returnPath = getSafeReturnPathForRequest(request);
  if (returnPath) {
    loginUrl.searchParams.set(RETURN_TO_QUERY_PARAM, returnPath);
  }
  return loginUrl;
}

function createSelectBranchUrl(request: NextRequest): URL {
  const selectBranchUrl = new URL("/select-branch", request.url);
  const returnPath = getSafeReturnPathForRequest(request);
  if (returnPath) {
    selectBranchUrl.searchParams.set(RETURN_TO_QUERY_PARAM, returnPath);
  }
  return selectBranchUrl;
}

function isAutoLoginEnabled(value: string | undefined): boolean {
  return value !== "0" && value !== "false";
}

function isDocumentGet(request: NextRequest): boolean {
  const { headers } = request;
  if (
    request.method !== "GET"
    || /\bprefetch\b/i.test(headers.get("purpose") ?? "")
    || /\bprefetch\b/i.test(headers.get("sec-purpose") ?? "")
  ) {
    return false;
  }

  const destination = headers.get("sec-fetch-dest");
  if (destination !== null) {
    return destination === "document";
  }

  // Next strips the internal Flight headers before invoking this proxy.
  return headers.get("accept")?.split(",").some((range) => {
    const [mediaType, ...parameters] = range.toLowerCase().split(";").map((part) => part.trim());
    if (mediaType !== "text/html" && mediaType !== "application/xhtml+xml") {
      return false;
    }
    const quality = parameters.find((parameter) => /^q\s*=/.test(parameter));
    const weight = quality?.slice(quality.indexOf("=") + 1).trim();
    return weight === undefined
      || (/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(weight) && Number(weight) > 0);
  }) ?? false;
}

function nextWithUpdatedRequestCookies(
  request: NextRequest,
  accessToken: string,
  refreshToken: string,
): NextResponse {
  const requestHeaders = new Headers(request.headers);
  const cookies = new Map(
    request.cookies.getAll().map((cookie) => [cookie.name, cookie.value]),
  );
  cookies.set("auth_token", accessToken);
  cookies.set("refresh_token", refreshToken);
  requestHeaders.set(
    "cookie",
    Array.from(cookies.entries())
      .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
      .join("; "),
  );
  return NextResponse.next({ request: { headers: requestHeaders } });
}

async function tryRefreshAuthSession(
  refreshToken: string,
): Promise<RefreshAttempt> {
  try {
    const response = await fetch(createServerApiUrl("/auth/refresh-token"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status === 401) {
        const error = await response.json().catch(() => null) as {
          code?: string;
        } | null;
        if (error?.code === "AUTH_REFRESH_REPLAY_CONCURRENT") {
          return { kind: "concurrent" };
        }
      }
      return response.status === 401 || response.status === 403
        ? { kind: "rejected" }
        : { kind: "unavailable" };
    }
    const data = await response.json() as RefreshResponse;
    if (
      !data.accessToken
      || isAccessTokenExpiredOrInvalid(data.accessToken)
    ) {
      // A 2xx without a usable token is the backend misbehaving, not a verdict
      // on the session.
      return { kind: "unavailable" };
    }
    return {
      kind: "success",
      accessToken: data.accessToken,
      refreshToken: data.refreshToken || refreshToken,
    };
  } catch {
    return { kind: "unavailable" };
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const mobileRedirectUrl = getMobileGatewayRedirectUrl(
    request.nextUrl,
    request.headers.get("user-agent")
  );

  if (mobileRedirectUrl) {
    return NextResponse.redirect(mobileRedirectUrl);
  }

  const isLocalLoginNavigation = pathname === "/" || pathname === "/login" ||
    !PUBLIC_ROUTES.some((route) => pathname.startsWith(route));
  if (isLocalLoginNavigation) {
    const session = await tryLocalAutoLogin(request);
    if (session && !isAccessTokenExpiredOrInvalid(session.accessToken)) {
      const target = pathname === "/login" ? new URL("/", request.url) : request.nextUrl;
      const response = NextResponse.redirect(target);
      setAuthSessionCookies(response.cookies, { ...session, autoLogin: true });
      if (session.branchId) {
        setBranchHintCookies(response.cookies, { branchId: session.branchId });
      }
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
  }

  let authToken = request.cookies.get("auth_token")?.value;

  if (pathname === "/kakao/onboarding" && request.cookies.has("pending_kakao_signup")) {
    return NextResponse.next();
  }

  if (
    pathname === "/onboarding" &&
    request.cookies.has(PENDING_ACCOUNT_ONBOARDING_COOKIE)
  ) {
    return NextResponse.next();
  }

  // Skip public routes ("/" needs exact match — startsWith would match every path)
  if (pathname === "/" || PUBLIC_ROUTES.some((route) => pathname.startsWith(route))) {
    const isNavigationRequest = request.method === "GET" || request.method === "HEAD";
    if (
      pathname.startsWith("/login") &&
      isNavigationRequest &&
      authToken &&
      isAccessTokenExpiredOrInvalid(authToken)
    ) {
      const loginRefreshToken = request.cookies.get("refresh_token")?.value;
      if (loginRefreshToken) {
        const refreshAttempt = await tryRefreshAuthSession(loginRefreshToken);
        if (refreshAttempt?.kind === "success") {
          const returnPath = getSafeReturnPathForRequest(request);
          const target = returnPath
            ? new URL(returnPath, request.url)
            : new URL("/", request.url);
          const response = NextResponse.redirect(target);
          setAuthSessionCookies(response.cookies, {
            accessToken: refreshAttempt.accessToken,
            refreshToken: refreshAttempt.refreshToken,
            autoLogin: isAutoLoginEnabled(
              request.cookies.get("auto_login")?.value,
            ),
          });
          return response;
        }
        if (refreshAttempt?.kind === "concurrent") {
          const response = NextResponse.next();
          response.cookies.delete("auth_token");
          response.headers.set("Retry-After", "1");
          return response;
        }
        if (refreshAttempt?.kind === "unavailable") {
          // Backend down: render the login page but keep the session cookies so
          // the user is still signed in once it recovers.
          return NextResponse.next();
        }
      }
      const response = NextResponse.next();
      clearAuthCookies(response);
      return response;
    }
    return NextResponse.next();
  }

  // No auth token - redirect to login
  const refreshToken = request.cookies.get("refresh_token")?.value;
  const autoLogin = isAutoLoginEnabled(
    request.cookies.get("auto_login")?.value,
  );
  let refreshedSession: Extract<RefreshAttempt, { kind: "success" }> | null = null;
  if ((!authToken || isAccessTokenExpiredOrInvalid(authToken)) && refreshToken) {
    const refreshAttempt = await tryRefreshAuthSession(refreshToken);
    if (refreshAttempt?.kind === "concurrent") {
      const response = NextResponse.redirect(request.nextUrl);
      response.headers.set("Retry-After", "1");
      return response;
    }
    if (refreshAttempt?.kind === "unavailable") {
      // The session could not be verified because the backend is unavailable,
      // which is not the same as it being invalid. The expired access cookie is
      // usually already gone, so passing through would make the layout see "no
      // token" and redirect to /login: answer 503 instead and leave every cookie
      // untouched. The next request tries to refresh again.
      return createAuthServiceUnavailableResponse();
    }
    if (refreshAttempt?.kind === "success") {
      refreshedSession = refreshAttempt;
      authToken = refreshAttempt.accessToken;
      if (request.method === "GET" || request.method === "HEAD") {
        const response = NextResponse.redirect(request.nextUrl);
        setAuthSessionCookies(response.cookies, {
          accessToken: refreshAttempt.accessToken,
          refreshToken: refreshAttempt.refreshToken,
          autoLogin,
        });
        return response;
      }
    }
  }

  if (!authToken || isAccessTokenExpiredOrInvalid(authToken)) {
    const loginUrl = createLoginUrl(request);
    const response = NextResponse.redirect(loginUrl);
    clearAuthCookies(response);
    return response;
  }

  // Check if route only requires auth (not branch)
  if (AUTH_ONLY_ROUTES.some((route) => pathname.startsWith(route))) {
    const response = refreshedSession
      ? nextWithUpdatedRequestCookies(
        request,
        refreshedSession.accessToken,
        refreshedSession.refreshToken,
      )
      : NextResponse.next();
    if (refreshedSession) {
      setAuthSessionCookies(response.cookies, {
        accessToken: refreshedSession.accessToken,
        refreshToken: refreshedSession.refreshToken,
        autoLogin,
      });
    }
    return response;
  }

  // For all other routes, check if branch is selected
  try {
    const decoded = jwtDecode<TokenPayload>(authToken);

    // No branch selected - redirect to select-branch
    if (!decoded.branchId && !decoded.organizationId) {
      const selectBranchUrl = createSelectBranchUrl(request);
      return NextResponse.redirect(selectBranchUrl);
    }

    const response = refreshedSession
      ? nextWithUpdatedRequestCookies(
        request,
        refreshedSession.accessToken,
        refreshedSession.refreshToken,
      )
      : NextResponse.next();
    if (refreshedSession) {
      setAuthSessionCookies(response.cookies, {
        accessToken: refreshedSession.accessToken,
        refreshToken: refreshedSession.refreshToken,
        autoLogin,
      });
    } else if (isDocumentGet(request)) {
      setBranchHintCookies(response.cookies, decoded, request.cookies);
    }
    return response;
  } catch {
    // Invalid token - redirect to login
    const loginUrl = createLoginUrl(request);
    const response = NextResponse.redirect(loginUrl);
    clearAuthCookies(response);
    return response;
  }
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - monitoring (Sentry tunnel; route boundary preserves monitoringx)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public files (images, etc.)
     */
    "/((?!monitoring(?:$|[/?])|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
