import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPortal } from "react-dom";
import { useState } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToastAction, Toaster } from "@/components/ui/toaster";
import { useToast } from "@/hooks/use-toast";

import {
  InfoCard,
  InfoRow,
  MobileDetailActions,
  MobileDetailSheet,
  MobileDetailStack,
} from "../detail-sheet";

jest.mock("@/hooks/use-toast", () => ({ useToast: jest.fn() }));

const DETAIL_PAGE_SELECTOR = '[data-slot="mobile-detail-stack-detail-page"]';
const SHEET_HANDLE_SELECTOR = '[data-slot="sheet-handle"]';
const SHEET_HEADER_SELECTOR = '[data-slot="sheet-header"]';

const originalPointerEvent = Object.getOwnPropertyDescriptor(
  globalThis,
  "PointerEvent",
);
const originalSetPointerCapture = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "setPointerCapture",
);
const originalReleasePointerCapture = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "releasePointerCapture",
);
const mockSetPointerCapture = jest.fn();

beforeAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: class PointerEventMock extends MouseEvent {
      readonly isPrimary: boolean;
      readonly pointerId: number;

      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.isPrimary = init.isPrimary ?? false;
        this.pointerId = init.pointerId ?? 0;
      }
    },
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    writable: true,
    value: mockSetPointerCapture,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
});

