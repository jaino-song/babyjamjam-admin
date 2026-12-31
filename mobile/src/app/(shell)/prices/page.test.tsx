import { fireEvent, render, screen } from "@testing-library/react";

import PricesPage from "./page";

const mockUseGetAuthUser = jest.fn();
const mockUseVoucherYears = jest.fn();
const mockUseAllVoucherPrices = jest.fn();

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ getQueryState: jest.fn() }),
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => mockUseGetAuthUser(),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  VOUCHER_TYPES: [],
  useVoucherYears: () => mockUseVoucherYears(),
  useAllVoucherPrices: () => mockUseAllVoucherPrices(),
}));

jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  MobileDetailSheet: ({ list, detail }: { list: React.ReactNode; detail: React.ReactNode }) => (
    <div data-component="test-prices-detail-sheet">{list}{detail}</div>
  ),
  MobileDetailPage: ({ children }: { children: React.ReactNode }) => <div data-component="test-prices-detail-page">{children}</div>,
  MobileDetailHeader: () => null,
}));

jest.mock("@/components/app/settings/VoucherPriceUploadForm", () => ({
  VoucherPriceUploadForm: () => <div data-component="test-voucher-price-upload-form" data-testid="voucher-price-upload-form">실제 요금표 업로드</div>,
}));

describe("mobile prices page", () => {
  beforeEach(() => {
    mockUseGetAuthUser.mockReturnValue({ data: { role: "owner" }, isLoading: false });
    mockUseVoucherYears.mockReturnValue({ data: [2026], isLoading: false });
    mockUseAllVoucherPrices.mockReturnValue({ data: [], isLoading: false, isError: false });
  });

  it("shows 2026 by default in December after the 2027 prices have been loaded", () => {
    jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00.000Z") });
    try {
      mockUseVoucherYears.mockReturnValue({ data: [2027, 2026, 2025], isLoading: false });
      render(<PricesPage />);

      expect(screen.getByRole("button", { name: "2026년" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "2027년" })).toHaveAttribute("aria-pressed", "false");
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows the owner action skeleton while the user role is loading", () => {
    mockUseGetAuthUser.mockReturnValue({ data: undefined, isLoading: true });

    const view = render(<PricesPage />);

    expect(screen.getByRole("status", { name: "권한 확인 중" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "업데이트" })).not.toBeInTheDocument();

    mockUseGetAuthUser.mockReturnValue({ data: { role: "owner" }, isLoading: false });
    view.rerender(<PricesPage />);

    expect(screen.queryByRole("status", { name: "권한 확인 중" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "업데이트" })).toBeInTheDocument();
  });

  it("keeps the price shell and known row icons through years, partial prices and final prices", () => {
    const row = { id: 1, type: "A가1형", duration: "10", fullPrice: "100000", grant: "75000", actualPrice: "25000" };
    const rows = ["A가1형", "A통합1형", "A라1형", "A가2형", "A통합2형", "A라2형"].map(
      (type, index) => ({ ...row, id: index + 1, type }),
    );
    mockUseGetAuthUser.mockReturnValue({ data: undefined, isLoading: true });
    mockUseVoucherYears.mockReturnValue({ data: undefined, isLoading: true });

    const { container, rerender } = render(<PricesPage />);
    const slot = (name: string) => container.querySelector(`[data-slot="${name}"]`);
    const yearFilters = container.querySelector(".price-year-filter");
    const titleText = slot("list-title-text");
    const count = slot("filter-pill-count");
    const expectSubgroups = () => {
      const variant = slot("variant-block");
      const variantChildren = Array.from(variant?.children ?? []);
      expect(variantChildren.map((child) => child.getAttribute("data-slot"))).toEqual([
        "section-header-variant", "section-block", "section-block",
      ]);
      variantChildren.slice(1).forEach((section) => {
        expect(Array.from(section.children, (child) => child.getAttribute("data-slot"))).toEqual([
          "section-header", "list-item", "list-item", "list-item",
        ]);
      });
    };
    const expectRowSlots = () => {
      const section = slot("section-block");
      const firstRow = section?.querySelector('[data-slot="list-item"]');
      const info = firstRow?.querySelector('[data-slot="list-info"]');
      const sectionBase = section?.getAttribute("data-component");
      expect(sectionBase).toBeTruthy();
      expect(firstRow).toHaveAttribute("data-component", `${sectionBase}_row`);
      expect(info).toHaveAttribute("data-component", `${sectionBase}_row_info`);
      expect(firstRow?.querySelector('[data-slot="duration-badge"] svg.lucide-calculator')).toBeInTheDocument();
      expect(firstRow?.querySelector('[data-slot="list-right"] svg.lucide-chevron-right')).toBeInTheDocument();
      expect(info?.querySelector('[data-slot="list-name"]')).toHaveAttribute("data-component", `${sectionBase}_row_info_name`);
      expect(info?.querySelector('[data-slot="price-row-meta"]')).toHaveAttribute("data-component", `${sectionBase}_row_info_meta`);
    };

    const yearPlaceholders = yearFilters?.querySelectorAll("button[data-loading]");
    expect(yearPlaceholders).toHaveLength(3);
    yearPlaceholders?.forEach((pill) => {
      expect(pill).toBeDisabled();
      expect(pill).toHaveTextContent(/^$/);
    });
    expect(screen.getByRole("button", { name: "전체" })).toBeDisabled();
    expectSubgroups();
    expectRowSlots();

    mockUseGetAuthUser.mockReturnValue({ data: { role: "staff" }, isLoading: false });
    mockUseVoucherYears.mockReturnValue({ data: [2027, 2025, 2026], isLoading: false });
    mockUseAllVoucherPrices.mockReturnValue({ data: rows.slice(3), isLoading: true, isError: false });
    rerender(<PricesPage />);

    expect(container.querySelector(".price-year-filter")).toBe(yearFilters);
    expect(Array.from(yearFilters?.querySelectorAll("button") ?? [], (pill) => pill.textContent)).toEqual([
      "2025년", "2026년", "2027년",
    ]);
    expect(screen.queryByRole("status", { name: "권한 확인 중" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "업데이트" })).not.toBeInTheDocument();
    expect(screen.queryByText("A가2형")).not.toBeInTheDocument();
    expectSubgroups();
    expectRowSlots();

    mockUseAllVoucherPrices.mockReturnValue({ data: rows, isLoading: false, isError: false, isDataComplete: true });
    rerender(<PricesPage />);

    expect(slot("list-title-text")).toBe(titleText);
    expect(slot("filter-pill-count")).toBe(count);
    expect(count).toHaveTextContent("6");
    expect(screen.queryByRole("button", { name: "업데이트" })).not.toBeInTheDocument();
    expectSubgroups();
    expectRowSlots();
    fireEvent.click(screen.getByRole("button", { name: "A가1형 10일" }));
    expect(screen.getByText("25,000원")).toBeInTheDocument();
  });

  it("opens the functional voucher upload form for owners", () => {
    render(<PricesPage />);

    fireEvent.click(screen.getByRole("button", { name: "업데이트" }));

    expect(screen.getByTestId("voucher-price-upload-form")).toBeInTheDocument();
  });
});
