import { act, fireEvent, render, screen, within } from "@testing-library/react";

import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

import { Toaster } from "./toaster";
import { setToasterLook } from "./toaster-look";

jest.mock("next/navigation", () => ({ usePathname: () => null }));
jest.mock("@/hooks/use-toast", () => ({ useToast: jest.fn() }));

afterEach(() => {
  act(() => setToasterLook(null));
});

it.each([
  ["default", null],
  ["success", "bg-green-500"],
  ["destructive", "bg-red-500"],
] as const)("renders a dark %s bar without an empty title", (variant, disc) => {
  const dismiss = jest.fn();
  const onAction = jest.fn();
  jest.mocked(useToast).mockReturnValue({
    toasts: [{
      id: "bar",
      description: "기록이 저장되었습니다.",
      variant,
      action: <button type="button" onClick={onAction}>기록 보기</button>,
    }],
    dismiss,
    toast: jest.fn(),
  });

  render(<Toaster />);
  const viewport = screen.getByRole("status");
  const viewportClasses = viewport.className;

  act(() => setToasterLook("bar"));

  expect(screen.getByRole("status")).toBe(viewport);
  expect(viewport.className).toBe(viewportClasses);
  expect(viewport).toHaveAttribute("data-slot", "toaster-viewport");
  expect(viewport).toHaveAttribute("aria-live", "polite");
  const bar = viewport.firstElementChild;
  expect(bar).toHaveAttribute("data-variant", variant);
  expect(bar).toHaveClass("bg-v3-dark");
  const description = within(viewport).getByText("기록이 저장되었습니다.");
  expect(description).toHaveAttribute("data-slot", "toast-description");
  expect(bar?.querySelector('[data-slot="toast-title"]')).toBeNull();
  expect(description.parentElement?.childElementCount).toBe(1);

  const icon = bar?.querySelector('[data-slot="toast-icon"]');
  if (disc) {
    expect(icon).toHaveClass(disc);
  } else {
    expect(icon).toBeNull();
  }

  const radius = "rounded-[calc(14px*var(--glint-ui-scale,1))]";
  const followingClasses = "bg-v3-dark px-[calc(16px*var(--glint-ui-scale,1))] py-[calc(13px*var(--glint-ui-scale,1))] text-white shadow-[0_8px_24px_rgba(15,28,51,0.28)] transition-all duration-300 animate-in slide-in-from-bottom-2 fade-in-0";
  const cardRadius = "rounded-[calc(var(--choice-toast-card-radius)*var(--glint-ui-scale,1))]";
  expect(bar?.className.split(radius)[1]?.trim()).toBe(followingClasses);
  expect(cn(radius, followingClasses)).toBe(`${radius} ${followingClasses}`);
  expect(cn("rounded-lg", followingClasses)).toBe(`rounded-lg ${followingClasses}`);
  expect(cn(cardRadius, followingClasses)).toBe(`${cardRadius} ${followingClasses}`);
  expect(cn(radius, "rounded-none")).toBe("rounded-none");

  fireEvent.click(screen.getByRole("button", { name: "기록 보기" }));
  expect(onAction).toHaveBeenCalledTimes(1);
  const close = screen.getByRole("button", { name: "알림 닫기" });
  expect(close).toHaveClass(
    "rounded-full",
    "after:h-[calc(44px*var(--glint-ui-touch-scale,1))]",
    "after:w-[calc(44px*var(--glint-ui-touch-scale,1))]",
  );
  fireEvent.click(close);
  expect(dismiss).toHaveBeenCalledWith("bar");
});

it("uses the compact bar close disc when requested", () => {
  jest.mocked(useToast).mockReturnValue({
    toasts: [{ id: "bar", title: "저장 완료" }],
    dismiss: jest.fn(),
    toast: jest.fn(),
  });
  setToasterLook("bar");

  render(<Toaster closeSize="compact" />);

  expect(screen.getByText("저장 완료")).toHaveClass("text-[length:calc(14.5px*var(--glint-ui-text-scale,1))]");
  const close = screen.getByRole("button", { name: "알림 닫기" });
  expect(close).toHaveClass(
    "rounded-full",
    "h-[calc(24px*var(--glint-ui-scale,1))]",
    "w-[calc(24px*var(--glint-ui-scale,1))]",
  );
  expect(close).not.toHaveClass("after:absolute");
});
