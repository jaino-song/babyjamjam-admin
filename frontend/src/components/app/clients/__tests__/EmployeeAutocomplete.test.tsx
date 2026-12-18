import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";

import { useGlintUiScaleRoot } from "@/components/app/v3/useGlintUiScale";
import { PopoverContent } from "@/components/ui/popover";

import { EmployeeAutocomplete } from "../EmployeeAutocomplete";
import type { Employee } from "@/hooks/useEmployees";
import { expectNoFieldMessageBelowControl, getFieldMessages } from "@/test-utils/field-message-slot";

jest.mock("@/components/ui/popover", () => {
  const actual = jest.requireActual<typeof import("@/components/ui/popover")>("@/components/ui/popover");
  return { ...actual, PopoverContent: jest.fn(actual.PopoverContent) };
});

let mockEmployees: Employee[] = [];
const mockSetPrefillName = jest.fn();
const mockRefetch = jest.fn();

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({
    data: mockEmployees,
    isLoading: false,
    refetch: mockRefetch,
  }),
}));

jest.mock("@/stores/employee-dialog-store", () => ({
  useEmployeeDialogStore: (selector: (state: { setPrefillName: typeof mockSetPrefillName }) => unknown) =>
    selector({ setPrefillName: mockSetPrefillName }),
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="새 제공인력 등록" /> : null,
}));

const employee: Employee = {
  id: 1,
  name: "김제공",
  phone: "010-1111-2222",
  workArea: ["서울"],
  grade: "A",
  openToNextWork: true,
  registeredDate: "2026-01-01",
  status: "available",
};

