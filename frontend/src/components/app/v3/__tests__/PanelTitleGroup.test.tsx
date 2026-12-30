import { fireEvent, render, screen, within } from "@testing-library/react";
import { PanelTitleGroup } from "../PanelTitleGroup";

test("preserves all title, subtitle, badge and class props with literal full namespaces", () => {
  const { container } = render(<PanelTitleGroup data-component="desktop_test_panel_title-group" title="Panel title" subtitle="Panel subtitle"
    badgesLeft={<span>Left badge</span>} badges={<span>Title badge</span>} badgesRight={<span>Right badge</span>}
    className="root-override" titleClassName="title-override" subtitleClassName="subtitle-override" />);
  const root = container.firstElementChild!;
  expect(root).toHaveAttribute("data-source-component", "PanelTitleGroup");
  expect(root).toHaveClass("flex", "min-w-0", "flex-col", "root-override");
  expect(screen.getByRole("heading", { name: "Panel title" })).toHaveClass("truncate", "font-bold", "text-v3-dark", "title-override");
  expect(screen.getByText("Panel subtitle")).toHaveAttribute("data-slot", "panel-subtitle");
  expect(screen.getByText("Panel subtitle")).toHaveClass("text-v3-text-muted", "subtitle-override");
  const row = root.firstElementChild!;
  expect([...row.children].map((node) => node.textContent)).toEqual(["Left badge", "Panel title", "Title badge", "Right badge"]);
  expect([...root.children]).toEqual([row, screen.getByText("Panel subtitle")]);
  expect(screen.getByText("Right badge").parentElement).toHaveClass("ml-auto", "flex", "shrink-0");
  expect([...container.querySelectorAll("[data-component]")].map((node) => node.getAttribute("data-component"))).toEqual([
    "desktop_test_panel_title-group", "desktop_test_panel_title-group_title-row", "desktop_test_panel_title-group_title-row_title",
    "desktop_test_panel_title-group_title-row_badges-right", "desktop_test_panel_title-group_subtitle",
  ]);
});

test("uses an in-flow text line for the loading subtitle and preserves the slot when text arrives", () => {
  const props = {
    "data-component": "desktop_test_panel_title-group",
    title: "Panel title",
  };
  const { container, rerender } = render(<PanelTitleGroup {...props} isSubtitleLoading />);
  const heading = screen.getByRole("heading", { name: "Panel title" });
  const subtitleSlot = container.querySelector('[data-slot="panel-subtitle"]')!;
  const strut = subtitleSlot.firstElementChild;
  const placeholder = subtitleSlot.querySelector('[data-slot="skeleton"]');

  expect(subtitleSlot).toHaveAttribute("aria-busy", "true");
  expect(subtitleSlot).toHaveClass("relative");
  expect(subtitleSlot).not.toHaveClass("min-h-[1lh]");
  expect(strut).toHaveAttribute("aria-hidden", "true");
  expect(strut?.textContent).toBe("\u200b");
  expect(placeholder).toHaveAttribute("aria-hidden", "true");
  expect(placeholder).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle_placeholder");
  expect(placeholder).toHaveClass("absolute");

  const subtitle = "A longer subtitle that may wrap across multiple lines";
  rerender(<PanelTitleGroup {...props} isSubtitleLoading={false} subtitle={subtitle} />);

  expect(screen.getByRole("heading", { name: "Panel title" })).toBe(heading);
  expect(screen.getByText(subtitle)).toBe(subtitleSlot);
  expect(subtitleSlot.textContent).toBe(subtitle);
  expect(subtitleSlot).not.toHaveAttribute("aria-busy");
  expect(strut).not.toBeInTheDocument();
  expect(placeholder).not.toBeInTheDocument();
});

test.each([{}, { "data-component": "" }])("omits all owned metadata for %j while retaining optional content", (metadata) => {
  const { container } = render(<PanelTitleGroup title="Optional title" subtitle="Optional subtitle" badgesLeft={<span>Left</span>}
    badges={<span>Middle</span>} badgesRight={<span>Right</span>} {...metadata} />);
  expect(container.firstElementChild).toHaveAttribute("data-source-component", "PanelTitleGroup");
  expect(screen.getByRole("heading", { name: "Optional title" })).toBeInTheDocument();
  expect(screen.getByText("Optional subtitle")).toHaveAttribute("data-slot", "panel-subtitle");
  expect([...container.firstElementChild!.firstElementChild!.children].map((node) => node.textContent)).toEqual(["Left", "Optional title", "Middle", "Right"]);
  expect(container.querySelectorAll("[data-component]")).toHaveLength(0);
});

