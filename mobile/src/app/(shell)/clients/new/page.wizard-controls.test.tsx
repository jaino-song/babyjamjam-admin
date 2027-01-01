import { render, screen } from "@testing-library/react";

import {
  ClientFormField,
  ClientToggleChip,
  ClientWizardActionButton,
  ClientWizardIconButton,
} from "@/components/app/clients/client-wizard-controls";

describe("client wizard controls", () => {
  it("applies the primary classes, and only those, to a primary action", () => {
    render(<ClientWizardActionButton tone="primary">다음</ClientWizardActionButton>);
    const button = screen.getByRole("button", { name: "다음" });
    expect(button).toHaveClass("wizardButton", "primaryButton");
    expect(button).not.toHaveClass("secondaryButton");
    expect(button).not.toHaveClass("relative");
    expect(button).toHaveAttribute("data-slot", "wizard-button");
    expect(button).toHaveAttribute("type", "button");
  });

  it("applies the secondary classes, and only those, to a secondary action", () => {
    render(<ClientWizardActionButton tone="secondary">이전</ClientWizardActionButton>);
    const button = screen.getByRole("button", { name: "이전" });
    expect(button).toHaveClass("wizardButton", "secondaryButton");
    expect(button).not.toHaveClass("primaryButton");
  });

  it("marks a busy primary action relative but never a busy secondary action", () => {
    render(
      <>
        <ClientWizardActionButton tone="primary" busy>저장</ClientWizardActionButton>
        <ClientWizardActionButton tone="secondary" busy>취소</ClientWizardActionButton>
      </>,
    );
    expect(screen.getByRole("button", { name: "저장" })).toHaveClass("relative");
    expect(screen.getByRole("button", { name: "취소" })).not.toHaveClass("relative");
  });

  it("forwards disabled to the navbar icon button", () => {
    render(<ClientWizardIconButton aria-label="닫기" disabled />);
    const button = screen.getByRole("button", { name: "닫기" });
    expect(button).toBeDisabled();
    expect(button).toHaveClass("navbarIconButton");
    expect(button).toHaveAttribute("data-slot", "navbar-icon-button");
  });

  it("renders the toggle chip with its selected class and slot", () => {
    render(<ClientToggleChip selected>선택</ClientToggleChip>);
    const chip = screen.getByRole("button", { name: "선택" });
    expect(chip).toHaveClass("toggleChip", "selected");
    expect(chip).toHaveAttribute("data-slot", "toggle-chip");
  });

  it("identifies the form field implementation on its root row", () => {
    const { container } = render(
      <ClientFormField data-component="test_field" label="이름" htmlFor="name">
        <input id="name" />
      </ClientFormField>,
    );
    const row = container.querySelector('[data-slot="form-row"]');
    expect(row).toHaveAttribute("data-component", "test_field");
    expect(row).toHaveAttribute("data-source-component", "ClientFormField");
  });
});
