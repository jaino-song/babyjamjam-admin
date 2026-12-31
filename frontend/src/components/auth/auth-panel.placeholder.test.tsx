import { render, screen } from "@testing-library/react";

import { AuthPanel } from "./auth-panel";

describe("AuthPanel header placeholder", () => {
  it("reserves title and subtitle lines without text, exposure or focus", () => {
    const { container } = render(
      <AuthPanel data-component="desktop_test_panel" headerPlaceholder title="ignored" subtitle="ignored">
        <p>body</p>
      </AuthPanel>,
    );
    const header = container.querySelector('[data-component="desktop_test_panel_header"]');
    expect(header).toHaveAttribute("aria-hidden", "true");
    expect(header).toHaveAttribute("inert");
    expect(header).toHaveClass("invisible");
    expect(container.querySelector('[data-component="desktop_test_panel_title"]')?.textContent).toBe(" ");
    expect(container.querySelector('[data-component="desktop_test_panel_subtitle"]')?.textContent).toBe(" ");
    expect(screen.queryByText("ignored")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("renders the real header by default", () => {
    render(
      <AuthPanel title="제목" subtitle="부제">
        <p>body</p>
      </AuthPanel>,
    );
    expect(screen.getByRole("heading", { name: "제목" })).toBeInTheDocument();
    expect(screen.getByText("부제")).not.toHaveAttribute("aria-hidden");
  });

  it("draws the placeholder subtitle as childless generated content with the loaded subtitle's classes", () => {
    const loaded = render(
      <AuthPanel data-component="desktop_test_panel" title="제목" subtitle="지점을 선택해 주세요.">
        <p>body</p>
      </AuthPanel>,
    );
    const loadedClass = loaded.container.querySelector('[data-component="desktop_test_panel_subtitle"]')?.className ?? "";
    loaded.unmount();

    const { container } = render(
      <AuthPanel
        data-component="desktop_test_panel"
        headerPlaceholder
        headerPlaceholderSubtitle="지점을 선택해 주세요."
        title="ignored"
        subtitle="ignored"
      >
        <p>body</p>
      </AuthPanel>,
    );
    const subtitle = container.querySelector('[data-component="desktop_test_panel_subtitle"]') as HTMLElement;
    expect(subtitle).toHaveAttribute("data-placeholder-text", "지점을 선택해 주세요.");
    expect(subtitle.childNodes).toHaveLength(0);
    expect(subtitle.className.split(" ").filter((c) => !loadedClass.split(" ").includes(c))).toEqual([
      "before:content-[attr(data-placeholder-text)]",
    ]);
    expect(loadedClass.split(" ").filter((c) => !subtitle.className.split(" ").includes(c))).toEqual([]);
    expect(container.textContent?.replace(/\u00a0/g, "")).toBe("body");
  });
});
