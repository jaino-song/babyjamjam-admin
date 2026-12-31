import { render, screen } from "@testing-library/react";

import { FieldMessageText } from "@/components/app/ui/field-message";

describe("FieldMessageText", () => {
  it("renders the label-row message as before by default", () => {
    render(
      <>
        <FieldMessageText tone="hint">기본 안내</FieldMessageText>
        <FieldMessageText tone="hint" placement="above">위쪽 안내</FieldMessageText>
      </>,
    );

    for (const message of [screen.getByText("기본 안내"), screen.getByText("위쪽 안내")]) {
      expect(message).toHaveClass("truncate", "text-right");
      expect(message).not.toHaveAttribute("data-placement");
    }
  });

  it("renders an underneath message that wraps", () => {
    const dataComponent = "desktop_clients_test-field_helper";
    render(
      <>
        <FieldMessageText tone="error" placement="underneath" id="field-error" data-component={dataComponent}>
          오류 메시지
        </FieldMessageText>
        <FieldMessageText tone="hint" placement="underneath">아래쪽 안내</FieldMessageText>
      </>,
    );

    const error = screen.getByText("오류 메시지");
    const hint = screen.getByText("아래쪽 안내");
    for (const message of [error, hint]) {
      expect(message).toHaveAttribute("data-placement", "underneath");
      expect(message).toHaveAttribute("aria-live", "polite");
      expect(message).toHaveClass("text-left");
      expect(message).not.toHaveClass("truncate");
      expect(message).not.toHaveClass("text-right");
    }
    expect(error).toHaveAttribute("data-slot", "field-error-message");
    expect(error).toHaveAttribute("id", "field-error");
    expect(error).toHaveAttribute("data-component", dataComponent);
    expect(hint).toHaveAttribute("data-slot", "field-message");
  });
});
