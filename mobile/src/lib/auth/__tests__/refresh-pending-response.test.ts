/**
 * @jest-environment node
 */
import { createAuthRefreshPendingResponse } from "../refresh-pending-response";

describe("createAuthRefreshPendingResponse", () => {
  it("returns an uncached waiting page that retries the current URL after one second", async () => {
    const response = createAuthRefreshPendingResponse();

    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("retry-after")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();

    const body = await response.text();
    expect(body).toContain('<meta http-equiv="refresh" content="1">');
    expect(body).toContain("<h1>로그인 상태를 확인하고 있어요</h1>");
    expect(body).toContain('data-component="mobile_proxy_auth-refresh-pending"');
    expect(body).toContain('<a href="" data-component="mobile_proxy_auth-refresh-pending_retry">');
  });
});
