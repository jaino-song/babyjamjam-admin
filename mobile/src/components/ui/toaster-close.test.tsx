import { act, render, screen } from "@testing-library/react";

import { useToast } from "@/hooks/use-toast";

import { ToastAction, Toaster } from "./toaster";

jest.mock("@/hooks/use-toast", () => ({ useToast: jest.fn() }));
const mockUseToast = jest.mocked(useToast);

it("defaults to a 32px close button with a 44px touch area and preserves the compact opt-in", () => {
  const dismiss = jest.fn();
  mockUseToast.mockReturnValue({ toasts: [{ id: "test", title: "알림" }], dismiss, toast: jest.fn() });
  const { rerender } = render(<Toaster />);
  const button = screen.getByRole("button", { name: "알림 닫기" });
  expect(button).toHaveAttribute("data-slot", "toast-close");
  expect(button).toHaveClass("absolute", "-right-3", "-top-3", "h-8", "w-8", "after:absolute", "after:-inset-1.5", "after:content-['']", "opacity-0", "group-hover:opacity-100", "bg-v3-dark", "text-white");
  act(() => button.click());
  expect(dismiss).toHaveBeenCalledWith("test");
  rerender(<Toaster closeSize="compact" />);
  expect(button.className).toBe("absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-v3-dark text-white opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-[#9cc3ff] group-hover:opacity-100");
});

const closeSizes = [
  ["touch", "absolute flex items-center justify-center rounded-full border border-white/20 bg-v3-dark text-white opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-[#9cc3ff] group-hover:opacity-100 -right-3 -top-3 h-8 w-8 after:absolute after:-inset-1.5 after:content-['']"],
  ["compact", "absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-v3-dark text-white opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-[#9cc3ff] group-hover:opacity-100"],
] as const;
const barTones = [
  ["default", null, null],
  ["success", "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white bg-green-500", "lucide lucide-check h-3.5 w-3.5"],
  ["destructive", "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white bg-red-500", "text-sm font-bold leading-none"],
] as const;

describe.each(closeSizes)("default bar with %s close", (closeSize, closeClasses) => {
  describe.each(barTones)("%s tone", (variant, discClasses, glyphClasses) => {
    it.each([true, false])("preserves every element's classes with a title present = %s", (hasTitle) => {
      mockUseToast.mockReturnValue({
        toasts: [{
          id: "bar",
          variant,
          title: hasTitle ? "저장 완료" : undefined,
          description: "기록이 저장되었습니다.",
          action: <ToastAction>기록 보기</ToastAction>,
        }],
        dismiss: jest.fn(),
        toast: jest.fn(),
      });

      render(<Toaster closeSize={closeSize} />);

      const viewport = screen.getByRole("status");
      const description = screen.getByText("기록이 저장되었습니다.");
      const content = description.parentElement;
      const bar = content?.parentElement;
      const icon = bar?.querySelector('[data-slot="toast-icon"]');
      const close = screen.getByRole("button", { name: "알림 닫기" });
      const action = screen.getByRole("button", { name: "기록 보기" });
      expect(viewport.className).toBe(
        "fixed bottom-[calc(env(safe-area-inset-bottom)+5.75rem)] left-1/2 w-[calc(100vw-32px)] max-w-[360px] -translate-x-1/2 z-[1000] pointer-events-none flex flex-col-reverse gap-2",
      );
      expect(bar?.className).toBe(
        "group pointer-events-auto relative flex items-center gap-3 rounded-[14px] bg-v3-dark px-4 py-[13px] text-white shadow-[0_8px_24px_rgba(15,28,51,0.28)] transition-all duration-300 animate-in slide-in-from-bottom-2 fade-in-0",
      );
      expect(icon?.className ?? null).toBe(discClasses);
      expect(icon?.firstElementChild?.getAttribute("class") ?? null).toBe(glyphClasses);
      expect(content?.className).toBe("grid min-w-0 flex-1 gap-0.5 break-keep");
      expect(description.className).toBe("text-[13px] leading-snug text-white/75");
      expect(content?.childElementCount).toBe(hasTitle ? 2 : 1);
      if (hasTitle) {
        expect(screen.getByText("저장 완료").className).toBe("text-[14.5px] font-semibold leading-snug");
      }
      expect(close.className).toBe(closeClasses);
      expect(close.querySelector("svg")?.getAttribute("class")).toBe("lucide lucide-x h-3.5 w-3.5");
      expect(action.className).toBe(
        "-my-2 -mr-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-2 text-sm font-semibold text-[#9cc3ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9cc3ff]",
      );
    });
  });
});
