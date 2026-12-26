import { fireEvent, render, screen } from "@testing-library/react";
import { AxiosError } from "axios";
import type { ReactNode } from "react";

import EditSystemTemplatePage, { buildSystemTemplateSendHref } from "./page";
import { useSystemTemplate } from "@/features/system-templates/hooks";

jest.mock("react", () => ({ ...jest.requireActual("react"), use: () => ({ templateKey: "SERVICE_INFO" }) }));
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ back: jest.fn(), push: mockPush }) }));
jest.mock("@/features/system-templates/hooks", () => ({ useSystemTemplate: jest.fn() }));
jest.mock("@/components/app/mobile-redesign/mobile-detail-slideup", () => ({
  MobileDetailSlideUp: ({ children, primaryAction }: { children: ReactNode; primaryAction?: { disabled?: boolean; onClick: () => void } }) => <>{children}{primaryAction ? <button disabled={primaryAction.disabled} onClick={primaryAction.onClick}>이 템플릿으로 보내기</button> : null}</>,
}));

const mockUseSystemTemplate = useSystemTemplate as jest.Mock;
const params = Promise.resolve({ templateKey: "SERVICE_INFO" });
const template = { templateKey: "SERVICE_INFO", name: "서비스 안내", description: "안내 템플릿", content: "저장된 메시지 내용", requiredVariables: [] };

function httpError(status: number) {
  return new AxiosError("Request failed", undefined, undefined, undefined, {
    status, statusText: "Error", data: {}, headers: {}, config: { headers: {} },
  } as NonNullable<AxiosError["response"]>);
}

