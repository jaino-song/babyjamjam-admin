import { fireEvent, render, screen } from "@testing-library/react";
import EditTemplatePage from "./page";

const mockUseTemplate = jest.fn();
const mockRefetch = jest.fn();
const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockId: string | undefined;

jest.mock("next/navigation", () => ({
  useParams: () => ({ id: mockId }),
  useRouter: () => mockRouter,
}));

jest.mock("@/hooks/use-message-templates", () => ({
  useMessageTemplate: (id: string) => mockUseTemplate(id),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockId = "notice-1";
  mockUseTemplate.mockReturnValue({ isLoading: true, refetch: mockRefetch });
});

it("keeps the back button, paper, message and send slots through loading, retry and success", () => {
  const view = render(<EditTemplatePage />);
  const back = screen.getByRole("link", { name: "템플릿 목록으로 돌아가기" });
  const paper = screen.getByTestId("ContentPaper");
  const message = paper.querySelector('[data-slot="template-message"]');
  const send = screen.getByRole("button", { name: "이 템플릿으로 보내기" });
  expect(back).toHaveAttribute("href", "/messages/templates");
  expect(screen.getByRole("status", { name: "템플릿을 불러오는 중" })).toBeInTheDocument();
  expect(send).toBeDisabled();
  expect(paper).not.toHaveClass("animate-fade-in");

  mockUseTemplate.mockReturnValue({ error: new Error("temporary"), refetch: mockRefetch });
  view.rerender(<EditTemplatePage />);
  const retry = screen.getByRole("button", { name: "다시 시도" });
  fireEvent.click(retry);
  expect(mockRefetch).toHaveBeenCalledTimes(1);

  mockUseTemplate.mockReturnValue({ error: new Error("temporary"), isFetching: true, refetch: mockRefetch });
  view.rerender(<EditTemplatePage />);
  expect(retry).toBeDisabled();
  fireEvent.click(retry);
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  expect(send).toBeDisabled();

  mockUseTemplate.mockReturnValue({ data: { id: "notice-1", name: "안내 문자", content: "문자 본문" } });
  view.rerender(<EditTemplatePage />);
  expect(screen.getByTestId("ContentPaper")).toBe(paper);
  expect(screen.getByRole("link", { name: "템플릿 목록으로 돌아가기" })).toBe(back);
  expect(paper.querySelector('[data-slot="template-message"]')).toBe(message);
  const body = message?.querySelector('p[data-component="mobile_messages_templates_edit_page_content_body_text"]');
  expect(body?.textContent).toBe("문자 본문");
  expect(screen.getByRole("heading", { level: 2, name: "안내 문자" })).toBeVisible();
  expect(screen.getByText("템플릿 편집은 데스크톱에서만 가능합니다.")).toBeVisible();
  expect(send).toBeEnabled();
  fireEvent.click(send);
  expect(mockRouter.push).toHaveBeenCalledWith("/messages/new?template=notice-1");
});

it("returns to the list when the route ID is missing", () => {
  mockId = undefined;
  render(<EditTemplatePage />);
  expect(mockUseTemplate).toHaveBeenCalledWith("");
  expect(mockRouter.replace).toHaveBeenCalledWith("/messages/templates");
  expect(screen.getByRole("button", { name: "이 템플릿으로 보내기" })).toBeDisabled();
});

it("returns to the list for a confirmed 404", () => {
  mockUseTemplate.mockReturnValue({ error: { response: { status: 404, data: {} } } });
  render(<EditTemplatePage />);
  expect(mockRouter.replace).toHaveBeenCalledWith("/messages/templates");
  expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
});