test("keeps the minimal omitted call and caller-authored badge metadata intact", () => {
  const { container, rerender } = render(<PanelTitleGroup title="Minimal title" />);
  expect(screen.getByRole("heading", { name: "Minimal title" })).toBeInTheDocument();
  expect(container.querySelector('[data-slot="panel-subtitle"]')).toBeNull();
  expect(container.querySelectorAll("[data-component]")).toHaveLength(0);
  rerender(<PanelTitleGroup title="Minimal title" badges={<span data-component="caller_badge">Owned badge</span>} />);
  expect(screen.getByText("Owned badge")).toHaveAttribute("data-component", "caller_badge");
  expect(container.querySelectorAll("[data-component]")).toHaveLength(1);
});

test("renders an optional one-line notice on the subtitle's own line with its tone and icon", () => {
  const { container, rerender } = render(<PanelTitleGroup data-component="desktop_test_panel_title-group" title="Panel title" subtitle="Panel subtitle"
    notice={{ icon: <svg data-testid="notice-icon" />, content: "계약서는 따로 확인해 주세요." }} />);
  const notice = screen.getByRole("status");
  expect(notice).toHaveAttribute("data-slot", "panel-notice");
  expect(notice).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle-row_notice");
  expect(notice).toHaveAttribute("data-tone", "warning");
  expect(notice).toHaveClass("text-status-warning-fg");
  expect(notice).toHaveTextContent("계약서는 따로 확인해 주세요.");
  expect(notice.firstElementChild).toContainElement(screen.getByTestId("notice-icon"));
  expect(screen.getByTestId("notice-icon").nextElementSibling).toBe(screen.getByText("계약서는 따로 확인해 주세요."));
  // The full text stays in the DOM and in the tooltip while the visible line is cut with an ellipsis.
  expect(screen.getByText("계약서는 따로 확인해 주세요.")).toHaveAttribute("title", "계약서는 따로 확인해 주세요.");
  expect(screen.getByText("계약서는 따로 확인해 주세요.")).toHaveClass("min-w-0", "truncate");
  // Subtitle and notice share one row, so the group gains no row of its own for the notice.
  const root = container.firstElementChild!;
  const row = notice.parentElement!;
  expect(row).toHaveAttribute("data-slot", "panel-subtitle-row");
  expect(row).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle-row");
  expect(root.lastElementChild).toBe(row);
  expect(root.children).toHaveLength(2);
  expect([...row.children]).toEqual([screen.getByText("Panel subtitle"), notice]);
  expect(screen.getByText("Panel subtitle")).toHaveClass("shrink-0", "whitespace-nowrap");

  // Absent: nothing is reserved, and the subtitle returns to its own plain element.
  rerender(<PanelTitleGroup data-component="desktop_test_panel_title-group" title="Panel title" subtitle="Panel subtitle" notice={null} />);
  expect(container.querySelector('[data-slot="panel-subtitle-row"]')).toBeNull();
  expect(container.firstElementChild!.children).toHaveLength(2);
  expect(screen.getByText("Panel subtitle").parentElement).toBe(container.firstElementChild);
  expect(screen.getByText("Panel subtitle")).not.toHaveClass("shrink-0");

  // No subtitle to sit beside: the notice is never dropped and takes its own line.
  rerender(<PanelTitleGroup title="Panel title" notice={{ tone: "info", content: "참고" }} />);
  expect(screen.getByRole("status")).toHaveClass("text-status-info-fg", "mt-[calc(6px*var(--glint-ui-scale,1))]");
  expect(screen.getByRole("status")).not.toHaveAttribute("data-component");
  expect(container.querySelector('[data-slot="panel-subtitle-row"]')).toBeNull();

  rerender(<PanelTitleGroup title="Panel title" notice={null} />);
  expect(container.querySelector('[data-slot="panel-notice"]')).toBeNull();
});

