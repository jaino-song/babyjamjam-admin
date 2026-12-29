import { act, createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";

import type { SystemTemplate } from "@/features/system-templates/types";
import { useUpdateSystemTemplate } from "@/features/system-templates/hooks";
import { SystemTemplateEditor, type SystemTemplateEditorHandle } from "../SystemTemplateEditor";

const mockMutateAsync = jest.fn();

jest.mock("@/features/system-templates/hooks", () => ({
  useUpdateSystemTemplate: jest.fn(),
}));
jest.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: jest.fn() }),
}));

const TEMPLATE_A = {
  id: "template-a",
  templateKey: "GREETING",
  name: "인사",
  description: "초기 문의 안내",
  content: "저장된 A 본문 {{name}}",
  requiredVariables: [{ key: "name", label: "이름", required: true }],
  customVariables: [],
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
} as unknown as SystemTemplate;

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

beforeEach(() => {
  jest.clearAllMocks();
  mockMutateAsync.mockResolvedValue(undefined);
  jest.mocked(useUpdateSystemTemplate).mockReturnValue({
    mutateAsync: mockMutateAsync,
    isPending: false,
  } as never);
});

const DC = "desktop_messages_sections_templates_split-layout_detail-panel_editor";

function readContent() {
  const field = screen.getByRole("textbox", { name: "템플릿 내용" });
  const clone = field.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-variable-key]").forEach((node) => {
    node.replaceWith(document.createTextNode(`{{${node.getAttribute("data-variable-key")}}}`));
  });
  return clone.textContent;
}

function renderEditor(template: SystemTemplate | undefined) {
  const ref = createRef<SystemTemplateEditorHandle>();
  const onDraftChange = jest.fn();
  const ui = (next: SystemTemplate | undefined) => (
    <SystemTemplateEditor
      ref={ref}
      scope="branch"
      branchId="branch-1"
      dataComponent={DC}
      template={next}
      onDraftChange={onDraftChange}
    />
  );
  const view = render(ui(template));
  return { ...view, ref, onDraftChange, rerenderWith: (next: SystemTemplate | undefined) => view.rerender(ui(next)) };
}

