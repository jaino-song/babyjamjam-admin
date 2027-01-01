import { act, fireEvent, render, screen } from "@testing-library/react";

import RegisterPage from "./page";
import { authApi } from "@/services/api";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/services/api", () => ({ authApi: { checkEmailExists: jest.fn() } }));

afterEach(() => {
  jest.useRealTimers();
});

it("announces the pending email check with an inline Spinner and no visible waiting copy", () => {
  jest.useFakeTimers();
  jest.mocked(authApi.checkEmailExists).mockReturnValue(new Promise(() => {}));
  render(<RegisterPage />);
  fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "qa@example.test" } });
  act(() => { jest.advanceTimersByTime(250); });
  expect(authApi.checkEmailExists).toHaveBeenCalledWith("qa@example.test");
  const status = screen.getByRole("status", { name: "이메일 확인 중" });
  const slot = status.closest('[data-slot="email-label-row"]') as HTMLElement;
  expect(slot).not.toBeNull();
  expect(slot).not.toHaveAttribute("data-component");
  expect(slot).toHaveClass("relative");
  const rowComponent = "mobile_auth_register_form_email-field_label-row";
  const rows = slot.querySelectorAll(`[data-component="${rowComponent}"]`);
  expect(rows).toHaveLength(1);
  expect(document.querySelectorAll(`[data-component="${rowComponent}"]`)).toHaveLength(1);
  expect(rows[0].parentElement).toBe(slot);
  expect(rows[0].querySelector(`[data-component="${rowComponent}_label"]`)).toHaveTextContent("이메일");
  const helper = rows[0].querySelector(`[data-component="${rowComponent}_helper"]`);
  expect(helper).toHaveAttribute("id", "register-email-message");
  expect(helper).toHaveAttribute("aria-live", "polite");
  expect(status.parentElement).toBe(slot);
  expect(status.tagName).toBe("SPAN");
  expect(status.querySelector('[data-slot="spinner"]')).not.toBeNull();
  expect(screen.getByText("이메일 확인 중")).toHaveClass("sr-only");
  expect(screen.queryByText("확인 중")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
});
