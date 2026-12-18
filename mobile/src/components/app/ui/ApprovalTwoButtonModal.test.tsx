import { fireEvent, render, screen, within } from "@testing-library/react";

import { ApprovalTwoButtonModal } from "./ApprovalTwoButtonModal";

const props = {
  "data-component": "mobile_tests_approval-modal_default",
  open: true,
  title: "서비스 일정 변경",
  description: "3회차 서비스 제공 날짜를 조정합니다.",
  approvalLabel: "일정 변경",
};

const questionClasses = [
  "break-keep", "[overflow-wrap:anywhere]", "py-5", "text-center", "text-balance",
  "text-sm", "font-semibold", "leading-5", "text-v3-dark",
];

describe("ApprovalTwoButtonModal", () => {
  it("shows the title in the question style when the description is hidden", () => {
    render(<ApprovalTwoButtonModal {...props} onOpenChange={jest.fn()} onApprove={jest.fn()} />);
    const dialog = screen.getByRole("dialog", { name: props.title });
    const title = within(dialog).getByRole("heading", { name: props.title });
    expect(title).toHaveClass(...questionClasses);
    expect(title).not.toHaveClass("sr-only");
    expect(within(dialog).getByText(props.description)).toHaveClass("sr-only");
    expect(dialog).toHaveAccessibleDescription(props.description);
  });

  it("shows only the description in the question style and keeps the title as its accessible name", () => {
    render(<ApprovalTwoButtonModal {...props} isDescriptionVisuallyHidden={false} onOpenChange={jest.fn()} onApprove={jest.fn()} />);
    const dialog = screen.getByRole("dialog", { name: props.title });
    const title = within(dialog).getByRole("heading", { name: props.title });
    const description = within(dialog).getByText(props.description);
    expect(title).toHaveClass("sr-only");
    expect(description).not.toHaveClass("sr-only");
    expect(description).toHaveClass(...questionClasses);
    expect(dialog).toHaveAccessibleDescription(props.description);
    expect(dialog).toHaveAttribute("data-component", props["data-component"]);
    expect(dialog).toHaveAttribute("data-source-component", "ApprovalTwoButtonModal");
    expect(dialog).toHaveClass("flex", "flex-col", "w-[calc(100vw-2.5rem)]", "max-w-[340px]", "min-h-[180px]", "rounded-(--choice-modal-radius)", "border", "bg-background", "p-5", "shadow-lg");
    expect(title.parentElement).toHaveClass("flex", "flex-1", "flex-col", "justify-center", "gap-1");
  });

  it.each([
    ["positive", "default", "bg-(--choice-button-primary-bg)"],
    ["destructive", "destructive", "bg-(--choice-button-destructive-bg)"],
  ] as const)("renders neutral cancel and %s approval in equal columns", (approvalVariant, buttonVariant, background) => {
    const onOpenChange = jest.fn();
    const onApprove = jest.fn();
    render(<ApprovalTwoButtonModal {...props} approvalVariant={approvalVariant} onOpenChange={onOpenChange} onApprove={onApprove} />);
    const cancel = screen.getByRole("button", { name: "취소" });
    const approve = screen.getByRole("button", { name: props.approvalLabel });
    const actions = cancel.parentElement;
    expect(actions).toHaveClass("mt-2", "grid", "grid-cols-2", "gap-2");
    expect(actions).not.toHaveClass("grid-cols-[minmax(0,1fr)_minmax(0,2fr)]");
    expect(screen.getAllByRole("button")).toEqual([cancel, approve]);
    expect(cancel).toHaveAttribute("data-variant", "neutral");
    expect(cancel).toHaveClass("border-v3-border", "bg-white", "text-v3-text-secondary");
    expect(cancel).not.toHaveClass("text-v3-text-muted");
    expect(approve).toHaveAttribute("data-variant", buttonVariant);
    expect(approve).toHaveClass(background);
    for (const button of [cancel, approve]) {
      expect(button).toHaveClass("h-(--choice-button-height)", "text-sm", "min-w-0");
      expect(button).not.toHaveClass("w-1/2");
    }

    fireEvent.click(cancel);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    fireEvent.click(approve);
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it.each(["spinner", "text"] as const)("blocks dismissal and actions while pending (%s)", (pendingDisplay) => {
    const onOpenChange = jest.fn();
    const onApprove = jest.fn();
    render(<ApprovalTwoButtonModal {...props} isPending pendingDisplay={pendingDisplay} pendingLabel="처리 중..." onOpenChange={onOpenChange} onApprove={onApprove} />);
    const dialog = screen.getByRole("dialog", { name: props.title });
    const cancel = within(dialog).getByRole("button", { name: "취소" });
    const approve = within(dialog).getByRole("button", { name: "처리 중..." });
    expect(cancel).toBeDisabled();
    expect(approve).toBeDisabled();
    expect(approve).toHaveAttribute("aria-busy", "true");
    expect(Boolean(approve.querySelector('[data-slot="button-spinner"]'))).toBe(pendingDisplay === "spinner");
    fireEvent.click(cancel);
    fireEvent.click(approve);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("keeps the detail height cap, scrolls the body and prevents autofocus", () => {
    render(
      <ApprovalTwoButtonModal {...props} size="detail" onOpenChange={jest.fn()} onApprove={jest.fn()}>
        <label htmlFor="schedule-date">3회차 서비스 제공 날짜</label>
        <input id="schedule-date" type="date" />
      </ApprovalTwoButtonModal>,
    );
    const dialog = screen.getByRole("dialog", { name: props.title });
    const input = within(dialog).getByLabelText("3회차 서비스 제공 날짜");
    expect(dialog).toHaveClass("max-h-[calc(100dvh-2rem)]", "max-w-[340px]");
    expect(input.parentElement).toHaveClass("min-h-0", "overflow-y-auto");
    expect(document.body).toHaveFocus();
  });

  it("does not scroll the compact body and can disable just approval", () => {
    render(
      <ApprovalTwoButtonModal {...props} approvalDisabled onOpenChange={jest.fn()} onApprove={jest.fn()}>
        <span>본문</span>
      </ApprovalTwoButtonModal>,
    );
    const dialog = screen.getByRole("dialog", { name: props.title });
    expect(dialog).not.toHaveClass("max-h-[calc(100dvh-2rem)]");
    expect(within(dialog).getByText("본문").parentElement).not.toHaveClass("overflow-y-auto");
    expect(within(dialog).getByRole("button", { name: "취소" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: props.approvalLabel })).toBeDisabled();
  });

  it("does not expose a button ratio override", () => {
    type HasButtonRatio = "buttonRatio" extends keyof React.ComponentProps<typeof ApprovalTwoButtonModal> ? true : false;
    const hasButtonRatio: HasButtonRatio = false;
    expect(hasButtonRatio).toBe(false);
  });

  it("the left button uses the secondary text colour and keeps the neutral look", () => {
    render(<ApprovalTwoButtonModal {...props} onOpenChange={jest.fn()} onApprove={jest.fn()} />);

    const left = screen.getByRole("button", { name: "취소" });
    expect(left).toHaveClass("text-v3-text-secondary", "bg-white", "hover:text-v3-dark");
    expect(left).not.toHaveClass("text-v3-text-muted");
  });

  it("the right button keeps its variant look", () => {
    const actions = { onOpenChange: jest.fn(), onApprove: jest.fn() };
    const { rerender } = render(<ApprovalTwoButtonModal {...props} {...actions} approvalVariant="positive" />);

    const positive = screen.getByRole("button", { name: props.approvalLabel });
    expect(positive).toHaveClass("bg-(--choice-button-primary-bg)");
    expect(positive).not.toHaveClass("text-v3-text-secondary");

    rerender(<ApprovalTwoButtonModal {...props} {...actions} approvalVariant="destructive" />);

    const destructive = screen.getByRole("button", { name: props.approvalLabel });
    expect(destructive).toHaveClass("bg-(--choice-button-destructive-bg)");
    expect(destructive).not.toHaveClass("text-v3-text-secondary");
  });
});
