import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Autocomplete } from "./Autocomplete";

type Item = { id: number; name: string };

const items: Item[] = [{ id: 1, name: "김산모" }];

type TestProps = Partial<React.ComponentProps<typeof Autocomplete<Item>>>;

function TestAutocomplete(props: TestProps) {
  const [value, setValue] = useState(props.value ?? null);
  return (
    <Autocomplete<Item>
      name="client"
      data-component="test_autocomplete"
      items={items}
      getItemKey={(item) => item.id}
      getItemLabel={(item) => item.name}
      label="산모"
      {...props}
      value={value}
      onChange={(item) => {
        setValue(item);
        props.onChange?.(item);
      }}
    />
  );
}

const renderAutocomplete = (props: TestProps = {}) => render(<TestAutocomplete {...props} />);

const slotOf = (input: HTMLElement) =>
  document.getElementById(input.getAttribute("aria-describedby") ?? "") as HTMLElement;

// jsdom needs pointerType to exercise the mouse, touch and pen paths separately.
const originalPointerEvent = Object.getOwnPropertyDescriptor(window, "PointerEvent");
beforeAll(() => {
  if (!originalPointerEvent) {
    class PointerEventPolyfill extends MouseEvent {
      pointerType: string;
      constructor(type: string, init: MouseEventInit & { pointerType?: string } = {}) {
        super(type, init);
        this.pointerType = init.pointerType ?? "";
      }
    }
    Object.defineProperty(window, "PointerEvent", { value: PointerEventPolyfill, configurable: true });
  }
});
afterAll(() => {
  if (!originalPointerEvent) delete (window as { PointerEvent?: typeof PointerEvent }).PointerEvent;
});

describe("Autocomplete completed activation", () => {
  it.each(["touch", "pen"])("keeps %s contact and cancelled scrolling inert", (pointerType) => {
    const onChange = jest.fn();
    renderAutocomplete({ onChange });
    fireEvent.focus(screen.getByLabelText("산모"));
    const option = screen.getByText("김산모");

    expect(fireEvent.pointerDown(option, { pointerType, clientY: 180 })).toBe(true);
    fireEvent.blur(screen.getByLabelText("산모"), { relatedTarget: null });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();

    fireEvent.pointerMove(option, { pointerType, clientY: 100 });
    fireEvent.pointerMove(document.body, { pointerType, clientY: 20 });
    fireEvent.pointerCancel(option, { pointerType });

    // A browser cancels the native click during scrolling; jsdom cannot simulate scrolling.
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("산모")).toHaveValue("");
    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
  });

  it.each(["touch", "pen"])("selects exactly once after a completed %s click", (pointerType) => {
    const onChange = jest.fn();
    const secondItem = { id: 2, name: "이산모" };
    renderAutocomplete({ onChange, items: [...items, secondItem] });
    const input = screen.getByLabelText("산모");
    fireEvent.focus(input);
    const option = screen.getByText(secondItem.name);

    fireEvent.pointerDown(option, { pointerType });
    fireEvent.pointerUp(option, { pointerType });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(option);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(secondItem);
    expect(input).toHaveValue(secondItem.name);
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
  });

  it("preserves mouse focus until a completed click selects", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    renderAutocomplete({ onChange });
    const input = screen.getByLabelText("산모");
    await user.click(input);
    const option = screen.getByText("김산모");

    await user.pointer({ target: option, keys: "[MouseLeft>]" });
    expect(input).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    await user.pointer({ target: option, keys: "[/MouseLeft]" });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(items[0]);
    expect(input).toHaveValue("김산모");
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
  });

  it("selects the keyboard-highlighted item with ArrowDown and Enter", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    renderAutocomplete({ onChange });
    await user.click(screen.getByLabelText("산모"));
    await user.keyboard("{ArrowDown}{Enter}");

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(items[0]);
    expect(screen.getByLabelText("산모")).toHaveValue("김산모");
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
  });

  it("keeps a disabled field inert for mouse and keyboard", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    const onSelect = jest.fn();
    renderAutocomplete({ disabled: true, onChange, manualEntry: { label: "직접 입력", onSelect } });
    const input = screen.getByLabelText("산모");
    await user.click(input);
    await user.keyboard("{ArrowDown}{Enter}");

    expect(input).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
  });

  it("keeps the list closed after disabling and re-enabling an open field", () => {
    const { rerender } = renderAutocomplete();
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "김" } });
    expect(screen.getByRole("listbox")).toBeVisible();

    rerender(<TestAutocomplete disabled />);
    expect(input).toBeDisabled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    rerender(<TestAutocomplete />);
    expect(input).toBeEnabled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveValue("");
  });
});