const NOTICE = "제공기록지가 완료되지 않았습니다. 확인해 주세요";

describe("stable lines", () => {
  const props = { "data-component": "desktop_test_panel_title-group", title: "홍길동" };

  test("fixes the title row and the subtitle line, and never wraps either, with or without values", () => {
    const { container, rerender } = render(<PanelTitleGroup {...props} stableLines badges={<span>배지</span>} subtitle="일반 · 20일"
      notice={{ content: NOTICE }} />);
    const row = (name: string) => container.querySelector(`[data-component="desktop_test_panel_title-group_${name}"]`) as HTMLElement;
    const shape = () => [row("title-row").className, row("subtitle-row").className];
    const withValues = shape();
    expect(row("title-row")).toHaveClass("flex-nowrap", "h-[calc(26px*var(--glint-ui-scale,1))]", "overflow-x-auto");
    expect(row("title-row")).not.toHaveClass("flex-wrap");
    expect(row("subtitle-row")).toHaveClass("h-[calc(21px*var(--glint-ui-scale,1))]");
    expect(screen.getByRole("heading", { name: "홍길동" })).toHaveAttribute("title", "홍길동");

    // Nothing to show: the same two rows remain, the subtitle line is empty but present.
    rerender(<PanelTitleGroup {...props} stableLines />);
    expect(shape()).toEqual(withValues);
    expect(row("subtitle-row_subtitle")).toBeEmptyDOMElement();
    expect(row("subtitle-row_subtitle")).toHaveClass("h-[calc(21px*var(--glint-ui-scale,1))]", "leading-[calc(21px*var(--glint-ui-scale,1))]");
    expect(container.firstElementChild!.children).toHaveLength(2);
  });

  test("keeps the subtitle row structural and every child under its path", () => {
    const { container } = render(<PanelTitleGroup {...props} stableLines isSubtitleLoading notice={{ content: NOTICE }} />);
    const row = container.querySelector('[data-slot="panel-subtitle-row"]')!;
    expect(row).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle-row");
    expect(row).not.toHaveAttribute("data-source-component");
    expect(row.querySelector('[data-slot="panel-subtitle"]')).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle-row_subtitle");
    expect(row.querySelector('[data-slot="skeleton"]')).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle-row_subtitle_placeholder");
    expect(row.querySelector('[data-slot="panel-notice"]')).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle-row_notice");
    expect(container.querySelectorAll('[data-source-component="PanelTitleGroup"]')).toHaveLength(1);
  });

  test("keeps a long title at its full width in the scrolling row instead of cutting it", () => {
    render(<PanelTitleGroup {...props} title="가나다라마바사" stableLines badges={<span>배지</span>} />);
    const heading = screen.getByRole("heading", { name: "가나다라마바사" });
    expect(heading).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(heading).not.toHaveClass("truncate");
    expect(heading).toHaveTextContent("가나다라마바사");
  });

  test("leaves the default group untouched", () => {
    const { container } = render(<PanelTitleGroup {...props} subtitle="부제" />);
    expect(container.querySelector('[data-component$="_title-row"]')).toHaveClass("flex-wrap");
    expect(container.querySelector('[data-slot="panel-subtitle-row"]')).toBeNull();
    expect(screen.getByRole("heading", { name: "홍길동" })).not.toHaveAttribute("title");
  });
});

