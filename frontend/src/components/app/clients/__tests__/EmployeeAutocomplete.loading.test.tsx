import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { api } from "@/lib/api/client";
import { LocaleProvider } from "@/providers/LocaleProvider";
import type { Employee } from "@/hooks/useEmployees";

import { EmployeeAutocomplete } from "../EmployeeAutocomplete";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));

const mockApiGet = jest.mocked(api.get);
let queryClient: QueryClient;
let resolveEmployees: (employees: Employee[]) => void;
let rejectEmployees: (error: Error) => void;

const makeEmployee = (id: number, name: string): Employee => ({
  id, name, phone: `0101111000${id}`, workArea: ["서울"], grade: "A", openToNextWork: true,
  registeredDate: "2026-01-01", status: "available",
});
const employees = [makeEmployee(1, "김가나"), makeEmployee(2, "이다라")];
const listCalls = () => mockApiGet.mock.calls.filter(([url]) => url === "/employees").length;

function Fields({ primary, secondary, onChange }: {
  primary: number | null;
  secondary: number | null;
  onChange: (slot: string, id: number | null) => void;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <EmployeeAutocomplete
        data-component="desktop_clients-new_primary"
        value={primary}
        onChange={(id) => onChange("primary", id)}
        label="주담당자"
        excludeIds={secondary !== null ? [secondary] : []}
      />
      <EmployeeAutocomplete
        data-component="desktop_clients-new_secondary"
        value={secondary}
        onChange={(id) => onChange("secondary", id)}
        label="부담당자"
        excludeIds={primary !== null ? [primary] : []}
      />
    </QueryClientProvider>
  );
}

const trigger = (name: string) => screen.getByRole("combobox", { name });
const SLOT_SIZE = "w-[calc(32px*var(--glint-ui-scale,1))]";
// jsdom has no layout, so the frame is pinned through the slot element and its size classes.
const accessory = (field: HTMLElement) => field.querySelector<HTMLElement>('[data-component$="_input_accessory"]')!;

beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  HTMLElement.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockApiGet.mockReset();
  mockApiGet.mockImplementation(() => new Promise((resolve, reject) => {
    resolveEmployees = (list) => resolve({ data: list } as never);
    rejectEmployees = reject;
  }) as never);
});
afterEach(() => { cleanup(); queryClient.clear(); });