describe("Autocomplete pick-only search", () => {
  const secondItem = { id: 2, name: "이산모" };
  const availableItems = [...items, secondItem];
  const scrollItems = Array.from({ length: 8 }, (_, index) => ({ id: index + 1, name: `산모 ${index + 1}` }));
  const rowHeight = 36;
  const listboxHeight = 200;

  function mockOptionGeometry() {
    const offsetTop = jest.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.parentElement ? Array.from(this.parentElement.children).indexOf(this) * rowHeight : 0;
    });
    const offsetHeight = jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(rowHeight);
    const clientHeight = jest.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(listboxHeight);
    return () => {
      offsetTop.mockRestore();
      offsetHeight.mockRestore();
      clientHeight.mockRestore();
    };
  }

  it("opens the full list and previews the selection as a placeholder", () => {
    renderAutocomplete({ value: secondItem, items: availableItems });
    const input = screen.getByRole("combobox", { name: "산모" });
    expect(input).toHaveValue(secondItem.name);
    expect(input).toHaveAttribute("aria-expanded", "false");
    fireEvent.focus(input);

    const list = screen.getByRole("listbox");
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("placeholder", secondItem.name);
    expect(input).toHaveAttribute("aria-controls", list.id);
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(within(list).getByRole("option", { name: secondItem.name, selected: true })).toBeVisible();
  });

  it("scrolls the options container to reveal the selected row", () => {
    const restoreGeometry = mockOptionGeometry();
    try {
      const selectedItem = scrollItems[6];
      renderAutocomplete({ value: selectedItem, items: scrollItems });
      fireEvent.focus(screen.getByRole("combobox"));

      const listbox = screen.getByRole("listbox");
      const selectedOption = within(listbox).getByRole("option", { name: selectedItem.name, selected: true });
      expect(listbox.scrollTop).toBeGreaterThan(0);
      expect(listbox.scrollTop).toBe(selectedOption.offsetTop + rowHeight - listboxHeight);
    } finally {
      restoreGeometry();
    }
  });

  it("fits the list on opening and when the visual viewport resizes", () => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 20, height: 450 });
    const originalViewport = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    const { unmount } = renderAutocomplete();
    try {
      const root = screen.getByTestId("test_autocomplete");
      const scrollIntoView = jest.fn();
      Object.defineProperty(root, "scrollIntoView", { value: scrollIntoView });
      const input = screen.getByRole("combobox");
      jest.spyOn(input, "getBoundingClientRect").mockReturnValue({
        x: 0, y: 256, width: 100, height: 44,
        top: 256, right: 100, bottom: 300, left: 0, toJSON: () => ({}),
      });
      fireEvent.focus(input);
      const list = screen.getByRole("listbox");
      expect(list).toHaveStyle({ maxHeight: "168px" });
      expect(scrollIntoView).not.toHaveBeenCalled();

      viewport.height = 360;
      act(() => { viewport.dispatchEvent(new Event("resize")); });
      expect(list).toHaveStyle({ maxHeight: "132px" });
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });

      viewport.height = 720;
      act(() => { viewport.dispatchEvent(new Event("resize")); });
      expect(list).toHaveStyle({ maxHeight: "200px" });
    } finally {
      unmount();
      if (originalViewport) Object.defineProperty(window, "visualViewport", originalViewport);
      else Reflect.deleteProperty(window, "visualViewport");
    }
  });

  it.each([secondItem, null])("discards the query on an outside press with selection %p", (value) => {
    const onChange = jest.fn();
    renderAutocomplete({ value, items: availableItems, onChange });
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "다른 이름" } });
    fireEvent.pointerDown(document.body, { pointerType: "touch" });

    expect(input).toHaveValue(value?.name ?? "");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the selection after erasing the query and leaving", () => {
    const onChange = jest.fn();
    renderAutocomplete({ value: secondItem, items: availableItems, onChange });
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "김" } });
    fireEvent.change(input, { target: { value: "" } });
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "Escape" });

    expect(input).toHaveValue(secondItem.name);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape from the focused toggle and discards the query", async () => {
    const user = userEvent.setup();
    renderAutocomplete({ items: availableItems });
    const input = screen.getByRole("combobox");
    await user.tab();
    await user.type(input, "김");
    await user.tab();

    expect(screen.getByRole("button", { name: "목록 닫기" })).toHaveFocus();
    expect(screen.getByRole("listbox")).toBeVisible();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("");
  });

  it.each([false, true])("closes when focus moves to another picker (after touch blur: %s)", (afterTouchBlur) => {
    render(
      <>
        <TestAutocomplete />
        <TestAutocomplete name="secondary" label="보조" data-component="test_secondary" />
        <button type="button">다음</button>
      </>,
    );
    const first = screen.getByRole("combobox", { name: "산모" });
    const second = screen.getByRole("combobox", { name: "보조" });
    act(() => first.focus());
    expect(first).toHaveAttribute("aria-expanded", "true");
    if (afterTouchBlur) {
      fireEvent.pointerDown(screen.getByRole("option"), { pointerType: "touch" });
      act(() => first.blur());
      fireEvent.pointerCancel(screen.getByRole("option"), { pointerType: "touch" });
      expect(first).toHaveAttribute("aria-expanded", "true");
    }
    act(() => second.focus());
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "true");
    act(() => screen.getByRole("button", { name: "다음" }).focus());
    expect(second).toHaveAttribute("aria-expanded", "false");
  });

  it("closes and restores the selection when tabbing out after a cancelled press", async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      renderAutocomplete({ value: secondItem, items: availableItems });
      const input = screen.getByRole("combobox");
      await user.tab();
      fireEvent.change(input, { target: { value: "김" } });
      const option = screen.getByRole("option", { name: items[0].name });
      fireEvent.pointerDown(option, { pointerType: "touch" });
      fireEvent.pointerCancel(option, { pointerType: "touch" });
      act(() => jest.advanceTimersByTime(80));
      expect(input).toHaveFocus();
      expect(screen.getByRole("listbox")).toBeVisible();

      await user.tab({ shift: true });

      expect(input).not.toHaveFocus();
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(input).toHaveValue(secondItem.name);
    } finally {
      jest.useRealTimers();
    }
  });

  it("selects the top-ranked match with Enter", () => {
    const onChange = jest.fn();
    renderAutocomplete({ items: availableItems, onChange, getMatchRank: (item) => -item.id });
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "김" } });
    expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "김산모" }).id);
    fireEvent.change(input, { target: { value: "산모" } });
    expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: secondItem.name }).id);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith(secondItem);
    expect(input).toHaveValue(secondItem.name);
  });

  it("keeps the keyboard-highlighted item active when matches rerank", () => {
    const onChange = jest.fn();
    const { rerender } = renderAutocomplete({ items: availableItems, onChange, getMatchRank: (item) => item.id });
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "산모" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: secondItem.name }).id);

    rerender(<TestAutocomplete items={availableItems} onChange={onChange} getMatchRank={(item) => -item.id} />);
    const activeDescendant = input.getAttribute("aria-activedescendant");
    const [firstOption] = screen.getAllByRole("option");
    expect(firstOption).toHaveTextContent(secondItem.name);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith(secondItem);
    expect(activeDescendant).toBe(firstOption.id);
  });

  it.each(["keyboard", "mouse"])("reveals the %s-highlighted option when results move it below the viewport", (inputMethod) => {
    const [firstItem, ...otherItems] = scrollItems;
    const restoreGeometry = mockOptionGeometry();
    try {
      const { rerender } = renderAutocomplete({ items: scrollItems });
      const input = screen.getByRole("combobox");
      fireEvent.focus(input);
      const listbox = screen.getByRole("listbox");
      const activeOption = within(listbox).getByRole("option", { name: firstItem.name });
      if (inputMethod === "keyboard") {
        fireEvent.keyDown(input, { key: "ArrowDown" });
      } else {
        fireEvent.pointerMove(activeOption, { pointerType: "mouse" });
      }
      expect(input).toHaveAttribute("aria-activedescendant", activeOption.id);
      expect(listbox.scrollTop).toBe(0);

      rerender(<TestAutocomplete items={[...otherItems, firstItem]} />);

      const movedOption = within(listbox).getByRole("option", { name: firstItem.name });
      expect(input).toHaveAttribute("aria-activedescendant", movedOption.id);
      expect(movedOption.offsetTop).toBeGreaterThan(listbox.clientHeight);
      expect(listbox.scrollTop).toBe(movedOption.offsetTop + rowHeight - listbox.clientHeight);
    } finally {
      restoreGeometry();
    }
  });

  it.each([
    ["moves to the last row", "ArrowDown", 0],
    ["stays on the last row", "ArrowUp", scrollItems.length - 1],
  ] as const)("reveals the keyboard-highlighted option after loading when it %s", (_, arrow, initialIndex) => {
    const restoreGeometry = mockOptionGeometry();
    try {
      const activeItem = scrollItems[initialIndex];
      const { rerender } = renderAutocomplete({ items: scrollItems });
      const input = screen.getByRole("combobox");
      fireEvent.focus(input);
      const listbox = screen.getByRole("listbox");
      fireEvent.keyDown(input, { key: arrow });

      const activeOption = within(listbox).getByRole("option", { name: activeItem.name });
      expect(input).toHaveAttribute("aria-activedescendant", activeOption.id);
      expect(listbox.scrollTop).toBe(Math.max(0, activeOption.offsetTop + rowHeight - listboxHeight));

      rerender(<TestAutocomplete items={scrollItems} isLoading />);
      expect(screen.getByRole("listbox")).toBe(listbox);
      expect(listbox).toHaveAttribute("aria-busy", "true");
      expect(within(listbox).queryByRole("option")).not.toBeInTheDocument();
      // jsdom does not reset scrollTop when the listbox empties.
      listbox.scrollTop = 0;

      const reloadedItems = [...scrollItems.filter((item) => item.id !== activeItem.id), activeItem];
      rerender(<TestAutocomplete items={reloadedItems} />);

      const returnedOption = within(listbox).getByRole("option", { name: activeItem.name });
      expect(input).toHaveAttribute("aria-activedescendant", returnedOption.id);
      expect(listbox.scrollTop).toBe(scrollItems.length * rowHeight - listboxHeight);
    } finally {
      restoreGeometry();
    }
  });

  it("keeps the scroll position when a later update returns an option missing after loading", () => {
    const [activeItem, ...otherItems] = scrollItems;
    const restoreGeometry = mockOptionGeometry();
    try {
      const { rerender } = renderAutocomplete({ items: scrollItems });
      const input = screen.getByRole("combobox");
      fireEvent.focus(input);
      const listbox = screen.getByRole("listbox");
      fireEvent.keyDown(input, { key: "ArrowDown" });

      const activeOption = within(listbox).getByRole("option", { name: activeItem.name });
      expect(input).toHaveAttribute("aria-activedescendant", activeOption.id);
      expect(listbox.scrollTop).toBe(0);

      rerender(<TestAutocomplete items={scrollItems} isLoading />);
      expect(listbox).toHaveAttribute("aria-busy", "true");

      rerender(<TestAutocomplete items={otherItems} />);
      expect(listbox).not.toHaveAttribute("aria-busy");
      expect(within(listbox).queryByRole("option", { name: activeItem.name })).not.toBeInTheDocument();

      rerender(<TestAutocomplete items={[...otherItems, activeItem]} />);

      const returnedOption = within(listbox).getByRole("option", { name: activeItem.name });
      expect(input).toHaveAttribute("aria-activedescendant", returnedOption.id);
      expect(listbox.scrollTop).toBe(0);
    } finally {
      restoreGeometry();
    }
  });

  it("selects the first remaining match when the keyboard-highlighted item disappears", () => {
    const onChange = jest.fn();
    const getMatchRank = (item: Item) => item.id;
    const { rerender } = renderAutocomplete({ items: availableItems, onChange, getMatchRank });
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "산모" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: secondItem.name }).id);

    rerender(<TestAutocomplete items={items} onChange={onChange} getMatchRank={getMatchRank} />);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith(items[0]);
  });

  it("leaves a no-result search open on Enter until manual entry is explicitly highlighted", () => {
    jest.useFakeTimers();
    try {
      const onChange = jest.fn();
      const onSelect = jest.fn();
      renderAutocomplete({ onChange, manualEntry: { label: "직접 입력", onSelect } });
      const input = screen.getByRole("combobox");
      fireEvent.change(input, { target: { value: "새 이름" } });

      expect(input).not.toHaveAttribute("aria-activedescendant");
      // Cancelling the keydown prevents implicit submission in an enclosing form.
      expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
      act(() => jest.advanceTimersByTime(100));
      expect(onChange).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(input).toHaveAttribute("aria-expanded", "true");

      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "직접 입력" }).id);
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onSelect).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(100));
      expect(onSelect).toHaveBeenCalledWith("새 이름");
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("ignores Enter during composition (%p)", (composition) => {
    const onChange = jest.fn();
    renderAutocomplete({ onChange });
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "김" } });
    fireEvent.keyDown(input, { key: "Enter", ...composition });

    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-expanded", "true");
  });

  it.each([
    [undefined, ["김산모", "이산모", "박산모"]],
    [(item: Item) => item.id === 1 ? 1 : 0, ["이산모", "박산모", "김산모"]],
  ] as const)("orders matches by rank and keeps original order for ties (%p)", (getMatchRank, expected) => {
    renderAutocomplete({ items: [...availableItems, { id: 3, name: "박산모" }], getMatchRank });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "산모" } });

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(expected);
  });

  it("only highlights a hovered row for a mouse pointer", () => {
    renderAutocomplete({ items: availableItems });
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);
    const lastOption = screen.getByRole("option", { name: secondItem.name });
    fireEvent.pointerMove(lastOption, { pointerType: "touch" });
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.pointerMove(lastOption, { pointerType: "mouse" });
    expect(input).toHaveAttribute("aria-activedescendant", lastOption.id);
    expect(lastOption).toHaveClass("bg-v3-primary/10");
  });

  it("highlights a partly visible option on hover without scrolling", () => {
    const restoreGeometry = mockOptionGeometry();
    try {
      renderAutocomplete({ items: scrollItems });
      const input = screen.getByRole("combobox");
      fireEvent.focus(input);
      const listbox = screen.getByRole("listbox");
      const firstOption = within(listbox).getByRole("option", { name: scrollItems[0].name });
      fireEvent.pointerMove(firstOption, { pointerType: "mouse" });
      expect(input).toHaveAttribute("aria-activedescendant", firstOption.id);
      expect(listbox.scrollTop).toBe(0);

      const partlyVisibleOption = within(listbox).getByRole("option", { name: scrollItems[5].name });
      expect(partlyVisibleOption.offsetTop).toBeLessThan(listbox.clientHeight);
      expect(partlyVisibleOption.offsetTop + partlyVisibleOption.offsetHeight).toBeGreaterThan(listbox.clientHeight);
      fireEvent.pointerMove(partlyVisibleOption, { pointerType: "mouse" });

      expect(input).toHaveAttribute("aria-activedescendant", partlyVisibleOption.id);
      expect(listbox.scrollTop).toBe(0);
    } finally {
      restoreGeometry();
    }
  });

  it("toggles the list and never invokes manual entry without a selection", async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const onSelect = jest.fn();
      renderAutocomplete({ value: null, items: availableItems, manualEntry: { label: "직접 입력", onSelect } });
      const input = screen.getByRole("combobox");

      await user.click(screen.getByRole("button", { name: "목록 열기" }));
      expect(input).toHaveAttribute("aria-expanded", "true");
      await user.type(input, "다른 이름");
      await user.click(screen.getByRole("button", { name: "목록 닫기" }));
      act(() => jest.advanceTimersByTime(100));

      expect(onSelect).not.toHaveBeenCalled();
      expect(input).toHaveAttribute("aria-expanded", "false");
      expect(input).toHaveValue("");
      expect(screen.getByRole("button", { name: "목록 열기" })).toBeVisible();
    } finally {
      jest.useRealTimers();
    }
  });

  it("opens from the selected input and closes on Escape without invoking manual entry", async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const onSelect = jest.fn();
      renderAutocomplete({ value: secondItem, items: availableItems, manualEntry: { label: "직접 입력", onSelect } });
      const input = screen.getByRole("combobox");
      const toggleName = /^목록 (열기|닫기)$/;

      expect(input).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("button", { name: toggleName })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "선택 해제" })).toBeVisible();

      await user.click(input);
      expect(input).toHaveAttribute("aria-expanded", "true");
      expect(screen.queryByRole("button", { name: toggleName })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "선택 해제" })).toBeVisible();
      await user.type(input, "다른 이름");
      await user.keyboard("{Escape}");
      act(() => jest.advanceTimersByTime(100));

      expect(onSelect).not.toHaveBeenCalled();
      expect(input).toHaveAttribute("aria-expanded", "false");
      expect(input).toHaveValue(secondItem.name);
      expect(screen.queryByRole("button", { name: toggleName })).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it("replaces the toggle with the clear button until the selection is cleared", () => {
    const props = {
      name: "client",
      "data-component": "test_autocomplete",
      items: availableItems,
      getItemKey: (item: Item) => item.id,
      getItemLabel: (item: Item) => item.name,
      onChange: jest.fn(),
    };
    const { container, rerender } = render(<Autocomplete {...props} value={secondItem} />);
    const clear = screen.getByRole("button", { name: "선택 해제" });
    const actions = container.querySelector('[data-component="test_autocomplete_actions"]');

    expect(actions?.querySelector("button:last-of-type")).toBe(clear);
    expect(container.querySelector('[data-slot="autocomplete-toggle"]')).not.toBeInTheDocument();

    fireEvent.click(clear);
    expect(props.onChange).toHaveBeenCalledWith(null);
    rerender(<Autocomplete {...props} value={null} />);

    expect(screen.getByRole("button", { name: "목록 열기" })).toHaveAttribute("data-slot", "autocomplete-toggle");
    expect(screen.queryByRole("button", { name: "선택 해제" })).not.toBeInTheDocument();
  });

  it("previews and clears a selection whose label comes from the fallback", () => {
    const onChange = jest.fn();
    renderAutocomplete({ fallbackValueLabel: "저장된 산모", onChange });
    const input = screen.getByRole("combobox");
    expect(input).toHaveValue("저장된 산모");
    expect(screen.queryByRole("button", { name: "목록 열기" })).not.toBeInTheDocument();
    fireEvent.focus(input);
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("placeholder", "저장된 산모");
    expect(screen.queryByRole("button", { name: "목록 닫기" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { selected: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "선택 해제" }));

    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("offers retry and manual entry for a load error without showing results or the empty message", () => {
    const onRetry = jest.fn();
    renderAutocomplete({
      loadError: { message: "목록을 불러오지 못했어요.", onRetry },
      emptyMessage: "검색 결과 없음",
      manualEntry: { label: "직접 입력", onSelect: jest.fn() },
    });
    fireEvent.focus(screen.getByRole("combobox"));

    expect(screen.getByText("목록을 불러오지 못했어요.")).toHaveAttribute("data-component", "test_autocomplete_error");
    expect(screen.queryByText("검색 결과 없음")).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "김산모" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "직접 입력" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows a load error without exposing a listbox when there is no manual entry", () => {
    renderAutocomplete({ loadError: { message: "목록을 불러오지 못했어요." } });
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);

    expect(screen.getByText("목록을 불러오지 못했어요.")).toBeVisible();
    expect(input).toHaveAttribute("data-state", "open");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-controls");
    expect(input).not.toHaveAttribute("aria-activedescendant");
  });
});

