import { readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { DEFAULT_DOCUMENT_UPLOAD_CAPABILITIES } from "@babyjamjam/shared/file-storage";
import { api } from "@/lib/api/client";
import { useDocumentUploadCapabilities, useUploadDocument } from "@/hooks/use-documents";
import { FileUploadScreen } from "./file-upload-screen";

jest.mock("@/hooks/use-documents", () => ({ useDocumentUploadCapabilities: jest.fn(), useUploadDocument: jest.fn() }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/hooks/use-navigation-pending", () => ({ useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }) }));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));

const mockCapabilities = useDocumentUploadCapabilities as jest.Mock;
const mockUpload = useUploadDocument as jest.Mock;
const mockGet = api.get as jest.Mock;
const upload = jest.fn();

// Each category request is a deferred the test settles by hand, so the real query hook
// (useDocumentCategories) walks pending -> success / error -> retry -> success itself.
interface Deferred { resolve: (categories: unknown[]) => void; reject: (error: Error) => void }
let requests: Deferred[] = [];
function deferCategoryRequests() {
  requests = [];
  mockGet.mockImplementation(() => new Promise((resolve, reject) => {
    requests.push({ resolve: (categories) => resolve({ data: categories }), reject });
  }));
}
const settle = (index: number, action: (request: Deferred) => void) => act(async () => { action(requests[index]); });

function renderScreen(ui: ReactElement = <FileUploadScreen />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

// Synthetic fixture: five long labels, none of them one of the built-in names.
const LABELS = [
  "산후도우미 서비스 이용 계약서 및 개인정보 수집 이용 동의서 사본",
  "정부지원 바우처 본인부담금 정산 내역 확인서류 모음집",
  "제공인력 근로계약서와 보건증 사본 제출 서류 묶음",
  "고객 상담 이후 방문 일정 변경 요청 접수 확인 문서",
  "서비스 종료 후 만족도 조사 결과 및 후속 조치 보고서 마지막 항목",
];
const categories = LABELS.map((label, index) => ({
  id: `cat-${index + 1}`, value: `custom-${index + 1}`, label, color: "#000", isCustom: true, createdAt: "2026-12-01",
}));

function selectFile(container: HTMLElement) {
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["%PDF-1.4"], "contract.pdf", { type: "application/pdf" })] },
  });
}

const grid = (container: HTMLElement) => container.querySelector('[data-slot="category-grid"]') as HTMLElement;
const sectionFrame = (container: HTMLElement) => {
  const card = grid(container).closest('[data-slot="form-card"]') as HTMLElement;
  return {
    card,
    label: card.querySelector('[data-slot="form-label"]')!.textContent,
    gridParentSlot: grid(container).parentElement?.getAttribute("data-slot"),
  };
};

