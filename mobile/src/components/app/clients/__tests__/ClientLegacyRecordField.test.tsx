import { fireEvent, render, screen, within } from "@testing-library/react";

import {
  ClientLegacyRecordField,
  type ClientLegacyRecordFieldProps,
  type FirstAllocationView,
} from "../ClientLegacyRecordField";
import styles from "../ClientLegacyRecordField.module.css";

const locale = jest.requireActual<typeof import("../../../../../../frontend/src/texts/ko.json")>(
  "../../../../../../frontend/src/texts/ko.json",
);
const copy = locale.clients.form["baby-record"];

const id = "legacy-record-baby";
const base = "mobile_clients-edit_wizard_record-owner-card_legacy-record";
const choiceLabel = "기존 제공기록지를 이어 쓸 아기";
const optOutLabel = "기존 기록지를 연결하지 않고 배정";
const guidance = "연결하지 않고 저장하면 기존 링크가 작동하지 않을 수 있어요. 서명된 기존 기록지는 별도로 남아요.";
const onSelect = jest.fn();
const onRetry = jest.fn();
const props = { id, dataComponent: base, onSelect, onRetry };

const choice: Extract<FirstAllocationView, { kind: "choice" }> = {
  kind: "choice",
  options: [{ value: "1", label: "첫째" }, { value: "2", label: "둘째" }],
  value: "",
  canOptOut: false,
};

function show(view: FirstAllocationView, overrides?: Partial<Omit<ClientLegacyRecordFieldProps, "view">>) {
  return <ClientLegacyRecordField {...props} {...overrides} view={view} />;
}

