import { act, fireEvent, render, screen, within } from "@testing-library/react";

import { DocumentJobFailurePopup } from "./DocumentJobFailurePopup";
import { DocumentJobFailurePopupStack } from "./DocumentJobFailurePopupStack";

describe("DocumentJobFailurePopup", () => {
  it("renders copy, runs the action and closes", () => {
    const onAction = jest.fn();
    const onClose = jest.fn();

    render(
      <DocumentJobFailurePopup
        data-component="desktop_test_failure"
        title="계약서 자동 전송 실패"
        description="김하늘 님"
        actionLabel="직접 작성하기"
        onAction={onAction}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("계약서 자동 전송 실패");
    fireEvent.click(screen.getByRole("button", { name: "직접 작성하기" }));
    fireEvent.click(screen.getByRole("button", { name: "알림 닫기" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("DocumentJobFailurePopupStack", () => {
  it("renders nothing without items or overflow", () => {
    const { container } = render(<DocumentJobFailurePopupStack data-component="desktop_test_stack" items={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("numbers its items and labels the overflow popup", () => {
    render(
      <DocumentJobFailurePopupStack
        data-component="desktop_test_stack"
        items={[
          { key: "a", title: "하나", actionLabel: "열기", onAction: jest.fn(), onClose: jest.fn() },
          { key: "b", title: "둘", actionLabel: "열기", onAction: jest.fn(), onClose: jest.fn() },
        ]}
        overflow={{ title: "실패 3건 더 보기", actionLabel: "목록 보기", onAction: jest.fn(), onClose: jest.fn() }}
      />,
    );

    expect(screen.getByRole("region", { name: "전자문서 처리 실패 알림" })).toBeInTheDocument();
    expect(document.querySelector('[data-component="desktop_test_stack_item-0"]')).toHaveTextContent("하나");
    expect(document.querySelector('[data-component="desktop_test_stack_item-1"]')).toHaveTextContent("둘");
    expect(document.querySelector('[data-component="desktop_test_stack_overflow"]')).toHaveTextContent("실패 3건 더 보기");
  });
});

describe("DocumentJobFailurePopupStack toaster clearance", () => {
  const originalResizeObserver = global.ResizeObserver;
  const resizeCallbacks = new Map<Element, (height: number) => void>();
  let toaster: HTMLDivElement;

  const items = [{ key: "a", title: "하나", actionLabel: "열기", onAction: jest.fn(), onClose: jest.fn() }];
  const stack = () => screen.getByRole("region", { name: "전자문서 처리 실패 알림" });
  const stackBottom = () => stack().style.bottom;
  const trigger = (height: number, target: Element = toaster) => resizeCallbacks.get(target)?.(height);

  beforeEach(() => {
    toaster = document.createElement("div");
    toaster.setAttribute("data-slot", "toaster-viewport");
    toaster.style.bottom = "24px";
    document.body.appendChild(toaster);
    global.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        resizeCallbacks.set(target, (height) =>
          this.callback(
            [{ target, contentRect: { height } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          ),
        );
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    toaster.remove();
    global.ResizeObserver = originalResizeObserver;
    resizeCallbacks.clear();
    jest.restoreAllMocks();
  });

  it("sits above a tall toast with an 8px gap", () => {
    render(<DocumentJobFailurePopupStack data-component="desktop_test_stack" items={items} />);
    expect(stackBottom()).toBe("128px");

    act(() => trigger(200));

    expect(stackBottom()).toBe("232px");
    expect(stack().style.maxHeight).toBe("calc(100dvh - 232px)");
  });

  it("keeps the fallback offset as a floor and when no toast is visible", () => {
    render(<DocumentJobFailurePopupStack data-component="desktop_test_stack" items={items} />);

    act(() => trigger(40));
    expect(stackBottom()).toBe("128px");

    act(() => trigger(200));
    act(() => trigger(0));
    expect(stackBottom()).toBe("128px");
    expect(stack().style.maxHeight).toBe("calc(100dvh - 128px)");
  });

  it("makes the stack keyboard-scrollable only while the cards exceed the available height", () => {
    const viewportHeight = jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(620);
    jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(620);
    const { key: firstKey, ...popup } = items[0];
    const liveFailures = [firstKey, "b", "c"].map((key) => ({ ...popup, key }));
    const onViewOverflow = jest.fn();

    render(
      <DocumentJobFailurePopupStack
        data-component="desktop_test_stack"
        items={[{ ...popup, key: "history", title: "지난 전자문서 처리 실패 2건" }, ...liveFailures]}
        overflow={{ ...popup, title: "실패 1건 더 보기", actionLabel: "목록 보기", onAction: onViewOverflow }}
      />,
    );

    expect(stack()).not.toHaveAttribute("tabindex");
    expect(stack()).not.toHaveClass("overflow-y-auto");

    viewportHeight.mockReturnValue(247);
    act(() => trigger(247, stack()));

    expect(stack()).toHaveAttribute("tabindex", "0");
    expect(stack()).toHaveClass("overflow-y-auto");
    expect(within(stack()).getAllByRole("alert")).toHaveLength(5);
    fireEvent.click(within(stack()).getByRole("button", { name: "목록 보기" }));
    expect(onViewOverflow).toHaveBeenCalledTimes(1);

    viewportHeight.mockReturnValue(620);
    act(() => trigger(620, stack()));

    expect(stack()).not.toHaveAttribute("tabindex");
    expect(stack()).not.toHaveClass("overflow-y-auto");
  });

  it("remeasures overflow when the cards grow inside an unchanged viewport", () => {
    const viewportHeight = 247;
    jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(viewportHeight);
    const cardsHeight = jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(viewportHeight);

    render(<DocumentJobFailurePopupStack data-component="desktop_test_stack" items={items} />);

    expect(stack()).not.toHaveAttribute("tabindex");

    const cards = stack().children[0];
    const grownCardsHeight = 360;
    cardsHeight.mockReturnValue(grownCardsHeight);
    act(() => trigger(grownCardsHeight, cards));

    expect(stack()).toHaveAttribute("tabindex", "0");
    expect(stack()).toHaveClass("overflow-y-auto");
  });

  it("falls back when ResizeObserver is unavailable", () => {
    // @ts-expect-error jsdom without ResizeObserver
    delete global.ResizeObserver;
    render(<DocumentJobFailurePopupStack data-component="desktop_test_stack" items={items} />);

    expect(stackBottom()).toBe("128px");
    expect(stack()).toHaveClass("overflow-y-auto");
  });
});
