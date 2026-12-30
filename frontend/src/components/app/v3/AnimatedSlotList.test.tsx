import { render, screen } from "@testing-library/react";
import { AnimatedSlotList } from "./AnimatedSlotList";

type Row = { id: string; name: string; group?: string; label?: string };
const rows: Row[] = [
  { id: "GREETING", name: "첫 인사", group: "mother", label: "산모 대상" },
  { id: "CONTRACT_GUIDE", name: "계약서 작성 안내", group: "mother", label: "산모 대상" },
  { id: "PROVIDER_NOTICE", name: "제공인력 안내문", group: "provider", label: "제공인력 대상" },
];
const group = (row: Row) => row.group && row.label ? { id: row.group, label: row.label } : undefined;

describe("AnimatedSlotList optional groups", () => {
  it("renders one heading at each group boundary without changing item order", () => {
    const { container } = render(<AnimatedSlotList data-component="desktop_messages_templates_list" items={rows} isLoading={false}
      getItemGroup={group} render={({ item }) => item?.name} />);
    expect(screen.getAllByRole("heading").map((node) => node.textContent)).toEqual(["산모 대상", "제공인력 대상"]);
    expect(container.textContent).toBe("산모 대상첫 인사계약서 작성 안내제공인력 대상제공인력 안내문");
    expect(screen.getByText("산모 대상")).toHaveAttribute("data-component", "desktop_messages_templates_list_group-mother_heading");
  });

  it("keeps older responses without group metadata ungrouped", () => {
    const list = (isLoading: boolean) => (
      <AnimatedSlotList items={rows.map(({ id, name }) => ({ id, name }))} isLoading={isLoading}
        getItemGroup={group} render={({ item }) => item?.name} />
    );
    const view = render(list(true));
    const leadingSlot = view.container.querySelector('[data-slot="group-heading"]');
    expect(leadingSlot?.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();

    view.rerender(list(false));
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(view.container.querySelector('[data-slot="group-heading"]')).toBe(leadingSlot);
    expect(leadingSlot).toBeEmptyDOMElement();
  });

  it("reserves the heading and first card before server grouping metadata arrives", () => {
    const list = (items: Row[], isLoading: boolean) => (
      <AnimatedSlotList items={items} isLoading={isLoading} getItemGroup={group}
        render={({ item }) => item?.name} />
    );
    const view = render(list([], true));
    const heading = view.container.querySelector('[data-slot="group-heading"]')!;
    const first = heading.nextElementSibling;
    expect(heading).toHaveAttribute("aria-hidden", "true");
    expect(heading.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();

    view.rerender(list(rows.slice(0, 1), true));
    expect(screen.getByRole("heading", { name: "산모 대상" })).toBe(heading);
    expect(heading.nextElementSibling).toBe(first);

    view.rerender(list(rows, false));
    expect(screen.getByRole("heading", { name: "산모 대상" })).toBe(heading);
    expect(screen.getByText("첫 인사")).toBe(first);
    expect(screen.getByRole("heading", { name: "제공인력 대상" })).toBeInTheDocument();
  });
});