function expectFocusTarget(target: HTMLElement) {
  expect(target).toHaveAttribute("id", id);
  expect(document.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
  target.focus();
  expect(target).toHaveFocus();
}

beforeEach(() => {
  onSelect.mockClear();
  onRetry.mockClear();
});

it("renders nothing for none", () => {
  const { container } = render(show({ kind: "none" }));
  expect(container).toBeEmptyDOMElement();
});

it("renders a spinner with a named loading focus wrapper and no visible loading text", () => {
  const { container } = render(show({ kind: "loading" }));
  const name = "기존 제공기록지 확인 중";
  const target = screen.getByRole("group", { name });
  expectFocusTarget(target);
  expect(target).toHaveAttribute("tabindex", "-1");
  const status = within(target).getByRole("status", { name });
  expect(status.tagName).toBe("SPAN");
  expect(container.querySelector('[data-slot="spinner"]')).toHaveClass("h-4", "w-4");
  expect(screen.getByText(name)).toHaveClass("sr-only");
});

it("renders the read failure status and focuses the retry button", () => {
  render(show({ kind: "failed" }));
  expect(screen.getByRole("status")).toHaveTextContent(/^기존 제공기록지를 확인하지 못했어요\.$/);
  const retry = screen.getByRole("button", { name: "다시 확인" });
  expectFocusTarget(retry);
  expect(retry).toHaveAttribute("type", "button");
  fireEvent.click(retry);
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it("disables the retry button during a save", () => {
  render(show({ kind: "failed" }, { disabled: true }));
  const retry = screen.getByRole("button", { name: "다시 확인" });
  expect(retry).toBeDisabled();
  fireEvent.click(retry);
  expect(onRetry).not.toHaveBeenCalled();
});

it("renders a focusable muted unlinked status", () => {
  render(show({ kind: "unlinked" }));
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("이 변경에서는 기존 제공기록지 링크가 새 아기 기록지에 연결되지 않아요.");
  expect(status).toHaveClass(styles.muted);
  expect(status).toHaveAttribute("tabindex", "-1");
  expectFocusTarget(status);
});

it.each([
  ["primary-required", "기존 제공기록지를 이어 쓰려면 지금의 주 제공인력을 아기 한 명 이상에게 배정해 주세요."],
  ["secondary-unchanged", "기존 기록지를 연결하는 동안 보조 제공인력을 유지해 주세요."],
] as const)("renders a focusable error status for %s", (reason, message) => {
  render(show({ kind: "no-option", reason }));
  const status = screen.getByRole("status");
  expect(status.textContent).toBe(message);
  expect(status).toHaveClass(styles.error);
  expect(status).toHaveAttribute("tabindex", "-1");
  expectFocusTarget(status);
});

it("renders the required choice with its placeholder and only the given options when opt-out is unavailable", () => {
  render(show(choice));
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expectFocusTarget(select);
  expect(screen.getByText(choiceLabel)).toHaveAttribute("for", id);
  expect(select).toHaveAttribute("aria-required", "true");
  expect(select).toHaveValue("");
  const options = within(select).getAllByRole("option");
  expect(options.map((option) => [option.getAttribute("value"), option.textContent])).toEqual([
    ["", "아기를 선택해 주세요"], ["1", "첫째"], ["2", "둘째"],
  ]);
  expect(options[0]).toBeDisabled();
});

it("omits the guidance and invalid and description attributes when no helper is shown", () => {
  render(show(choice));
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(screen.queryByText(guidance)).not.toBeInTheDocument();
  expect(select).not.toHaveAttribute("aria-invalid");
  expect(select).not.toHaveAttribute("aria-describedby");
});

it("shows the controlled ordinal and reports the chosen value, not its label", () => {
  const { rerender } = render(show({ ...choice, value: "2", canOptOut: true }));
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(select).toHaveValue("2");
  fireEvent.change(select, { target: { value: "1" } });
  fireEvent.change(select, { target: { value: "leave-unlinked" } });
  expect(onSelect.mock.calls).toEqual([["1"], ["leave-unlinked"]]);
  rerender(show({ ...choice, value: "leave-unlinked", canOptOut: true }));
  expect(select).toHaveValue("leave-unlinked");
  expect(within(select).getByRole("option", { name: optOutLabel })).toHaveProperty("selected", true);
});

it("updates the controlled choice from view.value without user input", () => {
  const optOutChoice = { ...choice, canOptOut: true };
  const { rerender } = render(show({ ...optOutChoice, value: "2" }));
  expect(screen.getByRole("combobox", { name: choiceLabel })).toHaveValue("2");

  rerender(show({ ...optOutChoice, value: "" }));
  expect(screen.getByRole("combobox", { name: choiceLabel })).toHaveValue("");

  rerender(show({ ...optOutChoice, value: "leave-unlinked" }));
  expect(screen.getByRole("combobox", { name: choiceLabel })).toHaveValue("leave-unlinked");
});

it("describes the choice with only the opt-out guidance when there is no error", () => {
  render(show({ ...choice, canOptOut: true }));
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(within(select).getByRole("option", { name: optOutLabel })).toHaveValue("leave-unlinked");
  expect(screen.getByText(guidance)).toHaveAttribute("id", `${id}-opt-out`);
  expect(select).toHaveAttribute("aria-describedby", `${id}-opt-out`);
  expect(select).toHaveAccessibleDescription(guidance);
  expect(select).not.toHaveAttribute("aria-invalid");
});

it("marks the select invalid and describes it with the error before any opt-out guidance", () => {
  const errorMessage = "연결할 아기를 지정해 주세요.";
  const { rerender } = render(show(choice, { errorMessage }));
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(screen.getByText(errorMessage)).toHaveClass(styles.error);
  expect(screen.getByText(errorMessage)).toHaveAttribute("id", `${id}-error`);
  expect(select).toHaveAttribute("aria-invalid", "true");
  expect(select).toHaveAttribute("aria-describedby", `${id}-error`);
  expect(select).toHaveAccessibleDescription(errorMessage);
  rerender(show({ ...choice, canOptOut: true }, { errorMessage }));
  expect(select).toHaveAttribute("aria-describedby", `${id}-error ${id}-opt-out`);
  expect(select).toHaveAccessibleDescription(`${errorMessage} ${guidance}`);
});

it("derives the select and both description IDs from the supplied id", () => {
  const fieldId = "other-field";
  const errorMessage = "연결할 아기를 지정해 주세요.";
  render(show({ ...choice, canOptOut: true }, { id: fieldId, errorMessage }));

  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(select).toHaveAttribute("id", fieldId);
  expect(screen.getByText(errorMessage)).toHaveAttribute("id", `${fieldId}-error`);
  expect(screen.getByText(guidance)).toHaveAttribute("id", `${fieldId}-opt-out`);
  expect(select).toHaveAttribute("aria-describedby", `${fieldId}-error ${fieldId}-opt-out`);
});

it("treats an empty error message as no error with or without opt-out", () => {
  const { rerender } = render(show(choice, { errorMessage: "" }));
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(select).not.toHaveAttribute("aria-invalid");
  expect(select).not.toHaveAttribute("aria-describedby");
  expect(document.getElementById(`${id}-error`)).not.toBeInTheDocument();

  rerender(show({ ...choice, canOptOut: true }, { errorMessage: "" }));
  expect(select).not.toHaveAttribute("aria-invalid");
  expect(select).toHaveAttribute("aria-describedby", `${id}-opt-out`);
  expect(document.getElementById(`${id}-error`)).not.toBeInTheDocument();
});

it("disables the select during a save and leaves its row focusable", () => {
  render(show(choice, { disabled: true }));
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(select).toBeDisabled();
  const row = select.closest<HTMLElement>('[data-slot="form-row"]');
  expect(row).toHaveAttribute("tabindex", "-1");
  row?.focus();
  expect(row).toHaveFocus();
});

it("derives all component names from the caller and pairs styled slots with their elements", () => {
  const context = "mobile_clients-test_other-card_record-field";
  const { container } = render(show({ ...choice, canOptOut: true }, { dataComponent: context, errorMessage: "오류" }));
  const row = container.firstElementChild;
  expect(row).toHaveAttribute("data-component", context);
  expect(row).toHaveAttribute("data-slot", "form-row");
  expect(row).toHaveClass(styles.formRow);
  expect(row).toHaveAttribute("data-source-component", "ClientLegacyRecordField");
  const select = screen.getByRole("combobox", { name: choiceLabel });
  expect(select).toHaveAttribute("data-component", `${context}_control_select`);
  expect(screen.getByText("오류")).toHaveAttribute("data-slot", "message");
  expect(screen.getByText("오류")).toHaveAttribute("data-component", `${context}_error`);
  expect(screen.getByText(guidance)).toHaveAttribute("data-component", `${context}_opt-out-guidance`);
  expect(Array.from(row?.querySelectorAll("[data-component]") ?? []).every((node) =>
    node.getAttribute("data-component")?.startsWith(`${context}_`),
  )).toBe(true);
});

it("matches all ten strings from the desktop Korean locale", () => {
  const { rerender } = render(show({ kind: "loading" }));
  const status = screen.getByRole("status");
  expect(status).toHaveAttribute("aria-label", copy["legacy-loading"]);
  expect(status.parentElement).toHaveAttribute("aria-label", copy["legacy-loading"]);
  expect(status.textContent).toBe(copy["legacy-loading"]);

  rerender(show({ kind: "failed" }));
  expect(screen.getByRole("status").textContent).toBe(copy["legacy-read-failed"]);
  expect(screen.getByRole("button").textContent).toBe(copy["legacy-retry"]);

  rerender(show({ kind: "unlinked" }));
  expect(screen.getByRole("status").textContent).toBe(copy["legacy-unlinked"]);

  rerender(show({ kind: "no-option", reason: "primary-required" }));
  expect(screen.getByRole("status").textContent).toBe(copy["legacy-primary-required"]);
  rerender(show({ kind: "no-option", reason: "secondary-unchanged" }));
  expect(screen.getByRole("status").textContent).toBe(copy["legacy-secondary-unchanged"]);

  rerender(show({ ...choice, canOptOut: true }));
  const select = screen.getByRole<HTMLSelectElement>("combobox");
  expect(select.labels?.[0]?.textContent).toBe(copy["legacy-baby-label"]);
  expect(select.options[0].textContent).toBe(copy["legacy-select-baby"]);
  expect(select.options[3].textContent).toBe(copy["legacy-opt-out"]);
  expect(document.getElementById(`${id}-opt-out`)?.textContent).toBe(copy["legacy-opt-out-guidance"]);
});
