import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

const publicDirectory = resolve(process.cwd(), "public");
const workerSource = readFileSync(resolve(publicDirectory, "sw.js"), "utf8");
const productionOrigin = "https://mobile.example.test";

function loadWorker(origin: string) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const fetch = jest.fn();
  const addAll = jest.fn().mockResolvedValue(undefined);
  const caches = {
    match: jest.fn(),
    open: jest.fn().mockResolvedValue({ addAll }),
  };
  const responseError = jest.fn();

  runInNewContext(workerSource, {
    URL,
    fetch,
    caches,
    Response: { error: responseError },
    self: {
      location: new URL(origin),
      addEventListener: (name: string, listener: (event: unknown) => void) => {
        listeners[name] = listener;
      },
      skipWaiting: jest.fn().mockResolvedValue(undefined),
    },
  });

  function navigate(path = "/clients", overrides: Partial<Pick<Request, "cache" | "destination" | "method">> = {}) {
    const request = {
      method: "GET",
      mode: "navigate",
      destination: "document",
      url: new URL(path, origin).href,
      ...overrides,
    };
    const respondWith = jest.fn<void, [Promise<unknown>]>();
    listeners.fetch({ request, respondWith });
    return { request, respondWith };
  }

  return { listeners, fetch, addAll, caches, responseError, navigate };
}

describe.each([productionOrigin, "http://127.0.0.1:3213"])("offline navigation at %s", (origin) => {
  it("passes the original request to fetch and serves the offline page on rejection", async () => {
    const { fetch, caches, navigate } = loadWorker(origin);
    const offlinePage = { body: "offline" };
    fetch.mockRejectedValue(new TypeError("network unavailable"));
    caches.match.mockResolvedValue(offlinePage);

    const { request, respondWith } = navigate();

    expect(respondWith).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(request);
    await expect(respondWith.mock.calls[0][0]).resolves.toBe(offlinePage);
    expect(caches.match).toHaveBeenCalledWith("/offline.html");
  });

  it.each([200, 307, 401, 503])("passes through a network response with status %i", async (status) => {
    const { fetch, caches, navigate } = loadWorker(origin);
    const response = { status };
    fetch.mockResolvedValue(response);

    const { respondWith } = navigate();

    await expect(respondWith.mock.calls[0][0]).resolves.toBe(response);
    expect(caches.match).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
  });

  it("returns a network error when the offline page is missing from the cache", async () => {
    const { fetch, caches, responseError, navigate } = loadWorker(origin);
    const errorResponse = { type: "error" };
    fetch.mockRejectedValue(new TypeError("network unavailable"));
    caches.match.mockResolvedValue(undefined);
    responseError.mockReturnValue(errorResponse);

    const { respondWith } = navigate();

    await expect(respondWith.mock.calls[0][0]).resolves.toBe(errorResponse);
    expect(responseError).toHaveBeenCalledTimes(1);
  });

  it("bypasses API and bridge navigations, iframes, cache-only requests, and POST", () => {
    const { fetch, navigate } = loadWorker(origin);

    expect(navigate("/api/auth/kakao/callback").respondWith).not.toHaveBeenCalled();
    expect(navigate("/eformsign-recovery-bridge.html").respondWith).not.toHaveBeenCalled();
    expect(navigate("/clients", { destination: "iframe" }).respondWith).not.toHaveBeenCalled();
    expect(navigate("/clients", { cache: "only-if-cached" }).respondWith).not.toHaveBeenCalled();
    expect(navigate("/clients", { method: "POST" }).respondWith).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("precaches the offline page first in the v8 cache", async () => {
  const { listeners, addAll, caches } = loadWorker(productionOrigin);
  const waitUntil = jest.fn<void, [Promise<unknown>]>();

  listeners.install({ waitUntil });
  await waitUntil.mock.calls[0][0];

  expect(caches.open).toHaveBeenCalledWith(expect.stringMatching(/-v8$/));
  expect(addAll.mock.calls[0][0][0]).toBe("/offline.html");
});

it("ships a Korean offline page with a bounded probe and no external references", () => {
  const html = readFileSync(resolve(publicDirectory, "offline.html"), "utf8");

  expect(html).toContain('lang="ko"');
  expect(html).toContain("인터넷에 연결되어 있지 않아요");
  expect(html).toContain("연결되면 보던 화면을 자동으로 다시 불러옵니다.");
  expect(html).toContain("다시 시도");
  expect(html).toContain('data-component="mobile_offline-page"');
  expect(html).toMatch(/<script>[^]*\bAbortController\b[^]*<\/script>/);
  expect(html).not.toContain("#0047AB");
  expect(html).not.toMatch(/<link\b|\bsrc\s*=|\burl\s*\(/i);
  expect(html.replaceAll('xmlns="http://www.w3.org/2000/svg"', "")).not.toMatch(/https?:\/\//i);
});
