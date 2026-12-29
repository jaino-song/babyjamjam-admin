import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ParsedVoucherPriceItem } from "@/hooks/useVoucherPriceImageParsing";
import { PriceEditModal } from "./PriceEditModal";

const item: ParsedVoucherPriceItem = {
  type: "A-가-1형",
  duration: 10,
  fullPrice: "1500000",
  grant: "1000000",
  actualPrice: "500000",
};

const fullPriceInput = () => screen.getByLabelText("서비스가격");
const grantInput = () => screen.getByLabelText("정부지원금");
const actualPriceInput = () => screen.getByLabelText("본인부담금");

async function openModal() {
  const onSave = jest.fn();
  render(<PriceEditModal open item={item} onClose={jest.fn()} onSave={onSave} />);
  // 폼 값은 마운트 직후 microtask에서 채워진다
  await waitFor(() => expect(actualPriceInput()).toHaveValue("500000"));
  return onSave;
}

const type = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });

const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));

describe("PriceEditModal save", () => {
  it("sends 0 for a cleared 본인부담금 and keeps the other two amounts", async () => {
    const onSave = await openModal();

    type(actualPriceInput(), "");
    save();

    expect(onSave).toHaveBeenCalledWith({ ...item, actualPrice: "0" });
  });

  it("sends 0 for all three amounts when all three are cleared", async () => {
    const onSave = await openModal();

    type(fullPriceInput(), "");
    type(grantInput(), "");
    type(actualPriceInput(), "");
    save();

    expect(onSave).toHaveBeenCalledWith({
      ...item,
      fullPrice: "0",
      grant: "0",
      actualPrice: "0",
    });
  });

  it("sends the digits typed into a cleared field", async () => {
    const onSave = await openModal();

    type(actualPriceInput(), "");
    type(actualPriceInput(), "450000");
    save();

    expect(onSave).toHaveBeenCalledWith({ ...item, actualPrice: "450000" });
  });

  it("saves an untouched row unchanged", async () => {
    const onSave = await openModal();

    save();

    expect(onSave).toHaveBeenCalledWith(item);
  });
});
