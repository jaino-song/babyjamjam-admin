import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";

import TemplatesPage from "./page";

const mockUseSystemTemplates = jest.fn();
const mockUseMessageTemplates = jest.fn<{ data: unknown[] | undefined; isLoading: boolean }, []>();

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  usePathname: () => "/messages/templates",
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { role: "user", branchRole: "manager" },
    isPending: false,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplates: () => mockUseSystemTemplates(),
}));

jest.mock("@/hooks/use-message-templates", () => ({
  useMessageTemplates: () => mockUseMessageTemplates(),
}));

jest.mock("@/hooks/useListInfiniteScroll", () => ({
  useListInfiniteScroll: () => ({
    visibleCount: 20,
    isInitialLoad: false,
    hasMore: false,
    sentinelRef: { current: null },
    scrollContainerRef: { current: null },
    loadMore: jest.fn(),
  }),
}));

beforeEach(() => {
  mockUseMessageTemplates.mockReset().mockReturnValue({ data: [], isLoading: false });
});

it("names template list loading without visible wait copy", () => {
  mockUseSystemTemplates.mockReturnValue({ data: undefined, isLoading: true });
  render(<TemplatesPage />);
  const status = screen.getByRole("status", { name: "템플릿을 불러오고 있습니다" });
  expect(status).toHaveAttribute("data-slot", "loading-state");
  expect(status).toHaveAttribute("data-source-component", "LoadingState");
  expect(status.querySelector('[data-slot="spinner"]')).toHaveAttribute("aria-hidden", "true");
  expect(screen.getByText("템플릿을 불러오고 있습니다")).toHaveClass("sr-only");
});

it("keeps the card and row slots while unknown template data becomes available", () => {
  mockUseSystemTemplates.mockReturnValue({ data: undefined, isLoading: true });
  const { container, rerender } = render(<TemplatesPage />);
  const card = container.querySelector('[data-source-component="ListCard"]');
  const body = card?.querySelector('[data-source-component="ListCardBody"]');
  const firstRow = body?.querySelector('[data-slot="list-item"]');
  expect(screen.getByRole("heading", { name: "기본 템플릿" })).toBeVisible();
  expect(firstRow).toHaveAttribute("aria-hidden", "true");

  mockUseSystemTemplates.mockReturnValue({
    data: [{ templateKey: "NOTICE", name: "고객 안내" }],
    isLoading: false,
  });
  rerender(<TemplatesPage />);
  expect(container.querySelector('[data-source-component="ListCard"]')).toBe(card);
  expect(card?.querySelector('[data-source-component="ListCardBody"]')).toBe(body);
  expect(body?.querySelector('[data-slot="list-item"]')).toBe(firstRow);
  expect(screen.getByRole("button", { name: /고객 안내/ })).toBeVisible();
});

it("reserves the full row content width for template metadata", () => {
  const pageStyles = readFileSync(join(__dirname, "page.module.css"), "utf8");

  expect(pageStyles).toMatch(/\.templateMeta\s*\{[^}]*\n\s*inline-size:\s*100%\s*;/);
});

it("replaces two metadata placeholders in each of the first six rows without remounting their slots", () => {
  const description = "서비스 시작을 앞둔 고객에게 일정과 이용 방법을 상세하게 안내합니다.";
  const name = "고객에게 일정과 서비스 이용 방법을 알리는 긴 안내 템플릿 이름";
  const templates = Array.from({ length: 6 }, (_, index) => ({
    templateKey: `NOTICE-${index}`,
    name: index === 0 ? name : `고객 안내 ${index}`,
    description: index === 5 ? "안내" : description,
    updatedAt: "2026-09-01T00:00:00.000Z",
  }));
  mockUseSystemTemplates.mockReturnValue({ data: undefined, isLoading: true });
  mockUseMessageTemplates.mockReturnValue({ data: undefined, isLoading: true });
  const { container, rerender } = render(<TemplatesPage />);
  const systemSection = container.querySelector('[data-component$="_system-sections_section-1"]');
  const rowSlots = Array.from(systemSection?.querySelectorAll('[data-slot="list-item"]') ?? []);
  const partSlots = ["template-icon", "list-name", "channel", "template-meta"];
  const parts = rowSlots.map((row) => partSlots.map((slot) => row.querySelector(`[data-slot="${slot}"]`)));

  expect(rowSlots).toHaveLength(templates.length);
  for (const [, heading, channel, meta] of parts) {
    expect(heading?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1);
    expect(channel).toHaveTextContent("SMS");
    expect(meta?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
  }

  mockUseSystemTemplates.mockReturnValue({ data: templates, isLoading: false });
  rerender(<TemplatesPage />);
  expect(screen.getByRole("status", { name: "템플릿을 불러오고 있습니다" })).toBeInTheDocument();
  for (const [index, template] of templates.entries()) {
    const row = screen.getByRole("button", { name: new RegExp(template.name) });
    expect(row).toBe(rowSlots[index]);
    partSlots.forEach((slot, partIndex) => {
      expect(row.querySelector(`[data-slot="${slot}"]`)).toBe(parts[index][partIndex]);
    });
    expect(parts[index][3]).toHaveTextContent(template.description);
    expect(row.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
  }

  mockUseMessageTemplates.mockReturnValue({ data: [], isLoading: false });
  rerender(<TemplatesPage />);
  expect(screen.queryByRole("status", { name: "템플릿을 불러오고 있습니다" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: new RegExp(name) })).toBe(rowSlots[0]);
});

it("keeps known rows and filter labels available during partial loading and shows a genuine empty filter", () => {
  mockUseSystemTemplates.mockReturnValue({
    data: [{ templateKey: "NOTICE", name: "고객 안내" }],
    isLoading: false,
  });
  mockUseMessageTemplates.mockReturnValueOnce({ data: undefined, isLoading: true });
  const { container, rerender } = render(<TemplatesPage />);
  const body = container.querySelector('[data-source-component="ListCardBody"]');
  expect(screen.getByRole("button", { name: /고객 안내/ })).toBeVisible();
  expect(screen.getByRole("heading", { name: "지점 템플릿" })).toBeVisible();
  expect(screen.getByRole("button", { name: "지점 템플릿" })).toBeEnabled();
  expect(screen.queryByText("등록된 템플릿이 없습니다.")).not.toBeInTheDocument();

  rerender(<TemplatesPage />);
  fireEvent.click(screen.getByRole("button", { name: /지점 템플릿 0/ }));
  expect(screen.getByText("등록된 템플릿이 없습니다.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /전체 1/ }));
  expect(screen.getByRole("button", { name: /고객 안내/ })).toBeVisible();
  expect(container.querySelector('[data-source-component="ListCardBody"]')).toBe(body);
});
