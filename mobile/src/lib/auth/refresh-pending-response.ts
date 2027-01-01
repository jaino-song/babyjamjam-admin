import { NextResponse } from "next/server";

const BODY = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="1">
<title>로그인 상태를 확인하고 있어요</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f8fb;color:#12366a}
main{max-width:360px;margin:24px;padding:32px 24px;border-radius:16px;background:#fff;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.08)}
h1{margin:0 0 12px;font-size:20px}
p{margin:0 0 24px;font-size:14px;line-height:1.6;color:#4a5568}
a{display:inline-block;padding:10px 24px;border-radius:10px;background:#12366a;color:#fff;font-size:14px;text-decoration:none}
</style>
</head>
<body>
<main role="status" data-component="mobile_proxy_auth-refresh-pending">
<h1>로그인 상태를 확인하고 있어요</h1>
<p>잠시 후 자동으로 다시 연결돼요.</p>
<a href="" data-component="mobile_proxy_auth-refresh-pending_retry">지금 다시 시도</a>
</main>
</body>
</html>`;

/**
 * Let the browser retry the current URL after one second while another request
 * is rotating the refresh token. Leave session cookies untouched.
 */
export function createAuthRefreshPendingResponse(): NextResponse {
  return new NextResponse(BODY, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "1",
    },
  });
}