describe("scrolling title row", () => {
  const original = {
    scrollWidth: Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth"),
    clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth"),
  };
  const sizes = { scroll: 0, client: 0 };
  beforeEach(() => {
    Object.defineProperty(Element.prototype, "scrollWidth", { configurable: true, get() { return (this as Element).getAttribute("data-component")?.endsWith("_title-row") ? sizes.scroll : 0; } });
    Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get() { return (this as Element).getAttribute("data-component")?.endsWith("_title-row") ? sizes.client : 0; } });
  });
  afterEach(() => {
    for (const key of ["scrollWidth", "clientWidth"] as const) {
      if (original[key]) Object.defineProperty(Element.prototype, key, original[key]!);
      else delete (Element.prototype as unknown as Record<string, unknown>)[key];
    }
  });
  const renderRow = () => render(<PanelTitleGroup data-component="desktop_test_panel_title-group" title="가나다라마바사" stableLines badges={<span>배지</span>} />);

  test("is a named keyboard stop only while its content overflows", () => {
    Object.assign(sizes, { scroll: 300, client: 200 });
    const { container, rerender } = renderRow();
    const row = container.querySelector('[data-component="desktop_test_panel_title-group_title-row"]')!;
    expect(row).toHaveAttribute("tabindex", "0");
    expect(row).toHaveAttribute("role", "group");
    expect(screen.getByRole("group", { name: "가나다라마바사" })).toBe(row);

    Object.assign(sizes, { scroll: 200, client: 200 });
    rerender(<PanelTitleGroup data-component="desktop_test_panel_title-group" title="가나다라마바사" stableLines badges={<span>배지!</span>} />);
    expect(row).not.toHaveAttribute("tabindex");
    expect(row).not.toHaveAttribute("role");
  });
});

describe("notice disclosure", () => {
  const widths = { scroll: 0, client: 0 };
  const original = {
    scrollWidth: Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth"),
    clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth"),
  };
  const globals = globalThis as { ResizeObserver?: unknown };
  const originalObserver = globals.ResizeObserver;

  beforeEach(() => {
    Object.defineProperty(Element.prototype, "scrollWidth", { configurable: true, get() { return (this as Element).hasAttribute("title") ? widths.scroll : 0; } });
    Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get() { return (this as Element).hasAttribute("title") ? widths.client : 0; } });
    globals.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  });
  afterEach(() => {
    for (const key of ["scrollWidth", "clientWidth"] as const) {
      if (original[key]) Object.defineProperty(Element.prototype, key, original[key]!);
      else delete (Element.prototype as unknown as Record<string, unknown>)[key];
    }
    globals.ResizeObserver = originalObserver;
  });

  const renderNotice = () => render(<PanelTitleGroup data-component="desktop_test_panel_title-group" title="홍길동" subtitle="일반 · 20일" stableLines
    notice={{ icon: <svg data-testid="icon" />, content: NOTICE }} />);

  test("stays the plain inline text at a width that fits it", () => {
    Object.assign(widths, { scroll: 248, client: 248 });
    renderNotice();
    const text = screen.getByText(NOTICE);
    expect(text).not.toHaveAttribute("role");
    expect(text).not.toHaveAttribute("tabindex");
    fireEvent.click(text);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("opens from the icon too once the text is cut, so the whole visible notice is one control", () => {
    Object.assign(widths, { scroll: 248, client: 0 });
    renderNotice();
    const control = screen.getByRole("button", { name: NOTICE });
    expect(control).toContainElement(screen.getByTestId("icon"));
    expect(control).toHaveClass("relative", "after:w-[max(100%,calc(44px*var(--glint-ui-scale,1)))]");
    fireEvent.click(screen.getByTestId("icon"));
    expect(screen.getByRole("dialog")).toHaveTextContent(NOTICE);
    fireEvent.click(screen.getByTestId("icon"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("opens the full text by keyboard or tap once it is cut, and closes it again, without touching the row", () => {
    Object.assign(widths, { scroll: 248, client: 158 });
    const { container } = renderNotice();
    const row = container.querySelector('[data-slot="panel-subtitle-row"]')!;
    const rowChildren = [...row.children];
    const text = screen.getByRole("button", { name: NOTICE });
    expect(text).toHaveAttribute("tabindex", "0");
    expect(text).toHaveAttribute("aria-expanded", "false");
    expect(text).toHaveAttribute("title", NOTICE);

    fireEvent.keyDown(text, { key: "Enter" });
    const disclosure = screen.getByRole("dialog");
    expect(disclosure).toHaveTextContent(NOTICE);
    expect(disclosure).toHaveAttribute("data-component", "desktop_test_panel_title-group_subtitle-row_notice_disclosure");
    expect(text).toHaveAttribute("aria-expanded", "true");
    // The panel is portaled: the header's own row is unchanged.
    expect(within(row as HTMLElement).queryByRole("dialog")).toBeNull();
    expect([...row.children]).toEqual(rowChildren);

    fireEvent.click(text);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(text);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.keyDown(text, { key: " " });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
