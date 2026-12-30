import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ListCard, ListCountSkeleton } from "../primitives";

const CARD_DATA_COMPONENT = "mobile_tests_list-card";

function renderCard(props: Partial<ComponentProps<typeof ListCard>> = {}) {
  return render(
    <ListCard
      data-component={CARD_DATA_COMPONENT}
      title="테스트 목록"
      filters={[]}
      {...props}
    >
      <p>행</p>
    </ListCard>,
  );
}

describe("ListCard", () => {
  it("renders the default load-more footer when the prop is omitted", async () => {
    const onLoadMore = jest.fn();
    renderCard({ onLoadMore });

    const button = screen.getByRole("button", { name: "더 많은 항목 불러오기" });
    expect(button).toHaveTextContent("탭하여 더보기");
    expect(button).toHaveAttribute(
      "data-component",
      `${CARD_DATA_COMPONENT}_load-more_button`,
    );
    expect(
      document.querySelector(`[data-component="${CARD_DATA_COMPONENT}_load-more"]`),
    ).not.toBeNull();

    await userEvent.click(button);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("treats an explicit true the same as an omitted prop", () => {
    renderCard({ loadMore: true });

    expect(screen.getByRole("button", { name: "더 많은 항목 불러오기" })).toBeInTheDocument();
  });

  it("keeps the default button visible but inert without a handler", async () => {
    renderCard();

    const button = screen.getByRole("button", { name: "더 많은 항목 불러오기" });
    expect(button).not.toBeDisabled();

    await userEvent.click(button);
    expect(button).toBeInTheDocument();
  });

  it("hides the footer when loadMore is false or null", () => {
    const { rerender } = renderCard({ loadMore: false });
    expect(screen.queryByRole("button", { name: "더 많은 항목 불러오기" })).toBeNull();
    expect(
      document.querySelector(`[data-component="${CARD_DATA_COMPONENT}_load-more"]`),
    ).toBeNull();

    rerender(
      <ListCard
        data-component={CARD_DATA_COMPONENT}
        title="테스트 목록"
        filters={[]}
        loadMore={null}
      >
        <p>행</p>
      </ListCard>,
    );
    expect(
      document.querySelector(`[data-component="${CARD_DATA_COMPONENT}_load-more"]`),
    ).toBeNull();
  });

  it("keeps a paginated shell, filters and footer mounted as data arrives", () => {
    const onLoadMore = jest.fn();
    const card = (count: string, pending: boolean, loadMore: boolean) => (
      <ListCard
        data-component={CARD_DATA_COMPONENT}
        title="테스트 목록"
        count={pending
          ? <ListCountSkeleton data-component={`${CARD_DATA_COMPONENT}_header_count-skeleton`} />
          : count}
        filters={[
          { label: "전체", count, skeleton: pending },
          { label: "기타", count: "0" },
        ]}
        loadMore={loadMore}
        onLoadMore={onLoadMore}
      >
        <p>행</p>
      </ListCard>
    );

    const { container, rerender } = render(card("", true, false));
    const part = (suffix: string) => container.querySelector(
      `[data-component="${CARD_DATA_COMPONENT}${suffix}"]`,
    );
    const shell = part("");
    const header = part("_header");
    const countSlot = header?.querySelector('[data-slot="list-count"]');
    const body = part("_body");
    const footer = part("_load-more");
    const pill = screen.getByRole("button", { name: "전체" });
    const pillCount = pill.querySelector('[data-slot="filter-pill-count"]');
    const placeholder = pillCount?.querySelector('[data-slot="filter-count-placeholder"]');
    const otherPill = screen.getByRole("button", { name: "기타 0" });
    expect(countSlot?.querySelector('[data-slot="list-count-skeleton"]')).toBeInTheDocument();
    expect(placeholder?.tagName).toBe("SPAN");
    expect(placeholder).toHaveAttribute("aria-hidden", "true");
    expect(pillCount).not.toHaveClass("count");
    expect(footer).toBeInTheDocument();
    expect(shell).not.toHaveClass("pop-up");

    rerender(card("0", false, true));
    expect(screen.getByRole("button", { name: "전체 0" })).toBe(pill);
    expect(pill.querySelector('[data-slot="filter-pill-count"]')).toBe(pillCount);
    expect(pillCount).toHaveClass("count");
    expect(pillCount).toHaveTextContent("0");
    expect(screen.getByRole("button", { name: "더 많은 항목 불러오기" })).toBeInTheDocument();

    rerender(card("1234", false, false));
    expect(screen.getByRole("button", { name: "전체 1234" })).toBe(pill);
    expect(pillCount).toHaveTextContent("1234");
    expect(screen.getByRole("button", { name: "기타 0" })).toBe(otherPill);
    expect(part("")).toBe(shell);
    expect(part("_header")).toBe(header);
    expect(header?.querySelector('[data-slot="list-count"]')).toBe(countSlot);
    expect(countSlot).toHaveTextContent("1234");
    expect(part("_body")).toBe(body);
    expect(part("_load-more")).toBe(footer);
    expect(screen.queryByRole("button", { name: "더 많은 항목 불러오기" })).toBeNull();
  });

  it("keeps the same empty footer wrapper while pending, then fills it when more pages exist", () => {
    const wrapper = (loadMore: boolean) => (
      <ListCard
        data-component={CARD_DATA_COMPONENT}
        title="테스트 목록"
        filters={[]}
        loadMore={loadMore}
        onLoadMore={jest.fn()}
      >
        <p>행</p>
      </ListCard>
    );
    const { container, rerender } = render(wrapper(false));
    const footer = () => container.querySelector('[data-slot="list-card-load-more"]');
    const pendingFooter = footer();

    // :empty must keep matching while pending so the scroll-lock selector stays off.
    expect(pendingFooter).toBeEmptyDOMElement();
    expect(pendingFooter?.matches(":empty")).toBe(true);

    rerender(wrapper(true));
    expect(footer()).toBe(pendingFooter);
    expect(pendingFooter?.matches(":empty")).toBe(false);
    expect(screen.getByRole("button", { name: "더 많은 항목 불러오기" })).toBeInTheDocument();
  });

  it("reserves the idle button box on the empty footer through a CSS-only sizer", () => {
    const css = readFileSync(
      join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"),
      "utf8",
    );
    const rule = css.match(/^\.list-card-load-more:empty::before \{([^}]+)\}/m)?.[1];

    expect(rule).toBeDefined();
    expect(rule).toMatch(/display:\s*block;/);
    expect(rule).toMatch(/padding-bottom:\s*calc\(0\.125rem \+ 20px\);/);
    expect(rule).toMatch(/font-size:\s*0\.78rem;/);
    expect(rule).toMatch(/visibility:\s*hidden;/);
    expect(rule).toMatch(/pointer-events:\s*none;/);
    // The scroll-lock selector must still key off :empty, not a wrapper marker.
    expect(css).toContain(".list-card:has(.list-card-load-more:not(:empty)) .list-card-scroll");
  });

  it("renders custom footer content instead of the default button", () => {
    renderCard({
      loadMore: (
        <button type="button" data-component={`${CARD_DATA_COMPONENT}_load-more_custom`}>
          직접 만든 더보기
        </button>
      ),
    });

    expect(screen.getByRole("button", { name: "직접 만든 더보기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "더 많은 항목 불러오기" })).toBeNull();
  });

  it("locks the default button while the next page loads", () => {
    renderCard({ onLoadMore: jest.fn(), isLoadingMore: true });

    const button = screen.getByRole("button", { name: "더 많은 항목 불러오기" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector('[data-slot="spinner"]')).not.toBeNull();
  });
});