describe("Autocomplete free-text search", () => {
  function ControlledAutocomplete({
    onSelect = jest.fn(),
    ...props
  }: Pick<TestProps, "onChange" | "hideEmptyDropdown" | "manualEntry"> & {
    onSelect?: (query: string) => void;
  }) {
    const [text, setText] = useState("");
    return (
      <TestAutocomplete
        inputValue={text}
        onInputValueChange={setText}
        manualEntry={{ label: "직접 입력", onSelect }}
        {...props}
      />
    );
  }

  it("names and orients the toggle by the visible dropdown for free text", async () => {
    const user = userEvent.setup();
    render(<ControlledAutocomplete hideEmptyDropdown manualEntry={undefined} />);
    const input = screen.getByRole("combobox");
    await user.click(input);
    await user.type(input, "없는 이름");

    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
    expect(input).toHaveAttribute("aria-expanded", "false");
    const openToggle = screen.getByRole("button", { name: "목록 열기" });
    expect(openToggle).toHaveAttribute("title", "목록 열기");
    expect(openToggle.querySelector("svg")).not.toHaveClass("rotate-180");
    await user.click(openToggle);
    expect(input).toHaveFocus();
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
    expect(openToggle).toHaveAccessibleName("목록 열기");

    fireEvent.change(input, { target: { value: "김" } });
    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
    expect(input).toHaveAttribute("aria-expanded", "true");
    const closeToggle = screen.getByRole("button", { name: "목록 닫기" });
    expect(closeToggle).toHaveAttribute("title", "목록 닫기");
    expect(closeToggle.querySelector("svg")).toHaveClass("rotate-180");
    await user.click(closeToggle);
    expect(input).not.toHaveFocus();
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
  });

  it("lets Escape from the focused toggle propagate uncancelled when the dropdown is hidden", async () => {
    const user = userEvent.setup();
    render(<ControlledAutocomplete hideEmptyDropdown manualEntry={undefined} />);
    const input = screen.getByRole("combobox");
    await user.type(input, "없는 이름");
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: "목록 열기" });
    await user.tab();
    expect(toggle).toHaveFocus();
    expect(fireEvent.keyDown(toggle, { key: "Escape" })).toBe(true);
  });

  it("closes with the toggle without invoking manual entry for free text", async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const onSelect = jest.fn();
      render(<ControlledAutocomplete onSelect={onSelect} />);
      const input = screen.getByRole("combobox");

      await user.type(input, "새 이름");
      await user.click(screen.getByRole("button", { name: "목록 닫기" }));
      act(() => jest.advanceTimersByTime(100));

      expect(onSelect).not.toHaveBeenCalled();
      expect(input).toHaveAttribute("aria-expanded", "false");
      expect(input).toHaveValue("새 이름");
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps typed text on blur and writes the selected label to the controlled text", () => {
    render(<ControlledAutocomplete />);
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "김" } });
    fireEvent.blur(input);
    expect(input).toHaveValue("김");
    expect(input).toHaveAttribute("aria-expanded", "false");

    fireEvent.focus(input);
    fireEvent.click(screen.getByRole("option", { name: "김산모" }));
    expect(input).toHaveValue("김산모");
  });

  it("retains Enter for free text with no matches and no active row", () => {
    jest.useFakeTimers();
    try {
      const onSelect = jest.fn();
      render(<ControlledAutocomplete onSelect={onSelect} />);
      const input = screen.getByRole("combobox");
      fireEvent.change(input, { target: { value: "새 이름" } });
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      act(() => jest.advanceTimersByTime(100));
      expect(onSelect).not.toHaveBeenCalled();

      fireEvent.keyDown(input, { key: "Enter" });
      act(() => jest.advanceTimersByTime(100));
      expect(onSelect).toHaveBeenCalledWith("새 이름");
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(["Enter", "manual-entry row click"])("keeps focus after manual entry via %s", (trigger) => {
    jest.useFakeTimers();
    try {
      const onSelect = jest.fn();
      render(<ControlledAutocomplete onSelect={onSelect} />);
      const input = screen.getByRole("combobox");
      act(() => input.focus());
      fireEvent.change(input, { target: { value: "새 이름" } });

      if (trigger === "Enter") {
        fireEvent.keyDown(input, { key: "Enter" });
      } else {
        fireEvent.click(screen.getByRole("option", { name: "직접 입력" }));
      }

      expect(onSelect).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(100));
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith("새 이름");
      expect(input).toHaveAttribute("aria-expanded", "false");
      expect(document.activeElement).toBe(input);

      fireEvent.change(input, { target: { value: "김" } });
      expect(input).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("option", { name: "김산모" })).toBeVisible();
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps free text on Enter when a result matches and no row is active", () => {
    jest.useFakeTimers();
    try {
      const onChange = jest.fn();
      const onSelect = jest.fn();
      render(<ControlledAutocomplete onChange={onChange} onSelect={onSelect} />);
      const input = screen.getByRole("combobox");
      act(() => input.focus());
      fireEvent.change(input, { target: { value: "김" } });
      expect(screen.getByRole("option", { name: "김산모" })).toBeVisible();

      fireEvent.keyDown(input, { key: "Enter" });
      expect(onSelect).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(100));
      expect(onChange).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(input).toHaveValue("김");
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Autocomplete manual-entry activation", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    act(() => jest.runOnlyPendingTimers());
    jest.useRealTimers();
  });

  it.each(["touch", "pen"])("does not schedule manual entry on %s contact or cancellation", (pointerType) => {
    const onSelect = jest.fn();
    renderAutocomplete({ manualEntry: { label: "직접 입력", onSelect } });
    fireEvent.change(screen.getByLabelText("산모"), { target: { value: "새 수신자" } });
    const option = screen.getByText("직접 입력");

    expect(fireEvent.pointerDown(option, { pointerType, clientY: 180 })).toBe(true);
    act(() => jest.advanceTimersByTime(200));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
    fireEvent.pointerMove(document.body, { pointerType, clientY: 20 });
    fireEvent.pointerCancel(option, { pointerType });
    act(() => jest.advanceTimersByTime(200));

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
  });

  it.each(["touch", "pen", "mouse"])("delays manual entry until after a completed %s click", (pointerType) => {
    const onSelect = jest.fn();
    renderAutocomplete({ manualEntry: { label: "직접 입력", onSelect } });
    const input = screen.getByLabelText("산모");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "새 수신자" } });
    const option = screen.getByText("직접 입력");

    fireEvent.pointerDown(option, { pointerType });
    fireEvent.pointerUp(option, { pointerType });
    act(() => jest.advanceTimersByTime(200));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(option);

    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
    expect(input).not.toHaveFocus();
    act(() => jest.advanceTimersByTime(99));
    expect(onSelect).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("새 수신자");
  });
});

