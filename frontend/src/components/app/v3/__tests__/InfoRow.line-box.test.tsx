import { render } from "@testing-library/react";

import { InfoRow } from "../InfoRow";

const LINE = "leading-[calc(20px*var(--glint-ui-scale,1))]";
const SLOT = "h-[calc(20px*var(--glint-ui-scale,1))]";

function valueOf(container: HTMLElement) {
  return container.querySelector('[data-component="x_row_value"]') as HTMLElement;
}

describe("InfoRow fixed line box", () => {
  it("keeps the natural line box unless asked", () => {
    const { container } = render(<InfoRow data-component="x_row" label="주소" value="서울" />);
    expect(valueOf(container).className).not.toContain("leading-[");
  });

  it("gives loaded and loading values the same explicit line, and the skeleton slot one full line", () => {
    const loaded = render(<InfoRow data-component="x_row" label="주소" value="서울" lineBox="fixed" />);
    const loadedValue = valueOf(loaded.container);
    expect(loadedValue).toHaveClass(LINE);
    expect(loadedValue.className).toContain("[overflow-wrap:anywhere]");
    expect(loadedValue.querySelector('[data-slot="skeleton"]')).toBeNull();
    loaded.unmount();

    const loading = render(<InfoRow data-component="x_row" label="주소" value="서울" loading skeletonClassName="w-[78%]" />);
    const loadingValue = valueOf(loading.container);
    expect(loadingValue).toHaveClass(LINE);
    const slot = loadingValue.firstElementChild as HTMLElement;
    expect(slot).toHaveClass(SLOT);
    const bar = slot.querySelector('[data-slot="skeleton"]') as HTMLElement;
    expect(bar.tagName).toBe("SPAN");
    expect(bar).toHaveClass("w-[78%]");
    expect(loadingValue).not.toHaveTextContent("서울");
  });

  it("uses the compact line box for compact rows", () => {
    const { container } = render(<InfoRow data-component="x_row" label="a" value="b" size="compact" lineBox="fixed" />);
    expect(valueOf(container)).toHaveClass("leading-[calc(16px*var(--glint-ui-scale,1))]");
  });

  it("gives loaded and loading values the same fixed-height box for the requested line count", () => {
    const box = "h-[calc(40px*var(--glint-ui-scale,1))]";
    const loaded = render(<InfoRow data-component="x_row" label="주소" value="서울" lineBox="fixed" lines={2} />);
    expect(valueOf(loaded.container)).toHaveClass(box, "overflow-y-auto");
    loaded.unmount();

    const loading = render(<InfoRow data-component="x_row" label="주소" value="서울" lineBox="fixed" lines={2} loading />);
    const loadingValue = valueOf(loading.container);
    expect(loadingValue).toHaveClass(box);
    expect(loadingValue.firstElementChild).toHaveClass(SLOT);
  });

  it("keeps a one-line box by default so single-line rows do not change height", () => {
    const { container } = render(<InfoRow data-component="x_row" label="a" value="b" lineBox="fixed" />);
    expect(valueOf(container)).toHaveClass(SLOT);
  });

  it("makes an overflowing value a focusable, named scroll region and keeps the full text", () => {
    const address = "서울특별시 강남구 테헤란로 123 101동 1001호 매우 긴 주소가 세 줄 이상으로 이어지는 경우";
    const heights = jest.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(60);
    const client = jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    try {
      const { container } = render(<InfoRow data-component="x_row" label="주소" value={address} lineBox="fixed" lines={2} />);
      const value = valueOf(container);
      expect(value).toHaveTextContent(address);
      expect(value).toHaveAttribute("tabindex", "0");
      expect(value).toHaveAttribute("role", "group");
      expect(value).toHaveAttribute("aria-label", "주소");
    } finally {
      heights.mockRestore();
      client.mockRestore();
    }
  });

  it("does not add a tab stop when the value fits, or while loading", () => {
    const fits = render(<InfoRow data-component="x_row" label="주소" value="서울" lineBox="fixed" lines={2} />);
    expect(valueOf(fits.container)).not.toHaveAttribute("tabindex");
    fits.unmount();

    const heights = jest.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(60);
    const client = jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    try {
      const loading = render(<InfoRow data-component="x_row" label="주소" value="서울" lineBox="fixed" lines={2} loading />);
      expect(valueOf(loading.container)).not.toHaveAttribute("tabindex");
    } finally {
      heights.mockRestore();
      client.mockRestore();
    }
  });

  it("derives the skeleton identifier from the value slot so rows with distinct bases never collide", () => {
    const { container } = render(
      <>
        <InfoRow data-component="x_row-1" label="a" value="1" loading />
        <InfoRow data-component="x_row-2" label="b" value="2" loading />
        <InfoRow data-component="x_row-3" label="c" value="3" loading />
      </>,
    );
    const ids = Array.from(container.querySelectorAll("[data-component$='_skeleton']")).map((node) => node.getAttribute("data-component"));
    expect(ids).toEqual(["x_row-1_value_skeleton", "x_row-2_value_skeleton", "x_row-3_value_skeleton"]);
    expect(new Set(ids).size).toBe(3);
  });
});
