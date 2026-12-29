import { fireEvent, render, screen } from "@testing-library/react";

import { ClientVoucherYearSelect } from "../ClientVoucherYearSelect";

let mockLocale: "ko" | "en" = "ko";
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => mockLocale }));

beforeEach(() => {
  mockLocale = "ko";
});

const BASE = "desktop_clients-form_voucher-year";

function renderSelect(props: Partial<React.ComponentProps<typeof ClientVoucherYearSelect>> = {}) {
  const onValueChange = jest.fn();
  const onRetry = jest.fn();
  const view = render(
    <div>
      <label htmlFor="voucher-year">바우처 연도</label>
      <ClientVoucherYearSelect
        id="voucher-year"
        data-component={BASE}
        years={undefined}
        resolvedYear={2027}
        confirmedYear={null}
        onValueChange={onValueChange}
        onRetry={onRetry}
        {...props}
      />
    </div>,
  );
  const rerender = (next: Partial<React.ComponentProps<typeof ClientVoucherYearSelect>>) =>
    view.rerender(
      <div>
        <label htmlFor="voucher-year">바우처 연도</label>
        <ClientVoucherYearSelect
          id="voucher-year"
          data-component={BASE}
          years={undefined}
          resolvedYear={2027}
          confirmedYear={null}
          onValueChange={onValueChange}
          onRetry={onRetry}
          {...props}
          {...next}
        />
      </div>,
    );
  return { onValueChange, onRetry, rerender };
}

const optionValues = (select: HTMLSelectElement) => Array.from(select.options).map((option) => option.value);

