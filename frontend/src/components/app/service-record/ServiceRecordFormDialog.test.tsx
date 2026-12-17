import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import { fetchServiceRecordFormPages, ServiceRecordFormChangedError } from "@/features/service-records/form/form-pages.api";
import { buildServiceRecordFormPdf } from "@/features/service-records/form/form-pdf";
import { encodeTestPng } from "@/features/service-records/form/form-pixels.testing";

import { ServiceRecordFormDialog } from "./ServiceRecordFormDialog";

jest.mock("@/features/service-records/form/form-pages.api", () => ({
    ...jest.requireActual("@/features/service-records/form/form-pages.api"),
    fetchServiceRecordFormPages: jest.fn(),
}));
jest.mock("@/features/service-records/form/form-pdf");

const fetchPages = jest.mocked(fetchServiceRecordFormPages);
const buildPdf = jest.mocked(buildServiceRecordFormPdf);
const createUrl = jest.fn<string, [Blob]>();
const revokeUrl = jest.fn<void, [string]>();
const CASE_ID = "8e4327df-7ec0-4623-ad03-76a047322948";
const BASE = "desktop_clients-detail_panel_service-records_overview-grid_status-card_form-dialog";
const PAGES = [encodeTestPng(2, 2, (x, y) => [x, y, 30]), encodeTestPng(2, 2, (x, y) => [30, x, y])];
const PDF_BYTES = Uint8Array.of(37, 80, 68, 70);
const RealBlob = Blob;

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
}

function Harness() {
    const [open, setOpen] = useState(true);
    return open ? (
        <ServiceRecordFormDialog data-component={BASE} clientId={42} caseId={CASE_ID} onClose={() => setOpen(false)} />
    ) : <button type="button" onClick={() => setOpen(true)}>양식 다시 열기</button>;
}

const downloadButton = () => screen.getByRole("button", { name: "PDF 내려받기" });
const close = () => fireEvent.click(screen.getByRole("button", { name: "Close" }));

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
    createUrl.mockReset().mockImplementation(() => `blob:form-${createUrl.mock.calls.length}`);
    revokeUrl.mockReset();
    fetchPages.mockReset();
    buildPdf.mockReset().mockResolvedValue(PDF_BYTES);
    jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
});
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

