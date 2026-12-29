import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import ConsultationsPage from "./page";

// Real list primitives, real query hook: only the network is a deferred fixture.
const mockApiGet = jest.fn();

jest.mock("@/lib/api/client", () => ({
  api: {
    get: (...args: unknown[]) => mockApiGet(...args),
    patch: jest.fn(),
  },
}));

function inquiry(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    branchId: "branch-1",
    publicBranchSlug: "main",
    motherName: name,
    phone: "010-1234-5678",
    address: "서울시 강남구",
    dueDate: "2026-08-10T00:00:00.000Z",
    birthExperience: "초산",
    voucherType: "A통합1형",
    preferredCaregiverName: null,
    referralSource: "검색",
    privacyAcceptedAt: "2026-07-20T10:00:00.000Z",
    selectedServices: null,
    additionalNotes: null,
    source: "website",
    status: "new",
    readAt: null,
    createdAt: "2026-07-21T10:00:00.000Z",
    updatedAt: "2026-07-21T10:00:00.000Z",
    branchName: "강남점",
    ...extra,
  };
}

const LONG_NAME = "김아주긴이름을가진산모님의상담문의제목이한줄을넘어가는경우";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ConsultationsPage />
    </QueryClientProvider>,
  );
}

const rowsOf = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-slot="list-item"]'));
const SLOT_SELECTORS = [".list-avatar", ".list-info", ".list-name", ".consult-snippet", ".list-right"];

beforeAll(() => {
  class NoopObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, { ResizeObserver: NoopObserver, IntersectionObserver: NoopObserver });
});

