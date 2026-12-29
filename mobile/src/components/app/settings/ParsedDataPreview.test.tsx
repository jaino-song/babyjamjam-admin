import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

import { ParsedVoucherPriceItem } from "@/hooks/useVoucherPriceImageParsing";
import { ParsedDataPreview } from "./ParsedDataPreview";

const AMOUNT_LABELS = ["서비스가격", "정부지원금", "본인부담금"];

function row(overrides: Partial<ParsedVoucherPriceItem> = {}): ParsedVoucherPriceItem {
  return {
    type: "A가1형",
    duration: 10,
    fullPrice: "1512000",
    grant: "1203000",
    actualPrice: "309000",
    ...overrides,
  };
}

const second = () =>
  row({ type: "A통합1형", duration: 15, fullPrice: "2,268,000", grant: "1,800,000", actualPrice: "468,000" });

function Harness({ rows, onChange }: { rows: ParsedVoucherPriceItem[]; onChange?: jest.Mock }) {
  const [data, setData] = useState(rows);
  return (
    <ParsedDataPreview
      data-component="preview"
      data={data}
      warnings={[]}
      onDataChange={(updated, editedIndex) => {
        onChange?.(updated, editedIndex);
        setData(updated);
      }}
    />
  );
}

const cards = () => within(screen.getByRole("list")).getAllByRole("listitem");

// Each value is read through its own label, so a value under the wrong label is caught.
const amountsOf = (card: HTMLElement) =>
  AMOUNT_LABELS.map((label) => {
    const term = within(card).getByText(label, { selector: "dt" });
    const value = term.nextElementSibling;
    expect(value?.tagName).toBe("DD");
    return value!.textContent;
  });

describe("ParsedDataPreview rows as cards", () => {
  it("shows each parsed row as a list item with its type, duration, labelled amounts, status icon and edit button", () => {
    render(<Harness rows={[row(), second()]} />);

    const [first, next] = cards();
    expect(cards()).toHaveLength(2);
    expect(within(first!).getByText("A가1형")).toBeInTheDocument();
    expect(within(first!).getByText("10일")).toBeInTheDocument();
    expect(amountsOf(first!)).toEqual(["1,512,000원", "1,203,000원", "309,000원"]);
    expect(within(next!).getByText("A통합1형")).toBeInTheDocument();
    expect(within(next!).getByText("15일")).toBeInTheDocument();
    expect(amountsOf(next!)).toEqual(["2,268,000원", "1,800,000원", "468,000원"]);
    for (const card of cards()) {
      expect(card.querySelectorAll(".text-success, .text-warning")).toHaveLength(1);
      expect(within(card).getAllByRole("button")).toHaveLength(1);
      expect(within(card).getByRole("button", { name: "수정" })).toBeInTheDocument();
    }
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("keeps the highlight and warning icon on blocked and mismatched rows only", () => {
    render(<Harness rows={[row(), row({ grant: "-" }), row({ actualPrice: "300000" })]} />);

    const [valid, blocked, mismatched] = cards();
    expect(valid).not.toHaveClass("bg-warning/10");
    expect(valid!.querySelector(".text-success")).not.toBeNull();
    expect(valid!.querySelector(".text-warning")).toBeNull();
    for (const card of [blocked!, mismatched!]) {
      expect(card).toHaveClass("bg-warning/10");
      expect(card.querySelector(".text-warning")).not.toBeNull();
      expect(card.querySelector(".text-success")).toBeNull();
    }
  });

  it("shows unreadable amounts and an empty type as parsed, on their own row", () => {
    render(
      <Harness
        rows={[row(), row({ type: "", fullPrice: "약 1,512,000원 정도", grant: "1500천", actualPrice: "-" })]}
      />,
    );

    const [valid, unreadable] = cards();
    expect(amountsOf(valid!)).toEqual(["1,512,000원", "1,203,000원", "309,000원"]);
    expect(amountsOf(unreadable!)).toEqual(["약 1,512,000원 정도", "1500천", "-"]);
    expect(unreadable!.querySelector('[data-slot="type"]')).toBeEmptyDOMElement();
    expect(within(unreadable!).getByText("10일")).toBeInTheDocument();
  });

  it("opens the editor with the card's row and saves only that card", async () => {
    const onChange = jest.fn();
    render(<Harness rows={[row(), second()]} onChange={onChange} />);

    fireEvent.click(within(cards()[1]!).getByRole("button", { name: "수정" }));
    // The desktop modal fills its fields in a microtask.
    await act(async () => {});

    expect(screen.getByText("A통합1형 · 15일")).toBeInTheDocument();
    expect(screen.getByLabelText("서비스가격")).toHaveValue("2268000");
    expect(screen.getByLabelText("정부지원금")).toHaveValue("1800000");
    expect(screen.getByLabelText("본인부담금")).toHaveValue("468000");

    fireEvent.change(screen.getByLabelText("정부지원금"), { target: { value: "1700000" } });
    fireEvent.change(screen.getByLabelText("본인부담금"), { target: { value: "568000" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await act(async () => {});

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(
      [row(), row({ type: "A통합1형", duration: 15, fullPrice: "2268000", grant: "1700000", actualPrice: "568000" })],
      1,
    );
    expect(amountsOf(cards()[0]!)).toEqual(["1,512,000원", "1,203,000원", "309,000원"]);
    expect(amountsOf(cards()[1]!)).toEqual(["2,268,000원", "1,700,000원", "568,000원"]);
  });
});
