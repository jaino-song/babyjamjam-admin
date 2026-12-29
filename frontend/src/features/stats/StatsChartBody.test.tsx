import { render } from "@testing-library/react";

import { StatsChartBody } from "./StatsChartBody";

jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const base = "desktop_stats_test_body";
const statuses = ["loading", "failed", "empty", "ready"] as const;

describe("StatsChartBody", () => {
  it.each(statuses)("keeps the same chart area and footer row while %s", (status) => {
    const { container } = render(
      <StatsChartBody dataComponent={base} status={status} emptyMessage="없어요" footer={<span>오늘 (4)</span>}>
        <div data-testid="bars" className="h-full" />
      </StatsChartBody>,
    );
    const chart = container.querySelector(`[data-component="${base}_chart"]`) as HTMLElement;
    const footer = container.querySelector(`[data-component="${base}_footer"]`) as HTMLElement;
    expect(chart).toHaveClass("h-[160px]");
    expect(footer).toHaveClass("mt-2", "h-4", "leading-4");
    // Only the populated chart carries axis labels; the other states keep the row empty and silent.
    expect(footer.hasAttribute("aria-hidden")).toBe(status !== "ready");
    expect(footer.textContent).toBe(status === "ready" ? "오늘 (4)" : "");
  });

  it("names every state's content under its direct chart owner", () => {
    const owner = `${base}_chart`;
    const path = (status: (typeof statuses)[number]) => {
      const { container, unmount } = render(
        <StatsChartBody dataComponent={base} status={status} emptyMessage="없어요">
          <div />
        </StatsChartBody>,
      );
      const names = Array.from(container.querySelectorAll(`[data-component^="${owner}_"]`)).map((el) => el.getAttribute("data-component"));
      unmount();
      return names;
    };
    expect(path("loading")).toEqual([`${owner}_skeleton`]);
    expect(path("failed")).toEqual(expect.arrayContaining([`${owner}_failure`, `${owner}_failure_retry`]));
    expect(path("empty")).toEqual([`${owner}_empty`]);
  });

  it("shows each state's own content inside the shared area", () => {
    const render1 = (status: (typeof statuses)[number]) =>
      render(
        <StatsChartBody dataComponent={base} status={status} emptyMessage="없어요">
          <div data-testid="bars" />
        </StatsChartBody>,
      );
    const loading = render1("loading");
    expect(loading.container.querySelector('[data-slot="skeleton"]')).toHaveClass("h-full");
    expect(loading.queryByTestId("bars")).toBeNull();
    loading.unmount();
    const failed = render1("failed");
    expect(failed.getByText("조회 실패")).toBeInTheDocument();
    expect(failed.getByRole("button", { name: "조회 실패 항목 다시 시도" })).toBeInTheDocument();
    failed.unmount();
    const empty = render1("empty");
    expect(empty.getByText("없어요")).toHaveClass("h-full");
    empty.unmount();
    expect(render1("ready").getByTestId("bars")).toBeInTheDocument();
  });
});