describe("Autocomplete optional empty-dropdown hiding", () => {
  it.each([
    { description: "a query with no matches", availableItems: items, query: "없는 이름" },
    { description: "an empty item list", availableItems: [], query: "" },
  ])("omits the dropdown and empty node for $description", ({ availableItems, query }) => {
    const onChange = jest.fn();
    const { container } = renderAutocomplete({ hideEmptyDropdown: true, items: availableItems, onChange });
    const input = screen.getByLabelText("산모");
    fireEvent.focus(input);
    if (query) fireEvent.change(input, { target: { value: query } });

    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
    expect(container.querySelector('[data-component="test_autocomplete_empty"]')).not.toBeInTheDocument();
    expect(input).toHaveAttribute("data-state", "closed");
    expect(input).toHaveValue(query);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue(query);
  });

  it("reopens for a matching query and selects only after the completed click", () => {
    const onChange = jest.fn();
    renderAutocomplete({ hideEmptyDropdown: true, onChange });
    const input = screen.getByLabelText("산모");
    fireEvent.change(input, { target: { value: "없는 이름" } });
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "김" } });
    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
    expect(input).toHaveAttribute("data-state", "open");
    const option = screen.getByText("김산모");
    fireEvent.pointerDown(option, { pointerType: "touch" });
    fireEvent.pointerUp(option, { pointerType: "touch" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(items[0]);
    expect(input).toHaveValue("김산모");
    expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
  });

  it.each([{ availableItems: items }, { availableItems: [] }])("retains the default empty dropdown and message", ({ availableItems }) => {
    renderAutocomplete({ items: availableItems, emptyMessage: "검색 결과 없음" });
    const input = screen.getByLabelText("산모");
    fireEvent.change(input, { target: { value: "없는 이름" } });

    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
    expect(screen.getByText("검색 결과 없음")).toBeVisible();
    expect(input).toHaveAttribute("data-state", "open");
  });

  it("clears the listbox and its input references when the query has no results", () => {
    renderAutocomplete({ emptyMessage: "검색 결과 없음" });
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "김" } });
    const listbox = screen.getByRole("listbox");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", listbox.id);
    expect(input).toHaveAttribute("aria-activedescendant", within(listbox).getByRole("option").id);

    fireEvent.change(input, { target: { value: "없는 이름" } });

    expect(screen.getByText("검색 결과 없음")).toBeVisible();
    expect(input).toHaveAttribute("data-state", "open");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-controls");
    expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  it("keeps the listbox when manual entry is the only option", () => {
    jest.useFakeTimers();
    try {
      const onSelect = jest.fn();
      renderAutocomplete({ items: [], manualEntry: { label: "직접 입력", onSelect } });
      const input = screen.getByRole("combobox");
      fireEvent.focus(input);

      const listbox = screen.getByRole("listbox");
      const manualOption = screen.getByRole("option", { name: "직접 입력" });
      expect(input).toHaveAttribute("aria-expanded", "true");
      expect(input).toHaveAttribute("aria-controls", listbox.id);
      expect(listbox).toHaveAttribute("aria-owns", manualOption.id);

      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input).toHaveAttribute("aria-activedescendant", manualOption.id);
      fireEvent.keyDown(input, { key: "Enter" });
      act(() => jest.advanceTimersByTime(100));
      expect(onSelect).toHaveBeenCalledWith("");
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps the loading dropdown visible when opted in", () => {
    const { container } = renderAutocomplete({ hideEmptyDropdown: true, items: [], isLoading: true });
    const input = screen.getByLabelText("산모");
    fireEvent.focus(input);

    expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
    expect(container.querySelector('[data-component="test_autocomplete_loading"]')).toBeVisible();
    expect(input).toHaveAttribute("data-state", "open");
  });

  it("keeps manual entry actionable with the existing delay when opted in", () => {
    jest.useFakeTimers();
    try {
      const onSelect = jest.fn();
      renderAutocomplete({ hideEmptyDropdown: true, manualEntry: { label: "직접 입력", onSelect } });
      fireEvent.change(screen.getByLabelText("산모"), { target: { value: "새 수신자" } });

      expect(screen.getByTestId("test_autocomplete_dropdown")).toBeVisible();
      fireEvent.click(screen.getByText("직접 입력"));
      expect(screen.queryByTestId("test_autocomplete_dropdown")).not.toBeInTheDocument();
      act(() => jest.advanceTimersByTime(99));
      expect(onSelect).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(1));
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith("새 수신자");
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Autocomplete label-row slot", () => {
  it("shows an empty polite slot when nothing applies", () => {
    renderAutocomplete();

    const input = screen.getByLabelText("산모");
    expect(slotOf(input)).toBeEmptyDOMElement();
    expect(slotOf(input)).toHaveAttribute("aria-live", "polite");
    expect(input).not.toHaveAttribute("aria-invalid", "true");
  });

  it("shows helperText as guidance in the slot, never below the input", () => {
    renderAutocomplete({ helperText: "이름이나 연락처로 찾아요" });

    const input = screen.getByLabelText("산모");
    expect(slotOf(input)).toHaveTextContent("이름이나 연락처로 찾아요");
    expect(screen.getAllByText("이름이나 연락처로 찾아요")).toHaveLength(1);
    expect(document.querySelectorAll("p")).toHaveLength(0);
  });

  it("lets the message replace the guidance and gives the guidance back when it clears", () => {
    const { rerender } = renderAutocomplete({
      helperText: "이름이나 연락처로 찾아요",
      message: { text: "산모를 선택해 주세요", tone: "err" },
      error: true,
    });
    const props = {
      name: "client",
      "data-component": "test_autocomplete",
      value: null,
      onChange: jest.fn(),
      items,
      getItemKey: (item: Item) => item.id,
      getItemLabel: (item: Item) => item.name,
      label: "산모",
      helperText: "이름이나 연락처로 찾아요",
    };

    let input = screen.getByLabelText("산모");
    expect(slotOf(input)).toHaveTextContent("산모를 선택해 주세요");
    expect(slotOf(input)).not.toHaveTextContent("이름이나 연락처로 찾아요");
    expect(input).toHaveAttribute("aria-invalid", "true");

    rerender(<Autocomplete<Item> {...props} message={null} />);
    input = screen.getByLabelText("산모");
    expect(slotOf(input)).toHaveTextContent("이름이나 연락처로 찾아요");
    expect(input).not.toHaveAttribute("aria-invalid", "true");
  });
});
