import { render, screen } from "@testing-library/react";

import TemplatesPage from "../page";

const mockUseSystemTemplates = jest.fn();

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
  useMessageTemplates: () => ({ data: [], isLoading: false }),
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

describe("TemplatesPage", () => {
  beforeEach(() => {
    mockUseSystemTemplates.mockReturnValue({ data: [], isLoading: false });
  });

  it("uses the shared message section shell without a standalone back header", () => {
    const { container } = render(<TemplatesPage />);

    const messagesShell = container.querySelector<HTMLElement>('[data-slot="messages-page"]');
    const content = container.querySelector<HTMLElement>('[data-slot="messages-content"]');
    const card = container.querySelector<HTMLElement>('[data-component="mobile_messages_templates_page_content_list-card"]');

    expect(messagesShell).toHaveAttribute("data-page", "messages-templates");
    expect(content).toContainElement(card);
    const templatesSectionButton = screen.getByRole("button", { name: "템플릿" });
    expect(templatesSectionButton).toHaveAttribute("aria-pressed", "false");
    expect(templatesSectionButton).toBeDisabled();
    expect(screen.getByText("템플릿 관리")).toHaveClass("list-title-text");
    expect(card).toContainElement(
      container.querySelector('[data-component="mobile_messages_templates_page_content_list-card_filters"]'),
    );
    expect(card).toContainElement(
      container.querySelector('[data-component="mobile_messages_templates_page_content_list-card_body"]'),
    );
    expect(screen.getByRole("link", { name: "+ 새 템플릿" }))
      .toHaveAttribute("href", "/messages/templates/new");
    expect(screen.queryByRole("link", { name: "메시지" })).not.toBeInTheDocument();
  });

  it("lists the two caregiver missed-record reminders under 제공인력 대상 with name and description", () => {
    mockUseSystemTemplates.mockReturnValue({ data: [
      { templateKey: "GREETING", name: "첫 인사", group: "mother", groupLabel: "산모 대상" },
      { templateKey: "SERVICE_RECORD_REMINDER", name: "제공기록지 미작성 알림", description: "기록이 제출되지 않은 날의 다음 날 오전 9시에 제공인력에게 발송", group: "provider", groupLabel: "제공인력 대상" },
      { templateKey: "SERVICE_RECORD_MISSED_DATES", name: "제공기록지 미제출 날짜 안내", description: "서비스 종료일 오전 9시에, 제출되지 않은 날짜가 있는 제공인력에게 발송", group: "provider", groupLabel: "제공인력 대상" },
    ], isLoading: false });
    const { container } = render(<TemplatesPage />);

    const sections = Array.from(container.querySelectorAll('[data-slot="section-header"]')).map((node) => node.textContent);
    expect(sections).toEqual(["산모 대상", "제공인력 대상"]);
    const providerRows = Array.from(container.querySelectorAll(".list-item")).filter((row) => /제공기록지/.test(row.textContent ?? ""));
    expect(providerRows).toHaveLength(2);
    expect(providerRows[0]).toHaveTextContent("제공기록지 미작성 알림");
    expect(providerRows[0]).toHaveTextContent("기록이 제출되지 않은 날의 다음 날 오전 9시에 제공인력에게 발송");
    expect(providerRows[1]).toHaveTextContent("제공기록지 미제출 날짜 안내");
    expect(providerRows[1]).toHaveTextContent("서비스 종료일 오전 9시에, 제출되지 않은 날짜가 있는 제공인력에게 발송");
  });

  it("renders server group headings in response order with an ungrouped legacy fallback", () => {
    mockUseSystemTemplates.mockReturnValue({ data: [
      { templateKey: "GREETING", name: "첫 인사", group: "mother", groupLabel: "산모 대상" },
      { templateKey: "CONTRACT_GUIDE", name: "계약서 작성 안내", group: "mother", groupLabel: "산모 대상" },
      { templateKey: "PROVIDER_NOTICE", name: "제공인력 안내문", group: "provider", groupLabel: "제공인력 대상" },
      { templateKey: "FUTURE", name: "미래 서버 템플릿" },
    ], isLoading: false });
    const { container } = render(<TemplatesPage />);
    expect(Array.from(container.querySelectorAll('[data-slot="section-header"]')).map((node) => node.textContent))
      .toEqual(["산모 대상", "제공인력 대상", "기본 템플릿 · 4개"]);
    expect(Array.from(container.querySelectorAll('[data-component$="_info_name"]')).map((node) => node.textContent))
      .toEqual(["첫 인사SMS", "계약서 작성 안내SMS", "제공인력 안내문SMS", "미래 서버 템플릿SMS"]);
  });

  it("does not invent recipient groups on an absent or failed response", () => {
    mockUseSystemTemplates.mockReturnValue({ data: undefined, isLoading: true });
    const view = render(<TemplatesPage />);
    expect(screen.queryByText("산모 대상")).not.toBeInTheDocument();
    expect(screen.queryByText("제공인력 대상")).not.toBeInTheDocument();
    mockUseSystemTemplates.mockReturnValue({ data: undefined, isError: true, isLoading: false });
    view.rerender(<TemplatesPage />);
    expect(screen.queryByText("산모 대상")).not.toBeInTheDocument();
    expect(screen.queryByText("제공인력 대상")).not.toBeInTheDocument();
  });

  it("renders the successful backend template list without a mobile-only visibility filter", () => {
    mockUseSystemTemplates.mockReturnValue({
      data: [
        { templateKey: "CLIENT_WELCOME", name: "고객 등록 안내", description: "", updatedAt: "2026-09-01T00:00:00.000Z" },
        { templateKey: "SERVICE_START_REMINDER", name: "서비스 시작 알림", description: "", updatedAt: "2026-09-01T00:00:00.000Z" },
        { templateKey: "SERVICE_END_REMINDER", name: "서비스 종료 알림", description: "", updatedAt: "2026-09-01T00:00:00.000Z" },
        { templateKey: "EMPLOYEE_ASSIGNED", name: "제공인력 배정 알림", description: "", updatedAt: "2026-09-01T00:00:00.000Z" },
        { templateKey: "GREETING", name: "인사(소개)", description: "소개", updatedAt: "2026-09-01T00:00:00.000Z" },
      ],
      isLoading: false,
    });

    render(<TemplatesPage />);

    expect(screen.getByText("고객 등록 안내")).toBeInTheDocument();
    expect(screen.getByText("서비스 시작 알림")).toBeInTheDocument();
    expect(screen.getByText("서비스 종료 알림")).toBeInTheDocument();
    expect(screen.getByText("제공인력 배정 알림")).toBeInTheDocument();
    expect(screen.getByText("인사(소개)")).toBeInTheDocument();
  });
});
