import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ProviderSlot } from "@babyjamjam/shared";

import { ClientBabyRecordOwnerControl } from "../ClientBabyRecordOwnerControl";

const base = "mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card_baby-2-field";
const props = {
  "data-component": base,
  id: "baby-2",
  recordLabel: "둘째 기록지",
  providerLabels: new Map<ProviderSlot, string>([[0, "주 제공인력 · 박주"], [1, "보조 제공인력 1 · 김보조"]]),
};
const row = { canChangeProvider: true, needsReplacement: false, providerSlot: 1 as const, availableProviderSlots: [0, 1] as const };

it("renders the named select, its placeholder and available provider labels", () => {
  const onChange = jest.fn();
  render(<ClientBabyRecordOwnerControl {...props} row={row} onChange={onChange} />);
  const select = screen.getByRole("combobox", { name: "둘째 기록지 담당자" });
  expect(select).toHaveAttribute("data-component", `${base}_select-wrap_select`);
  expect(select).toHaveValue("1");
  expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
    "담당자 선택", "주 제공인력 · 박주", "보조 제공인력 1 · 김보조",
  ]);
  fireEvent.change(select, { target: { value: "0" } });
  expect(onChange).toHaveBeenCalledWith(0);
});

it("locks a fixed owner and preserves the accessible name and message link", () => {
  render(<ClientBabyRecordOwnerControl {...props} recordLabel="아기 기록지"
    row={{ ...row, canChangeProvider: false, providerSlot: 0 }} onChange={jest.fn()}
    describedBy="baby-2-message" hasMessage />);
  const input = screen.getByRole("textbox", { name: "아기 기록지 담당자" });
  expect(input).toHaveValue("주 제공인력 · 박주");
  expect(input).toHaveAttribute("readonly");
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAttribute("aria-describedby", "baby-2-message");
  expect(input).toHaveAttribute("data-component", `${base}_owner-input`);
});

it("shows 미배정 in a disabled select with no slots or a locked field when not editable", () => {
  const empty = { ...row, providerSlot: null, availableProviderSlots: [] };
  const { rerender } = render(<ClientBabyRecordOwnerControl {...props} row={empty} onChange={jest.fn()} />);
  const select = screen.getByRole("combobox", { name: "둘째 기록지 담당자" });
  expect(select).toBeDisabled();
  expect(within(select).getByRole("option", { name: "미배정" })).toHaveProperty("selected", true);
  rerender(<ClientBabyRecordOwnerControl {...props} row={empty} />);
  expect(screen.getByRole("textbox", { name: "둘째 기록지 담당자" })).toHaveValue("미배정");
});
