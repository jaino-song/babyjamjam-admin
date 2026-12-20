import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";

import { fetchServiceRecordFormPages, ServiceRecordFormChangedError } from "@/features/service-records/form/form-pages.api";
import { buildServiceRecordFormPdf } from "@/features/service-records/form/form-pdf";
import { encodeTestPng } from "@/features/service-records/form/form-pixels.testing";
import { toast } from "@/hooks/use-toast";
import { saveBlobAsFile } from "@/lib/files/authenticated-file";

import { ServiceRecordFormViewer } from "./ServiceRecordFormViewer";

jest.mock("@/features/service-records/form/form-pages.api", () => ({
    ...jest.requireActual("@/features/service-records/form/form-pages.api"),
    fetchServiceRecordFormPages: jest.fn(),
}));
jest.mock("@/features/service-records/form/form-pdf");
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/lib/files/authenticated-file", () => ({ saveBlobAsFile: jest.fn() }));

const fetchPages = jest.mocked(fetchServiceRecordFormPages);
const buildPdf = jest.mocked(buildServiceRecordFormPdf);
const savePdf = jest.mocked(saveBlobAsFile);
const createUrl = jest.fn<string, [Blob]>();
const revokeUrl = jest.fn<void, [string]>();

const CLIENT_ID = 42;
const CASE_ID = "8e4327df-7ec0-4623-ad03-76a047322948";
const BASE = "mobile_clients_service-records_assignment-1_link-card_form-viewer";
const FORM_TITLE = "제공기록지 양식";
const LOADING_LABEL = "제공기록지 양식 불러오는 중";
const GENERIC_ERROR = "제공기록지 양식을 불러오지 못했습니다";
const CHANGED_ERROR = "불러오는 중에 제공기록지가 변경되었습니다";
const PAGES = [
    encodeTestPng(2, 2, (x, y) => [x, y, 30]),
    encodeTestPng(2, 2, (x, y) => [60, x, y]),
    encodeTestPng(2, 2, (x, y) => [y, 90, x]),
];
const PDF_BYTES = Uint8Array.of(37, 80, 68, 70);

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
}

function readBytes(blob: Blob): Promise<number[]> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(Array.from(new Uint8Array(reader.result as ArrayBuffer)));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob);
    });
}

function Harness() {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>열기 A</button>
            <button type="button" onClick={() => setOpen(true)}>열기 B</button>
            <ServiceRecordFormViewer
                data-component={BASE} open={open} onClose={() => setOpen(false)}
                clientId={CLIENT_ID} caseId={CASE_ID}
            />
        </>
    );
}

function openFrom(button: "A" | "B" = "A") {
    const opener = screen.getByRole("button", { name: `열기 ${button}` });
    opener.focus();
    fireEvent.click(opener);
    return opener;
}

const sheet = () => screen.getByRole("dialog", { name: FORM_TITLE });
const loading = () => screen.getByRole("status", { name: LOADING_LABEL });
const downloadButton = () => screen.getByRole("button", { name: "PDF 내려받기" });
const closeButton = () => screen.getByRole("button", { name: "닫기" });
const pageElements = () => Array.from(sheet().querySelectorAll('[data-slot="form-page"]'));

