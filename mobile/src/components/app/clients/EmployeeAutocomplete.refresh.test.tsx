import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";

import type { Employee } from "@/hooks/useEmployees";

import { EmployeeAutocomplete } from "./EmployeeAutocomplete";

const employeeOne: Employee = {
  id: 1,
  name: "하나",
  workArea: ["인천 서구"],
  phone: "01011112222",
  grade: "관리사",
  openToNextWork: true,
  registeredDate: null,
  status: "available",
};
const employeeTwo: Employee = {
  id: 2,
  name: "둘",
  workArea: ["인천 남동구"],
  phone: "01022223333",
  grade: "관리사",
  openToNextWork: true,
  registeredDate: null,
  status: "available",
};
const employeeThree: Employee = {
  id: 3,
  name: "셋",
  workArea: ["인천 부평구"],
  phone: "01033334444",
  grade: "관리사",
  openToNextWork: true,
  registeredDate: null,
  status: "available",
};

let mockEmployees: Employee[] | undefined = [employeeOne, employeeTwo];
let mockServerEmployees = mockEmployees;
let mockIsError = false;
const mockRefetch = jest.fn(async () => {
  if (!mockIsError) mockEmployees = mockServerEmployees;
  return { data: mockEmployees };
});

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({
    data: mockEmployees,
    isLoading: false,
    isError: mockIsError,
    refetch: mockRefetch,
  }),
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/lib/i18n/translations", () => ({
  t: (_locale: string, key: string) => key,
}));

jest.mock("@/stores/employee-dialog-store", () => ({
  useEmployeeDialogStore: (selector: (state: { setPrefillName: jest.Mock }) => unknown) =>
    selector({ setPrefillName: jest.fn() }),
}));

function AssignmentFields() {
  const [primaryId, setPrimaryId] = useState<number | null>(employeeOne.id);
  const [secondaryId, setSecondaryId] = useState<number | null>(employeeTwo.id);

  return (
    <>
      <EmployeeAutocomplete
        data-component="mobile_clients_new_primary"
        value={primaryId}
        onChange={(id) => setPrimaryId(id)}
        label="주 담당"
        excludeIds={secondaryId === null ? [] : [secondaryId]}
        refreshOnMount
      />
      <EmployeeAutocomplete
        data-component="mobile_clients_new_secondary"
        value={secondaryId}
        onChange={(id) => setSecondaryId(id)}
        label="보조 담당"
        excludeIds={primaryId === null ? [] : [primaryId]}
        refreshOnMount
      />
    </>
  );
}

function SingleEmployeeAutocomplete(props: Partial<React.ComponentProps<typeof EmployeeAutocomplete>> = {}) {
  return (
    <EmployeeAutocomplete
      data-component="mobile_clients_employee_search"
      value={null}
      onChange={() => undefined}
      label="관리사"
      {...props}
    />
  );
}

