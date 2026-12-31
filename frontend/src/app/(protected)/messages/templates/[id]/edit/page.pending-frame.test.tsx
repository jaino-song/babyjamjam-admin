import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { t } from "@/lib/i18n/translations";
import EditTemplatePage from "./page";

const mockGet = jest.fn();
const mockPatch = jest.fn();
let mockId = "template-a";

jest.mock("next/navigation", () => ({
  useParams: () => ({ id: mockId }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/lib/api/client", () => ({
  api: {
    get: (url: string) => mockGet(url),
    patch: (url: string, body: unknown) => mockPatch(url, body),
    post: jest.fn(),
  },
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const TEMPLATE_A = {
  id: "template-a",
  name: "A 저장된 이름",
  content: "A 저장된 본문",
  variables: [],
  createdAt: "2026-07-27T00:00:00.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
};

const originalRangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const originalRangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
beforeAll(() => {
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => document.createElement("span").getBoundingClientRect(),
  });
});
afterAll(() => {
  for (const [name, descriptor] of [
    ["getClientRects", originalRangeRects],
    ["getBoundingClientRect", originalRangeBounds],
  ] as const) {
    if (descriptor) Object.defineProperty(Range.prototype, name, descriptor);
    else Reflect.deleteProperty(Range.prototype, name);
  }
});

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = render(<EditTemplatePage />, { wrapper });
  return { ...view, rerenderPage: () => view.rerender(<EditTemplatePage />) };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockId = "template-a";
  mockPatch.mockResolvedValue({ data: TEMPLATE_A });
});