describe("FileUploadScreen category area while options load", () => {
  beforeEach(() => {
    upload.mockReset().mockResolvedValue({ id: "doc-1" });
    mockUpload.mockReturnValue({ mutateAsync: upload, isPending: false });
    mockCapabilities.mockReturnValue({
      data: { ...DEFAULT_DOCUMENT_UPLOAD_CAPABILITIES, canChooseVisibilityScope: true }, isPending: false, isError: false, refetch: jest.fn(),
    });
    deferCategoryRequests();
  });

  it("keeps the label and the grid viewport, and waits only in non-selectable icon and name slots", async () => {
    const { container } = renderScreen();
    await waitFor(() => expect(requests).toHaveLength(1));

    const before = sectionFrame(container);
    expect(before.label).toContain("카테고리");
    const viewport = grid(container);
    expect(viewport).toHaveAttribute("role", "group");
    expect(viewport).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("group", { name: /카테고리/ })).toBe(viewport);
    expect(screen.getByRole("status", { name: "카테고리 불러오는 중" })).toHaveClass("sr-only");

    // One chip row in the real chip frame: icon and name slots wait, nothing can be chosen.
    const placeholders = Array.from(viewport.querySelectorAll('[data-slot="category-chip-placeholder"]'));
    expect(placeholders).toHaveLength(2);
    for (const chip of placeholders) {
      expect(chip).toHaveAttribute("aria-hidden", "true");
      expect(chip.tagName).toBe("DIV");
      expect(chip.querySelector('[data-slot="category-chip-icon"] [data-slot="skeleton"]')).toBeInTheDocument();
      expect(chip.querySelectorAll('[data-slot="skeleton"]').length).toBe(2);
    }
    expect(within(viewport).queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByText("업로드하려면 먼저 파일 카테고리를 등록해 주세요.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Pending placeholders cannot start an upload either: no category, no file picking gate bypass.
    selectFile(container);
    expect(screen.getByRole("button", { name: "업로드 완료" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "업로드 완료" }));
    expect(upload).not.toHaveBeenCalled();
    for (const chip of placeholders) fireEvent.click(chip);
    expect(upload).not.toHaveBeenCalled();

    await settle(0, (request) => request.resolve(categories));

    // Same frame: same card, same label, same viewport element and slot; the options are real now.
    await waitFor(() => expect(within(viewport).getAllByRole("button")).toHaveLength(5));
    const after = sectionFrame(container);
    expect(after.label).toBe(before.label);
    expect(after.gridParentSlot).toBe(before.gridParentSlot);
    expect(grid(container)).toBe(viewport);
    expect(viewport).not.toHaveAttribute("aria-busy");
    expect(viewport).not.toHaveAttribute("data-loading");
    expect(viewport.querySelector('[data-slot="category-chip-placeholder"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "카테고리 불러오는 중" })).not.toBeInTheDocument();
  });

  it("selects the last of five long categories after they load, with no placeholder to choose", async () => {
    const { container } = renderScreen();
    await waitFor(() => expect(requests).toHaveLength(1));
    await settle(0, (request) => request.resolve(categories));
    await waitFor(() => expect(within(grid(container)).getAllByRole("button")).toHaveLength(5));

    selectFile(container);
    const chips = within(grid(container)).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual(LABELS);
    for (const chip of chips) expect(chip).toHaveAttribute("title", chip.textContent);
    // The first option is the existing default; nothing else is pressed.
    expect(chips.map((chip) => chip.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false", "false"]);

    fireEvent.click(chips[4]);
    expect(within(grid(container)).getAllByRole("button").map((chip) => chip.getAttribute("aria-pressed")))
      .toEqual(["false", "false", "false", "false", "true"]);

    fireEvent.click(screen.getByRole("button", { name: "업로드 완료" }));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ categoryId: "cat-5" }));
  });

  it("gives long labels and many rows one bounded, scrollable viewport instead of growing the card", async () => {
    const css = readFileSync(path.join(__dirname, "file-upload-screen.module.css"), "utf8");
    const viewportRule = css.match(/\.categoryGrid \{[^}]*}/)?.[0] ?? "";
    expect(viewportRule).toMatch(/block-size: calc\(var\(--category-chip-height\) \* 3\.5/);
    expect(viewportRule).toContain("overflow-y: auto;");
    expect(viewportRule).toContain("scrollbar-gutter: stable;");
    expect(css.match(/\.categoryGrid\[data-loading\] \{[^}]*}/)?.[0]).toContain("overflow: hidden;");
    const chipRule = css.match(/\.categoryChip \{[^}]*}/)?.[0] ?? "";
    expect(chipRule).toContain("min-height: var(--category-chip-height);");
    expect(chipRule).not.toMatch(/(^|\s)height:/);
    // Long labels wrap in full: nothing clips them, so no hover-only tooltip is needed to read them.
    const labelRule = css.match(/\.categoryChipLabel \{[^}]*}/)?.[0] ?? "";
    expect(labelRule).not.toMatch(/line-clamp|overflow:\s*hidden|text-overflow|display:\s*-webkit-box/);
    // The pending placeholder reuses the real chip class so its frame cannot drift from it.
    const { container } = renderScreen();
    await waitFor(() => expect(requests).toHaveLength(1));
    const placeholder = container.querySelector('[data-slot="category-chip-placeholder"]') as HTMLElement;
    await settle(0, (request) => request.resolve(categories));
    await waitFor(() => expect(container.querySelector('[data-slot="category-chip"]')).toBeInTheDocument());
    const real = container.querySelector('[data-slot="category-chip"]') as HTMLElement;
    const frameClass = real.className.split(" ")[0];
    expect(frameClass).toBeTruthy();
    expect(placeholder.classList.contains(frameClass)).toBe(true);
    expect(real.querySelector('[data-slot="category-chip-label"]')).toHaveTextContent(LABELS[0]);
  });

  it("ends in a retryable error inside the same viewport, retries, and recovers without stale data", async () => {
    const { container } = renderScreen();
    await waitFor(() => expect(requests).toHaveLength(1));
    const viewport = grid(container);
    await settle(0, (request) => request.reject(new Error("categories unavailable")));

    await waitFor(() => expect(within(viewport).getByRole("alert")).toHaveTextContent("불러오지 못했습니다"));
    expect(grid(container)).toBe(viewport);
    expect(viewport.querySelector('[data-slot="category-chip-placeholder"]')).not.toBeInTheDocument();
    expect(screen.queryByText("업로드하려면 먼저 파일 카테고리를 등록해 주세요.")).not.toBeInTheDocument();
    selectFile(container);
    expect(screen.getByRole("button", { name: "업로드 완료" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    // The retry is in flight: still the same viewport, no stale options, still nothing to upload.
    expect(grid(container)).toBe(viewport);
    expect(viewport.querySelector('[data-slot="category-chip"]')).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "업로드 완료" })).toBeDisabled();
    expect(upload).not.toHaveBeenCalled();

    await settle(1, (request) => request.resolve(categories));
    await waitFor(() => expect(within(viewport).getAllByRole("button")).toHaveLength(5));
    expect(grid(container)).toBe(viewport);
    expect(within(viewport).queryByRole("alert")).not.toBeInTheDocument();
    expect(viewport).not.toHaveAttribute("aria-busy");
    // Recovery re-enables the allowed upload with the first category as the default.
    fireEvent.click(screen.getByRole("button", { name: "업로드 완료" }));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ categoryId: "cat-1" }));
  });

  it("shows the empty notice only after a successful empty load, in the same viewport", async () => {
    const { container } = renderScreen();
    await waitFor(() => expect(requests).toHaveLength(1));
    const viewport = grid(container);
    expect(screen.queryByText("업로드하려면 먼저 파일 카테고리를 등록해 주세요.")).not.toBeInTheDocument();
    await settle(0, (request) => request.resolve([]));
    await waitFor(() => expect(within(viewport).getByText("업로드하려면 먼저 파일 카테고리를 등록해 주세요.")).toBeInTheDocument());
    expect(grid(container)).toBe(viewport);
    selectFile(container);
    expect(screen.getByRole("button", { name: "업로드 완료" })).toBeDisabled();
  });
});