describe("EmployeeAutocomplete assigned employee before the list arrives", () => {
  it("keeps both triggers and labels, shows name skeletons instead of the search prompt, then fills in names", async () => {
    const onChange = jest.fn();
    render(<Fields primary={1} secondary={2} onChange={onChange} />);
    const primary = trigger("주담당자");
    const secondary = trigger("부담당자");
    const primaryFrame = primary.getBoundingClientRect();
    const primarySlot = accessory(primary);
    const primarySlotClass = primarySlot.className;
    expect(primarySlotClass).toContain(SLOT_SIZE);
    expect(primarySlotClass).toContain("h-[calc(32px*var(--glint-ui-scale,1))]");
    // The name skeleton alone carries the loading state; no spinner joins the accessory slot.
    expect(primarySlot.querySelector('[role="status"], [data-slot="spinner"]')).toBeNull();
    expect(primarySlot.children).toHaveLength(0);

    for (const field of [primary, secondary]) {
      expect(field.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      expect(field.querySelector('[aria-busy="true"]')).not.toBeNull();
      expect(field).toHaveTextContent("제공인력 이름을 불러오는 중");
      expect(field).not.toHaveTextContent("이름으로 검색");
      expect(field.querySelector('[role="button"][aria-label="제공인력 선택 해제"]')).toBeNull();
    }
    expect(screen.getByText("주담당자")).toBeInTheDocument();
    expect(screen.getByText("부담당자")).toBeInTheDocument();

    expect(primary.getBoundingClientRect()).toEqual(primaryFrame);
    fireEvent.click(screen.getByRole("combobox", { name: "주담당자" }).querySelector("span")!);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(primary, { key: "Escape" });

    await act(async () => resolveEmployees(employees));
    await waitFor(() => expect(primary).toHaveTextContent("김가나"));

    expect(trigger("주담당자")).toBe(primary);
    expect(trigger("부담당자")).toBe(secondary);
    // Same slot element and size from pending through success; the clear control fills it
    // instead of bringing its own fixed width.
    expect(accessory(primary)).toBe(primarySlot);
    expect(primarySlot.className).toBe(primarySlotClass);
    const clear = primarySlot.querySelector<HTMLElement>('[aria-label="제공인력 선택 해제"]')!;
    expect(clear.className).toContain("size-full");
    expect(clear.className).not.toContain(SLOT_SIZE);
    expect(secondary).toHaveTextContent("이다라");
    expect(primary.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(secondary.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(primary).not.toHaveTextContent("이름으로 검색");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(secondary.querySelector('[aria-label="제공인력 선택 해제"]')!);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("secondary", null);
  });

  it("keeps the accessory frame identical while the list loads with no assignment", async () => {
    render(<Fields primary={null} secondary={null} onChange={jest.fn()} />);
    const primary = trigger("주담당자");
    const slot = accessory(primary);
    const slotClass = slot.className;
    expect(slotClass).toContain(SLOT_SIZE);
    expect(slot).toHaveTextContent("제공인력 목록을 불러오는 중");
    // The indicator is named after its immediate owner, the accessory slot.
    expect(slot.querySelector('[data-component="desktop_clients-new_primary_input_accessory_loading"]')).not.toBeNull();

    await act(async () => resolveEmployees(employees));
    await waitFor(() => expect(slot).not.toHaveTextContent("제공인력 목록을 불러오는 중"));
    expect(accessory(primary)).toBe(slot);
    expect(slot.className).toBe(slotClass);
  });

  it("uses the search prompt only when no employee is assigned", () => {
    render(<Fields primary={null} secondary={null} onChange={jest.fn()} />);
    for (const name of ["주담당자", "부담당자"]) {
      expect(trigger(name)).toHaveTextContent("이름으로 검색");
      expect(trigger(name).querySelector('[data-slot="skeleton"]')).toBeNull();
    }
  });

  it("keeps both assignments when the lookup finally fails and offers a retry from the dropdown", async () => {
    const onChange = jest.fn();
    render(<Fields primary={1} secondary={2} onChange={onChange} />);
    await act(async () => rejectEmployees(new Error("network")));

    await waitFor(() => expect(trigger("주담당자")).toHaveTextContent("제공인력 이름을 불러오지 못했습니다"));
    expect(trigger("부담당자")).toHaveTextContent("제공인력 이름을 불러오지 못했습니다");
    expect(trigger("주담당자").querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(trigger("주담당자")).not.toHaveTextContent("이름으로 검색");
    expect(onChange).not.toHaveBeenCalled();

    // Opening the dropdown refreshes the list; this refresh fails as well.
    fireEvent.click(trigger("주담당자"));
    await waitFor(() => expect(listCalls()).toBe(2));
    await act(async () => rejectEmployees(new Error("network")));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("제공인력 목록을 불러오지 못했습니다");
    expect(onChange).not.toHaveBeenCalled();

    const callsBeforeRetry = listCalls();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(listCalls()).toBe(callsBeforeRetry + 1));
    await act(async () => resolveEmployees(employees));
    await waitFor(() => expect(trigger("부담당자")).toHaveTextContent("이다라"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps an assigned id that is missing from a successful list from reading as unassigned", async () => {
    const onChange = jest.fn();
    render(<Fields primary={99} secondary={null} onChange={onChange} />);
    const primary = trigger("주담당자");
    const slot = accessory(primary);
    const slotClass = slot.className;
    expect(primary).toHaveTextContent("제공인력 이름을 불러오는 중");

    await act(async () => resolveEmployees(employees));
    await waitFor(() => expect(primary).toHaveTextContent("목록에 없는 인력"));
    expect(primary).not.toHaveTextContent("배정된 제공인력을 목록에서 찾을 수 없습니다");
    // The state element nests under its immediate value owner with an underscore-delimited path.
    expect(primary.querySelector('[data-component="desktop_clients-new_primary_input_value_missing"]')).not.toBeNull();
    expect(primary.querySelector('[data-component$="_input_value-missing"]')).toBeNull();

    expect(primary).not.toHaveTextContent("이름으로 검색");
    expect(primary).not.toHaveTextContent("김가나");
    expect(primary.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(trigger("주담당자")).toBe(primary);
    expect(accessory(primary)).toBe(slot);
    expect(slot.className).toBe(slotClass);
    expect(slot.querySelector('[aria-label="제공인력 선택 해제"]')).not.toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(slot.querySelector('[aria-label="제공인력 선택 해제"]')!);
    expect(onChange).toHaveBeenCalledWith("primary", null);
  });

  it("renders the missing-assignment state through the English catalog under the en locale", async () => {
    render(
      <LocaleProvider locale="en">
        <Fields primary={99} secondary={null} onChange={jest.fn()} />
      </LocaleProvider>,
    );
    const primary = trigger("주담당자");
    await act(async () => resolveEmployees(employees));
    await waitFor(() => expect(primary).toHaveTextContent("Not in list"));
    expect(primary).not.toHaveTextContent("목록에 없는 인력");
    expect(primary).not.toHaveTextContent("Search by name");
  });

  it("never shows another identity's name when the assigned id changes", async () => {
    mockApiGet.mockImplementation(() => Promise.resolve({ data: employees }) as never);
    const { rerender } = render(<Fields primary={1} secondary={null} onChange={jest.fn()} />);
    await waitFor(() => expect(trigger("주담당자")).toHaveTextContent("김가나"));

    rerender(<Fields primary={2} secondary={null} onChange={jest.fn()} />);
    expect(trigger("주담당자")).toHaveTextContent("이다라");
    expect(trigger("주담당자")).not.toHaveTextContent("김가나");
  });
});
