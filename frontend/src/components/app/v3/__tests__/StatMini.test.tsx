import { fireEvent, render, screen } from "@testing-library/react";

import { StatMini } from "../StatMini";

function TestIcon({ className }: { className?: string }) {
  return <svg aria-label="stat icon" className={className} />;
}

const DEFAULT_MIN_HEIGHT = "min-h-[calc(85px*var(--glint-ui-scale,1))]";
const SQUARE_MIN_HEIGHT = "min-h-[calc(96px*var(--glint-ui-scale,1))]";
const DESKTOP_MIN_HEIGHT = "min-[961px]:min-h-[calc(85px*var(--glint-ui-scale,1))]";
const ICON_HEIGHT = "!h-[calc(24px*var(--glint-ui-scale,1))]";
const ICON_WIDTH = "!w-[calc(24px*var(--glint-ui-scale,1))]";

function getStatMini(dataComponent: string): HTMLElement {
  const element = document.querySelector(`[data-component="${dataComponent}"]`);

  if (!(element instanceof HTMLElement)) {
    throw new Error(`StatMini ${dataComponent} was not rendered`);
  }

  return element;
}

describe("StatMini", () => {
  it("keeps default regular and interactive cards at the same responsive height", () => {
    const handleClick = jest.fn();

    render(
      <>
        <StatMini
          data-component="desktop_test_regular"
          icon={TestIcon}
          value={12}
          counter="건"
          label="진행 계약"
        />
        <StatMini
          data-component="desktop_test_interactive"
          icon={TestIcon}
          value={12}
          counter="건"
          label="전자문서 처리중"
          interactive
          onClick={handleClick}
        />
      </>,
    );

    const regular = getStatMini("desktop_test_regular");
    const interactive = screen.getByRole("button", { name: "전자문서 처리중" });

    for (const card of [regular, interactive]) {
      expect(card).toHaveClass(
        "h-auto",
        DEFAULT_MIN_HEIGHT,
        "whitespace-normal",
        "rounded-[20px]",
      );
      expect(card).toHaveAttribute("data-slot", "stat-mini");
      expect(card.querySelector('[data-slot="stat-mini-content"]')).toBeInTheDocument();
      expect(card.querySelector('[data-slot="stat-mini-icon"]')).toHaveClass("shrink-0");
    }

    expect(interactive).not.toHaveClass("h-10", "whitespace-nowrap");
    expect(interactive).toHaveClass("focus-visible:ring-2", "focus-visible:ring-offset-2");
    expect(interactive).not.toHaveClass("transition-all");
    expect(interactive).toHaveClass("transition-[background-color,color,box-shadow,opacity,transform]", "btn-press");
    expect(interactive).toHaveAttribute("data-slot", "stat-mini");

    fireEvent.click(interactive);
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it("keeps responsive-square geometry across regular and interactive variants", () => {
    render(
      <>
        <StatMini
          data-component="desktop_test_square_regular"
          icon={TestIcon}
          value={4}
          label="전체"
          density="responsive-square"
        />
        <StatMini
          data-component="desktop_test_square_interactive"
          icon={TestIcon}
          value={4}
          label="전체"
          density="responsive-square"
          interactive
        />
      </>,
    );

    for (const dataComponent of ["desktop_test_square_regular", "desktop_test_square_interactive"]) {
      const card = getStatMini(dataComponent);

      expect(card).toHaveClass("aspect-square", SQUARE_MIN_HEIGHT, DESKTOP_MIN_HEIGHT, "h-auto");
    }
  });

  it("keeps the same card, icon and label when only the count is pending", () => {
    const card = (isLoading: boolean) => (
      <StatMini data-component="desktop_test_pending-count" icon={TestIcon}
        value={12} label="진행 계약" counter="건" marker="실패 1" isLoading={isLoading} />
    );
    const { rerender } = render(card(true));
    const root = getStatMini("desktop_test_pending-count");
    expect(root).not.toHaveClass("transition-[background-color,color,box-shadow,opacity,transform]");
    const icon = screen.getByLabelText("stat icon");
    const label = screen.getByText("진행 계약");
    const counter = screen.getByText("건");
    expect(counter).toHaveAttribute("data-slot", "stat-mini-counter");
    expect(counter).toBeVisible();
    expect(root.querySelector('[data-slot="stat-mini-value"]')).toHaveClass("skeleton-base");
    expect(root).not.toHaveTextContent(/12|실패 1/);
    rerender(card(false));
    expect(getStatMini("desktop_test_pending-count")).toBe(root);
    expect(screen.getByLabelText("stat icon")).toBe(icon);
    expect(screen.getByText("진행 계약")).toBe(label);
    expect(screen.getByText("건")).toBe(counter);
    expect(root).toHaveTextContent("12건");
    expect(root).toHaveTextContent("실패 1");
  });

  it("sizes the pending value row with the same typography element as the resolved value", () => {
    const valueRowSelector = '[data-slot="stat-mini-value-row"]';
    const valueSelector = '[data-slot="stat-mini-value"]';
    const card = (isLoading: boolean) => (
      <StatMini icon={TestIcon} value={12} label="진행 계약" isLoading={isLoading} />
    );
    const { container, rerender } = render(card(true));
    const row = container.querySelector(valueRowSelector);
    const line = row?.querySelector("p");
    const skeleton = row?.querySelector(valueSelector);

    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line).toHaveClass("invisible", "text-[calc(24px*var(--glint-ui-scale,1))]", "leading-[calc(36px*var(--glint-ui-scale,1))]");
    expect(line?.textContent).toBe("\u00A0");
    expect(skeleton).toHaveClass("skeleton-base", "absolute");

    rerender(card(false));

    expect(container.querySelector(valueRowSelector)).toBe(row);
    expect(row?.querySelector(valueSelector)).toBe(line);
    expect(line).toHaveClass("text-[calc(24px*var(--glint-ui-scale,1))]", "leading-[calc(36px*var(--glint-ui-scale,1))]", "break-words");
    expect(line).not.toHaveAttribute("aria-hidden");
    expect(line).toBeVisible();
    expect(line).toHaveTextContent("12");
    expect(skeleton).not.toBeInTheDocument();
  });

  it("keeps the value slot at exactly the skeleton width, anchored to the suffix, so the suffix never moves even for a figure wider than the skeleton", () => {
    const slotSelector = '[data-slot="stat-mini-value-slot"]';
    const FIXED_WIDTH = ["flex", "w-[calc(48px*var(--glint-ui-scale,1))]", "shrink-0", "justify-end"] as const;
    const card = (value: string | number, isLoading = false) => (
      <StatMini icon={TestIcon} value={value} label="진행 계약" counter="건" isLoading={isLoading} />
    );
    const { container, rerender } = render(card(0, true));
    const slot = container.querySelector(slotSelector);
    const counter = container.querySelector('[data-slot="stat-mini-counter"]');

    expect(slot).toHaveClass(...FIXED_WIDTH);
    // The slot has one width in every state: it can neither narrow nor grow with the figure.
    expect(slot).not.toHaveClass("min-w-0", "min-w-[calc(48px*var(--glint-ui-scale,1))]", "text-right");

    // 1234 measures 57px in the project font at scale 1, wider than the 48px skeleton; the longer figures are wider still.
    for (const value of [0, 39, 1234, "12,345", "1,234,567"]) {
      rerender(card(value));
      expect(container.querySelector(slotSelector)).toBe(slot);
      expect(container.querySelector('[data-slot="stat-mini-counter"]')).toBe(counter);
      expect(slot).toHaveClass(...FIXED_WIDTH);
      expect(slot).not.toHaveClass("min-w-0", "min-w-[calc(48px*var(--glint-ui-scale,1))]", "text-right");
      // The figure keeps its slot width instead of growing it, stays on one line, and is never cut (its size shrinks to fit).
      const figure = screen.getByText(String(value));
      expect(figure).toHaveAttribute("data-slot", "stat-mini-value");
      expect(figure).toHaveClass("shrink-0", "whitespace-nowrap");
      expect(figure.parentElement).toBe(slot);
      expect(slot).not.toHaveClass("overflow-hidden", "truncate");
      expect(figure).not.toHaveClass("overflow-hidden", "truncate", "text-ellipsis");
      expect(figure).toBeVisible();
      expect(figure).not.toHaveAttribute("aria-hidden");
    }
    expect(counter).toHaveTextContent("건");
  });

  it("shrinks a wide figure by display length so the whole number fits the fixed slot, clear of the icon, with the suffix unmoved", () => {
    // Width in px of each figure in Pretendard Bold at 24px, scale 1 (HarfBuzz); the slot is 48px, right-anchored to the suffix.
    // Repeated widest digits (0 is about 15.84px each, 9 is 15.44px; comma 6.98px) are the worst case for the width estimate.
    // Integer-like keys iterate first in ascending order: 0, 39, 1234, 4000, then the comma and long figures.
    const MEASURED_WIDTH_AT_24PX: Record<string, number> = {
      "0": 14.25,
      "39": 28.5,
      "1234": 57,
      "4000": 63.3,
      "1,234,567": 113.7,
      "9999999999": 154.4,
      "9,999,999,999": 154.4 + 3 * 6.98,
    };
    const SLOT_WIDTH = 48;
    const card = (value: string | number, isLoading = false) => (
      <StatMini icon={TestIcon} value={value} label="진행 계약" counter="건" isLoading={isLoading} />
    );
    const { container, rerender } = render(card(0, true));
    const slot = container.querySelector('[data-slot="stat-mini-value-slot"]');
    const counter = container.querySelector('[data-slot="stat-mini-counter"]');
    const pending = container.querySelector('[data-slot="stat-mini-value-row"] p') as HTMLElement;
    // Pending keeps the full-size placeholder line.
    expect(pending.style.getPropertyValue("--stat-mini-value-fit")).toBe("");

    const fits: number[] = [];
    for (const [text, width] of Object.entries(MEASURED_WIDTH_AT_24PX)) {
      rerender(card(text));
      const figure = screen.getByText(text);
      const fit = Number(figure.style.getPropertyValue("--stat-mini-value-fit"));

      expect(fit).toBeGreaterThan(0);
      expect(fit).toBeLessThanOrEqual(1);
      // Rendered width = measured width * fit; it must stay inside the slot, never reach into the icon.
      expect(width * fit).toBeLessThanOrEqual(SLOT_WIDTH);
      expect(figure).toHaveClass("text-[length:calc(24px*var(--stat-mini-value-fit,1)*var(--glint-ui-scale,1))]");
      expect(figure).toHaveClass("leading-[calc(36px*var(--glint-ui-scale,1))]", "shrink-0", "whitespace-nowrap");
      expect(figure).toBeVisible();
      expect(figure).not.toHaveAttribute("aria-hidden");
      expect(figure).toHaveTextContent(text);
      // Slot and suffix are the same nodes with the same fixed geometry for every figure.
      expect(container.querySelector('[data-slot="stat-mini-value-slot"]')).toBe(slot);
      expect(container.querySelector('[data-slot="stat-mini-counter"]')).toBe(counter);
      expect(slot).toHaveClass("flex", "w-[calc(48px*var(--glint-ui-scale,1))]", "shrink-0", "justify-end");
      fits.push(fit);
    }

    // Figures that already fit keep the full size; wider ones shrink monotonically with display length.
    expect(fits[0]).toBe(1);
    expect(fits[1]).toBe(1);
    expect(fits[2]).toBeLessThan(1);
    expect(fits[3]).toBeLessThan(1);
    expect(fits[3]).toBeLessThanOrEqual(fits[2]);
    expect(fits[4]).toBeLessThan(fits[3]);
    expect(fits[5]).toBeLessThan(fits[4]);
  });

  it("keeps the previous loading width when there is no suffix", () => {
    const { container, rerender } = render(<StatMini icon={TestIcon} value={12} label="진행 계약" isLoading />);
    const slot = container.querySelector('[data-slot="stat-mini-value-slot"]');
    expect(slot).toHaveClass("w-[calc(48px*var(--glint-ui-scale,1))]");
    expect(slot).not.toHaveClass("text-right");
    rerender(<StatMini icon={TestIcon} value={12} label="진행 계약" />);
    expect(slot).toHaveClass("min-w-0");
    expect(slot).not.toHaveClass("text-right", "w-[calc(48px*var(--glint-ui-scale,1))]");
  });

  it("keeps loaded icons at the shared scale in every density and interaction mode", () => {
    render(
      <>
        <StatMini
          data-component="desktop_test_icon_default_regular"
          icon={TestIcon}
          value={12}
          label="진행 계약"
        />
        <StatMini
          data-component="desktop_test_icon_default_interactive"
          icon={TestIcon}
          value={12}
          label="전자문서 처리중"
          interactive
        />
        <StatMini
          data-component="desktop_test_icon_square_regular"
          icon={TestIcon}
          value={12}
          label="진행 계약"
          density="responsive-square"
        />
        <StatMini
          data-component="desktop_test_icon_square_interactive"
          icon={TestIcon}
          value={12}
          label="전자문서 처리중"
          density="responsive-square"
          interactive
        />
      </>,
    );

    for (const dataComponent of [
      "desktop_test_icon_default_regular",
      "desktop_test_icon_default_interactive",
      "desktop_test_icon_square_regular",
      "desktop_test_icon_square_interactive",
    ]) {
      const card = getStatMini(dataComponent);
      const iconSlot = card.querySelector('[data-slot="stat-mini-icon"]');
      const icon = iconSlot?.querySelector('svg[aria-label="stat icon"]');

      expect(iconSlot).toHaveAttribute("data-slot", "stat-mini-icon");
      expect(icon).toHaveClass(ICON_HEIGHT, ICON_WIDTH);
    }
  });

  it("keeps the real icons at the shared scale while regular and interactive cards load", () => {
    render(
      <>
        <StatMini
          data-component="desktop_test_loading_default_regular"
          icon={TestIcon}
          value={12}
          label="진행 계약"
          isLoading
        />
        <StatMini
          data-component="desktop_test_loading_default_interactive"
          icon={TestIcon}
          value={12}
          label="전자문서 처리중"
          isLoading
          interactive
        />
        <StatMini
          data-component="desktop_test_loading_square_regular"
          icon={TestIcon}
          value={12}
          label="진행 계약"
          isLoading
          density="responsive-square"
        />
        <StatMini
          data-component="desktop_test_loading_square_interactive"
          icon={TestIcon}
          value={12}
          label="전자문서 처리중"
          isLoading
          density="responsive-square"
          interactive
        />
      </>,
    );

    for (const dataComponent of [
      "desktop_test_loading_default_regular",
      "desktop_test_loading_default_interactive",
      "desktop_test_loading_square_regular",
      "desktop_test_loading_square_interactive",
    ]) {
      const card = getStatMini(dataComponent);
      const iconSlot = card.querySelector('[data-slot="stat-mini-icon"]');
      const icon = iconSlot?.querySelector('svg[aria-label="stat icon"]');

      expect(iconSlot).toHaveAttribute("data-slot", "stat-mini-icon");
      expect(icon).toHaveClass(ICON_HEIGHT, ICON_WIDTH);
    }
  });

  it("keeps loading and long content inside the density-aware hit target", () => {
    const longValue = "12345678901234567890";
    const longLabel = "전자문서 처리중인 작업을 확인할 수 있습니다";

    render(
      <>
        <StatMini
          data-component="desktop_test_loaded"
          icon={TestIcon}
          value={longValue}
          label={longLabel}
        />
        <StatMini
          data-component="desktop_test_loading"
          icon={TestIcon}
          value={longValue}
          label={longLabel}
          isLoading
          interactive
        />
      </>,
    );

    const loaded = getStatMini("desktop_test_loaded");
    const loading = screen.getByRole("button", { name: longLabel });

    for (const card of [loaded, loading]) {
      expect(card).toHaveClass("h-auto", DEFAULT_MIN_HEIGHT, "whitespace-normal");
      expect(card.querySelector('[data-slot="stat-mini-icon"]')).toBeInTheDocument();
      expect(card.querySelector('[data-slot="stat-mini-content"]')).toHaveClass("min-w-0");
    }

    expect(loaded.querySelector('[data-slot="stat-mini-value"]')).toHaveClass("min-w-0", "break-words");
    expect(loaded.querySelector('[data-slot="stat-mini-label"]')).toHaveClass("break-words");
    expect(loaded).toHaveTextContent(`${longValue}${longLabel}`);
    expect(loading.querySelector('[data-slot="stat-mini-value"]')).toBeInTheDocument();
    expect(loading.querySelector('[data-slot="stat-mini-label"]')).toBeInTheDocument();
    expect(loading.querySelector('[data-slot="stat-mini-value"]')).toHaveClass("skeleton-base");
    expect(loading.querySelector('[data-slot="stat-mini-label"]')).toHaveTextContent(longLabel);
  });
});
