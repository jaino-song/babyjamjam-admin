import { fireEvent, render, screen } from "@testing-library/react";

import {
  EmployeeAreaChip,
  EmployeeGradeChip,
  EmployeeOpenChip,
  EmployeeWizardActionButton,
  EmployeeWizardIconButton,
  EmployeeWizardTextInput,
} from "@/components/app/employees/employee-wizard-controls";

describe("employee wizard controls", () => {
  it("forwards disabled to the header exit button and keeps it from firing", () => {
    const onClick = jest.fn();
    render(<EmployeeWizardIconButton aria-label="닫기" disabled onClick={onClick} />);
    const button = screen.getByRole("button", { name: "닫기" });
    expect(button).toBeDisabled();
    expect(button).toHaveClass("navbarIconButton");
    expect(button).toHaveAttribute("data-slot", "navbar-icon-button");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("leaves the header exit button enabled by default", () => {
    render(<EmployeeWizardIconButton aria-label="닫기" />);
    expect(screen.getByRole("button", { name: "닫기" })).toBeEnabled();
  });

  it("applies the primary classes, and only those, to a primary action", () => {
    render(<EmployeeWizardActionButton tone="primary">다음</EmployeeWizardActionButton>);
    const button = screen.getByRole("button", { name: "다음" });
    expect(button).toHaveClass("actionButton", "primary");
    expect(button).not.toHaveClass("secondary");
    expect(button).not.toHaveClass("relative");
    expect(button).toHaveAttribute("data-slot", "action-button");
  });

  it("applies the secondary classes, and only those, to a secondary action", () => {
    render(<EmployeeWizardActionButton tone="secondary">이전</EmployeeWizardActionButton>);
    const button = screen.getByRole("button", { name: "이전" });
    expect(button).toHaveClass("actionButton", "secondary");
    expect(button).not.toHaveClass("primary");
  });

  it("marks only a busy primary action relative", () => {
    render(
      <>
        <EmployeeWizardActionButton tone="primary" busy>저장</EmployeeWizardActionButton>
        <EmployeeWizardActionButton tone="secondary" busy>취소</EmployeeWizardActionButton>
      </>,
    );
    expect(screen.getByRole("button", { name: "저장" })).toHaveClass("relative");
    expect(screen.getByRole("button", { name: "취소" })).not.toHaveClass("relative");
  });

  it("forwards disabled to an action button", () => {
    render(<EmployeeWizardActionButton tone="primary" disabled>저장</EmployeeWizardActionButton>);
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
  });

  it("marks the invalid text input and exposes its slot", () => {
    render(<EmployeeWizardTextInput aria-label="이름" invalid />);
    const input = screen.getByLabelText("이름");
    expect(input).toHaveClass("formInput", "formInputError");
    expect(input).toHaveAttribute("data-slot", "form-input");
  });

  it("renders grade, area and open chips with their slots and pressed state", () => {
    const onSelect = jest.fn();
    const { container } = render(
      <>
        <EmployeeGradeChip grade="A" stars="★★★" selected onSelect={onSelect} />
        <EmployeeAreaChip selected={false} onToggle={onSelect}>서구</EmployeeAreaChip>
        <EmployeeOpenChip selected tone="ok" available label="가능" onSelect={onSelect} />
      </>,
    );
    expect(container.querySelector('[data-slot="grade-chip"]')).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelector('[data-slot="grade-name"]')).toHaveTextContent("A");
    expect(container.querySelector('[data-slot="grade-sub"]')).toHaveTextContent("★★★");
    expect(container.querySelector('[data-slot="area-chip"]')).toHaveAttribute("aria-pressed", "false");
    const open = container.querySelector('[data-slot="open-chip"]');
    expect(open).toHaveClass("openChip", "selected", "ok");
    expect(container.querySelector('[data-slot="open-icon"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="open-label"]')).toHaveTextContent("가능");
    fireEvent.click(screen.getByRole("button", { name: /서구/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