describe("system template failed loads", () => {
  beforeEach(() => {
    mockUseSystemTemplate.mockReturnValue({ data: template, branchId: "branch-1", isLoading: false, isError: false, isFetching: false, refetch: jest.fn() });
  });

  it.each([httpError(500), new AxiosError("Network Error", "ERR_NETWORK")])("shows retry rather than not-found for %s", (error) => {
    const refetch = jest.fn();
    mockUseSystemTemplate.mockReturnValue({ data: undefined, branchId: "branch-1", isLoading: false, isError: true, isFetching: false, error, refetch });
    render(<EditSystemTemplatePage params={params} />);
    expect(screen.getByRole("alert")).toHaveTextContent("템플릿을 불러오지 못했습니다");
    expect(screen.queryByText("템플릿을 찾을 수 없습니다.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { branchId: "branch-1", isError: true, error: httpError(404) },
    { branchId: null, isError: false, error: null },
  ])("keeps the real not-found state for %s", (state) => {
    mockUseSystemTemplate.mockReturnValue({ ...state, data: undefined, isLoading: false, isFetching: false, refetch: jest.fn() });
    render(<EditSystemTemplatePage params={params} />);
    expect(screen.getByText("템플릿을 찾을 수 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([false, true])("keeps cached template content below one inline notice (fetching=%s)", (isFetching) => {
    const refetch = jest.fn();
    mockUseSystemTemplate.mockReturnValue({ data: template, branchId: "branch-1", isLoading: false, isError: true, isFetching, error: httpError(500), refetch });
    render(<EditSystemTemplatePage params={params} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-size", "inline");
    expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    const content = screen.getByText("저장된 메시지 내용");
    expect(alert.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("템플릿을 찾을 수 없습니다.")).not.toBeInTheDocument();
    const retry = screen.getByRole("button", { name: isFetching ? "다시 시도 중" : "다시 시도" });
    if (isFetching) expect(retry).toBeDisabled();
    else {
      fireEvent.click(retry);
      expect(refetch).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["CONTRACT_GUIDE", "MATERNAL_NOTICE", "PROVIDER_NOTICE", "SERVICE_RECORD_REMINDER"])("blocks blank %s at the detail send action", (key) => {
    mockUseSystemTemplate.mockReturnValue({ data: { ...template, templateKey: key, content: "  \n " }, branchId: "branch-1", isLoading: false });
    render(<EditSystemTemplatePage params={params} />);
    expect(screen.getByRole("button", { name: "이 템플릿으로 보내기" })).toBeDisabled();
  });

  it("keeps a meaningful existing template send action enabled", () => {
    render(<EditSystemTemplatePage params={params} />);
    expect(screen.getByRole("button", { name: "이 템플릿으로 보내기" })).toBeEnabled();
  });

  it("shows successful template content without an alert", () => {
    render(<EditSystemTemplatePage params={params} />);
    expect(screen.getByText("저장된 메시지 내용")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the existing loading state during a cold retry", () => {
    mockUseSystemTemplate.mockReturnValue({ data: undefined, branchId: "branch-1", isLoading: true, isError: false, isFetching: true });
    const { container } = render(<EditSystemTemplatePage params={params} />);
    expect(container.querySelector('[data-component$="_loading"]')).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("템플릿을 찾을 수 없습니다.")).not.toBeInTheDocument();
  });

  it("shows loading, not not-found, for a paused first load with a branch", () => {
    mockUseSystemTemplate.mockReturnValue({ data: undefined, branchId: "branch-1", isPending: true, isLoading: false, isError: false, isFetching: false, isPaused: true, status: "pending", fetchStatus: "paused" });
    const { container } = render(<EditSystemTemplatePage params={params} />);
    expect(container.querySelector('[data-component$="_loading"]')).toBeInTheDocument();
    expect(screen.queryByText("템플릿을 찾을 수 없습니다.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps cached content during a paused refetch", () => {
    mockUseSystemTemplate.mockReturnValue({ data: template, branchId: "branch-1", isLoading: false, isError: false, isFetching: false, isPaused: true });
    const { container } = render(<EditSystemTemplatePage params={params} />);
    expect(screen.getByText("저장된 메시지 내용")).toBeInTheDocument();
    expect(container.querySelector('[data-component$="_loading"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("caregiver missed-record reminder templates", () => {
  const reminders = [
    {
      templateKey: "SERVICE_RECORD_REMINDER",
      name: "제공기록지 미작성 알림",
      description: "기록이 제출되지 않은 날의 다음 날 오전 9시에 제공인력에게 발송",
      content: "{{employeeName}} 관리사님, {{clientName}} 산모님의 {{missedDate}} 제공기록지가 아직 제출되지 않았습니다.",
      requiredVariables: [
        { key: "employeeName", label: "관리사님 성함" },
        { key: "clientName", label: "산모님 성함" },
        { key: "missedDate", label: "미제출 날짜" },
      ],
    },
    {
      templateKey: "SERVICE_RECORD_MISSED_DATES",
      name: "제공기록지 미제출 날짜 안내",
      description: "서비스 종료일 오전 9시에, 제출되지 않은 날짜가 있는 제공인력에게 발송",
      content: "{{employeeName}} 관리사님, 오늘은 {{clientName}} 산모님의 서비스 종료일입니다.\n{{missedDates}}",
      requiredVariables: [
        { key: "employeeName", label: "관리사님 성함" },
        { key: "clientName", label: "산모님 성함" },
        { key: "missedDates", label: "미제출 날짜 목록" },
      ],
    },
  ];

  beforeEach(() => mockPush.mockClear());

  it.each(reminders)("shows the description, body and variables of $templateKey", (reminder) => {
    mockUseSystemTemplate.mockReturnValue({ data: reminder, branchId: "branch-1", isLoading: false, isError: false, isFetching: false, refetch: jest.fn() });
    const { container } = render(<EditSystemTemplatePage params={params} />);

    expect(screen.getByText(reminder.description)).toBeInTheDocument();
    expect(container.querySelector('[data-component$="_info-card_content"]')?.textContent).toBe(reminder.content);
    const variables = container.querySelector('[data-component$="_info-card-2_variables"]');
    for (const variable of reminder.requiredVariables) {
      expect(variables).toHaveTextContent(`#{${variable.key}}`);
      expect(variables).toHaveTextContent(variable.label);
    }
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(reminders)("keeps the send button as for other templates: it opens the send form for $templateKey", (reminder) => {
    mockUseSystemTemplate.mockReturnValue({ data: reminder, branchId: "branch-1", isLoading: false, isError: false, isFetching: false, refetch: jest.fn() });
    render(<EditSystemTemplatePage params={params} />);

    const send = screen.getByRole("button", { name: "이 템플릿으로 보내기" });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(mockPush).toHaveBeenCalledWith(buildSystemTemplateSendHref(reminder.templateKey, reminder.content));
    expect(mockPush.mock.calls[0][0]).toMatch(new RegExp(`^/messages/new\\?template=${reminder.templateKey}&body=`));
  });
});