it("waits for the full snapshot, displays ordered pages, and builds the PDF with the very same arrays", async () => {
    const pending = deferred<Uint8Array[]>();
    const pdf = deferred<Uint8Array>();
    fetchPages.mockReturnValueOnce(pending.promise);
    buildPdf.mockReturnValueOnce(pdf.promise);
    const blob = jest.spyOn(globalThis, "Blob").mockImplementation((parts, options) => new RealBlob(parts, options));
    const anchor = jest.mocked(HTMLAnchorElement.prototype.click);

    render(<Harness />);
    const dialog = screen.getByRole("dialog", { name: "제공기록지 양식" });
    const footer = dialog.querySelector(`[data-component="${BASE}_footer"]`);
    const loading = screen.getByRole("status", { name: "제공기록지 양식 불러오는 중" });
    expect(loading).toBeInTheDocument();
    expect(footer).toContainElement(downloadButton());
    expect(footer).not.toContainElement(loading);
    expect(footer && (loading.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(downloadButton()).toBeDisabled();
    fireEvent.click(downloadButton());
    expect(buildPdf).not.toHaveBeenCalled();
    expect(createUrl).not.toHaveBeenCalled();

    await act(async () => pending.resolve(PAGES));
    expect(screen.getByRole("dialog", { name: "제공기록지 양식" })).toHaveAttribute("data-source-component", "ServiceRecordFormDialog");
    const images = screen.getAllByRole("img");
    expect(images.map((image) => image.getAttribute("alt"))).toEqual(["제공기록지 1쪽", "제공기록지 2쪽"]);
    expect(images.map((image) => image.getAttribute("src"))).toEqual(["blob:form-1", "blob:form-2"]);
    const pages = dialog.querySelector('[data-slot="form-pages"]');
    expect(footer).toContainElement(downloadButton());
    expect(pages && footer && (pages.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(downloadButton()).toHaveAttribute("data-component", `${BASE}_footer_download`);
    expect(dialog.querySelector('[data-slot="form-toolbar"]')).not.toBeInTheDocument();
    expect(downloadButton()).toBeEnabled();
    fireEvent.click(downloadButton());

    expect(buildPdf).toHaveBeenCalledTimes(1);
    const pdfPages = buildPdf.mock.calls[0][0];
    expect(pdfPages).toHaveLength(2);
    PAGES.forEach((page, index) => {
        expect(blob.mock.calls[index][0]?.[0]).toBe(page);
        expect(pdfPages[index]).toBe(blob.mock.calls[index][0]?.[0]);
    });
    const busy = screen.getByRole("button", { name: "PDF 만드는 중" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(anchor).not.toHaveBeenCalled();

    await act(async () => pdf.resolve(PDF_BYTES));
    expect(anchor).toHaveBeenCalledTimes(1);
    expect(anchor.mock.contexts[0].download).toMatch(/^제공기록지_\d{8}\.pdf$/);
    expect(anchor.mock.contexts[0].href).toBe("blob:form-3");
    expect(downloadButton()).toBeEnabled();

    const signal = fetchPages.mock.calls[0][2];
    expect(signal.aborted).toBe(false);
    close();
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(revokeUrl.mock.calls.flat().sort()).toEqual(["blob:form-1", "blob:form-2", "blob:form-3"]);
});

it("names the PDF by the local calendar date", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 9, 0, 30));
    fetchPages.mockResolvedValueOnce(PAGES);
    render(<Harness />);
    await screen.findByRole("img", { name: "제공기록지 1쪽" });
    await act(async () => fireEvent.click(downloadButton()));
    expect(jest.mocked(HTMLAnchorElement.prototype.click).mock.contexts[0].download).toBe("제공기록지_20261209.pdf");
    close();
});

it("does not start a download when a pending PDF build resolves after close", async () => {
    const pdf = deferred<Uint8Array>();
    fetchPages.mockResolvedValueOnce(PAGES);
    buildPdf.mockReturnValueOnce(pdf.promise);
    render(<Harness />);
    await screen.findByRole("img", { name: "제공기록지 2쪽" });
    fireEvent.click(downloadButton());
    expect(buildPdf).toHaveBeenCalledTimes(1);

    close();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => pdf.resolve(PDF_BYTES));

    expect(createUrl.mock.calls.map(([blob]) => blob.type)).toEqual(["image/png", "image/png"]);
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
});

it.each([
    ["a failed fetch", new Error("unavailable"), "제공기록지 양식을 불러오지 못했습니다"],
    ["a changed snapshot", new ServiceRecordFormChangedError(), "불러오는 중에 제공기록지가 변경되었습니다"],
] as const)("discards %s and requests a fresh snapshot on retry", async (_label, failure, title) => {
    fetchPages.mockRejectedValueOnce(failure).mockResolvedValueOnce(PAGES);
    render(<Harness />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(title);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(createUrl).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "제공기록지 양식" });
    const footer = dialog.querySelector(`[data-component="${BASE}_footer"]`);
    expect(footer).toContainElement(downloadButton());
    expect(footer && (alert.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(downloadButton()).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByRole("img", { name: "제공기록지 2쪽" });
    expect(fetchPages).toHaveBeenCalledTimes(2);
    const [[, , firstSignal], [clientId, caseId, retrySignal]] = fetchPages.mock.calls;
    expect([clientId, caseId]).toEqual([42, CASE_ID]);
    expect(firstSignal.aborted).toBe(true);
    expect(retrySignal).not.toBe(firstSignal);
    expect(retrySignal.aborted).toBe(false);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(downloadButton()).toBeEnabled();
});

it("ignores a response after close and fetches again with a new signal when opened", async () => {
    const late = deferred<Uint8Array[]>();
    fetchPages.mockReturnValueOnce(late.promise).mockResolvedValueOnce(PAGES);
    render(<Harness />);
    expect(fetchPages).toHaveBeenCalledTimes(1);
    const firstSignal = fetchPages.mock.calls[0][2];
    close();
    expect(firstSignal.aborted).toBe(true);
    await act(async () => late.resolve(PAGES));
    expect(createUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "양식 다시 열기" }));
    await screen.findByRole("img", { name: "제공기록지 2쪽" });
    expect(fetchPages).toHaveBeenCalledTimes(2);
    const [clientId, caseId, reopenedSignal] = fetchPages.mock.calls[1];
    expect([clientId, caseId]).toEqual([42, CASE_ID]);
    expect(reopenedSignal).not.toBe(firstSignal);
    expect(reopenedSignal.aborted).toBe(false);
    expect(createUrl).toHaveBeenCalledTimes(2);
});
