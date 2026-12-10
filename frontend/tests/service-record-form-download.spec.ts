import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { decodePngToRgb, encodeTestPng, readPdfPageImages } from "../src/features/service-records/form/form-pixels.testing";
import { clientsListSummary, enableE2EAuth, fulfillShellDefaults } from "./helpers/e2e-shell";

const CASE_ID = "8e4327df-7ec0-4623-ad03-76a047322948";
const FORM_STAMP = "0123456789abcdef0123456789abcdef";
const FORM_PAGE_SLOT = '[data-slot="form-page"]';
const CLIENT = {
    id: 1, name: "양식 테스트 고객", phone: "01000000000", address: "인천 남동구",
    serviceStatus: "active", startDate: "2026-07-01", endDate: "2026-07-31", dueDate: "2026-07-01",
};

test("downloads the same three form pages shown on the client service-record tab", async ({ page, baseURL }) => {
    const pngs = [
        encodeTestPng(9, 13, (x, y) => [40 + x, 2 * y, 100]),
        encodeTestPng(9, 13, (x, y) => [5 * y, 130 + x, 10]),
        encodeTestPng(9, 13, (x, y) => [3 * x, 45, 200 + y]),
    ];
    const expectedPixels = pngs.map(decodePngToRgb);
    for (const [index, first] of expectedPixels.entries()) {
        for (const second of expectedPixels.slice(index + 1)) expect(first.rgb).not.toEqual(second.rgb);
    }

    await enableE2EAuth(page);
    await page.context().addCookies([{
        name: "selected_branch_id", value: "e2e-branch", url: baseURL ?? "http://localhost:3000", sameSite: "Lax",
    }]);
    const requests: { n: number; caseId: string | null }[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.route("**/api/**", async (route) => {
        const { pathname, searchParams } = new URL(route.request().url());
        if (await fulfillShellDefaults(route)) return;

        const formPage = pathname.match(/^\/api\/admin\/service-records\/client\/1\/form-pages\/(\d+)$/);
        if (formPage) {
            const n = Number(formPage[1]);
            requests.push({ n, caseId: searchParams.get("caseId") });
            const body = pngs[n - 1];
            if (!body) return route.fulfill({ status: 404 });
            return route.fulfill({
                contentType: "image/png",
                headers: { "X-Form-Page-Count": "3", "X-Form-Stamp": FORM_STAMP },
                body: Buffer.from(body),
            });
        }

        switch (pathname) {
            case "/api/clients/list-summary":
                return route.fulfill({ json: clientsListSummary(1) });
            case "/api/clients/service-record-missing":
                return route.fulfill({ json: { count: 0, items: [] } });
            case "/api/clients":
                return route.fulfill({ json: { data: [CLIENT], total: 1, page: 1, limit: 50, totalPages: 1 } });
            case "/api/clients/1":
                return route.fulfill({ json: CLIENT });
            case "/api/admin/service-records/client/1":
                return route.fulfill({ json: {
                    record: {
                        id: CASE_ID, status: "IN_PROGRESS", startDate: CLIENT.startDate, endDate: CLIENT.endDate,
                        totalSessions: 3, completedAt: null, finalizationDueAt: null, finalizedAt: null,
                        documentsCompletedAt: null, lastError: null, header: null, sessions: [], signatureDocs: [],
                    },
                    assignments: [],
                } });
            case "/api/eformsign-docs/link-confirmations":
                return route.fulfill({ json: [] });
            default:
                return pathname.endsWith("/events")
                    ? route.fulfill({ contentType: "text/event-stream", body: ": keep-alive\n\n" })
                    : route.fulfill({ json: {} });
        }
    });

    await page.goto("/clients?id=1", { waitUntil: "domcontentloaded" });
    await page.getByRole("tab", { name: "제공기록지", exact: true }).click();
    await page.getByRole("button", { name: "문서로 보기", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "제공기록지 양식" });
    await expect(dialog.locator(FORM_PAGE_SLOT)).toHaveCount(3);
    expect(requests).toEqual([
        { n: 1, caseId: CASE_ID }, { n: 2, caseId: CASE_ID }, { n: 3, caseId: CASE_ID },
    ]);

    await test.step("compare displayed image bytes in DOM order", async () => {
        const displayed = await page.evaluate(async (slot) => {
            const bytes: number[][] = [];
            for (const element of document.querySelectorAll(slot)) {
                element.scrollIntoView();
                const img = element.querySelector("img");
                if (!img) throw new Error("Missing form page image");
                const deadline = performance.now() + 8000;
                while (!(img.complete && img.naturalWidth > 0)) {
                    if (performance.now() > deadline) throw new Error(`Form page did not load: ${img.alt}`);
                    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                }
                const response = await fetch(img.currentSrc);
                if (!response.ok) throw new Error(`Unable to read displayed image: ${img.alt}`);
                bytes.push(Array.from(new Uint8Array(await response.arrayBuffer())));
            }
            return bytes;
        }, FORM_PAGE_SLOT);
        expect(displayed).toHaveLength(3);
        for (const [i, png] of pngs.entries()) {
            expect(Buffer.from(displayed[i]), `displayed PNG page ${i + 1}`).toEqual(Buffer.from(png));
        }
    });

    await test.step("compare downloaded PDF pixels in page order", async () => {
        const [download] = await Promise.all([
            page.waitForEvent("download"),
            dialog.getByRole("button", { name: "PDF 내려받기" }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/^제공기록지_\d{8}\.pdf$/);
        const actualPixels = await readPdfPageImages(await readFile(await download.path()));
        expect(actualPixels).toHaveLength(3);
        for (const [i, expected] of expectedPixels.entries()) {
            expect(actualPixels[i], `downloaded PDF page ${i + 1}`).toEqual(expected);
        }
    });

    expect(errors).toEqual([]);
});
