import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { DetailTabPanels } from "../DetailTabPanels";
import { DetailTabs } from "../DetailTabs";

function DetailTabsHarness() {
  const [activeTab, setActiveTab] = useState("basic");
  const tabs = [
    { key: "basic", label: "기본 정보" },
    { key: "contracts", label: "계약서 정보" },
  ];

  return (
    <>
      <DetailTabs
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        ariaLabel="고객 상세 정보"
        idPrefix="dashboard-client-detail"
      />
      <DetailTabPanels
        panels={[
          { key: "basic", children: "기본 본문" },
          { key: "contracts", children: "계약서 본문" },
        ]}
        activeTab={activeTab}
        idPrefix="dashboard-client-detail"
      />
    </>
  );
}

describe("DetailTabs", () => {
  it("keeps caller-owned tabs and their labels while blocking loading interactions", () => {
    const base = "desktop_v3_tests_detail-tabs";
    const onTabChange = jest.fn();
    const renderTabs = (isLoading: boolean) => (
      <DetailTabs
        data-component={base}
        tabs={[{ key: "basic", label: "기본 정보" }, { key: "contracts", label: "계약서 정보" }]}
        activeTab="basic"
        onTabChange={onTabChange}
        isLoading={isLoading}
      />
    );
    const { rerender } = render(renderTabs(true));
    const tabList = screen.getByRole("tablist");
    const basic = screen.getByRole("tab", { name: "기본 정보" });
    const contracts = screen.getByRole("tab", { name: "계약서 정보" });

    expect(tabList).toHaveAttribute("data-component", base);
    expect(tabList).toHaveAttribute("data-source-component", "DetailTabs");
    expect(basic).toHaveAttribute("data-component", `${base}_button`);
    expect(contracts).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(basic, { key: "ArrowRight" });
    fireEvent.click(contracts);
    expect(onTabChange).not.toHaveBeenCalled();

    rerender(renderTabs(false));
    expect(screen.getByRole("tab", { name: "계약서 정보" })).toBe(contracts);
    fireEvent.keyDown(basic, { key: "ArrowRight" });
    expect(onTabChange).toHaveBeenCalledWith("contracts");
  });

  it("connects tabs to panels and supports arrow-key navigation", () => {
    render(<DetailTabsHarness />);

    const basicTab = screen.getByRole("tab", { name: "기본 정보" });
    const contractsTab = screen.getByRole("tab", { name: "계약서 정보" });
    const basicPanel = screen.getByRole("tabpanel", { name: "기본 정보" });
    const contractsPanel = document.querySelector<HTMLElement>(
      "#dashboard-client-detail-panel-contracts",
    );

    expect(screen.getByRole("tablist", { name: "고객 상세 정보" })).toBeInTheDocument();
    expect(basicTab).toHaveAttribute("aria-selected", "true");
    expect(basicTab).toHaveAttribute("aria-controls", basicPanel.id);
    expect(contractsPanel).toHaveAttribute("aria-hidden", "true");
    expect(contractsPanel).toHaveAttribute("inert");

    fireEvent.keyDown(basicTab, { key: "ArrowRight" });

    expect(contractsTab).toHaveAttribute("aria-selected", "true");
    expect(contractsTab).toHaveFocus();
    expect(contractsPanel).toHaveAttribute("aria-hidden", "false");
    expect(contractsPanel).not.toHaveAttribute("inert");
  });

  it("keeps every panel at its own height while the outgoing panel is still in the track", () => {
    render(<DetailTabsHarness />);

    const track = document.querySelector<HTMLElement>(
      '[data-component="desktop_v3_detail-tab-panels-track"]',
    );
    const basicTab = screen.getByRole("tab", { name: "기본 정보" });
    const basicPanel = screen.getByRole("tabpanel", { name: "기본 정보" });
    const contractsPanel = document.querySelector<HTMLElement>(
      "#dashboard-client-detail-panel-contracts",
    );

    // Stretching panels to the tallest sibling would deform the shorter
    // incoming panel for the whole slide duration.
    expect(track).toHaveClass("items-start");
    expect(track).not.toHaveClass("items-stretch");

    fireEvent.keyDown(basicTab, { key: "ArrowRight" });

    // Both panels stay in the track during the transition; neither is
    // collapsed yet, so equal-height stretching would apply if it existed.
    expect(basicPanel).not.toHaveClass("max-h-0");
    expect(contractsPanel).not.toHaveClass("max-h-0");
  });

  it("remeasures the underline on the next frame when the active tab changes", () => {
    const frameCallbacks: FrameRequestCallback[] = [];
    const requestFrameSpy = jest
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frameCallbacks.push(callback);
        return frameCallbacks.length;
      });
    const cancelFrameSpy = jest
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => undefined);
    const tabs = [
      { key: "basic", label: "기본 정보" },
      { key: "contracts", label: "계약서 정보" },
    ];
    const renderTabs = (activeTab: string) => (
      <DetailTabs
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={jest.fn()}
        ariaLabel="측정 테스트"
      />
    );

    const { container, rerender } = render(renderTabs("basic"));
    const tabList = screen.getByRole("tablist", { name: "측정 테스트" });
    const basicTab = screen.getByRole("tab", { name: "기본 정보" });
    const contractsTab = screen.getByRole("tab", { name: "계약서 정보" });
    const indicator = container.querySelector<HTMLElement>(
      '[data-slot="detail-tabs-indicator"]',
    );

    if (!indicator) {
      throw new Error("DetailTabs indicator was not rendered");
    }

    tabList.getBoundingClientRect = () => ({
      x: 10,
      y: 0,
      width: 180,
      height: 32,
      top: 0,
      right: 190,
      bottom: 32,
      left: 10,
      toJSON: () => ({}),
    });
    basicTab.getBoundingClientRect = () => ({
      x: 20,
      y: 0,
      width: 64,
      height: 32,
      top: 0,
      right: 84,
      bottom: 32,
      left: 20,
      toJSON: () => ({}),
    });
    contractsTab.getBoundingClientRect = () => ({
      x: 100,
      y: 0,
      width: 80,
      height: 32,
      top: 0,
      right: 180,
      bottom: 32,
      left: 100,
      toJSON: () => ({}),
    });

    act(() => {
      frameCallbacks.splice(0).forEach((callback) => callback(0));
    });
    expect(indicator).toHaveStyle({ transform: "translateX(10px)", width: "64px" });

    rerender(renderTabs("contracts"));
    act(() => {
      frameCallbacks.splice(0).forEach((callback) => callback(16));
    });
    expect(indicator).toHaveStyle({ transform: "translateX(90px)", width: "80px" });

    requestFrameSpy.mockRestore();
    cancelFrameSpy.mockRestore();
  });

  it("adds the caller's tablist classes and keeps the underline under the active tab when the list is scrolled", () => {
    const frameCallbacks: FrameRequestCallback[] = [];
    const requestFrameSpy = jest
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frameCallbacks.push(callback);
        return frameCallbacks.length;
      });
    const cancelFrameSpy = jest
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => undefined);
    const rect = (left: number, width: number) => ({
      x: left, y: 0, width, height: 32, top: 0, right: left + width, bottom: 32, left, toJSON: () => ({}),
    });
    const { container } = render(
      <DetailTabs
        className="overflow-x-auto"
        tabs={[{ key: "basic", label: "기본 정보" }, { key: "contracts", label: "계약서 정보" }]}
        activeTab="contracts"
        onTabChange={jest.fn()}
        ariaLabel="스크롤 테스트"
      />,
    );
    const tabList = screen.getByRole("tablist", { name: "스크롤 테스트" });
    const indicator = container.querySelector<HTMLElement>('[data-slot="detail-tabs-indicator"]');
    expect(tabList).toHaveClass("overflow-x-auto", "relative", "flex", "border-b");

    // The list starts at x=10 and is scrolled 60px: the active tab's content offset is 90 (60 + 30),
    // which is where the absolutely placed underline must sit inside the scrolled content.
    Object.defineProperty(tabList, "scrollLeft", { configurable: true, value: 60 });
    tabList.getBoundingClientRect = () => rect(10, 180);
    screen.getByRole("tab", { name: "계약서 정보" }).getBoundingClientRect = () => rect(40, 80);
    act(() => {
      frameCallbacks.splice(0).forEach((callback) => callback(0));
    });

    expect(indicator).toHaveStyle({ transform: "translateX(90px)", width: "80px" });

    requestFrameSpy.mockRestore();
    cancelFrameSpy.mockRestore();
  });
});
