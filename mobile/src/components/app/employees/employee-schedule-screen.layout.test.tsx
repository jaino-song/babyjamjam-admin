import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";

import { ListCard, ListCountSkeleton } from "@/components/app/mobile-redesign/primitives";

it("stacks schedule search and protects the magnifier and input at narrow widths", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(join(__dirname, "employee-schedule-screen.module.css"), "utf8");
  document.head.append(style);
  try {
    const { container } = render(<div className="toolbar"><div data-slot="search-bar"><svg aria-label="Search" /><input aria-label="Schedule search" /></div><div data-slot="month-controls">Month</div></div>);
    expect(container.firstElementChild).toHaveStyle({ flexDirection: "column", alignItems: "stretch" });
    expect(screen.getByRole("textbox").parentElement).toHaveStyle({ width: "100%", margin: "0px", padding: "0px 12px", boxSizing: "border-box" });
    expect(screen.getByRole("textbox")).toHaveStyle({ minWidth: "0", width: "0px" });
    expect(screen.getByLabelText("Search")).toHaveStyle({ flexShrink: "0" });
  } finally {
    style.remove();
  }
});

it("removes shared entrance animations from the mounted card and arriving rows", () => {
  const style = document.createElement("style");
  style.textContent = `
    .list-card { animation: mobile-redesign-pop-up 0.4s both; }
    .list-item { animation: mobile-list-pop-up 0.4s both; }
    ${readFileSync(join(__dirname, "employee-schedule-screen.module.css"), "utf8")
      .replaceAll(/:global\(([^)]+)\)/g, "$1")}
  `;
  document.head.append(style);
  try {
    const { container } = render(
      <div className="listPaneContent">
        <div className="listCard list-card">
          <div data-slot="schedule-entry-list">
            <button type="button" className="list-item">고객</button>
          </div>
        </div>
      </div>,
    );
    expect(container.querySelector(".listCard")).toHaveStyle({ animation: "none" });
    expect(screen.getByRole("button", { name: "고객" })).toHaveStyle({ animation: "none" });
  } finally {
    style.remove();
  }
});

it("keeps the same four-digit filter count slot from pending through loaded counts", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(join(__dirname, "employee-schedule-screen.module.css"), "utf8")
    .replaceAll(/:global\(([^)]+)\)/g, "$1");
  document.head.append(style);
  const cardBase = "mobile_employees-schedule_screen_root_sliding-card_stage_list-pane_content_calendar-card";
  const countBase = `${cardBase}_filters_pill_count`;
  const renderCard = (count?: number) => (
    <ListCard
      data-component={cardBase}
      className="listCard"
      title="12월"
      filters={[
        {
          label: "전체",
          count: (
            <span className="dataCount" data-component={countBase} data-slot="schedule-count">
              {count === undefined ? <ListCountSkeleton data-component={`${countBase}_skeleton`} /> : count}
            </span>
          ),
        },
      ]}
      loadMore={false}
    >
      {null}
    </ListCard>
  );

  try {
    const { rerender } = render(renderCard());
    const pill = screen.getByRole("button", { name: "전체" });
    const countSlot = pill.querySelector('[data-slot="schedule-count"]');
    expect(countSlot?.firstElementChild).toHaveAttribute("data-source-component", "ListCountSkeleton");
    const matchingRules = Array.from(style.sheet?.cssRules ?? []).filter(
      (rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && countSlot?.matches(rule.selectorText) === true,
    );
    expect(matchingRules.some((rule) => rule.style.getPropertyValue("inline-size") === "4ch")).toBe(true);
    expect(matchingRules.some((rule) => rule.style.getPropertyValue("font-variant-numeric") === "tabular-nums")).toBe(true);

    for (const count of [999, 1000]) {
      rerender(renderCard(count));
      expect(screen.getByRole("button", { name: `전체 ${count}` })).toBe(pill);
      expect(pill.querySelector('[data-slot="schedule-count"]')).toBe(countSlot);
    }
  } finally {
    style.remove();
  }
});