describe("EmployeeAutocomplete", () => {
  beforeAll(() => {
    global.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    HTMLElement.prototype.scrollIntoView = jest.fn();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockEmployees = [employee];
  });

  it("updates the offset on resize while the popover stays open", () => {
    const { innerWidth, outerWidth } = window;
    const setWidth = (width: number, outer = width) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      Object.defineProperty(window, "outerWidth", { configurable: true, value: outer });
    };

    jest.useFakeTimers();
    try {
      setWidth(1280);
      const root = renderHook(() => useGlintUiScaleRoot(true));
      try {
        render(<EmployeeAutocomplete value={null} onChange={jest.fn()} label="제공인력 1 성함" allowManualInput manualValue="" />);
        const trigger = screen.getByRole("combobox", { name: "제공인력 1 성함" });
        fireEvent.click(trigger);
        expect(trigger).toHaveAttribute("aria-expanded", "true");

        const offset = () => jest.mocked(PopoverContent).mock.lastCall?.[0].sideOffset;
        expect(offset()).toBeCloseTo(-35.2);

        setWidth(1440);
        act(() => {
          window.dispatchEvent(new Event("resize"));
          jest.advanceTimersByTime(16);
        });

        expect(trigger).toHaveAttribute("aria-expanded", "true");
        expect(offset()).toBeCloseTo(-39.6);
      } finally {
        root.unmount();
      }
    } finally {
      setWidth(innerWidth, outerWidth);
      jest.useRealTimers();
    }
  });

  it("refetches the provider list when the dropdown opens", async () => {
    render(
      <EmployeeAutocomplete
        value={null}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        allowManualInput
        manualValue=""
      />
    );

    expect(mockRefetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));

    expect(await screen.findByText("일치하는 제공인력이 없습니다.")).toBeInTheDocument();
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("shows the registration action without listing providers before search", async () => {
    render(
      <EmployeeAutocomplete
        value={null}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        allowManualInput
        manualValue=""
      />
    );

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));

    expect(await screen.findByText("일치하는 제공인력이 없습니다.")).toBeInTheDocument();
    expect(document.querySelector('[data-component="desktop_clients_employee-autocomplete_dropdown"]')).toBeInTheDocument();
    expect(screen.queryByText("김제공")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "수동 입력으로 진행" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "새 제공인력 등록" }));
    expect(await screen.findByRole("dialog", { name: "새 제공인력 등록" })).toBeInTheDocument();
  });

  it("shows provider results after typing a search term", async () => {
    render(
      <EmployeeAutocomplete
        value={null}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        allowManualInput
        manualValue=""
      />
    );

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));
    expect(await screen.findByRole("combobox", { name: "제공인력 1 성함 검색" })).toBeInTheDocument();
    fireEvent.change(await screen.findByPlaceholderText("이름으로 검색..."), {
      target: { value: "김제공" },
    });

    expect(await screen.findByText("김제공")).toBeInTheDocument();
    expect(screen.getByText("서울 · 010-1111-2222")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "수동 입력으로 진행" })).not.toBeDisabled();
  });

  it("notifies parent while typing a manual provider name", async () => {
    const onChange = jest.fn();
    const onManualInputChange = jest.fn();

    render(
      <EmployeeAutocomplete
        value={null}
        onChange={onChange}
        label="제공인력 1 성함"
        allowManualInput
        manualValue=""
        onManualInputChange={onManualInputChange}
      />
    );

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));
    fireEvent.change(await screen.findByPlaceholderText("이름으로 검색..."), {
      target: { value: "홍길동" },
    });

    expect(onManualInputChange).toHaveBeenLastCalledWith("홍길동");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows a manually typed provider name in the trigger", () => {
    render(
      <EmployeeAutocomplete
        value={null}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        allowManualInput
        manualValue="홍길동"
      />
    );

    const trigger = screen.getByRole("combobox", { name: "제공인력 1 성함" });
    expect(trigger).toHaveTextContent("홍길동");
    expect(trigger).toHaveClass("h-[calc(var(--choice-field-height)*var(--glint-ui-scale,1))]");
    expect(trigger).toHaveClass("rounded-[calc(var(--choice-field-radius)*var(--glint-ui-scale,1))]");
    expect(trigger).toHaveClass("border-[length:var(--choice-field-border-width)]");
  });

  it("keeps manual typing disabled when an existing employee is selected", async () => {
    const onManualInputChange = jest.fn();

    render(
      <EmployeeAutocomplete
        value={employee.id}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        allowManualInput
        manualValue=""
        onManualInputChange={onManualInputChange}
      />
    );

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));
    fireEvent.change(await screen.findByPlaceholderText("이름으로 검색..."), {
      target: { value: "새 이름" },
    });

    expect(onManualInputChange).not.toHaveBeenCalled();
  });

  it.each([
    { action: "no typing", typed: undefined },
    { action: "appending a key", typed: `${employee.name}길` },
    { action: "replacing all text", typed: "홍길" },
  ])("uses an empty registration name with a selected provider after $action", async ({ typed }) => {
    const onManualEntry = jest.fn();
    render(
      <EmployeeAutocomplete
        value={employee.id}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        onManualEntry={onManualEntry}
      />
    );

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));
    const search = await screen.findByRole("combobox", { name: "제공인력 1 성함 검색" });
    expect(search).toHaveValue(employee.name);
    if (typed !== undefined) fireEvent.change(search, { target: { value: typed } });
    expect(search).toHaveValue(employee.name);
    expect(screen.getByRole("option", { name: new RegExp(employee.name) })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "새 제공인력 등록" }));
    await waitFor(() => expect(onManualEntry).toHaveBeenCalledTimes(1));
    expect([mockSetPrefillName.mock.calls, onManualEntry.mock.calls]).toEqual([[[""]], [[""]]]);
  });

  it.each(["홍길", " 홍길 "])("trims the registration name %j when no provider is selected", async (typed) => {
    const onManualEntry = jest.fn();
    render(
      <EmployeeAutocomplete
        value={null}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        onManualEntry={onManualEntry}
      />
    );

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));
    const search = await screen.findByRole("combobox", { name: "제공인력 1 성함 검색" });
    fireEvent.change(search, { target: { value: typed } });
    expect(search).toHaveValue(typed);

    fireEvent.click(screen.getByRole("button", { name: "새 제공인력 등록" }));
    await waitFor(() => expect(onManualEntry).toHaveBeenCalledWith("홍길"));
    expect(mockSetPrefillName).toHaveBeenCalledWith("홍길");
  });

  it("hands over an empty name when the picker is reopened after typing in an earlier opening", async () => {
    const onManualEntry = jest.fn();
    render(
      <EmployeeAutocomplete
        value={null}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        onManualEntry={onManualEntry}
      />
    );

    const trigger = screen.getByRole("combobox", { name: "제공인력 1 성함" });
    fireEvent.click(trigger);
    const search = await screen.findByRole("combobox", { name: "제공인력 1 성함 검색" });
    fireEvent.change(search, { target: { value: "홍길" } });
    expect(search).toHaveValue("홍길");
    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() => expect(search).not.toBeInTheDocument());

    fireEvent.click(trigger);
    expect(await screen.findByRole("combobox", { name: "제공인력 1 성함 검색" })).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "새 제공인력 등록" }));
    await waitFor(() => expect(onManualEntry).toHaveBeenCalledTimes(1));
    expect([mockSetPrefillName.mock.calls, onManualEntry.mock.calls]).toEqual([[[""]], [[""]]]);
  });

  it("hands over an empty name after the selection is cleared while the list is open", async () => {
    const onChange = jest.fn();
    const onManualEntry = jest.fn();
    const props = { onChange, label: "제공인력 1 성함", onManualEntry };
    const { rerender } = render(<EmployeeAutocomplete {...props} value={employee.id} />);

    const trigger = screen.getByRole("combobox", { name: "제공인력 1 성함" });
    fireEvent.click(trigger);
    const search = await screen.findByRole("combobox", { name: "제공인력 1 성함 검색" });
    expect(search).toHaveValue(employee.name);
    fireEvent.change(search, { target: { value: `${employee.name}길` } });
    expect(search).toHaveValue(employee.name);

    const clear = screen.getByRole("button", { name: "제공인력 선택 해제" });
    fireEvent.pointerDown(clear);
    fireEvent.click(clear);
    expect(onChange).toHaveBeenCalledWith(null, null);
    rerender(<EmployeeAutocomplete {...props} value={null} />);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(search).toBeInTheDocument();
    expect(search).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "새 제공인력 등록" }));
    await waitFor(() => expect(onManualEntry).toHaveBeenCalledTimes(1));
    expect([mockSetPrefillName.mock.calls, onManualEntry.mock.calls]).toEqual([[[""]], [[""]]]);
  });

  it("keeps an unregistered manual name as the registration prefill", async () => {
    const onManualEntry = jest.fn();
    render(
      <EmployeeAutocomplete
        value={null}
        onChange={jest.fn()}
        label="제공인력 1 성함"
        allowManualInput
        manualValue=" 홍길동 "
        onManualEntry={onManualEntry}
      />
    );

    fireEvent.click(screen.getByRole("combobox", { name: "제공인력 1 성함" }));
    expect(await screen.findByRole("combobox", { name: "제공인력 1 성함 검색" })).toHaveValue("홍길동");
    fireEvent.click(screen.getByRole("button", { name: "새 제공인력 등록" }));
    await waitFor(() => expect(onManualEntry).toHaveBeenCalledWith("홍길동"));
    expect(mockSetPrefillName).toHaveBeenCalledWith("홍길동");
  });

  it("clears the selected provider from the overlay clear button", () => {
    const onChange = jest.fn();
    const onManualInputChange = jest.fn();

    render(
      <EmployeeAutocomplete
        value={employee.id}
        onChange={onChange}
        label="제공인력 1 성함"
        onManualInputChange={onManualInputChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "제공인력 선택 해제" }));

    expect(onChange).toHaveBeenCalledWith(null, null);
    expect(onManualInputChange).toHaveBeenCalledWith("");
  });

  it("displays and searches employee phone numbers in phone mode", async () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <EmployeeAutocomplete
        value={null}
        onChange={onChange}
        label="관리사님 전화번호"
        placeholder="관리사님 전화번호 검색"
        displayValueMode="phone"
        searchMode="phone"
      />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "관리사님 전화번호" }));
    fireEvent.change(
      await screen.findByPlaceholderText("관리사님 전화번호 검색"),
      { target: { value: "1111" } },
    );
    fireEvent.click(await screen.findByText("김제공"));

    expect(onChange).toHaveBeenCalledWith(employee.id, employee);

    rerender(
      <EmployeeAutocomplete
        value={employee.id}
        onChange={onChange}
        label="관리사님 전화번호"
        placeholder="관리사님 전화번호 검색"
        displayValueMode="phone"
        searchMode="phone"
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "관리사님 전화번호" }),
    ).toHaveTextContent("010-1111-2222");
  });

  it("puts helperText in the label-row slot: guidance, replaced by the error, restored when fixed", () => {
    const props = { value: null, onChange: jest.fn(), label: "제공인력 1 성함" };
    const { container, rerender } = render(<EmployeeAutocomplete {...props} helperText="목록에서 선택해 주세요" />);

    expect(getFieldMessages(container).map((message) => message.textContent)).toEqual(["목록에서 선택해 주세요"]);
    expect(getFieldMessages(container)[0]).toHaveAttribute("data-slot", "field-message");
    expectNoFieldMessageBelowControl(container);

    rerender(<EmployeeAutocomplete {...props} error helperText="제공인력을 선택해 주세요" />);
    const [errorMessage] = getFieldMessages(container);
    expect(errorMessage).toHaveTextContent("제공인력을 선택해 주세요");
    expect(errorMessage).toHaveAttribute("data-slot", "field-error-message");
    expect(screen.getByRole("combobox", { name: "제공인력 1 성함" })).toHaveAttribute("aria-describedby", expect.stringContaining(errorMessage.id));
    expectNoFieldMessageBelowControl(container);

    rerender(<EmployeeAutocomplete {...props} helperText="목록에서 선택해 주세요" />);
    expect(getFieldMessages(container).map((message) => message.textContent)).toEqual(["목록에서 선택해 주세요"]);
  });

  it("renders an empty slot and keeps the label on one line when there is no message", () => {
    const { container } = render(<EmployeeAutocomplete value={null} onChange={jest.fn()} label="제공인력 1 성함" />);

    expect(getFieldMessages(container)).toHaveLength(0);
    expect(screen.getByText("제공인력 1 성함").closest("label")).toHaveClass("shrink-0", "whitespace-nowrap");
  });
});