describe("ClientVoucherYearSelect loading presentation", () => {
  it("masks a year that is only derived and keeps the control locked and empty-free until the list arrives", () => {
    const { onValueChange, rerender } = renderSelect({ resolvedYear: 2027 });
    const select = screen.getByLabelText("바우처 연도") as HTMLSelectElement;
    const frame = select.closest(`[data-component="${BASE}_value-frame"]`) as HTMLElement;

    expect(select).toBeDisabled();
    expect(select).toHaveAttribute("aria-busy", "true");
    expect(optionValues(select)).toEqual([]);
    expect(select.value).toBe("");
    expect(frame.querySelector(`[data-component="${BASE}_value-frame_value-skeleton"]`)).toHaveAttribute("data-slot", "skeleton");
    expect(screen.queryByText("2027년")).not.toBeInTheDocument();

    fireEvent.click(select);
    expect(onValueChange).not.toHaveBeenCalled();

    rerender({ years: [2026, 2027] });
    const resolved = screen.getByLabelText("바우처 연도") as HTMLSelectElement;
    // Same DOM nodes: the frame persists from the first render through resolution.
    expect(resolved).toBe(select);
    expect(resolved.closest(`[data-component="${BASE}_value-frame"]`)).toBe(frame);
    expect(frame.querySelector(`[data-component="${BASE}_value-frame_value-skeleton"]`)).toBeNull();
    expect(resolved).toBeEnabled();
    expect(resolved).not.toHaveAttribute("aria-busy");
    expect(optionValues(resolved)).toEqual(["2026", "2027"]);
    expect(resolved.value).toBe("2027");
  });

  it("keeps a confirmed saved year visible while pending and never shows a stale default", () => {
    const { onValueChange, rerender } = renderSelect({ resolvedYear: 2027, confirmedYear: 2026 });
    const select = screen.getByLabelText("바우처 연도") as HTMLSelectElement;

    expect(select).toBeDisabled();
    expect(optionValues(select)).toEqual(["2026"]);
    expect(select.value).toBe("2026");
    expect(document.querySelector(`[data-component="${BASE}_value-frame_value-skeleton"]`)).toBeNull();
    fireEvent.click(select);
    expect(onValueChange).not.toHaveBeenCalled();

    rerender({ years: [2026, 2027], resolvedYear: 2026, confirmedYear: 2026 });
    expect(screen.getByLabelText("바우처 연도")).toBe(select);
    expect(optionValues(select)).toEqual(["2026", "2027"]);
    expect(select.value).toBe("2026");
    expect(select).toBeEnabled();
  });

  it("ends in an explicit failure with retry, keeps the saved year, and never opens an empty chooser", () => {
    const { onRetry, onValueChange, rerender } = renderSelect({ isError: true, confirmedYear: 2026, resolvedYear: 2026 });
    const select = screen.getByLabelText("바우처 연도") as HTMLSelectElement;

    expect(select).toBeDisabled();
    expect(select).not.toHaveAttribute("aria-busy");
    expect(optionValues(select)).toEqual(["2026"]);
    expect(document.querySelector(`[data-component="${BASE}_value-frame_value-skeleton"]`)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("바우처 연도를 불러오지 못했습니다");
    expect(onValueChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender({ isError: false, years: [2026, 2027], confirmedYear: 2026, resolvedYear: 2026 });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(select).toBeEnabled();
    expect(optionValues(select)).toEqual(["2026", "2027"]);
  });

  it("calls the change handler once for a permitted choice after the list has loaded", () => {
    const { onValueChange } = renderSelect({ years: [2026, 2027], resolvedYear: 2026, confirmedYear: 2026 });
    fireEvent.change(screen.getByLabelText("바우처 연도"), { target: { value: "2027" } });
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("2027");
  });

  it("keeps a saved year visible when the resolved list omits it", () => {
    const { rerender } = renderSelect({ resolvedYear: 2026, confirmedYear: 2026 });
    const select = screen.getByLabelText("바우처 연도") as HTMLSelectElement;
    expect(select.value).toBe("2026");

    rerender({ years: [2027], resolvedYear: 2026, confirmedYear: 2026 });
    expect(screen.getByLabelText("바우처 연도")).toBe(select);
    // Eligible years keep the server order; the omitted saved year is appended.
    expect(optionValues(select)).toEqual(["2027", "2026"]);
    expect(select.value).toBe("2026");
    expect(select).toBeEnabled();
  });

  it("preserves the newest-first order the API returns", () => {
    renderSelect({ years: [2027, 2026, 2025], resolvedYear: 2026, confirmedYear: 2026 });
    expect(optionValues(screen.getByLabelText("바우처 연도") as HTMLSelectElement)).toEqual(["2027", "2026", "2025"]);
  });

  it("renders the empty state in the English catalog under the en locale", () => {
    mockLocale = "en";
    renderSelect({ years: [], resolvedYear: 2027, confirmedYear: null });
    expect(screen.getByText("No eligible years")).toBeInTheDocument();
    expect(screen.queryByText("선택 가능한 연도가 없습니다")).not.toBeInTheDocument();
  });

  it("locks with an explicit empty state when no year is eligible", () => {
    const { onValueChange, rerender } = renderSelect({ years: [], resolvedYear: 2027, confirmedYear: null });
    const select = screen.getByLabelText("바우처 연도") as HTMLSelectElement;
    expect(select).toBeDisabled();
    expect(select).not.toHaveAttribute("aria-busy");
    expect(optionValues(select)).toEqual([""]);
    expect(select.value).toBe("");
    expect(screen.getByText("선택 가능한 연도가 없습니다")).toBeInTheDocument();
    fireEvent.click(select);
    expect(onValueChange).not.toHaveBeenCalled();

    rerender({ years: [], resolvedYear: 2026, confirmedYear: 2026 });
    expect(select).toBeDisabled();
    expect(optionValues(select)).toEqual(["2026"]);
    expect(select.value).toBe("2026");
  });

  it("keeps a caller lock after loading", () => {
    renderSelect({ years: [2026, 2027], resolvedYear: 2026, confirmedYear: 2026, disabled: true });
    expect(screen.getByLabelText("바우처 연도")).toBeDisabled();
  });

  it("annotates its frame parts and the error retry with component identity and slots from the first render", () => {
    const { rerender } = renderSelect();
    const frame = document.querySelector(`[data-component="${BASE}"]`) as HTMLElement;
    const valueFrame = document.querySelector(`[data-component="${BASE}_value-frame"]`) as HTMLElement;
    expect(frame).toHaveAttribute("data-slot", "voucher-year-frame");
    expect(frame).toHaveAttribute("data-source-component", "ClientVoucherYearSelect");
    expect(valueFrame).toHaveAttribute("data-slot", "voucher-year-value-frame");
    // Every part's path is its immediate owner's path plus one segment.
    expect(frame.parentElement).not.toHaveAttribute("data-component", BASE);
    expect(valueFrame.parentElement).toBe(frame);
    const wrap = valueFrame.querySelector(`[data-component="${BASE}_value-frame_select-wrap"]`) as HTMLElement;
    expect(wrap).not.toBeNull();
    const nativeSelect = screen.getByLabelText("바우처 연도");
    expect(nativeSelect).toHaveAttribute("data-component", `${BASE}_value-frame_select-wrap_select`);
    expect(nativeSelect.parentElement).toBe(wrap);
    expect(wrap.querySelector(`[data-component="${BASE}_value-frame_select-wrap_select-icon"]`)).not.toBeNull();
    expect(valueFrame.querySelector(`[data-component="${BASE}_value-frame_value-skeleton"]`)).not.toBeNull();

    rerender({ isError: true });
    const retry = screen.getByRole("button", { name: "다시 시도" });
    expect(retry).toHaveAttribute("data-component", `${BASE}_error_retry`);
    expect(retry).toHaveAttribute("data-slot", "retry");
    expect(document.querySelector(`[data-component="${BASE}_error"]`)?.parentElement).toBe(frame);
    expect(document.querySelector(`[data-component="${BASE}"]`)).toBe(frame);
  });
});
