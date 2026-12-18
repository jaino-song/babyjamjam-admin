import { render, screen } from "@testing-library/react";

import { MobileTwoButtonModal } from "./MobileTwoButtonModal";

const questionClasses = [
  "break-keep", "[overflow-wrap:anywhere]", "py-5", "text-center", "text-balance",
  "text-sm", "font-semibold", "leading-5", "text-v3-dark",
];

describe("MobileTwoButtonModal", () => {
  it.each([undefined, "cancel-confirm"] as const)("renders cancel first and confirm second in equal columns (order %s)", (actionOrder) => {
    const onCancel = jest.fn();
    const onConfirm = jest.fn();
    render(
      <MobileTwoButtonModal
        data-component="mobile_tests_two-button-modal_order"
        open
        title="계속할까요?"
        description="동작을 확인해 주세요."
        cancelLabel="취소"
        confirmLabel="확인"
        actionOrder={actionOrder}
        onOpenChange={jest.fn()}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0].parentElement).toHaveClass("mt-2", "grid", "grid-cols-2", "gap-2");
    expect(buttons[0].parentElement).not.toHaveClass("grid-cols-[minmax(0,1fr)_minmax(0,2fr)]");
    expect(buttons[0]).toHaveTextContent("취소");
    expect(buttons[1]).toHaveTextContent("확인");
    for (const button of buttons) {
      expect(button).toHaveClass("min-w-0", "h-(--choice-button-height)", "text-sm");
      expect(button).not.toHaveClass("flex-1");
      expect(button).not.toHaveClass("flex-[2_1_0]");
    }
  });

  it("uses the title as the accessible name and the description as the visible question", () => {
    render(
      <MobileTwoButtonModal
        data-component="mobile_tests_two-button-modal_default"
        open
        title="서비스 일정 변경"
        description="3회차 서비스 제공 날짜를 조정합니다."
        cancelLabel="취소"
        confirmLabel="일정 변경"
        loading
        confirmDisabled
        onOpenChange={jest.fn()}
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      >
        <label htmlFor="service-date">3회차 서비스 제공 날짜</label>
        <input id="service-date" type="date" />
      </MobileTwoButtonModal>,
    );

    const dialog = screen.getByRole("dialog");
    const header = screen.getByTestId("mobile-two-button-modal-header");
    expect(dialog).toHaveAccessibleName("서비스 일정 변경");
    expect(dialog).toHaveAccessibleDescription("3회차 서비스 제공 날짜를 조정합니다.");
    expect(screen.getByText("서비스 일정 변경")).toHaveClass("sr-only");
    expect(screen.getByText("3회차 서비스 제공 날짜를 조정합니다.")).toHaveClass(...questionClasses);
    expect(dialog).toHaveClass("flex", "flex-col", "min-h-[180px]", "max-w-[340px]");
    expect(header).toHaveClass("flex", "flex-1", "flex-col", "justify-center", "gap-1");
    const input = screen.getByLabelText("3회차 서비스 제공 날짜");
    expect(input).toBeInTheDocument();
    expect(dialog.firstElementChild).toBe(header);
    expect(input.previousElementSibling?.previousElementSibling).toBe(header);
    expect(input.nextElementSibling).toBe(screen.getByRole("button", { name: "취소" }).parentElement);
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "처리 중" })).toBeDisabled();
  });

  it.each([undefined, ""])("uses only the visible title without a description (%p)", (description) => {
    const warn = jest.spyOn(console, "warn");
    const error = jest.spyOn(console, "error");
    try {
      render(
        <MobileTwoButtonModal
          data-component="mobile_tests_two-button-modal_title-only"
          open
          title="완료할까요?"
          description={description}
          cancelLabel="취소"
          confirmLabel="완료"
          onOpenChange={jest.fn()}
          onCancel={jest.fn()}
          onConfirm={jest.fn()}
        />,
      );

      const dialog = screen.getByRole("dialog", { name: "완료할까요?" });
      const title = screen.getByRole("heading", { name: "완료할까요?" });
      expect(title).toBeVisible();
      expect(title).not.toHaveClass("sr-only");
      expect(title).toHaveClass(...questionClasses);
      expect(screen.getByTestId("mobile-two-button-modal-header").children).toHaveLength(1);
      expect(dialog).not.toHaveAttribute("aria-describedby");
      for (const call of [...warn.mock.calls, ...error.mock.calls]) {
        expect(call.join(" ")).not.toMatch(/Missing `Description`/);
      }
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it.each([undefined, "default"] as const)("uses a neutral cancel and the requested confirm variant (%s)", (confirmVariant) => {
    render(
      <MobileTwoButtonModal
        data-component="mobile_tests_two-button-modal_variants"
        open
        title="완료할까요?"
        cancelLabel="취소"
        confirmLabel="완료"
        confirmVariant={confirmVariant}
        onOpenChange={jest.fn()}
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      />,
    );

    const cancel = screen.getByRole("button", { name: "취소" });
    expect(cancel).toHaveAttribute("data-variant", "neutral");
    expect(cancel).toHaveClass("border", "border-v3-border", "bg-white", "text-v3-text-secondary", "shadow-none", "hover:bg-v3-dim-white", "hover:text-v3-dark");
    expect(cancel).not.toHaveClass("text-v3-text-muted");
    const confirm = screen.getByRole("button", { name: "완료" });
    expect(confirm).toHaveAttribute("data-variant", confirmVariant ?? "destructive");
    expect(confirm).toHaveClass(confirmVariant === "default" ? "bg-(--choice-button-primary-bg)" : "bg-(--choice-button-destructive-bg)");
  });

  it("disables only confirm when confirmDisabled is set without loading", () => {
    render(
      <MobileTwoButtonModal
        data-component="mobile_tests_two-button-modal_confirm-disabled"
        open
        title="완료할까요?"
        cancelLabel="취소"
        confirmLabel="완료"
        confirmDisabled
        onOpenChange={jest.fn()}
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "취소" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "완료" })).toBeDisabled();
  });

  it("forwards the caller context and keeps the source component identity", () => {
    render(
      <MobileTwoButtonModal
        data-component="mobile_contracts-new_confirmation_modal"
        open
        title="계약서 재생성 확인"
        description="새 계약서를 생성합니다."
        cancelLabel="취소"
        confirmLabel="생성"
        onOpenChange={jest.fn()}
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-component", "mobile_contracts-new_confirmation_modal");
    expect(dialog).toHaveAttribute("data-source-component", "MobileTwoButtonModal");
    expect(screen.getByText("계약서 재생성 확인")).toHaveAttribute(
      "data-component",
      "mobile_contracts-new_confirmation_modal_title",
    );
    expect(screen.getByRole("button", { name: "생성" })).toHaveAttribute(
      "data-component",
      "mobile_contracts-new_confirmation_modal_confirm-button",
    );
  });

  it("disables only the cancel button when cancelDisabled is set", () => {
    const onCancel = jest.fn();
    render(
      <MobileTwoButtonModal
        data-component="mobile_tests_two-button-modal_cancel-disabled"
        open
        title="제공기록지 회차 처리"
        description="회차를 옮길까요?"
        cancelLabel="처음부터 시작"
        confirmLabel="모두 옮기기"
        cancelDisabled
        onOpenChange={jest.fn()}
        onCancel={onCancel}
        onConfirm={jest.fn()}
      />,
    );

    const cancel = screen.getByRole("button", { name: "처음부터 시작" });
    expect(cancel).toBeDisabled();
    cancel.click();
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "모두 옮기기" })).toBeEnabled();
  });

  const choiceProps = {
    "data-component": "mobile_tests_two-button-modal_choice",
    open: true,
    title: "제공기록지 회차 처리",
    description: "회차를 옮길까요?",
    cancelLabel: "처음부터 시작",
    confirmLabel: "모두 옮기기",
  };
  const createActions = () => ({ onOpenChange: jest.fn(), onCancel: jest.fn(), onConfirm: jest.fn() });

  it("the left button uses the secondary text colour and keeps the neutral look", () => {
    render(<MobileTwoButtonModal {...choiceProps} {...createActions()} />);

    const left = screen.getByRole("button", { name: choiceProps.cancelLabel });
    expect(left).toHaveClass("text-v3-text-secondary", "bg-white", "hover:text-v3-dark");
    expect(left).not.toHaveClass("text-v3-text-muted");
  });

  it("a disabled left choice keeps the secondary colour and the disabled dimming", () => {
    render(<MobileTwoButtonModal {...choiceProps} {...createActions()} cancelDisabled />);

    const left = screen.getByRole("button", { name: choiceProps.cancelLabel });
    expect(left).toBeDisabled();
    expect(left).toHaveClass("text-v3-text-secondary", "disabled:opacity-50");
  });

  it("the right button keeps its variant look", () => {
    const actions = createActions();
    const { rerender } = render(<MobileTwoButtonModal {...choiceProps} {...actions} confirmVariant="default" />);

    const primary = screen.getByRole("button", { name: choiceProps.confirmLabel });
    expect(primary).toHaveClass("bg-(--choice-button-primary-bg)");
    expect(primary).not.toHaveClass("text-v3-text-secondary");

    rerender(<MobileTwoButtonModal {...choiceProps} {...actions} confirmVariant="destructive" />);

    const destructive = screen.getByRole("button", { name: choiceProps.confirmLabel });
    expect(destructive).toHaveClass("bg-(--choice-button-destructive-bg)");
    expect(destructive).not.toHaveClass("text-v3-text-secondary");
  });

  it("rejects outline as a right-button variant at type-check time", () => {
    expect(() => {
      // @ts-expect-error the right button only takes default or destructive
      render(<MobileTwoButtonModal {...choiceProps} {...createActions()} confirmVariant="outline" />);
    }).not.toThrow();
  });
});
