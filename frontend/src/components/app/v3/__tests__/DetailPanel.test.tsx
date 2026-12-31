import { fireEvent, render, screen } from "@testing-library/react";
import { Users } from "lucide-react";
import { DetailTabs } from "../DetailTabs";
import { DetailEmptyState } from "../DetailEmptyState";
import { DetailPanel, DetailPanelFooterActions } from "../DetailPanel";
import { SplitLayoutContext } from "../SplitLayoutContext";

describe("DetailPanel", () => {
  beforeAll(() => {
    global.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  it("renders semantic header and footer without nesting a main landmark", () => {
    const { container } = render(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel" title="상세" footer={<button type="button">저장</button>}>
        본문
      </DetailPanel>,
    );

    expect(container.querySelector('header[data-slot="detail-panel-header"]')).toBeInTheDocument();
    expect(container.querySelector('main[data-slot="detail-panel-main"]')).not.toBeInTheDocument();
    expect(container.querySelector('div[data-slot="detail-panel-main"]')).toBeInTheDocument();
    expect(container.querySelector('footer[data-slot="detail-panel-footer"]')).toBeInTheDocument();
  });

  it("owns the shared footer action layout", () => {
    render(
      <DetailPanelFooterActions data-component="desktop_v3_tests_detail-panel_footer-actions">
        <button type="button">저장</button>
      </DetailPanelFooterActions>,
    );

    const actions = document.querySelector(
      '[data-component="desktop_v3_tests_detail-panel_footer-actions"]',
    );
    expect(actions).toHaveAttribute("data-slot", "detail-panel-footer-actions");
    expect(actions).toHaveAttribute("data-source-component", "DetailPanelFooterActions");
    expect(actions).toHaveClass("ml-auto", "flex", "shrink-0", "flex-wrap", "justify-end");
    expect(screen.getByRole("button", { name: "저장" })).toBeInTheDocument();
  });

  it("keeps the bottom spacer below the scroll region without overlaying content", () => {
    const { container } = render(<DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-2" title="상세">본문</DetailPanel>);

    const main = container.querySelector('[data-slot="detail-panel-main"]');
    const scrollContent = container.querySelector('[data-slot="detail-panel-scroll-content"]');
    const spacer = container.querySelector('[data-slot="detail-panel-bottom-spacer"]');

    expect(main).toBeInTheDocument();
    expect(main).toHaveClass("flex-col");
    expect(main).toHaveClass("glint-ui-scale-scope");
    expect(scrollContent).toHaveClass("flex-1");
    expect(spacer).toBeInTheDocument();
    expect(spacer?.parentElement).toBe(main);
    expect(spacer?.previousElementSibling).toBe(scrollContent);
    expect(spacer).toHaveClass("shrink-0");
    expect(spacer).not.toHaveClass("absolute");
  });

  it("remounts and animates the main region when the main animation key changes", () => {
    const { container, rerender } = render(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-3" title="상세" mainAnimationKey="step-1">
        1단계
      </DetailPanel>,
    );
    const firstMain = container.querySelector('[data-slot="detail-panel-main"]');

    expect(firstMain).toHaveClass("animate-v3-slide-up");

    rerender(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-4" title="상세" mainAnimationKey="step-2">
        2단계
      </DetailPanel>,
    );

    const secondMain = container.querySelector('[data-slot="detail-panel-main"]');
    expect(secondMain).toHaveClass("animate-v3-slide-up");
    expect(secondMain).not.toBe(firstMain);
  });

  it("does not remount or animate the main region in compact split layout", () => {
    const goToList = jest.fn();
    const renderCompactPanel = (animationKey: string, content: string) => (
      <SplitLayoutContext.Provider value={{ goToList, isMobile: true }}>
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-5" title="상세" mainAnimationKey={animationKey}>
          {content}
        </DetailPanel>
      </SplitLayoutContext.Provider>
    );
    const { container, rerender } = render(renderCompactPanel("step-1", "1단계"));
    const firstMain = container.querySelector('[data-slot="detail-panel-main"]');

    expect(firstMain).not.toHaveClass("animate-v3-slide-up");

    rerender(renderCompactPanel("step-2", "2단계"));

    const secondMain = container.querySelector('[data-slot="detail-panel-main"]');
    expect(secondMain).not.toHaveClass("animate-v3-slide-up");
    expect(secondMain).toBe(firstMain);
  });

  it("renders emptyState through the root overlay layer", () => {
    const { container } = render(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-6"
        title="상세"
        emptyState={
          <DetailEmptyState
            icon={Users}
            message="항목을 선택하면 상세 정보가 표시됩니다."
            className="flex-none min-h-0"
          />
        }
      >
        {null}
      </DetailPanel>,
    );

    expect(container.querySelector('[data-slot="detail-panel-overlay"]')).toBeInTheDocument();
    expect(screen.getByText("항목을 선택하면 상세 정보가 표시됩니다.")).toBeInTheDocument();
    expect(container.querySelector('[data-component="desktop_v3_tests_split-layout_detail-panel-6_empty"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-component="desktop_v3_list-empty-state_copy"]')).toBeInTheDocument();
    expect(container.querySelector('[data-component="desktop_v3_tests_split-layout_detail-panel-6_empty-copy"]')).not.toBeInTheDocument();
  });

  it("returns to the list from the compact back button", () => {
    const goToList = jest.fn();

    render(
      <SplitLayoutContext.Provider value={{ goToList, isMobile: true }}>
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-7" title="상세" compactBackLabel="고객 목록으로 돌아가기">{null}</DetailPanel>
      </SplitLayoutContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "고객 목록으로 돌아가기" }));

    expect(goToList).toHaveBeenCalledTimes(1);
  });

  it("renders the compact back action before the mode is measured and hides it above the breakpoint", () => {
    const goToList = jest.fn();
    const { rerender } = render(
      <SplitLayoutContext.Provider value={{ goToList, isMobile: false, compactBelowBreakpointCss: true }}>
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-css-back" title="상세">{null}</DetailPanel>
      </SplitLayoutContext.Provider>,
    );
    const back = screen.getByText("목록으로 돌아가기").closest("button")!;
    // Compact CSS is width < 1280px (innerWidth < COMPACT_BREAKPOINT), so 1280px is desktop and must hide the back action.
    expect(back).toHaveClass("min-[1280px]:hidden");
    expect(back).not.toHaveClass("min-[1281px]:hidden");
    expect(back).toHaveClass("w-full", "justify-start");
    fireEvent.click(back);
    expect(goToList).toHaveBeenCalledTimes(1);

    // Measured compact mode: same button, always visible.
    rerender(
      <SplitLayoutContext.Provider value={{ goToList, isMobile: true, compactBelowBreakpointCss: true }}>
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-css-back" title="상세">{null}</DetailPanel>
      </SplitLayoutContext.Provider>,
    );
    const measuredBack = screen.getByText("목록으로 돌아가기").closest("button");
    expect(measuredBack).not.toHaveClass("min-[1280px]:hidden");
    expect(measuredBack).toHaveClass("w-full", "justify-start");
  });

  it("keeps an explicit back action at its content width", () => {
    render(
      <SplitLayoutContext.Provider value={{ goToList: jest.fn(), isMobile: true, compactBelowBreakpointCss: true }}>
        <DetailPanel
          data-component="desktop_v3_tests_split-layout_detail-panel-explicit-back"
          title="상세"
          backAction={{ label: "직접 지정", onClick: jest.fn() }}
        >
          {null}
        </DetailPanel>
      </SplitLayoutContext.Provider>,
    );
    const back = screen.getByText("직접 지정").closest("button")!;
    expect(back).not.toHaveClass("w-full");
    expect(back).not.toHaveClass("justify-start");
  });

  it("keeps the measured automatic back action at its content width without the compact CSS opt-in", () => {
    render(
      <SplitLayoutContext.Provider value={{ goToList: jest.fn(), isMobile: true }}>
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-css-off-measured" title="상세">{null}</DetailPanel>
      </SplitLayoutContext.Provider>,
    );
    const back = screen.getByText("목록으로 돌아가기").closest("button")!;
    expect(back).not.toHaveClass("w-full");
    expect(back).not.toHaveClass("justify-start");
    expect(back).not.toHaveClass("min-[1280px]:hidden");
  });

  it("adds no header or back action without the compact CSS opt-in or without a header", () => {
    const goToList = jest.fn();
    const { container } = render(
      <>
        <SplitLayoutContext.Provider value={{ goToList, isMobile: false }}>
          <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-css-off" title="상세">{null}</DetailPanel>
        </SplitLayoutContext.Provider>
        <SplitLayoutContext.Provider value={{ goToList, isMobile: false, compactBelowBreakpointCss: true }}>
          <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-css-nohead">{null}</DetailPanel>
        </SplitLayoutContext.Provider>
      </>,
    );
    expect(container.querySelector('[data-slot="detail-panel-header"] button')).not.toBeInTheDocument();
    expect(container.querySelector('[data-component="desktop_v3_tests_split-layout_detail-panel-css-nohead_header"]')).not.toBeInTheDocument();
  });

  it("renders the optional stepper on the right side of the structured header", () => {
    render(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-8"
        title="전자계약서 작성"
        subtitle="고객에게 전자계약서를 발송합니다"
        stepper={<div data-testid="detail-panel-stepper">1 / 5</div>}
      >
        {null}
      </DetailPanel>,
    );

    expect(screen.getByTestId("detail-panel-stepper")).toBeInTheDocument();
    expect(screen.getByText("전자계약서 작성")).toBeInTheDocument();
  });

  it("can place the stepper below a full-width title row without changing the inline default", () => {
    const { container, rerender } = render(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-8-below-title"
        title="전자계약서 작성"
        subtitle="고객에게 전자계약서를 발송합니다"
        stepperPlacement="below-title"
        stepper={<div data-testid="detail-panel-stepper-below-title">1 / 5</div>}
      >
        {null}
      </DetailPanel>,
    );

    const header = container.querySelector('header[data-slot="detail-panel-header"]');
    const titleGroup = container.querySelector('[data-slot="panel-subtitle"]')?.parentElement;
    const titleRow = titleGroup?.parentElement;
    const headerLayout = titleRow?.parentElement;
    const stepper = screen.getByTestId("detail-panel-stepper-below-title");
    const stepperRow = stepper.parentElement;

    expect(header).toBeInTheDocument();
    expect(headerLayout).toHaveClass("flex-col", "items-stretch");
    expect(headerLayout?.firstElementChild).toBe(titleRow);
    expect(headerLayout?.lastElementChild).toBe(stepperRow);
    expect(stepperRow).toHaveClass("w-full", "min-w-0", "max-w-full", "overflow-x-auto");

    rerender(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-8-inline"
        title="전자계약서 작성"
        subtitle="고객에게 전자계약서를 발송합니다"
        stepper={<div data-testid="detail-panel-stepper-inline">1 / 5</div>}
      >
        {null}
      </DetailPanel>,
    );

    const inlineStepper = screen.getByTestId("detail-panel-stepper-inline");
    expect(inlineStepper.parentElement).not.toHaveClass("w-full", "overflow-x-auto");
    expect(inlineStepper.parentElement?.parentElement).toHaveClass("md:flex-row", "md:items-center");
  });

  describe("header layout below md when trailing is set without a stepper", () => {
    const MD_UP_HEADER_CLASSES = ["flex", "justify-between", "gap-[calc(16px*var(--glint-ui-scale,1))]", "items-center"];

    function headerParts(container: HTMLElement) {
      const header = container.querySelector('header[data-slot="detail-panel-header"]');
      const headerLayout = header?.firstElementChild as HTMLElement;
      const trailingRow = headerLayout.lastElementChild as HTMLElement;
      return { headerLayout, trailingRow };
    }

    const mdUpTokens = (element: HTMLElement) =>
      element.className.split(/\s+/).filter((token) => token && !token.startsWith("max-md:"));

    it("stacks the trailing area under the title below md and keeps the md and up classes", () => {
      const { container } = render(
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-10"
          title="계약서 작성 요청"
          subtitle="고객에게 계약서 작성을 요청합니다"
          trailing={<button type="button">즉시 발송</button>}
        >
          {null}
        </DetailPanel>,
      );

      const { headerLayout, trailingRow } = headerParts(container);
      expect(headerLayout).toHaveClass("max-md:flex-col", "max-md:items-stretch");
      expect(trailingRow).toHaveClass("max-md:flex-wrap", "max-md:justify-end");
      expect(mdUpTokens(headerLayout)).toEqual(MD_UP_HEADER_CLASSES);
      expect(mdUpTokens(trailingRow)).toEqual(["flex", "shrink-0", "items-center", "gap-[calc(8px*var(--glint-ui-scale,1))]"]);
    });

    it("leaves the header untouched without trailing or when a stepper is present", () => {
      const { container, rerender } = render(
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-11" title="계약서 작성 요청">
          {null}
        </DetailPanel>,
      );
      const header = container.querySelector('header[data-slot="detail-panel-header"]');
      expect((header?.firstElementChild as HTMLElement).className).not.toContain("max-md:");

      rerender(
        <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-11"
          title="계약서 작성 요청"
          stepper={<div>1 / 5</div>}
          trailing={<button type="button">즉시 발송</button>}
        >
          {null}
        </DetailPanel>,
      );
      const { headerLayout, trailingRow } = headerParts(container);
      expect(headerLayout.className).not.toContain("max-md:");
      expect(trailingRow.className).not.toContain("max-md:");
      expect(headerLayout).toHaveClass("flex-col", "items-stretch", "md:flex-row", "md:items-center");
    });
  });

  it("keeps the header, tabs, main and footer mounted while loading detail content", () => {
    const onTabChange = jest.fn();
    const panel = (isLoading: boolean) => (
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel-9"
        isLoading={isLoading}
        title="전자계약서 작성"
        subtitle="고객에게 전자계약서를 발송합니다"
        loadingContent={<div role="status">불러오는 중</div>}
        footer={<button type="button" disabled={isLoading}>저장</button>}
        tabs={
          <DetailTabs
            tabs={[
              { key: "details", label: "상세" },
              { key: "preview", label: "미리보기" },
            ]}
            activeTab="details"
            onTabChange={onTabChange}
          />
        }
      >
        <div data-testid="detail-loaded-body">본문</div>
      </DetailPanel>
    );
    const { container, rerender } = render(panel(true));

    const title = screen.getByRole("heading", { level: 2 });
    const titleGroup = title.parentElement?.parentElement;
    const skeleton = title.querySelector('[data-slot="skeleton"]');
    const subtitle = screen.getByText("고객에게 전자계약서를 발송합니다");
    const previewTab = screen.getByRole("tab", { name: "미리보기" });
    const main = container.querySelector('[data-slot="detail-panel-main"]');
    const scrollContent = container.querySelector('[data-slot="detail-panel-scroll-content"]');
    const footer = screen.getByRole("contentinfo");
    expect(title.textContent).toBe("\u200b");
    expect(skeleton).toHaveClass("absolute");
    expect(skeleton?.closest('[aria-hidden="true"]')).toBeInTheDocument();
    expect(titleGroup?.parentElement).toHaveClass("flex-1");
    expect(previewTab).toHaveAttribute("aria-disabled", "true");
    expect(scrollContent).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByTestId("detail-loaded-body")).not.toBeInTheDocument();

    fireEvent.click(previewTab);
    expect(onTabChange).not.toHaveBeenCalled();

    rerender(panel(false));

    expect(screen.getByRole("heading", { name: "전자계약서 작성" })).toBe(title);
    expect(skeleton).not.toBeInTheDocument();
    expect(screen.getByText("고객에게 전자계약서를 발송합니다")).toBe(subtitle);
    expect(screen.getByRole("tab", { name: "미리보기" })).toBe(previewTab);
    expect(previewTab).not.toHaveAttribute("aria-disabled");
    expect(container.querySelector('[data-slot="detail-panel-main"]')).toBe(main);
    expect(screen.getByRole("contentinfo")).toBe(footer);
    expect(screen.getByTestId("detail-loaded-body")).toBeInTheDocument();
    fireEvent.click(previewTab);
    expect(onTabChange).toHaveBeenCalledWith("preview");
  });
  it("renders the reusable header notice beside the subtitle and hides it while loading", () => {
    const { rerender } = render(
      <DetailPanel
        data-component="desktop_v3_tests_split-layout_detail-panel"
        title="상세"
        subtitle="부제"
        headerNotice={{ tone: "warning", content: "계약서는 따로 확인해 주세요." }}
      >
        본문
      </DetailPanel>,
    );

    const notice = screen.getByRole("status");
    expect(notice).toHaveAttribute(
      "data-component",
      "desktop_v3_tests_split-layout_detail-panel_header_title-group_subtitle-row_notice",
    );
    expect(notice).toHaveTextContent("계약서는 따로 확인해 주세요.");

    rerender(
      <DetailPanel
        data-component="desktop_v3_tests_split-layout_detail-panel"
        title="상세"
        subtitle="부제"
        headerNotice={{ tone: "warning", content: "계약서는 따로 확인해 주세요." }}
        isLoading
      >
        본문
      </DetailPanel>,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the header lines fixed only when asked, so the default panel is unchanged", () => {
    const render1 = (stable: boolean) => render(
      <DetailPanel data-component="desktop_v3_tests_split-layout_detail-panel" title="상세" stableHeaderLines={stable}>본문</DetailPanel>,
    );
    const { container, unmount } = render1(true);
    const row = () => container.querySelector('[data-component$="_title-group_title-row"]');
    expect(row()).toHaveClass("flex-nowrap", "h-[calc(26px*var(--glint-ui-scale,1))]");
    expect(container.querySelector('[data-slot="panel-subtitle-row"]')).toBeInTheDocument();
    unmount();

    const plain = render1(false).container;
    expect(plain.querySelector('[data-component$="_title-group_title-row"]')).toHaveClass("flex-wrap");
    expect(plain.querySelector('[data-slot="panel-subtitle-row"]')).toBeNull();
  });
});