afterAll(() => {
  if (originalPointerEvent) {
    Object.defineProperty(globalThis, "PointerEvent", originalPointerEvent);
  } else {
    Reflect.deleteProperty(globalThis, "PointerEvent");
  }

  if (originalSetPointerCapture) {
    Object.defineProperty(
      HTMLElement.prototype,
      "setPointerCapture",
      originalSetPointerCapture,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
  }

  if (originalReleasePointerCapture) {
    Object.defineProperty(
      HTMLElement.prototype,
      "releasePointerCapture",
      originalReleasePointerCapture,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "releasePointerCapture");
  }
});

function renderOpenDetailSheet() {
  const onClose = jest.fn();
  const view = render(
    <MobileDetailSheet
      data-component="mobile_tests_detail-sheet"
      name="clients"
      sheetTitle="고명순"
      isOpen
      onClose={onClose}
      list={<div>목록</div>}
      detail={<div>상세</div>}
    />,
  );
  const detailPage = view.container.querySelector<HTMLElement>(
    DETAIL_PAGE_SELECTOR,
  );
  const handle = view.container.querySelector<HTMLElement>(
    SHEET_HANDLE_SELECTOR,
  );
  const header = view.container.querySelector<HTMLElement>(
    SHEET_HEADER_SELECTOR,
  );

  expect(detailPage).not.toBeNull();
  expect(handle).not.toBeNull();
  expect(header).not.toBeNull();
  jest.spyOn(detailPage as HTMLElement, "getBoundingClientRect").mockReturnValue({
    bottom: 600,
    height: 600,
    left: 0,
    right: 400,
    top: 0,
    width: 400,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });

  return {
    ...view,
    detailPage: detailPage as HTMLElement,
    handle: handle as HTMLElement,
    header: header as HTMLElement,
    onClose,
  };
}

describe("MobileDetailSheet", () => {
  it("moves focus inside, wraps Tab both ways, and restores the opener on close and reopen", async () => {
    function Screen() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button>배경 액션</button>
          <MobileDetailSheet
            data-component="mobile_tests_detail-sheet"
            name="prices"
            isOpen={open}
            onClose={() => setOpen(false)}
            sheetTitle="요금 상세"
            list={<button onClick={() => setOpen(true)}>요금 열기</button>}
            detail={<button>마지막 액션</button>}
          />
        </>
      );
    }
    const user = userEvent.setup();
    render(<Screen />);
    const opener = screen.getByRole("button", { name: "요금 열기" });
    const background = screen.getByRole("button", { name: "배경 액션" });
    await user.click(opener);
    const sheet = screen.getByRole("dialog", { name: "요금 상세" });
    const close = within(sheet).getByRole("button", { name: "상세 닫기" });
    const last = within(sheet).getByRole("button", { name: "마지막 액션" });
    expect(sheet).toHaveAttribute("aria-modal", "true");
    expect(close).toHaveFocus();
    expect(opener.closest("[inert]")).not.toBeNull();
    expect(background.closest("[inert]")).not.toBeNull();
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(opener).toHaveFocus();
    expect(background.closest("[inert]")).toBeNull();
    fireEvent.click(opener);
    expect(close).toHaveFocus();
    fireEvent.click(close);
    fireEvent.click(opener);
    await waitFor(() => expect(close).toHaveFocus());
    fireEvent.click(close);
    expect(opener).toHaveFocus();
  });

  it("lets a real portaled dropdown and nested dialog handle Escape before the sheet", async () => {
    const onSelect = jest.fn();
    const user = userEvent.setup();
    const onClose = jest.fn();
    const { container } = render(
      <MobileDetailSheet
        data-component="mobile_tests_detail-sheet"
        name="employees"
        sheetTitle="제공인력 상세"
        isOpen
        onClose={onClose}
        list={<button>제공인력 목록</button>}
        detail={
          <>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger>더 보기</DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem onSelect={onSelect}>수정</DropdownMenuItem>
                <DropdownMenuItem>삭제</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Dialog>
              <DialogTrigger>중첩 열기</DialogTrigger>
              <DialogContent>
                <DialogTitle>중첩 상세</DialogTitle>
                <DialogDescription>중첩 예시</DialogDescription>
                <button>중첩 액션</button>
              </DialogContent>
            </Dialog>
          </>
        }
      />,
    );
    const sheet = screen.getByRole("dialog", { name: "제공인력 상세" });
    const menuTrigger = within(sheet).getByRole("button", { name: "더 보기" });
    menuTrigger.focus();
    await user.keyboard("{ArrowDown}");
    const menu = await screen.findByRole("menu");
    expect(container).not.toContainElement(menu);
    expect(menu.closest("[inert]")).toBeNull();
    await user.keyboard("{Home}");
    expect(within(menu).getByRole("menuitem", { name: "수정" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(menuTrigger).toHaveFocus());
    await user.keyboard("{ArrowDown}{Escape}");
    await waitFor(() => expect(menuTrigger).toHaveFocus());
    expect(sheet).toBeVisible();

    const nestedTrigger = within(sheet).getByRole("button", { name: "중첩 열기" });
    await user.click(nestedTrigger);
    const nested = await screen.findByRole("dialog", { name: "중첩 상세" });
    expect(nested.closest("[inert]")).toBeNull();
    expect(nested).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(nestedTrigger).toHaveFocus());
    expect(screen.getByRole("dialog", { name: "제공인력 상세" })).toBe(sheet);
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("tabs through a body-portaled toast in both directions and restores the trigger after a swipe", async () => {
    const onToastClick = jest.fn();
    const dismiss = jest.fn();
    const toast = {
      id: "sheet-toast",
      title: "저장했어요",
      action: <ToastAction onClick={onToastClick}>실행 취소</ToastAction>,
    };
    const toastState = { toast: jest.fn(), dismiss };
    jest.mocked(useToast).mockReturnValue({ ...toastState, toasts: [{ ...toast, open: true }] });

    function Screen() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button>배경 액션</button>
          <MobileDetailSheet
            data-component="mobile_tests_detail-sheet"
            name="prices"
            isOpen={open}
            onClose={() => setOpen(false)}
            list={<button onClick={() => setOpen(true)}>요금 열기</button>}
            detail={<button>상세 액션</button>}
          />
          {open && createPortal(<Toaster />, document.body)}
        </>
      );
    }
    const user = userEvent.setup();
    const { container, rerender } = render(<Screen />);
    const opener = screen.getByRole("button", { name: "요금 열기" });
    const background = screen.getByRole("button", { name: "배경 액션" });
    await user.click(opener);
    const sheet = screen.getByRole("dialog");
    const sheetClose = within(sheet).getByRole("button", { name: "상세 닫기" });
    const sheetAction = within(sheet).getByRole("button", { name: "상세 액션" });
    const toastAction = screen.getByRole("button", { name: "실행 취소" });
    const toastClose = screen.getByRole("button", { name: "알림 닫기" });
    expect(container).not.toContainElement(toastClose);
    expect(background.closest("[inert]")).not.toBeNull();
    expect(toastAction.closest("[inert]")).toBeNull();
    expect(sheetClose).toHaveFocus();
    await user.tab();
    expect(sheetAction).toHaveFocus();
    await user.tab();
    expect(toastAction).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onToastClick).toHaveBeenCalledTimes(1);
    await user.tab();
    expect(toastClose).toHaveFocus();
    await user.tab();
    expect(sheetClose).toHaveFocus();
    await user.tab({ shift: true });
    expect(toastClose).toHaveFocus();
    await user.tab({ shift: true });
    expect(toastAction).toHaveFocus();
    await user.tab({ shift: true });
    expect(sheetAction).toHaveFocus();

    await user.tab();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(dismiss).toHaveBeenCalledTimes(2);
    expect(dismiss).toHaveBeenLastCalledWith(toast.id);
    jest.mocked(useToast).mockReturnValue({ ...toastState, toasts: [{ ...toast, open: false }] });
    rerender(<Screen />);
    await user.tab();
    expect(sheetClose).toHaveFocus();
    await user.tab({ shift: true });
    expect(sheetAction).toHaveFocus();

    const handle = container.querySelector(SHEET_HANDLE_SELECTOR)!;
    jest.spyOn(sheet, "getBoundingClientRect").mockReturnValue({ height: 600 } as DOMRect);
    fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, clientY: 0 });
    fireEvent.pointerMove(handle, { pointerId: 1, isPrimary: true, clientY: 200 });
    fireEvent.pointerUp(handle, { pointerId: 1, isPrimary: true, clientY: 200 });
    expect(opener).toHaveFocus();
  });

  it.each(["알림 닫기", "실행 취소"])("restores the last sheet control when the focused toast button is removed (%s)", async (label) => {
    const toastState = { toast: jest.fn(), dismiss: jest.fn() };
    const toast = {
      id: "sheet-toast",
      title: "저장했어요",
      action: <ToastAction>실행 취소</ToastAction>,
    };
    jest.mocked(useToast).mockReturnValue({ ...toastState, toasts: [{ ...toast, open: true }] });

    const view = (
      <MobileDetailSheet
        data-component="mobile_tests_detail-sheet"
        name="prices"
        isOpen
        onClose={jest.fn()}
        list={null}
        detail={<button>상세 액션</button>}
      />
    );
    const renderView = () => <>{view}{createPortal(<Toaster />, document.body)}</>;
    const { container, rerender } = render(renderView());
    const sheetAction = screen.getByRole("button", { name: "상세 액션" });
    const toastButton = screen.getByRole("button", { name: label });
    expect(container).not.toContainElement(toastButton);
    sheetAction.focus();
    toastButton.focus();
    expect(toastButton).toHaveFocus();

    jest.mocked(useToast).mockReturnValue({ ...toastState, toasts: [{ ...toast, open: false }] });
    rerender(renderView());
    expect(toastButton).toHaveFocus();

    jest.mocked(useToast).mockReturnValue({ ...toastState, toasts: [] });
    rerender(renderView());
    expect(toastButton).not.toBeInTheDocument();
    await waitFor(() => expect(sheetAction).toHaveFocus());
  });

  it("returns to the menu trigger when a menu action opens a portaled confirmation", async () => {
    function Screen() {
      const [confirming, setConfirming] = useState(false);
      return (
        <>
          <MobileDetailSheet
            data-component="mobile_tests_detail-sheet"
            name="employees"
            isOpen
            onClose={jest.fn()}
            list={null}
            detail={
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger>제공인력 옵션</DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem onSelect={() => setConfirming(true)}>삭제</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            }
          />
          <MobileTwoButtonModal
            data-component="mobile_tests_detail-sheet_confirm"
            open={confirming}
            title="삭제 확인"
            cancelLabel="취소"
            confirmLabel="삭제"
            onOpenChange={setConfirming}
            onCancel={() => setConfirming(false)}
            onConfirm={jest.fn()}
          />
        </>
      );
    }
    const user = userEvent.setup();
    render(<Screen />);
    const trigger = screen.getByRole("button", { name: "제공인력 옵션" });
    trigger.focus();
    await user.keyboard("{ArrowDown}{Home}{Enter}");
    const confirmation = await screen.findByRole("dialog", { name: "삭제 확인" });
    expect(confirmation.closest("[inert]")).toBeNull();
    expect(confirmation).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("closes only the top sheet and restores each sheet's own trigger", async () => {
    function Screen() {
      const [outerOpen, setOuterOpen] = useState(false);
      const [innerOpen, setInnerOpen] = useState(false);
      return (
        <MobileDetailSheet
          data-component="mobile_tests_detail-sheet"
          name="employees"
          sheetTitle="제공인력 상세"
          isOpen={outerOpen}
          onClose={() => setOuterOpen(false)}
          list={<button onClick={() => setOuterOpen(true)}>제공인력 열기</button>}
          detail={
            <MobileDetailSheet
              data-component="mobile_tests_detail-sheet_stack_detail-page_nested"
              name="employees"
              sheetTitle="수정 상세"
              isOpen={innerOpen}
              onClose={() => setInnerOpen(false)}
              list={<button onClick={() => setInnerOpen(true)}>수정 열기</button>}
              detail={<button>수정 완료</button>}
            />
          }
        />
      );
    }
    const user = userEvent.setup();
    render(<Screen />);
    const opener = screen.getByRole("button", { name: "제공인력 열기" });
    await user.click(opener);
    const parent = screen.getByRole("dialog", { name: "제공인력 상세" });
    const nestedTrigger = within(parent).getByRole("button", { name: "수정 열기" });
    await user.click(nestedTrigger);
    const nested = within(parent).getByRole("dialog", { name: "수정 상세" });
    expect(within(nested).getByRole("button", { name: "상세 닫기" })).toHaveFocus();
    expect(nestedTrigger.closest("[inert]")).not.toBeNull();
    await user.keyboard("{Escape}");
    expect(nested).toHaveAttribute("inert");
    expect(nestedTrigger).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(opener).toHaveFocus();
  });

  it("dims disabled detail actions and preserves enabled actions", () => {
    const css = readFileSync(join(__dirname, "../redesign.css"), "utf8");
    const disabledRule = css.match(/\.btn:disabled\s*\{[^}]+\}/)?.[0];
    expect(disabledRule).toBeDefined();
    const style = document.createElement("style");
    style.textContent = disabledRule!;
    document.head.append(style);
    try {
      const onClick = jest.fn();
      const { rerender } = render(
        <MobileDetailActions data-component="mobile_tests_actions" name="clients"
          actions={[{ label: "예약 확정", disabled: true, onClick }]} />,
      );
      const button = screen.getByRole("button", { name: "예약 확정" });
      expect(getComputedStyle(button).opacity).toBe("0.5");
      expect(getComputedStyle(button).cursor).toBe("not-allowed");
      fireEvent.click(button);
      expect(onClick).not.toHaveBeenCalled();
      rerender(
        <MobileDetailActions data-component="mobile_tests_actions" name="clients"
          actions={[{ label: "예약 확정", disabled: false, onClick }]} />,
      );
      expect(button).not.toBeDisabled();
      expect(getComputedStyle(button).opacity).not.toBe("0.5");
      fireEvent.click(button);
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      style.remove();
    }
  });

  it("restores the opener before hiding the focused detail subtree", () => {
    const props = {
      "data-component": "mobile_tests_detail-sheet",
      name: "clients",
      onClose: jest.fn(),
      list: <button>고객 열기</button>,
      detail: <button>상세 액션</button>,
    };
    const { rerender, container } = render(<MobileDetailSheet {...props} isOpen={false} />);
    const opener = screen.getByRole("button", { name: "고객 열기" });
    opener.focus();
    rerender(<MobileDetailSheet {...props} isOpen />);
    const close = container.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]')!;
    close.focus();
    expect(close).toHaveFocus();
    rerender(<MobileDetailSheet {...props} isOpen={false} />);
    expect(opener).toHaveFocus();
    expect(container.querySelector(DETAIL_PAGE_SELECTOR)).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(DETAIL_PAGE_SELECTOR)).toHaveAttribute("inert");
    rerender(<MobileDetailSheet {...props} isOpen />);
    expect(container.querySelector(DETAIL_PAGE_SELECTOR)).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "상세 액션" })).toBeInTheDocument();
  });

  it("blurs detail focus when the opener has unmounted", () => {
    const props = {
      "data-component": "mobile_tests_detail-sheet",
      name: "clients",
      onClose: jest.fn(),
      list: null,
      detail: <button>상세 액션</button>,
    };
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { rerender, container } = render(<MobileDetailSheet {...props} isOpen />);
    opener.remove();
    screen.getByRole("button", { name: "상세 액션" }).focus();
    rerender(<MobileDetailSheet {...props} isOpen={false} />);
    expect(container.querySelector(DETAIL_PAGE_SELECTOR)).not.toContainElement(document.activeElement as HTMLElement);
  });

  it("keeps the selected item title in the sheet header", () => {
    render(
      <MobileDetailSheet
        data-component="mobile_tests_detail-sheet"
        name="clients"
        sheetTitle="고명순"
        isOpen
        onClose={jest.fn()}
        list={<div>목록</div>}
        detail={<div>상세</div>}
      />,
    );

    expect(screen.getByText("고명순")).toHaveClass("sheet-title");
    expect(
      screen.getAllByRole("button", { name: "상세 닫기" })
        .find((button) => button.classList.contains("sheet-close")),
    ).toBeInTheDocument();
  });

  it("closes after dragging the handle beyond the distance threshold", () => {
    const { detailPage, handle, onClose } = renderOpenDetailSheet();
    mockSetPointerCapture.mockClear();

    fireEvent.pointerDown(handle, {
      clientX: 20,
      clientY: 0,
      isPrimary: true,
      pointerId: 1,
    });

    expect(mockSetPointerCapture).toHaveBeenCalledWith(1);

    fireEvent.pointerMove(handle, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerUp(handle, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(detailPage.style.transform).toBe("");
  });

  it("does not close from a drag when closing is disabled", () => {
    const onClose = jest.fn();
    const { container } = render(
      <MobileDetailStack
        data-component="mobile_tests_detail-stack"
        name="clients"
        isOpen
        onClose={onClose}
        closeDisabled
        list={<div>목록</div>}
      >
        <div>상세</div>
      </MobileDetailStack>,
    );
    const detailPage = container.querySelector<HTMLElement>(
      DETAIL_PAGE_SELECTOR,
    );
    const handle = container.querySelector<HTMLElement>(SHEET_HANDLE_SELECTOR);

    expect(detailPage).not.toBeNull();
    expect(handle).not.toBeNull();
    jest.spyOn(detailPage as HTMLElement, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(handle as HTMLElement, {
      clientX: 20,
      clientY: 0,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle as HTMLElement, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerUp(handle as HTMLElement, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });

    expect(detailPage).not.toHaveClass("sheet-dragging");
    expect(detailPage?.style.transform).toBe("");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("snaps back after a sub-threshold handle drag", () => {
    const { detailPage, handle, onClose } = renderOpenDetailSheet();

    fireEvent.pointerDown(handle, {
      clientX: 20,
      clientY: 0,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle, {
      clientX: 20,
      clientY: 80,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle, {
      clientX: 20,
      clientY: 80,
      isPrimary: true,
      pointerId: 1,
    });

    expect(detailPage).toHaveClass("sheet-dragging");
    expect(detailPage).toHaveStyle({ transform: "translateY(80px)" });

    fireEvent.pointerUp(handle, {
      clientX: 20,
      clientY: 80,
      isPrimary: true,
      pointerId: 1,
    });

    expect(detailPage).not.toHaveClass("sheet-dragging");
    expect(detailPage.style.transform).toBe("");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not claim an upward handle drag", () => {
    const { detailPage, handle, onClose } = renderOpenDetailSheet();

    fireEvent.pointerDown(handle, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle, {
      clientX: 20,
      clientY: 100,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerUp(handle, {
      clientX: 20,
      clientY: 100,
      isPrimary: true,
      pointerId: 1,
    });

    expect(detailPage).not.toHaveClass("sheet-dragging");
    expect(detailPage.style.transform).toBe("");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("snaps back when a claimed handle drag is cancelled", () => {
    const { detailPage, handle, onClose } = renderOpenDetailSheet();

    fireEvent.pointerDown(handle, {
      clientX: 20,
      clientY: 0,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerCancel(handle, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });

    expect(detailPage).not.toHaveClass("sheet-dragging");
    expect(detailPage.style.transform).toBe("");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("allows a vertical drag from a non-interactive header area", () => {
    const { detailPage, header, onClose } = renderOpenDetailSheet();

    fireEvent.pointerDown(header, {
      clientX: 20,
      clientY: 0,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(header, {
      clientX: 20,
      clientY: 80,
      isPrimary: true,
      pointerId: 1,
    });

    expect(detailPage).toHaveClass("sheet-dragging");
    expect(detailPage).toHaveStyle({ transform: "translateY(80px)" });

    fireEvent.pointerCancel(header, {
      clientX: 20,
      clientY: 80,
      isPrimary: true,
      pointerId: 1,
    });

    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps consumer-provided header buttons interactive", () => {
    const onClose = jest.fn();
    const onHeaderAction = jest.fn();
    const { container } = render(
      <MobileDetailSheet
        data-component="mobile_tests_detail-sheet"
        name="clients"
        sheetTitle={
          <button type="button" onClick={onHeaderAction}>
            Header action
          </button>
        }
        isOpen
        onClose={onClose}
        list={<div>목록</div>}
        detail={<div>상세</div>}
      />,
    );
    const detailPage = container.querySelector<HTMLElement>(
      DETAIL_PAGE_SELECTOR,
    );
    const headerAction = screen.getByRole("button", { name: "Header action" });

    fireEvent.pointerDown(headerAction, {
      clientX: 20,
      clientY: 0,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(headerAction, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerUp(headerAction, {
      clientX: 20,
      clientY: 200,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.click(headerAction);

    expect(detailPage).not.toHaveClass("sheet-dragging");
    expect(detailPage?.style.transform).toBe("");
    expect(onHeaderAction).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the sheet open for a zero-move header tap outside the close target", () => {
    const { header, onClose } = renderOpenDetailSheet();
    const closeButton = screen
      .getAllByRole("button", { name: "상세 닫기" })
      .find((button) => button.classList.contains("sheet-close"));

    expect(closeButton).toBeDefined();
    jest.spyOn(header, "getBoundingClientRect").mockReturnValue({
      bottom: 64,
      height: 64,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    jest
      .spyOn(closeButton as HTMLButtonElement, "getBoundingClientRect")
      .mockReturnValue({
        bottom: 54,
        height: 44,
        left: 346,
        right: 390,
        top: 10,
        width: 44,
        x: 346,
        y: 10,
        toJSON: () => ({}),
      });

    fireEvent.pointerDown(header, {
      clientX: 200,
      clientY: 32,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerMove(header, {
      clientX: 200,
      clientY: 32,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.pointerUp(header, {
      clientX: 200,
      clientY: 32,
      isPrimary: true,
      pointerId: 1,
    });
    fireEvent.click(header, { clientX: 200, clientY: 32 });

    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes when the X button is clicked", () => {
    const { onClose } = renderOpenDetailSheet();
    const closeButton = screen
      .getAllByRole("button", { name: "상세 닫기" })
      .find((button) => button.classList.contains("sheet-close"));

    expect(closeButton).toBeDefined();
    fireEvent.click(closeButton as HTMLButtonElement);

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("MobileDetailActions", () => {
  it("disables button actions without a click handler or href", () => {
    const { container } = render(
      <MobileDetailActions data-component="mobile_mobile-redesign_tests_detail-sheet_stack_detail-page_actions"
        name="messages"
        actions={[{ label: "재발송", variant: "secondary" }]}
      />,
    );

    expect(screen.getByRole("button", { name: "재발송" })).toBeDisabled();
    expect(
      container.querySelector(
        '[data-component="mobile_mobile-redesign_tests_detail-sheet_stack_detail-page_actions"][data-source-component="MobileDetailActions"]',
      ),
    ).toBeInTheDocument();
    expect(
      container.querySelector(
        '[data-component="mobile_mobile-redesign_tests_detail-sheet_stack_detail-page_actions_action-1"]',
      ),
    ).toBeDisabled();
  });
});

describe("InfoRow", () => {
  it("inherits loading from its InfoCard and keeps only the value area skeletonized", () => {
    const { container } = render(
      <InfoCard data-component="mobile_contracts_detail-panel_info-card" title="이용자 정보" isLoading>
        <InfoRow label="연락처" value={null} />
      </InfoCard>,
    );

    const row = container.querySelector(
      '[data-component="mobile_contracts_detail-panel_info-card_row"]',
    );
    const value = container.querySelector(
      '[data-component="mobile_contracts_detail-panel_info-card_row_value"]',
    );

    expect(row).toBeInTheDocument();
    expect(screen.getByText("연락처")).toBeInTheDocument();
    expect(value).toHaveAttribute("aria-busy", "true");
    expect(
      value?.querySelector(
        '[data-component="mobile_contracts_detail-panel_info-card_row_value_skeleton"]',
      ),
    ).toBeInTheDocument();
  });

  it("lets an InfoRow override its card loading state", () => {
    const { container } = render(
      <InfoCard data-component="mobile_contracts_detail-panel_info-card" title="이용자 정보" isLoading>
        <InfoRow label="연락처" value="010-1234-5678" isLoading={false} />
      </InfoCard>,
    );

    expect(screen.getByText("010-1234-5678")).toBeInTheDocument();
    expect(
      container.querySelector(
        '[data-component="mobile_contracts_detail-panel_info-card_row_value_skeleton"]',
      ),
    ).not.toBeInTheDocument();
  });

  it.each([null, undefined, "", "   "])(
    "renders a dash when the loaded value is empty (%s)",
    (value) => {
      render(
        <InfoCard data-component="mobile_contracts_detail-panel_info-card" title="이용자 정보">
          <InfoRow label="연락처" value={value} />
        </InfoCard>,
      );

      expect(screen.getByText("-")).toBeInTheDocument();
    },
  );
});

it.each([1, 2, 3])("uses exact grid tracks only for a two-action horizontal detail row (%i actions)", (count) => {
  render(<MobileDetailActions data-component="mobile_clients_detail_actions" name="clients" actions={Array.from({ length: count }, (_, index) => ({ label: `동작 ${index}`, onClick: jest.fn() }))} />);
  const row = screen.getByRole("button", { name: "동작 0" }).parentElement;
  if (count === 2) {
    expect(row).toHaveClass("grid", "grid-cols-[minmax(0,1fr)_minmax(0,2fr)]", "[&>*]:min-w-0");
    expect(row).toHaveAttribute("data-source-component", "MobileDetailActions");
  } else expect(row).not.toHaveClass("grid");
});

it("preserves an explicitly vertical two-action detail layout", () => {
  render(<MobileDetailActions data-component="mobile_clients_detail_actions" name="clients" className="flex-col" actions={[{ label: "취소", onClick: jest.fn() }, { label: "확인", onClick: jest.fn() }]} />);
  expect(screen.getByRole("button", { name: "취소" }).parentElement).not.toHaveClass("grid");
});

describe("MobileDetailSheet while its content holds it", () => {
  const sheet = (props: { closeDisabled?: boolean; onEscape?: () => void; onClose: () => void }) => (
    <MobileDetailSheet
      data-component="mobile_tests_held_detail-sheet"
      name="tests"
      isOpen
      list={<div />}
      detail={<button type="button">안쪽</button>}
      {...props}
    />
  );
  const pressEscape = () => fireEvent.keyDown(screen.getByRole("button", { name: "안쪽" }), { key: "Escape" });
  const closeButtons = () => screen.getAllByRole("button", { name: "상세 닫기", hidden: true });

  it("ignores X, the scrim and Escape when closing is disabled", () => {
    const onClose = jest.fn();
    const onEscape = jest.fn();
    render(sheet({ closeDisabled: true, onEscape, onClose }));

    for (const button of closeButtons()) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    pressEscape();

    expect(onClose).not.toHaveBeenCalled();
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("gives Escape to the content that asks for it, and leaves X closing the sheet", () => {
    const onClose = jest.fn();
    const onEscape = jest.fn();
    const { rerender } = render(sheet({ onEscape, onClose }));

    pressEscape();
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(closeButtons().at(-1)!);
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(sheet({ onClose }));
    pressEscape();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("MobileDetailSheet with a back control in its header", () => {
  const HEADER = "mobile_tests_level_detail-sheet_stack_detail-page_header";

  function Sheet({ level, isOpen = true, closeDisabled, onBack = () => undefined, onClose = () => undefined }: {
    level: boolean;
    isOpen?: boolean;
    closeDisabled?: boolean;
    onBack?: () => void;
    onClose?: () => void;
  }) {
    return (
      <MobileDetailSheet
        data-component="mobile_tests_level_detail-sheet"
        name="tests"
        isOpen={isOpen}
        closeDisabled={closeDisabled}
        onClose={onClose}
        headerBack={level
          ? { label: "돌아가기", ariaLabel: "계약 상세로 돌아가기", onClick: onBack }
          : undefined}
        list={<div />}
        detail={<><h2>김가나</h2><button type="button">안쪽</button></>}
      />
    );
  }
  const header = () => document.querySelector<HTMLElement>(SHEET_HEADER_SELECTOR)!;
  const backButton = () => document.querySelector<HTMLButtonElement>(`[data-component="${HEADER}_back"]`);
  const close = () => document.querySelector<HTMLElement>(`[data-component="${HEADER}_close"]`)!;
  const dialog = () => screen.getByRole("dialog");
  const pastTheFade = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });

  function drag(from: HTMLElement) {
    const pointer = { button: 0, isPrimary: true, pointerId: 1 };
    fireEvent.pointerDown(from, { ...pointer, clientY: 0 });
    fireEvent.pointerMove(from, { ...pointer, clientY: 400 });
    fireEvent.pointerUp(from, { ...pointer, clientY: 400 });
  }

  it("has only X, and the title it was given, without one", () => {
    const { rerender } = render(<Sheet level={false} />);
    expect(Array.from(header().children)).toEqual([close()]);

    rerender(
      <MobileDetailSheet
        data-component="mobile_tests_level_detail-sheet"
        name="tests"
        isOpen
        onClose={() => undefined}
        sheetTitle="제목"
        list={<div />}
        detail={<div />}
      />,
    );
    expect(Array.from(header().children).map((child) => child.className)).toEqual(["sheet-title", "sheet-close"]);
  });

  it("puts only the back control before X, focuses it and leaves the sheet's name alone", () => {
    const onBack = jest.fn();
    const { rerender } = render(<Sheet level={false} onBack={onBack} />);

    rerender(<Sheet level onBack={onBack} />);

    expect(within(header()).getAllByRole("button")).toEqual([backButton(), close()]);
    expect(header().querySelector("h1, h2, h3, [role='heading']")).toBeNull();
    expect(header()).toHaveTextContent(/^돌아가기$/);
    expect(backButton()).toHaveAccessibleName("계약 상세로 돌아가기");
    expect(backButton()).toHaveFocus();
    expect(dialog()).toHaveAccessibleName("김가나");

    fireEvent.click(backButton()!);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("fades out inert, then leaves the header exactly as it was", async () => {
    const onBack = jest.fn();
    const { rerender } = render(<Sheet level={false} onBack={onBack} />);
    const plain = header().outerHTML;
    rerender(<Sheet level onBack={onBack} />);

    rerender(<Sheet level={false} onBack={onBack} />);

    const leaving = backButton()!.closest('[data-slot="sheet-level"]');
    expect(leaving).toHaveAttribute("inert");
    expect(leaving).toHaveAttribute("aria-hidden", "true");
    expect(leaving).toHaveClass("is-leaving");
    expect(dialog()).toHaveAccessibleName("김가나");
    fireEvent.click(backButton()!);
    expect(onBack).not.toHaveBeenCalled();

    await pastTheFade();
    expect(header().outerHTML).toBe(plain);
  });

  it("drops it as soon as the fade animation ends, and comes back when asked during the fade", () => {
    const { rerender } = render(<Sheet level />);
    rerender(<Sheet level={false} />);

    rerender(<Sheet level />);
    const level = backButton()!.closest('[data-slot="sheet-level"]')!;
    expect(level).not.toHaveAttribute("inert");
    expect(level).not.toHaveClass("is-leaving");

    rerender(<Sheet level={false} />);
    fireEvent.animationEnd(backButton()!.closest('[data-slot="sheet-level"]')!);
    expect(backButton()).toBeNull();
  });

  it("goes down with the sheet instead of fading first, and a reopened sheet starts plain", async () => {
    const { rerender } = render(<Sheet level />);

    rerender(<Sheet level={false} isOpen={false} />);
    await pastTheFade();
    expect(backButton()!.closest('[data-slot="sheet-level"]')).not.toHaveClass("is-leaving");

    rerender(<Sheet level={false} />);
    expect(Array.from(header().children)).toEqual([close()]);
    expect(dialog()).toHaveAccessibleName("김가나");
  });

  it("holds the back control with X while closing is disabled", () => {
    const onBack = jest.fn();
    render(<Sheet level closeDisabled onBack={onBack} />);

    expect(backButton()).toBeDisabled();
    expect(close()).toBeDisabled();
    fireEvent.click(backButton()!);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("drags the sheet closed from the header beside the back control, never from the control", () => {
    const onClose = jest.fn();
    render(<Sheet level onClose={onClose} />);
    const page = document.querySelector<HTMLElement>(DETAIL_PAGE_SELECTOR)!;
    jest.spyOn(page, "getBoundingClientRect").mockReturnValue({ height: 600 } as DOMRect);

    drag(backButton()!);
    expect(onClose).not.toHaveBeenCalled();

    drag(header());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("styles a 44px back control over the header row, still without motion", () => {
    const css = readFileSync(join(__dirname, "../redesign.css"), "utf8");
    const rule = (selector: string) =>
      css.match(new RegExp(`\\n${selector.replace(/[.]/g, "\\.")}\\s*\\{[^}]+\\}`))?.[0];

    expect(rule(".sheet-level")).toContain("position: absolute");
    expect(rule(".sheet-level")).toContain("pointer-events: none");
    expect(rule(".sheet-level-back")).toContain("height: 44px");
    expect(rule(".sheet-level-back")).toContain("pointer-events: auto");
    expect(css).not.toContain("sheet-level-title");
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.sheet-level,\s*\.sheet-level\.is-leaving\s*\{\s*animation-duration: 0\.01ms/);
  });
});

describe("the name of a MobileDetailSheet with inert content", () => {
  const sheet = (inert: "first" | "second" | "both") => (
    <MobileDetailSheet
      data-component="mobile_tests_named_detail-sheet"
      name="tests"
      isOpen
      onClose={() => undefined}
      list={<div />}
      detail={
        <>
          <div inert={inert !== "second" || undefined}><h2>첫 화면</h2></div>
          <div inert={inert !== "first" || undefined}><h2>둘째 화면</h2></div>
        </>
      }
    />
  );

  it("comes from the heading that is not inert, following changes of inert alone", async () => {
    const { rerender } = render(sheet("second"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("첫 화면");

    rerender(sheet("first"));
    await waitFor(() => expect(dialog).toHaveAccessibleName("둘째 화면"));

    rerender(sheet("second"));
    await waitFor(() => expect(dialog).toHaveAccessibleName("첫 화면"));
  });

  it("stays with the first heading when every heading is inert", () => {
    render(sheet("both"));

    expect(screen.getByRole("dialog", { hidden: true })).toHaveAccessibleName("첫 화면");
  });
});