describe("EmployeeAutocomplete refresh behavior", () => {
  beforeEach(() => {
    mockEmployees = [employeeOne, employeeTwo];
    mockServerEmployees = mockEmployees;
    mockIsError = false;
    mockRefetch.mockClear();
  });

  it("keeps the legacy input id and aria attributes without external field props", () => {
    render(<SingleEmployeeAutocomplete />);
    const input = screen.getByRole("combobox", { name: "관리사" });
    expect(input).toHaveAttribute("id", "employee");
    expect(input).not.toHaveAttribute("aria-label");
    expect(input).not.toHaveAttribute("aria-labelledby");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    const descriptionId = input.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId ?? "")).toBeEmptyDOMElement();
  });

  it("refreshes the shared list when reopened and preserves selected/excluded IDs", () => {
    const { rerender } = render(<AssignmentFields />);

    const primaryInput = within(screen.getByTestId("mobile_clients_new_primary")).getByRole("combobox");
    const secondaryInput = within(screen.getByTestId("mobile_clients_new_secondary")).getByRole("combobox");
    fireEvent.click(primaryInput);

    expect(mockRefetch).toHaveBeenCalledTimes(1);
    const primaryDropdown = screen.getByTestId("mobile_clients_new_primary_dropdown");
    expect(within(primaryDropdown).getByText("하나")).toBeInTheDocument();
    expect(within(primaryDropdown).queryByText("둘")).not.toBeInTheDocument();

    fireEvent.keyDown(primaryInput, { key: "Escape" });
    mockServerEmployees = [employeeOne, employeeTwo, employeeThree];
    rerender(<AssignmentFields />);
    fireEvent.click(primaryInput);
    rerender(<AssignmentFields />);

    expect(mockRefetch).toHaveBeenCalledTimes(2);
    const refreshedPrimaryDropdown = screen.getByTestId("mobile_clients_new_primary_dropdown");
    expect(within(refreshedPrimaryDropdown).getByText("셋")).toBeInTheDocument();
    expect(within(refreshedPrimaryDropdown).getByText("하나").closest('[data-component$="option-1"]')?.querySelector("svg"))
      .toHaveClass("opacity-100");

    fireEvent.keyDown(primaryInput, { key: "Escape" });
    fireEvent.click(secondaryInput);
    const secondaryDropdown = screen.getByTestId("mobile_clients_new_secondary_dropdown");
    expect(within(secondaryDropdown).getByText("둘")).toBeInTheDocument();
    expect(within(secondaryDropdown).getByText("셋")).toBeInTheDocument();
    expect(within(secondaryDropdown).queryByText("하나")).not.toBeInTheDocument();
  });

  it("refreshes a loaded list on input focus but not on toggle focus", () => {
    render(<SingleEmployeeAutocomplete />);
    const toggle = screen.getByRole("button", { name: "목록 열기" });
    act(() => toggle.focus());

    expect(toggle).toHaveFocus();
    expect(mockRefetch).not.toHaveBeenCalled();

    act(() => screen.getByRole("combobox").focus());
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["+82 10 1111", "하나"],
    ["010-1111", "하나"],
    ["ㅎㄴ", "하나"],
    ["남동", "둘"],
  ])("uses shared phone, chosung, and multi-field search for %s", (query, expectedName) => {
    render(<SingleEmployeeAutocomplete />);

    const input = within(screen.getByTestId("mobile_clients_employee_search")).getByRole("combobox");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: query } });

    const dropdown = screen.getByTestId("mobile_clients_employee_search_dropdown");
    expect(within(dropdown).getByText(expectedName)).toBeInTheDocument();
  });

  it("puts 김ㅅ name prefixes ahead of interior and work-area matches", () => {
    mockEmployees = [
      { ...employeeOne, workArea: ["김소"] },
      { ...employeeTwo, name: "박김소" },
      { ...employeeThree, name: "김소희" },
      { ...employeeThree, id: 4, name: "김서연" },
    ];
    render(<SingleEmployeeAutocomplete />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "김ㅅ" } });

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(4);
    expect(options[0]).toHaveTextContent("김소희");
    expect(options[1]).toHaveTextContent("김서연");
    expect(options[2]).toHaveTextContent("박김소");
    expect(options[3]).toHaveTextContent("하나");
  });

  it.each([false, true])("shows the saved label for a missing id with a loaded list (refresh error: %s)", (isError) => {
    mockIsError = isError;
    const onChange = jest.fn();
    render(<SingleEmployeeAutocomplete value={99} fallbackLabel="저장된 관리사" onChange={onChange} />);
    const input = screen.getByRole("combobox");
    expect(input).toHaveValue("저장된 관리사");
    fireEvent.click(input);
    expect(input).toHaveAttribute("placeholder", "저장된 관리사");
    expect(screen.queryByRole("option", { selected: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "선택 해제" }));
    expect(onChange).toHaveBeenCalledWith(null, null);
  });

  it("offers retry with no cached list after a load failure", () => {
    mockEmployees = undefined;
    mockIsError = true;
    render(<SingleEmployeeAutocomplete value={99} fallbackLabel="저장된 관리사" />);
    const input = screen.getByRole("combobox");
    expect(input).toHaveValue("");
    expect(screen.queryByRole("button", { name: "선택 해제" })).not.toBeInTheDocument();
    fireEvent.click(input);
    expect(screen.getByText("제공인력 목록을 불러오지 못했어요."))
      .toHaveAttribute("data-component", "mobile_clients_employee_search_error");
    expect(screen.queryByText("clients.form.no-employee-found")).not.toBeInTheDocument();

    mockRefetch.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("refetches only on retry activation after focus moves from the input to retry", () => {
    mockEmployees = undefined;
    mockIsError = true;
    render(<SingleEmployeeAutocomplete />);
    const input = screen.getByRole("combobox");
    act(() => input.focus());
    expect(screen.getByText("제공인력 목록을 불러오지 못했어요.")).toBeVisible();
    const retry = screen.getByRole("button", { name: "다시 시도" });
    const requestsBeforeRetry = mockRefetch.mock.calls.length;

    act(() => retry.focus());
    expect(retry).toBeInTheDocument();
    expect(retry).toHaveFocus();
    expect(mockRefetch).toHaveBeenCalledTimes(requestsBeforeRetry);

    fireEvent.click(retry);
    expect(mockRefetch).toHaveBeenCalledTimes(requestsBeforeRetry + 1);
  });

  it("keeps cached options after a failed refresh", () => {
    mockIsError = true;
    render(<SingleEmployeeAutocomplete />);
    fireEvent.click(screen.getByRole("combobox"));

    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByText("제공인력 목록을 불러오지 못했어요.")).not.toBeInTheDocument();
  });
});
