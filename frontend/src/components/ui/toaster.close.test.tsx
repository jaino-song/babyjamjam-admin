import { fireEvent, render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

import { Toaster } from "./toaster";

jest.mock("next/navigation", () => ({ usePathname: jest.fn() }));
jest.mock("@/hooks/use-toast", () => ({ useToast: jest.fn() }));

const mockPathname = usePathname as jest.MockedFunction<() => string | null>;
const dismiss = jest.fn();
const compactClasses = "absolute right-2 top-2 rounded-md p-1 opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 group-hover:opacity-100";
const cardRadius = "rounded-[calc(var(--choice-toast-card-radius)*var(--glint-ui-scale,1))]";
const cardTones = [
  ["default", "bg-card border-v3-border text-v3-text"],
  ["success", "bg-status-success border-status-success-line text-status-success-fg"],
  ["destructive", "bg-status-danger border-status-danger-line text-status-danger-fg"],
] as const;
const closeSizes = [
  ["touch", "pr-12", "absolute rounded-md opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 group-hover:opacity-100 right-1 top-1 inline-flex items-center justify-center h-[calc(32px*var(--glint-ui-scale,1))] w-[calc(32px*var(--glint-ui-scale,1))] p-0 after:absolute after:left-1/2 after:top-1/2 after:h-[calc(44px*var(--glint-ui-touch-scale,1))] after:w-[calc(44px*var(--glint-ui-touch-scale,1))] after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']"],
  ["compact", "pr-8", "absolute rounded-md opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 group-hover:opacity-100 right-2 top-2 p-1"],
] as const;

beforeEach(() => {
  jest.clearAllMocks();
  mockPathname.mockReturnValue(null);
  jest.mocked(useToast).mockReturnValue({
    toasts: [{ id: "test-toast", title: "완료", description: "저장했습니다" }],
    dismiss,
    toast: jest.fn(),
  });
});

function expectTouch(close: HTMLElement) {
  expect(close).toHaveClass(
    "h-[calc(32px*var(--glint-ui-scale,1))]",
    "w-[calc(32px*var(--glint-ui-scale,1))]",
    "after:absolute", "after:left-1/2", "after:top-1/2",
    "after:h-[calc(44px*var(--glint-ui-touch-scale,1))]",
    "after:w-[calc(44px*var(--glint-ui-touch-scale,1))]",
    "after:-translate-x-1/2", "after:-translate-y-1/2", "after:content-['']",
    "absolute", "right-1", "top-1", "p-0",
    "opacity-0", "focus:opacity-100", "group-hover:opacity-100",
  );
  expect(close.parentElement).toHaveClass("pr-12");
  expect(close.querySelector("svg")).toHaveClass("h-4", "w-4");
}

function expectCompact(close: HTMLElement) {
  expect(close.className.split(" ").sort()).toEqual(compactClasses.split(" ").sort());
  expect(close.parentElement).toHaveClass("pr-8");
  expect(close.parentElement).not.toHaveClass("pr-12");
  expect(close.querySelector("svg")).toHaveClass("h-4", "w-4");
}

describe("Toaster close sizes", () => {
  it("defaults to touch without app-router context and dismisses the toast", () => {
    render(<Toaster />);
    const close = screen.getByRole("button", { name: "알림 닫기" });
    expectTouch(close);
    fireEvent.click(close);
    expect(dismiss).toHaveBeenCalledWith("test-toast");
  });

  it("supports explicit compact and touch sizes", () => {
    const { rerender } = render(<Toaster closeSize="compact" />);
    expectCompact(screen.getByRole("button", { name: "알림 닫기" }));

    rerender(<Toaster closeSize="touch" />);
    expectTouch(screen.getByRole("button", { name: "알림 닫기" }));
  });

  it.each(["/service-record-admin", "/service-record-admin/189", "/service-record-admin/189/history"])(
    "keeps the legacy close button on %s even when touch is requested", (pathname) => {
      mockPathname.mockReturnValue(pathname);
      render(<Toaster closeSize="touch" />);
      expectCompact(screen.getByRole("button", { name: "알림 닫기" }));
    },
  );

  it.each(["/clients", "/service-record-admin-tools", "/service-record/189", "/receipt/189"])(
    "uses touch on %s", (pathname) => {
      mockPathname.mockReturnValue(pathname);
      render(<Toaster />);
      expectTouch(screen.getByRole("button", { name: "알림 닫기" }));
    },
  );

  it("switches sizes when navigation changes the pathname", () => {
    mockPathname.mockReturnValue("/clients");
    const { rerender } = render(<Toaster />);
    expectTouch(screen.getByRole("button", { name: "알림 닫기" }));

    mockPathname.mockReturnValue("/service-record-admin/189");
    rerender(<Toaster />);
    expectCompact(screen.getByRole("button", { name: "알림 닫기" }));

    mockPathname.mockReturnValue("/clients");
    rerender(<Toaster />);
    expectTouch(screen.getByRole("button", { name: "알림 닫기" }));
  });
});

describe.each(closeSizes)("default card with %s close", (closeSize, padding, closeClasses) => {
  describe.each(cardTones)("%s tone", (variant, surface) => {
    it.each([true, false])("preserves every element's classes with a title present = %s", (hasTitle) => {
      jest.mocked(useToast).mockReturnValue({
        toasts: [{
          id: "card",
          variant,
          title: hasTitle ? "저장 완료" : undefined,
          description: "기록이 저장되었습니다.",
        }],
        dismiss,
        toast: jest.fn(),
      });

      render(<Toaster closeSize={closeSize} />);

      const viewport = screen.getByRole("status");
      const description = screen.getByText("기록이 저장되었습니다.");
      const content = description.parentElement;
      const card = content?.parentElement;
      const close = screen.getByRole("button", { name: "알림 닫기" });
      expect(viewport.className).toBe(
        "fixed bottom-6 right-6 w-[calc(100vw-48px)] max-w-[calc(420px*var(--glint-ui-scale,1))] z-[1000] pointer-events-none flex flex-col gap-2",
      );
      expect(card?.className.replace(cardRadius, "rounded-lg")).toBe(
        `group pointer-events-auto relative flex items-center justify-between gap-4 rounded-lg border p-4 shadow-lg transition-all duration-300 ${padding} animate-in slide-in-from-bottom-2 fade-in-0 ${surface}`,
      );
      expect(content?.className).toBe("grid gap-1");
      expect(description.className).toBe("text-sm opacity-90");
      expect(content?.childElementCount).toBe(hasTitle ? 2 : 1);
      if (hasTitle) {
        expect(screen.getByText("저장 완료").className).toBe("text-sm font-semibold");
      }
      expect(close.className).toBe(closeClasses);
      expect(close.querySelector("svg")?.getAttribute("class")).toBe("lucide lucide-x h-4 w-4");
    });

    it("emits the setting-backed radius and merges it like rounded-lg", () => {
      jest.mocked(useToast).mockReturnValue({
        toasts: [{ id: "card", variant, description: "기록이 저장되었습니다." }],
        dismiss,
        toast: jest.fn(),
      });
      render(<Toaster closeSize={closeSize} />);

      const card = screen.getByRole("status").firstElementChild;
      const followingClasses = [
        "border p-4 shadow-lg transition-all duration-300",
        padding,
        "animate-in slide-in-from-bottom-2 fade-in-0",
        surface,
      ];
      expect(cn("rounded-lg", ...followingClasses)).toBe(`rounded-lg ${followingClasses.join(" ")}`);
      expect(cn(cardRadius, ...followingClasses)).toBe(`${cardRadius} ${followingClasses.join(" ")}`);
      expect(cn("rounded-lg", "rounded-none")).toBe("rounded-none");
      expect(cn(cardRadius, "rounded-none")).toBe("rounded-none");
      expect(card).toHaveClass(cardRadius);
    });
  });
});