async function closeAndFlushFocusScope() {
    fireEvent.click(closeButton());
    // Radix defers the close autofocus event to a timer.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
beforeAll(() => {
    Object.defineProperties(URL, {
        createObjectURL: { configurable: true, value: createUrl },
        revokeObjectURL: { configurable: true, value: revokeUrl },
    });
});
afterAll(() => {
    if (originalCreate) Object.defineProperty(URL, "createObjectURL", originalCreate);
    else Reflect.deleteProperty(URL, "createObjectURL");
    if (originalRevoke) Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    else Reflect.deleteProperty(URL, "revokeObjectURL");
});
beforeEach(() => {
    fetchPages.mockReset();
    buildPdf.mockReset().mockResolvedValue(PDF_BYTES);
    savePdf.mockReset();
    jest.mocked(toast).mockReset();
    createUrl.mockReset().mockImplementation(() => `blob:form-${createUrl.mock.calls.length}`);
    revokeUrl.mockReset();
});
afterEach(() => jest.useRealTimers());

it("does not render or fetch until the sheet opens", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText(LOADING_LABEL)).not.toBeInTheDocument();
    expect(fetchPages).not.toHaveBeenCalled();

    fetchPages.mockReturnValueOnce(deferred<Uint8Array[]>().promise);
    openFrom();
    expect(fetchPages).toHaveBeenCalledTimes(1);
    expect(fetchPages).toHaveBeenCalledWith(CLIENT_ID, CASE_ID, expect.any(AbortSignal));
    expect(loading()).toHaveAttribute("data-component", `${BASE}_loading`);
});

it("replaces the default sheet stacking classes with the client-detail layers", () => {
    fetchPages.mockReturnValueOnce(deferred<Uint8Array[]>().promise);
    render(<Harness />);
    openFrom();

    const dialog = sheet();
    expect(dialog).toHaveClass("z-[201]");
    expect(dialog).not.toHaveClass("z-50");
    const overlay = document.querySelector('[data-slot="sheet-overlay"]');
    expect(overlay).not.toBeNull();
    expect(overlay).toHaveClass("z-[200]");
    expect(overlay).not.toHaveClass("z-50");
});

it("displays three ordered images, each made from its own fetched page bytes", async () => {
    fetchPages.mockResolvedValueOnce(PAGES);
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 3쪽" });

    expect(sheet()).toHaveAttribute("data-component", BASE);
    expect(sheet()).toHaveAttribute("data-slot", "sheet");
    expect(sheet()).toHaveAttribute("data-side", "bottom");
    expect(sheet()).toHaveAttribute("data-source-component", "ServiceRecordFormViewer");
    expect(sheet().querySelector('[data-slot="form-toolbar"]')).toHaveAttribute("data-component", `${BASE}_toolbar`);
    expect(downloadButton()).toHaveAttribute("data-component", `${BASE}_toolbar_download`);
    expect(closeButton()).toHaveAttribute("data-component", `${BASE}_toolbar_close`);
    expect(sheet().querySelector('[data-slot="form-pages"]')).toHaveAttribute("data-component", `${BASE}_pages`);

    const images = pageElements();
    expect(images).toHaveLength(3);
    expect(createUrl).toHaveBeenCalledTimes(3);
    for (const [index, image] of images.entries()) {
        const number = index + 1;
        expect(image).toBe(within(sheet()).getByRole("img", { name: `제공기록지 ${number}쪽` }));
        expect(image).toHaveAttribute("data-page-number", String(number));
        expect(image).toHaveAttribute("data-component", `${BASE}_pages_page-${number}`);
        expect(image).toHaveAttribute("src", `blob:form-${number}`);
        expect(image).toHaveAttribute("width", "1654");
        expect(image).toHaveAttribute("height", "2341");
        expect(image).toHaveAttribute("loading", "lazy");
        expect(image).toHaveAttribute("decoding", "async");
        const [blob] = createUrl.mock.calls[index];
        expect(blob.type).toBe("image/png");
        expect(await readBytes(blob)).toEqual(Array.from(PAGES[index]));
    }
});

it("displays one page without an empty state when there are no sessions", async () => {
    fetchPages.mockResolvedValueOnce([PAGES[0]]);
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 1쪽" });
    expect(pageElements()).toHaveLength(1);
    expect(sheet().querySelector('[data-slot="form-pages"]')).toHaveTextContent(/^$/);
    expect(sheet()).toHaveTextContent(/^제공기록지 양식PDF 내려받기닫기$/);
});