describe("edit template page frame (11)", () => {
  it("keeps title, description, field names, editor and buttons while the values wait, then fills the same fields", async () => {
    const detail = deferred<{ data: typeof TEMPLATE_A }>();
    mockGet.mockReturnValue(detail.promise);
    const { container } = renderPage();

    const title = t("ko", "template-editor.edit-title");
    const subtitle = t("ko", "template-editor.edit-subtitle");
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText(subtitle)).toBeInTheDocument();

    const name = screen.getByRole("textbox", { name: /템플릿 이름/ }) as HTMLInputElement;
    const page = container.querySelector('[data-component="desktop_messages_sections_template-edit"]');
    const content = screen.getByRole("textbox", { name: /템플릿 내용/ });
    const save = screen.getByRole("button", { name: "저장" });
    const cancel = screen.getByRole("button", { name: t("ko", "common.cancel") });

    expect(name).toBeDisabled();
    expect(name).toHaveValue("");
    expect(content).toHaveAttribute("contenteditable", "false");
    expect(screen.getByRole("status", { name: "템플릿 이름을 불러오는 중" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "템플릿 내용을 불러오는 중" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "변수 설정 목록" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("status", { name: "변수 설정을 불러오는 중" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(cancel).toBeEnabled();

    // A locked save does nothing.
    fireEvent.click(save);
    expect(mockPatch).not.toHaveBeenCalled();

    await act(async () => {
      detail.resolve({ data: TEMPLATE_A });
    });
    await waitFor(() => expect(name).toHaveValue("A 저장된 이름"));

    // Same nodes: nothing was remounted, nothing animated in.
    expect(container.querySelector('[data-component="desktop_messages_sections_template-edit"]')).toBe(page);
    expect(screen.getByRole("textbox", { name: /템플릿 이름/ })).toBe(name);
    expect(screen.getByRole("textbox", { name: /템플릿 내용/ })).toBe(content);
    expect(screen.getByRole("button", { name: "저장" })).toBe(save);
    expect(screen.getByText(subtitle)).toBeInTheDocument();
    expect(name).toBeEnabled();
    expect(content).toHaveTextContent("A 저장된 본문");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(save).toBeEnabled();
    // Variable rows live in the same fixed viewport (empty note, no rows) so nothing below moves.
    expect(screen.getByRole("region", { name: "변수 설정 목록" })).toHaveTextContent("이 템플릿에는 변수가 없어요.");

    fireEvent.change(name, { target: { value: "A 수정한 이름" } });
    await act(async () => {
      fireEvent.click(save);
    });
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith(
      "/message-templates/template-a",
      expect.objectContaining({ name: "A 수정한 이름", content: "A 저장된 본문" }),
    );
  });

  it("keeps the preview frame and the action buttons in place when a body without variables arrives", async () => {
    const detail = deferred<{ data: typeof TEMPLATE_A }>();
    mockGet.mockReturnValue(detail.promise);
    const { container } = renderPage();

    const preview = container.querySelector('[data-component="desktop_my-templates_preview"]') as HTMLElement;
    const previewBody = screen.getByRole("textbox", { name: "실시간 미리보기" });
    const save = screen.getByRole("button", { name: "저장" });
    const cancel = screen.getByRole("button", { name: t("ko", "common.cancel") });
    expect(preview).toHaveAttribute("aria-busy", "true");
    const buttonRow = save.parentElement as HTMLElement;
    // The siblings between the variable viewport and the buttons are the same set pending and loaded.
    const siblingsBefore = Array.from(buttonRow.parentElement!.children).map((node) => node.getAttribute("data-component"));

    await act(async () => {
      detail.resolve({ data: TEMPLATE_A });
    });
    await waitFor(() => expect(screen.getByRole("textbox", { name: /템플릿 이름/ })).toHaveValue("A 저장된 이름"));

    expect(container.querySelector('[data-component="desktop_my-templates_preview"]')).toBe(preview);
    expect(screen.getByRole("textbox", { name: "실시간 미리보기" })).toBe(previewBody);
    expect(previewBody).toHaveValue("A 저장된 본문");
    expect(preview).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("button", { name: "저장" })).toBe(save);
    expect(screen.getByRole("button", { name: t("ko", "common.cancel") })).toBe(cancel);
    // No standalone Tip block was inserted above the preview; the hint lives inside the frame.
    expect(screen.queryByText("Tip")).not.toBeInTheDocument();
    expect(Array.from(buttonRow.parentElement!.children).map((node) => node.getAttribute("data-component"))).toEqual(
      siblingsBefore,
    );
    expect(preview).toHaveTextContent(t("ko", "template-editor.no-variables-hint"));
  });

  it("blocks saving a blank name or body once loaded: no mutation", async () => {
    mockGet.mockResolvedValue({ data: TEMPLATE_A });
    renderPage();
    const name = (await screen.findByDisplayValue("A 저장된 이름")) as HTMLInputElement;

    fireEvent.change(name, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));

    expect(await screen.findByText("템플릿 이름은 공백 이외의 문자를 포함해야 합니다.")).toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("never lends template A's saved values to template B whose load is rejected", async () => {
    mockGet.mockImplementation((url: string) =>
      url.endsWith("template-a")
        ? Promise.resolve({ data: TEMPLATE_A })
        : Promise.reject(new Error("template-b rejected")),
    );
    const view = renderPage();
    expect(await screen.findByDisplayValue("A 저장된 이름")).toBeInTheDocument();

    mockId = "template-b";
    await act(async () => {
      view.rerenderPage();
    });

    // B is pending first: a locked frame with no A values.
    expect(screen.queryByDisplayValue("A 저장된 이름")).not.toBeInTheDocument();
    expect(screen.queryByText("A 저장된 본문")).not.toBeInTheDocument();

    // Then B's rejection is an explicit retryable failure; there is nothing to edit or save.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("템플릿을 불러오지 못했습니다");
    expect(screen.queryByDisplayValue("A 저장된 이름")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /템플릿 이름/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument();
    expect(screen.getByText(t("ko", "template-editor.edit-subtitle"))).toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();

    const callsBeforeRetry = mockGet.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(mockGet.mock.calls.length).toBe(callsBeforeRetry + 1));
  });
});