beforeEach(() => {
  mockApiGet.mockReset();
  jest.spyOn(Date, "now").mockReturnValue(new Date("2026-08-01T00:00:00.000Z").getTime());
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("mobile consultations list while loading", () => {
  it("keeps search and filter labels, and waits only in the count, name, summary and status slots", async () => {
    const response = deferred<{ data: unknown }>();
    mockApiGet.mockReturnValue(response.promise);
    const { container } = renderPage();

    // Frame that stays: title, search box and the three filter labels.
    expect(screen.getByText("상담 조회")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /이름, 연락처, 주소 검색/ })).toBeEnabled();
    const pills = Array.from(container.querySelectorAll('[data-slot="filter-pill"]'));
    expect(pills.map((pill) => pill.textContent)).toEqual(["전체", "미확인", "확인"]);

    // Waiting values: header count, pill counts and each row's value slots — no false "0건" or "—".
    expect(container.querySelector('[data-slot="list-count-skeleton"]')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="filter-count-placeholder"]')).toHaveLength(3);
    expect(container).not.toHaveTextContent("0건");
    expect(container).not.toHaveTextContent("—");
    expect(screen.queryByText("상담 문의가 없습니다.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // One accessible loading announcement, no visible lone Spinner replacing the list.
    expect(screen.getByRole("status", { name: "불러오는 중" })).toHaveClass("sr-only");
    const pendingRows = rowsOf(container);
    expect(pendingRows.length).toBeGreaterThan(0);
    for (const row of pendingRows) {
      expect(row).toHaveAttribute("aria-hidden", "true");
      for (const selector of SLOT_SELECTORS) expect(row.querySelector(selector)).toBeInTheDocument();
      expect(row.querySelector(".consult-snippet")).toBeInTheDocument();
    }
    // Nothing waiting can be opened.
    expect(screen.queryByRole("button", { name: /상담 문의|김/ })).not.toBeInTheDocument();

    await act(async () => {
      response.resolve({
        data: {
          data: [
            inquiry("inq-1", LONG_NAME, { additionalNotes: "아주 긴 메모".repeat(20) }),
            inquiry("inq-2", "이상담", { readAt: "2026-07-22T10:00:00.000Z" }),
          ],
          total: 2, page: 1, limit: 100, totalPages: 1,
        },
      });
    });

    await waitFor(() => expect(screen.getByText("2건")).toBeInTheDocument());
    // Same frame, resolved: the same slots now hold real values.
    const resolvedRows = rowsOf(container);
    expect(resolvedRows).toHaveLength(2);
    for (const row of resolvedRows) {
      expect(row).not.toHaveAttribute("aria-hidden");
      for (const selector of SLOT_SELECTORS) expect(row.querySelector(selector)).toBeInTheDocument();
    }
    expect(within(resolvedRows[0] as HTMLElement).getByText(LONG_NAME)).toBeInTheDocument();
    expect(within(resolvedRows[1] as HTMLElement).getByText("이상담")).toBeInTheDocument();
    expect(screen.getByText("2건")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="list-count-skeleton"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="filter-count-placeholder"]')).not.toBeInTheDocument();
    expect(Array.from(container.querySelectorAll('[data-slot="filter-pill"]')).map((pill) => pill.textContent))
      .toEqual(["전체2", "미확인1", "확인1"]);
    expect(screen.queryByRole("status", { name: "불러오는 중" })).not.toBeInTheDocument();
  });

  it("gives waiting and resolved rows the same fixed trailing column so the summary never reflows", async () => {
    const response = deferred<{ data: unknown }>();
    mockApiGet.mockReturnValue(response.promise);
    const { container } = renderPage();

    const pending = rowsOf(container)[0] as HTMLElement;
    const pendingRight = pending.querySelector(':scope > [data-slot="list-right"]');
    expect(pendingRight).toBeInTheDocument();
    expect(pendingRight?.querySelector('[data-slot="skeleton"], .animate-pulse')).toHaveClass("w-14");

    await act(async () => {
      response.resolve({
        data: { data: [inquiry("inq-1", "이상담")], total: 1, page: 1, limit: 100, totalPages: 1 },
      });
    });
    await waitFor(() => expect(screen.getByText("1건")).toBeInTheDocument());

    // The live date is a direct child of the same list-right slot the skeleton used. Its expected
    // text follows the same local-calendar rule as the page, so it holds in any timezone.
    const created = new Date("2026-07-21T10:00:00.000Z");
    const expectedDate = `${created.getMonth() + 1}/${created.getDate()}`;
    const resolved = rowsOf(container)[0] as HTMLElement;
    const resolvedRight = resolved.querySelector(':scope > [data-slot="list-right"]');
    expect(resolvedRight).toBeInTheDocument();
    expect(resolvedRight?.querySelector(".dday-sub")).toHaveTextContent(expectedDate);

    // jsdom does no layout, so pin the rules that make both states one grid with a 3.5rem date track.
    const css = readFileSync(
      join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"),
      "utf8",
    );
    const grid = css.match(/\[data-slot="consultations-content"\] \.list-item \{([^}]*)\}/)?.[1];
    expect(grid).toMatch(/display:\s*grid/);
    expect(grid).toMatch(/grid-template-columns:\s*auto minmax\(0, 1fr\) 3\.5rem/);
    const rule = css.match(
      /\[data-slot="consultations-content"\] \.list-item > \[data-slot="list-right"\] \{([^}]*)\}/,
    );
    expect(rule?.[1]).toMatch(/grid-column:\s*3/);
    expect(rule?.[1]).toMatch(/inline-size:\s*3\.5rem/);
    expect(rule?.[1]).toMatch(/max-inline-size:\s*3\.5rem/);

    // The date is a named slot, and the overflow rule targets that slot, not a bare class.
    const dateSlot = resolvedRight?.querySelector('[data-slot="consult-date"]');
    expect(dateSlot).toBeInTheDocument();
    expect(dateSlot).toHaveAttribute(
      "data-component",
      "mobile_consultations_detail-sheet_stack_list-page_content_list-card_body_section_row_right_date",
    );
    expect(css).toMatch(
      /\[data-slot="consultations-content"\] \.list-item > \[data-slot="list-right"\] \[data-slot="consult-date"\] \{[^}]*overflow:\s*hidden/,
    );
  });

  it("caps the summary at two fixed lines, keeps the due date and the full-width name, and shows the full voucher in the detail", async () => {
    const LONG_VOUCHER = "가".repeat(60) + "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".repeat(3);
    const response = deferred<{ data: unknown }>();
    mockApiGet.mockReturnValue(response.promise);
    const { container } = renderPage();

    const pendingSnippet = rowsOf(container)[0]?.querySelector('[data-slot="consult-snippet"]');
    expect(pendingSnippet).toBeInTheDocument();

    await act(async () => {
      response.resolve({
        data: {
          data: [inquiry("inq-1", LONG_NAME, { voucherType: LONG_VOUCHER })],
          total: 1, page: 1, limit: 100, totalPages: 1,
        },
      });
    });
    await waitFor(() => expect(screen.getByText("1건")).toBeInTheDocument());

    // Voucher and due date are separate slots with their own owner paths; the full voucher stays in the DOM.
    const resolvedRow = rowsOf(container)[0] as HTMLElement;
    const voucher = resolvedRow.querySelector('[data-slot="consult-voucher"]');
    const due = resolvedRow.querySelector('[data-slot="consult-due"]');
    expect(voucher?.textContent).toBe(LONG_VOUCHER);
    expect(due).toHaveTextContent("출산 예정");
    expect(due).toHaveTextContent("2026");
    expect(voucher).toHaveAttribute(
      "data-component",
      "mobile_consultations_detail-sheet_stack_list-page_content_list-card_body_section_row_summary_voucher",
    );
    expect(due).toHaveAttribute(
      "data-component",
      "mobile_consultations_detail-sheet_stack_list-page_content_list-card_body_section_row_summary_due",
    );

    // jsdom does no layout, so pin the rules: two fixed summary tracks in both states, a one-line ellipsized
    // voucher, the due date on its own full-width line, and the name spanning the date column.
    const css = readFileSync(
      join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"),
      "utf8",
    );
    const rule = (selector: string) =>
      css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1];
    const grid = rule('[data-slot="consultations-content"] .list-item');
    expect(grid).toMatch(
      /grid-template-rows:\s*auto var\(--consult-summary-line\) var\(--consult-summary-line\)/,
    );
    expect(grid).toMatch(/--consult-summary-line:\s*calc\(0\.7rem \* 1\.35\)/);
    const cells = rule('[data-slot="consultations-content"] .list-item [data-slot="consult-snippet"] > *');
    expect(cells).toMatch(/grid-row:\s*2/);
    expect(cells).toMatch(/overflow:\s*hidden/);
    expect(cells).toMatch(/text-overflow:\s*ellipsis/);
    expect(cells).toMatch(/white-space:\s*nowrap/);
    const dueRule = rule(
      '[data-slot="consultations-content"] .list-item [data-slot="consult-snippet"] > [data-slot="consult-due"]',
    );
    expect(dueRule).toMatch(/grid-column:\s*2 \/ 4/);
    expect(dueRule).toMatch(/grid-row:\s*3/);
    const nameRule = rule('[data-slot="consultations-content"] .list-item [data-slot="list-name"]');
    expect(nameRule).toMatch(/grid-column:\s*2 \/ 4/);
    expect(nameRule).toMatch(/grid-row:\s*1/);
    // One explicit rem-based length is both the name's height and its line-height, so the 1lh skeleton bar and
    // the loaded text share a box at any root font size.
    expect(grid).toMatch(/--consult-name-line:\s*calc\(0\.83rem \* 1\.5\)/);
    expect(nameRule).toMatch(/block-size:\s*var\(--consult-name-line\)/);
    expect(nameRule).toMatch(/line-height:\s*var\(--consult-name-line\)/);
    // Both states dissolve list-info and the snippet so the same tracks apply; no growing min-heights remain.
    expect(css).toMatch(
      /\[data-slot="consult-snippet"\] \{\s*display:\s*contents/,
    );
    expect(css).not.toMatch(/\[data-slot="consult-snippet"\] \{\s*min-block-size/);

    // Opening the row shows the whole voucher in the detail's dedicated, wrapping slot under its own row scope.
    fireEvent.click(within(resolvedRow).getByText(LONG_NAME).closest("button") as HTMLElement);
    await waitFor(() => {
      const value = container.querySelector('[data-slot="consult-voucher-value"]');
      expect(value).toBeInTheDocument();
      expect(value?.textContent).toBe(LONG_VOUCHER);
      expect(value).toHaveAttribute(
        "data-component",
        "mobile_consultations_detail-panel_info-card-2_voucher-row_value_text",
      );
      expect(value?.parentElement).toHaveAttribute(
        "data-component",
        "mobile_consultations_detail-panel_info-card-2_voucher-row_value",
      );
    });
    expect(css).toMatch(/\[data-slot="consult-voucher-value"\] \{[^}]*overflow-wrap:\s*anywhere/);
  });

  it("does not stagger resolved rows in with a per-row animation delay", async () => {
    mockApiGet.mockResolvedValue({
      data: {
        data: ["a", "b", "c", "d", "e", "f"].map((id) => inquiry(`inq-${id}`, `산모${id}`)),
        total: 6, page: 1, limit: 100, totalPages: 1,
      },
    });
    const { container } = renderPage();
    await waitFor(() => expect(screen.getByText("6건")).toBeInTheDocument());

    const rows = rowsOf(container);
    expect(rows).toHaveLength(6);
    for (const row of rows) expect((row as HTMLElement).style.animationDelay).toBe("");
  });

  it("shows the real empty state and a real 0건 only after a successful empty response", async () => {
    const response = deferred<{ data: unknown }>();
    mockApiGet.mockReturnValue(response.promise);
    const { container } = renderPage();
    expect(screen.queryByText("상담 문의가 없습니다.")).not.toBeInTheDocument();

    await act(async () => {
      response.resolve({ data: { data: [], total: 0, page: 1, limit: 100, totalPages: 1 } });
    });

    expect(await screen.findByText("상담 문의가 없습니다.")).toBeInTheDocument();
    expect(screen.getByText("0건")).toBeInTheDocument();
    expect(rowsOf(container)).toHaveLength(0);
    expect(container.querySelector('[data-slot="list-count-skeleton"]')).not.toBeInTheDocument();
  });

  it("ends in a retryable failure with unknown counts, then loads real rows on retry", async () => {
    const first = deferred<{ data: unknown }>();
    const second = deferred<{ data: unknown }>();
    mockApiGet.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { container } = renderPage();

    await act(async () => {
      first.reject(new Error("boom"));
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("상담 문의를 불러오지 못했습니다");
    expect(screen.queryByText("상담 문의가 없습니다.")).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="list-count-skeleton"]')).not.toBeInTheDocument();
    expect(rowsOf(container)).toHaveLength(0);
    // The search box is never taken away by the failure.
    expect(screen.getByRole("textbox", { name: /이름, 연락처, 주소 검색/ })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(mockApiGet).toHaveBeenCalledTimes(2);
    await act(async () => {
      second.resolve({ data: { data: [inquiry("inq-1", "이상담")], total: 1, page: 1, limit: 100, totalPages: 1 } });
    });

    expect(await screen.findByRole("button", { name: /이상담/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
