import {
    AUTH_COOKIE_NAMES,
    ACCESS_TOKEN_MAX_AGE_SECONDS,
    decodeAccessTokenClaims,
    getSessionMaxAgeSeconds,
    isSecureAuthCookie,
} from "@/lib/auth/session-policy";

const BRANCH_HINT_COOKIE_NAMES = ["selected_branch_id", "selected_organization_id"];
const BRANCH_HINT_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

type SameSite = "lax" | "strict" | "none";

interface CookieOptions {
    httpOnly: boolean;
    secure: boolean;
    sameSite: SameSite;
    path: string;
    maxAge?: number;
}

interface AuthCookieStore {
    set(name: string, value: string, options: CookieOptions): void;
    delete(name: string): void;
}

interface AuthSessionInput {
    accessToken: string;
    refreshToken: string;
    autoLogin?: boolean;
}

function getBaseAuthCookieOptions(): Omit<CookieOptions, "maxAge"> {
    return {
        httpOnly: true,
        secure: isSecureAuthCookie(),
        sameSite: "lax",
        path: "/",
    };
}

export function setBranchHintCookies(
    cookieStore: Pick<AuthCookieStore, "set">,
    claims: { branchId?: unknown; organizationId?: unknown },
    currentCookies?: { get(name: string): { value: string } | undefined },
): void {
    const branchId = claims.branchId === undefined ? claims.organizationId : claims.branchId;
    if (typeof branchId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(branchId)) {
        return;
    }

    // These readable cookies provide UI context only.
    const options = {
        ...getBaseAuthCookieOptions(),
        httpOnly: false,
        maxAge: BRANCH_HINT_MAX_AGE_SECONDS,
    };
    for (const name of BRANCH_HINT_COOKIE_NAMES) {
        if (currentCookies?.get(name)?.value !== branchId) {
            cookieStore.set(name, branchId, options);
        }
    }
}

export function setAuthSessionCookies(
    cookieStore: AuthCookieStore,
    { accessToken, refreshToken, autoLogin = true }: AuthSessionInput,
): void {
    const claims = decodeAccessTokenClaims(accessToken);
    const maxAge = getSessionMaxAgeSeconds(claims?.role);
    const baseOptions = getBaseAuthCookieOptions();

    if (claims) {
        setBranchHintCookies(cookieStore, claims);
    }

    if (autoLogin) {
        cookieStore.set(AUTH_COOKIE_NAMES.accessToken, accessToken, {
            ...baseOptions,
            maxAge: ACCESS_TOKEN_MAX_AGE_SECONDS,
        });
        cookieStore.set(AUTH_COOKIE_NAMES.refreshToken, refreshToken, {
            ...baseOptions,
            maxAge,
        });
        cookieStore.set(AUTH_COOKIE_NAMES.autoLogin, "1", {
            ...baseOptions,
            maxAge,
        });
        return;
    }

    cookieStore.set(AUTH_COOKIE_NAMES.accessToken, accessToken, baseOptions);
    cookieStore.set(AUTH_COOKIE_NAMES.refreshToken, refreshToken, baseOptions);
    cookieStore.set(AUTH_COOKIE_NAMES.autoLogin, "0", baseOptions);
}

export function setAuthAccessCookie(
    cookieStore: AuthCookieStore,
    accessToken: string,
    autoLogin = true,
): void {
    const baseOptions = getBaseAuthCookieOptions();

    cookieStore.set(
        AUTH_COOKIE_NAMES.accessToken,
        accessToken,
        autoLogin
            ? { ...baseOptions, maxAge: ACCESS_TOKEN_MAX_AGE_SECONDS }
            : baseOptions,
    );
}

export function clearAuthSessionCookies(cookieStore: AuthCookieStore): void {
    cookieStore.delete(AUTH_COOKIE_NAMES.accessToken);
    cookieStore.delete(AUTH_COOKIE_NAMES.refreshToken);
    cookieStore.delete(AUTH_COOKIE_NAMES.autoLogin);
}