describe("SystemTemplateEditor while the detail is pending (11)", () => {
  it("keeps the label, editor and actions, waits only for values, and cannot save", async () => {
    const { container, ref } = renderEditor(undefined);
    const root = container.querySelector(`[data-component="${DC}"]`) as HTMLElement;

    // Real label and fields are in place; the editor is locked.
    expect(screen.getByText("템플릿 내용")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "템플릿 내용" })).toHaveAttribute("contenteditable", "false");
    expect(screen.getByRole("status", { name: "템플릿 내용을 불러오는 중" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "변수 목록을 불러오는 중" })).toBeInTheDocument();
    expect(screen.getByText(/이 템플릿을 처음 저장하면/)).toBeInTheDocument();
    // No false zero / default draft / validation claim before the data exists.
    expect(screen.queryByText(/0 bytes/)).not.toBeInTheDocument();
    expect(screen.queryByText("메시지 본문을 입력해 주세요.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(readContent()).toBe("");

    // Nothing is saveable: the button is locked, and the handle refuses.
    const save = screen.getByRole("button", { name: "저장" });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    let saved = true;
    await act(async () => {
      saved = (await ref.current?.save()) ?? true;
    });
    expect(saved).toBe(false);
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(root).toBe(container.querySelector(`[data-component="${DC}"]`));
  });

  it("adopts the arriving detail into the same frame, then saves an edit exactly once", async () => {
    const { container, ref, onDraftChange, rerenderWith } = renderEditor(undefined);
    const root = container.querySelector(`[data-component="${DC}"]`) as HTMLElement;
    const field = screen.getByRole("textbox", { name: "템플릿 내용" });

    await act(async () => {
      rerenderWith(TEMPLATE_A);
    });

    expect(container.querySelector(`[data-component="${DC}"]`)).toBe(root);
    expect(screen.getByRole("textbox", { name: "템플릿 내용" })).toBe(field);
    expect(field).toHaveAttribute("contenteditable", "true");
    expect(readContent()).toBe("저장된 A 본문 {{name}}");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled(); // pristine: nothing to save yet
    expect(ref.current?.getDraft()).toMatchObject({ content: "저장된 A 본문 {{name}}", isDirty: false, isValid: true });
    expect(onDraftChange).toHaveBeenLastCalledWith(expect.objectContaining({ isDirty: false }));

    act(() => {
      field.focus();
      fireEvent.keyDown(field, { key: "a", code: "KeyA", ctrlKey: true });
      fireEvent.paste(field, { clipboardData: { getData: () => "수정한 A 본문 {{name}}" } });
    });
    const save = screen.getByRole("button", { name: "저장" });
    expect(save).toBeEnabled();
    await act(async () => {
      fireEvent.click(save);
    });
    expect(mockMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ key: "GREETING", content: "수정한 A 본문 {{name}}", scope: "branch", branchId: "branch-1" }),
    );
  });

  it("returns to a locked frame, with no A text, when the next template's detail is pending", async () => {
    const { ref, rerenderWith } = renderEditor(TEMPLATE_A);
    expect(screen.getByRole("textbox", { name: "템플릿 내용" })).toHaveTextContent("저장된 A 본문");

    await act(async () => {
      rerenderWith(undefined);
    });

    expect(readContent()).toBe("");
    expect(screen.queryByText(/저장된 A 본문/)).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "템플릿 내용을 불러오는 중" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
    let saved = true;
    await act(async () => {
      saved = (await ref.current?.save()) ?? true;
    });
    expect(saved).toBe(false);
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("keeps the variable row in one fixed scroll frame for pending, empty and many-variable states", async () => {
    const frameSel = '[data-slot="quick-insert-frame"]';
    const { container, rerenderWith } = renderEditor(undefined);
    const frame = container.querySelector(frameSel) as HTMLElement;
    expect(frame).toBeInTheDocument();
    const pendingClass = frame.className;
    expect(pendingClass).toMatch(/\bh-\[60px\]/);
    expect(pendingClass).toMatch(/\boverflow-y-auto\b/);
    // Inner padding must clear the 3px focus ring of a chip at the scroll edge.
    expect(pendingClass).toMatch(/\bp-(?:1|\[(?:[3-9]|\d{2,})px\])(?!\S)/);
    expect(frame).not.toHaveAttribute("data-component");
    // Child data-component paths stay rooted at the editor, not the structural frame.
    const skeleton = frame.querySelector('[data-slot="variable-inserter-skeleton"]');
    expect(skeleton?.getAttribute("data-component")).toMatch(/_quick-insert$/);
    expect(skeleton?.getAttribute("data-component")).not.toMatch(/quick-insert-frame/);

    const empty = { ...TEMPLATE_A, requiredVariables: [], customVariables: [] } as unknown as SystemTemplate;
    await act(async () => {
      rerenderWith(empty);
    });
    expect(container.querySelector(frameSel)).toBe(frame);
    expect(frame.className).toBe(pendingClass);
    expect(frame.querySelectorAll("button")).toHaveLength(0);

    const many = {
      ...TEMPLATE_A,
      requiredVariables: Array.from({ length: 24 }, (_, i) => ({ key: `var${i}`, label: `변수 ${i}`, required: false })),
    } as unknown as SystemTemplate;
    await act(async () => {
      rerenderWith(many);
    });
    expect(container.querySelector(frameSel)).toBe(frame);
    expect(frame.className).toBe(pendingClass);
    expect(frame.querySelectorAll("button").length).toBe(24);

    await act(async () => {
      rerenderWith(undefined);
    });
    expect(container.querySelector(frameSel)).toBe(frame);
    expect(frame.className).toBe(pendingClass);
    expect(frame.querySelectorAll("button")).toHaveLength(0);
  });
});