it.each([
    ["generic", new Error("page load failed"), GENERIC_ERROR, CHANGED_ERROR],
    ["changed", new ServiceRecordFormChangedError(), CHANGED_ERROR, GENERIC_ERROR],
] as const)("shows the %s error title and allows a successful retry", async (_kind, error, title, otherTitle) => {
    fetchPages.mockRejectedValueOnce(error).mockResolvedValueOnce([PAGES[0]]);
    render(<Harness />);
    openFrom();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveAttribute("data-component", `${BASE}_error`);
    expect(within(alert).getByText(title, { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(otherTitle, { exact: true })).not.toBeInTheDocument();
    expect(downloadButton()).toBeDisabled();
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(fetchPages).toHaveBeenCalledTimes(2);
    expect(fetchPages).toHaveBeenLastCalledWith(CLIENT_ID, CASE_ID, expect.any(AbortSignal));
    expect(await screen.findByRole("img", { name: "제공기록지 1쪽" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("builds with the original arrays and saves the exact PDF bytes", async () => {
    const pendingPages = deferred<Uint8Array[]>();
    const pendingPdf = deferred<Uint8Array>();
    fetchPages.mockReturnValueOnce(pendingPages.promise);
    buildPdf.mockReturnValueOnce(pendingPdf.promise);
    render(<Harness />);
    openFrom();
    const download = downloadButton();
    expect(download).toBeDisabled();
    fireEvent.click(download);
    expect(buildPdf).not.toHaveBeenCalled();

    await act(async () => pendingPages.resolve(PAGES));
    expect(download).toBeEnabled();
    fireEvent.click(download);
    expect(buildPdf).toHaveBeenCalledTimes(1);
    const [usedPages] = buildPdf.mock.calls[0];
    expect(usedPages).toHaveLength(3);
    usedPages.forEach((page, index) => expect(page).toBe(PAGES[index]));
    expect(download).toBeDisabled();
    expect(download).toHaveAttribute("aria-busy", "true");
    expect(savePdf).not.toHaveBeenCalled();

    await act(async () => pendingPdf.resolve(PDF_BYTES));
    expect(savePdf).toHaveBeenCalledTimes(1);
    const [blob] = savePdf.mock.calls[0];
    expect(blob.type).toBe("application/pdf");
    expect(await readBytes(blob)).toEqual(Array.from(PDF_BYTES));
    expect(downloadButton()).toBeEnabled();
});

it("uses the local calendar date at the moment of the tap for the PDF name", async () => {
    const pendingPdf = deferred<Uint8Array>();
    fetchPages.mockResolvedValueOnce([PAGES[0]]);
    buildPdf.mockReturnValueOnce(pendingPdf.promise);
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 1쪽" });

    const tap = new Date(2026, 11, 9, 0, 30);
    jest.useFakeTimers();
    jest.setSystemTime(tap);
    fireEvent.click(downloadButton());
    jest.setSystemTime(new Date(2026, 11, 10, 1));
    await act(async () => pendingPdf.resolve(PDF_BYTES));

    expect(savePdf).toHaveBeenCalledWith(expect.any(Blob), "제공기록지_20261209.pdf");
    if (new Date(2026, 11, 9, 0, 30).getUTCDate() === 8) {
        expect(tap.toISOString().slice(0, 10)).not.toBe("2026-12-09");
    }
});

it("re-enables download and keeps the images after one destructive PDF error toast", async () => {
    fetchPages.mockResolvedValueOnce(PAGES);
    buildPdf.mockRejectedValueOnce(new Error("PDF build failed"));
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 3쪽" });
    await act(async () => fireEvent.click(downloadButton()));

    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith({ variant: "destructive", title: "PDF를 만들지 못했습니다" });
    expect(downloadButton()).toBeEnabled();
    expect(pageElements()).toHaveLength(3);
    expect(savePdf).not.toHaveBeenCalled();
});

it("aborts the request and revokes each page URL exactly once on close", async () => {
    fetchPages.mockResolvedValueOnce(PAGES);
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 3쪽" });
    const signal = fetchPages.mock.calls[0][2];
    expect(signal.aborted).toBe(false);
    expect(createUrl).toHaveBeenCalledTimes(3);
    expect(revokeUrl).not.toHaveBeenCalled();

    fireEvent.click(closeButton());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(signal.aborted).toBe(true);
    expect(revokeUrl.mock.calls.flat().sort()).toEqual(["blob:form-1", "blob:form-2", "blob:form-3"]);
});

it.each(["old answer first", "new answer first"])("ignores a superseded open with %s", async (order) => {
    const oldRequest = deferred<Uint8Array[]>();
    const newRequest = deferred<Uint8Array[]>();
    fetchPages.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    render(<Harness />);
    openFrom();
    await closeAndFlushFocusScope();
    openFrom("B");

    expect(fetchPages).toHaveBeenCalledTimes(2);
    const oldSignal = fetchPages.mock.calls[0][2];
    const newSignal = fetchPages.mock.calls[1][2];
    expect(oldSignal).not.toBe(newSignal);
    expect(oldSignal.aborted).toBe(true);
    expect(newSignal.aborted).toBe(false);

    const resolveOld = () => act(async () => oldRequest.resolve([PAGES[0]]));
    const resolveNew = () => act(async () => newRequest.resolve([PAGES[1], PAGES[2]]));
    if (order === "old answer first") {
        await resolveOld();
        expect(loading()).toBeInTheDocument();
        expect(pageElements()).toHaveLength(0);
        expect(createUrl).not.toHaveBeenCalled();
        await resolveNew();
    } else {
        await resolveNew();
        expect(pageElements()).toHaveLength(2);
        await resolveOld();
    }

    expect(pageElements()).toHaveLength(2);
    expect(createUrl).toHaveBeenCalledTimes(2);
    expect(await readBytes(createUrl.mock.calls[0][0])).toEqual(Array.from(PAGES[1]));
    expect(await readBytes(createUrl.mock.calls[1][0])).toEqual(Array.from(PAGES[2]));
});

it("ignores a late abort rejection from a superseded open", async () => {
    const oldRequest = deferred<Uint8Array[]>();
    const newRequest = deferred<Uint8Array[]>();
    fetchPages.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    render(<Harness />);
    openFrom();
    await closeAndFlushFocusScope();
    openFrom("B");
    expect(fetchPages).toHaveBeenCalledTimes(2);

    await act(async () => oldRequest.reject(new DOMException("Aborted", "AbortError")));
    expect(loading()).toBeInTheDocument();
    expect(screen.queryByText(GENERIC_ERROR)).not.toBeInTheDocument();
    expect(screen.queryByText(CHANGED_ERROR)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const newPages = [PAGES[1], PAGES[2]];
    await act(async () => newRequest.resolve(newPages));
    const images = pageElements();
    expect(images).toHaveLength(newPages.length);
    expect(createUrl).toHaveBeenCalledTimes(newPages.length);
    for (const [index, page] of newPages.entries()) {
        expect(images[index]).toHaveAttribute("src", createUrl.mock.results[index].value);
        expect(await readBytes(createUrl.mock.calls[index][0])).toEqual(Array.from(page));
    }
});

it("clears loaded pages and disables download while a reopened sheet loads", async () => {
    const newRequest = deferred<Uint8Array[]>();
    fetchPages.mockResolvedValueOnce([PAGES[0], PAGES[1]]).mockReturnValueOnce(newRequest.promise);
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 2쪽" });
    expect(pageElements()).toHaveLength(2);
    expect(downloadButton()).toBeEnabled();

    await closeAndFlushFocusScope();
    openFrom("B");
    expect(fetchPages).toHaveBeenCalledTimes(2);
    expect(loading()).toBeInTheDocument();
    expect(pageElements()).toHaveLength(0);
    expect(downloadButton()).toBeDisabled();

    await act(async () => newRequest.resolve([PAGES[2]]));
    expect(pageElements()).toHaveLength(1);
    expect(screen.getByRole("img", { name: "제공기록지 1쪽" }))
        .toHaveAttribute("src", createUrl.mock.results[2].value);
    expect(await readBytes(createUrl.mock.calls[2][0])).toEqual(Array.from(PAGES[2]));
    expect(downloadButton()).toBeEnabled();
});

it("replaces the old case's pages with loading when the case changes in an open sheet", async () => {
    const nextCaseId = "another-case";
    const nextRequest = deferred<Uint8Array[]>();
    fetchPages.mockResolvedValueOnce([PAGES[0]]).mockReturnValueOnce(nextRequest.promise);
    const props = { "data-component": BASE, open: true, onClose: jest.fn(), clientId: CLIENT_ID };
    const { rerender } = render(<ServiceRecordFormViewer {...props} caseId={CASE_ID} />);
    const oldImage = await screen.findByRole("img", { name: "제공기록지 1쪽" });
    expect(oldImage).toHaveAttribute("src", createUrl.mock.results[0].value);
    expect(await readBytes(createUrl.mock.calls[0][0])).toEqual(Array.from(PAGES[0]));

    rerender(<ServiceRecordFormViewer {...props} caseId={nextCaseId} />);
    expect(fetchPages).toHaveBeenCalledTimes(2);
    expect(fetchPages).toHaveBeenLastCalledWith(CLIENT_ID, nextCaseId, expect.any(AbortSignal));
    expect(loading()).toBeInTheDocument();
    expect(pageElements()).toHaveLength(0);
    expect(oldImage).not.toBeInTheDocument();

    await act(async () => nextRequest.resolve([PAGES[1]]));
    expect(pageElements()).toHaveLength(1);
    expect(screen.getByRole("img", { name: "제공기록지 1쪽" }))
        .toHaveAttribute("src", createUrl.mock.results[1].value);
    expect(await readBytes(createUrl.mock.calls[1][0])).toEqual(Array.from(PAGES[1]));
});

it.each([false, true])("discards a PDF that resolves after close (reopened: %s)", async (reopen) => {
    const pdf = deferred<Uint8Array>();
    fetchPages.mockResolvedValue([PAGES[0]]);
    buildPdf.mockReturnValueOnce(pdf.promise);
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 1쪽" });
    const download = downloadButton();
    fireEvent.click(download);
    expect(download).toHaveAttribute("aria-busy", "true");
    expect(buildPdf).toHaveBeenCalledTimes(1);

    await closeAndFlushFocusScope();
    if (reopen) {
        openFrom("B");
        await screen.findByRole("img", { name: "제공기록지 1쪽" });
        expect(downloadButton()).toBeEnabled();
    }
    await act(async () => pdf.resolve(PDF_BYTES));
    expect(savePdf).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    if (reopen) expect(downloadButton()).toBeEnabled();
});

it("does not toast a PDF build rejection after close", async () => {
    const pdf = deferred<Uint8Array>();
    fetchPages.mockResolvedValueOnce([PAGES[0]]);
    buildPdf.mockReturnValueOnce(pdf.promise);
    render(<Harness />);
    openFrom();
    await screen.findByRole("img", { name: "제공기록지 1쪽" });
    fireEvent.click(downloadButton());
    expect(buildPdf).toHaveBeenCalledTimes(1);
    fireEvent.click(closeButton());

    await act(async () => pdf.reject(new Error("stale PDF error")));
    expect(savePdf).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
});

it("moves focus into the sheet and restores it to opener B", async () => {
    fetchPages.mockResolvedValueOnce([PAGES[0]]);
    render(<Harness />);
    const openerA = screen.getByRole("button", { name: "열기 A" });
    const openerB = openFrom("B");
    await screen.findByRole("img", { name: "제공기록지 1쪽" });
    expect(sheet().contains(document.activeElement)).toBe(true);
    fireEvent.click(closeButton());

    await waitFor(() => expect(document.activeElement).toBe(openerB));
    expect(document.activeElement).not.toBe(openerA);
});
