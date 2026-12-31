import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";

import { isClientAllocationBodyTooLarge, MAX_CLIENT_BABY_COUNT } from "@/components/app/clients/client-baby-allocation";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockPush = jest.fn();
const mockSearchParams = new URLSearchParams();
const mockEmployees = [
  { id: 11, name: "박주" }, { id: 12, name: "김보조" }, { id: 13, name: "이보조" }, { id: 14, name: "최보조" },
];
const mockCatalogYears = [2026, 2027];
const mockPrices = Object.fromEntries(["A가1형", "B가1형", "B가2형", "C가2형", "D가1형", "D가2형"].map((type) => [
  type, [{ type, duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }],
]));
const mockEmpty: never[] = [];

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({}) }));
jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({}),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees, isLoading: false }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPrices: () => ({ data: mockEmpty }),
  useOutOfPocketPriceInfos: () => ({ data: mockEmpty }),
  useVoucherPriceInfos: (type: string, year: number) => ({
    data: year === 2026 ? mockPrices[type] : mockEmpty,
  }),
  useVoucherYears: () => ({ data: mockCatalogYears }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/services/api", () => ({ eformsignApi: { getDocument: jest.fn() } }));
jest.mock("@/components/app/clients/client-baby-allocation", () => {
  const actual = jest.requireActual<typeof import("@/components/app/clients/client-baby-allocation")>(
    "@/components/app/clients/client-baby-allocation",
  );
  return { ...actual, isClientAllocationBodyTooLarge: jest.fn(actual.isClientAllocationBodyTooLarge) };
});

// Deliberately let the test picker emit an excluded ID to exercise the wizard's guard,
// independent of the real picker's search filter.
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({ "data-component": base, value, excludeIds, onChange, onManualEntry, inputId, ariaDescribedBy, error }: {
    "data-component": string; value: number | null; excludeIds: number[];
    onChange: (id: number | null) => void; onManualEntry: () => void;
    inputId?: string; ariaDescribedBy?: string; error?: boolean;
  }) => (
    <div data-component={base} data-exclude-ids={excludeIds.join(",")}>
      <select id={inputId} aria-describedby={ariaDescribedBy} aria-invalid={error || undefined} value={value ?? ""} onChange={(event) => onChange(Number(event.target.value) || null)}>
        <option value="">미배정</option>
        {mockEmployees.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
      <button type="button" onClick={onManualEntry}>새 제공인력 등록</button>
    </div>
  ),
}));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: ({ open, onClose, onSuccess, assignmentLabel }: {
    open: boolean; onClose: () => void; onSuccess: (employee: { id: number; name: string }) => void; assignmentLabel: string;
  }) => open ? (
    <div role="dialog" aria-label={assignmentLabel}>
      {mockEmployees.map((employee) => (
        <button key={employee.id} type="button" onClick={() => { onSuccess(employee); onClose(); }}>{employee.name}</button>
      ))}
    </div>
  ) : null,
}));

const store = useClientWizardStore;
const prefix = "mobile_clients-new_screen_root_page_wizard_form-scroll";
const byPath = (suffix: string) => document.querySelector<HTMLElement>(`[data-component="${prefix}_${suffix}"]`);
const typeSelect = () => screen.getByRole("combobox", { name: "바우처 유형" });
const fetalSelect = () => screen.getByRole("combobox", { name: "태아 유형" });
const next = () => fireEvent.click(screen.getByRole("button", { name: "다음" }));
const save = () => fireEvent.click(screen.getByRole("button", { name: "등록" }));
const choose = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const providerLabel = (slot: number) => slot === 0 ? "주 제공인력" : `보조 제공인력 ${slot}`;
const providerPicker = (slot: number) => screen.getByRole("combobox", { name: providerLabel(slot) });
const providerBase = (slot: number) => `employee-card_${slot === 0 ? "primary-field" : slot === 1 ? "secondary-field" : `provider-${slot}-field`}_autocomplete`;
const openRegistration = (slot: number) => {
  const root = providerPicker(slot).closest<HTMLElement>('[data-exclude-ids]');
  if (!root) throw new Error("Provider picker root not found");
  fireEvent.click(within(root).getByRole("button", { name: "새 제공인력 등록" }));
};

function openWizard(values: Partial<ReturnType<typeof store.getState>> = {}) {
  render(<NewClientPage />);
  act(() => store.setState({ currentStep: 1, name: "테스트 고객", endDate: "2026-12-15", voucherClient: true, ...values }));
}

function readyTwins() {
  openWizard({ type: "B가2형", primaryEmployeeId: 11, secondaryEmployeeId: 12 });
  choose(fetalSelect(), "TWINS");
}

const { isClientAllocationBodyTooLarge: realAllocationBodySizeCheck } = jest.requireActual<
  typeof import("@/components/app/clients/client-baby-allocation")
>("@/components/app/clients/client-baby-allocation");

beforeEach(() => {
  store.getState().reset();
  mockCreateClient.mockReset().mockResolvedValue({ id: 1 });
  mockPush.mockClear();
  jest.mocked(isClientAllocationBodyTooLarge).mockReset().mockImplementation(realAllocationBodySizeCheck);
});

it("shows 태아 유형 under 바우처 유형, disabled as 단태아 for an A code", () => {
  openWizard();
  expect(fetalSelect()).toBeDisabled();
  expect(fetalSelect()).toHaveDisplayValue("태아 유형 선택");
  choose(typeSelect(), "A가1형");
  expect(fetalSelect()).toBeDisabled();
  expect(fetalSelect()).toHaveDisplayValue("단태아");
  expect(within(fetalSelect()).getAllByRole("option")).toHaveLength(1);
  const row = byPath("voucher-card_fetal-type-field");
  expect(row?.previousElementSibling).toContainElement(typeSelect());
  expect(row?.nextElementSibling).toContainElement(screen.getByRole("combobox", { name: "기간" }));
});

it("renders 주 and 보조 1 only for B2 and adds 보조 2 for C2", () => {
  openWizard({ type: "B가2형" });
  expect(providerPicker(0)).toBeVisible();
  expect(providerPicker(1)).toBeVisible();
  expect(byPath(providerBase(2))).not.toBeInTheDocument();
  expect(byPath(providerBase(3))).not.toBeInTheDocument();
  choose(typeSelect(), "C가2형");
  expect(providerPicker(2)).toBeVisible();
  expect(byPath(providerBase(3))).not.toBeInTheDocument();
});

it("adds all six D codes and 보조 제공인력 3 for D2, excluding the other picks across all four slots", () => {
  openWizard({ type: "B가2형", primaryEmployeeId: 11, secondaryEmployeeId: 12 });
  expect(byPath(providerBase(2))).not.toBeInTheDocument();
  expect(byPath(providerBase(3))).not.toBeInTheDocument();
  choose(typeSelect(), "C가2형");
  expect(providerPicker(2)).toBeVisible();
  expect(byPath(providerBase(3))).not.toBeInTheDocument();
  const dCodes = within(typeSelect()).getAllByRole("option").map((option) => option.textContent)
    .filter((label) => label?.startsWith("D"));
  expect(dCodes).toEqual(["D가1형", "D통합1형", "D라1형", "D가2형", "D통합2형", "D라2형"]);
  choose(typeSelect(), "D가1형");
  expect(byPath(providerBase(3))).not.toBeInTheDocument();
  choose(typeSelect(), "D가2형");
  openRegistration(3);
  fireEvent.click(within(screen.getByRole("dialog", { name: "보조 제공인력 3에 배정" })).getByRole("button", { name: "최보조" }));
  expect(providerPicker(3)).toHaveValue("14");
  choose(providerPicker(2), "13");
  expect([0, 1, 2, 3].map((slot) => byPath(providerBase(slot))?.dataset.excludeIds)).toEqual([
    "12,13,14", "11,13,14", "11,12,14", "11,12,13",
  ]);
  choose(providerPicker(3), "13");
  expect(providerPicker(3)).toHaveValue("14");
});

it("asks for 실제 아기 수 for a D type and rejects non-digits, too few and too many", () => {
  openWizard({ type: "D가2형" });
  expect(screen.queryByLabelText("실제 아기 수")).not.toBeInTheDocument();
  choose(fetalSelect(), "SEVERE_TRIPLETS_PLUS");
  const count = screen.getByRole("spinbutton", { name: "실제 아기 수" });
  expect(count).toBe(byPath("voucher-card_baby-count-field_input"));
  expect(count).toHaveAttribute("min", "3");
  expect(count).toHaveAttribute("max", String(MAX_CLIENT_BABY_COUNT));
  choose(count, "1e1");
  expect(store.getState().babyDraft.count).toBe("");
  next();
  expect(count).toHaveAccessibleDescription("실제 아기 수를 3명 이상 입력해 주세요.");
  choose(count, "3");
  expect(count).not.toHaveAttribute("aria-invalid", "true");
  choose(fetalSelect(), "QUADRUPLETS_PLUS");
  expect(count).toHaveAttribute("min", "4");
  next();
  expect(count).toHaveAccessibleDescription("실제 아기 수를 4명 이상 입력해 주세요.");
  choose(count, String(MAX_CLIENT_BABY_COUNT + 1));
  next();
  expect(count).toHaveAccessibleDescription("실제 아기 수를 확인해 주세요.");
  expect(store.getState().currentStep).toBe(1);
  choose(count, "4");
  next();
  expect(store.getState().currentStep).toBe(2);
});

it("clears the baby-count message on edit even when the count is still below the minimum", () => {
  openWizard({ type: "D가2형" });
  choose(fetalSelect(), "SEVERE_TRIPLETS_PLUS");
  const count = screen.getByRole("spinbutton", { name: "실제 아기 수" });
  const minimumMessage = "실제 아기 수를 3명 이상 입력해 주세요.";

  expect(count).toHaveValue(null);
  next();
  expect(count).toHaveAccessibleDescription(minimumMessage);
  expect(count).toHaveAttribute("aria-invalid", "true");

  choose(count, "2");
  expect(count).toHaveValue(2);
  expect(count).not.toHaveAccessibleDescription();
  expect(count).not.toHaveAttribute("aria-invalid", "true");

  next();
  expect(count).toHaveAccessibleDescription(minimumMessage);
  expect(count).toHaveAttribute("aria-invalid", "true");
});

it.each(["A가1형", "B가1형"])("disables 보조 제공인력 1 for the capacity-1 grade %s", (type) => {
  openWizard({ type, secondaryEmployeeId: 12 });
  const disabled = screen.getByRole("textbox", { name: "보조 제공인력 1" });
  expect(disabled).toBe(byPath("employee-card_secondary-field_input"));
  expect(disabled).toBeDisabled();
  expect(disabled).toHaveValue("");
});

it("ignores a duplicate employee and a slot above capacity and excludes the other active slots from each picker", () => {
  openWizard({ type: "C가2형", primaryEmployeeId: 11, secondaryEmployeeId: 12 });
  choose(providerPicker(2), "13");
  expect(byPath(providerBase(0))).toHaveAttribute("data-exclude-ids", "12,13");
  expect(byPath(providerBase(1))).toHaveAttribute("data-exclude-ids", "11,13");
  expect(byPath(providerBase(2))).toHaveAttribute("data-exclude-ids", "11,12");
  choose(providerPicker(0), "12");
  expect(store.getState().primaryEmployeeId).toBe(11);
  openRegistration(2);
  const dialog = screen.getByRole("dialog", { name: "보조 제공인력 2에 배정" });
  choose(typeSelect(), "B가2형");
  fireEvent.click(within(dialog).getByRole("button", { name: "최보조" }));
  expect(store.getState().babyDraft.extraProviders[2]).toBe(13);
  expect(byPath(providerBase(0))).toHaveAttribute("data-exclude-ids", "12");
});

it("keeps the draft when the voucher type changes and brings an extra provider back when capacity returns", () => {
  openWizard({ type: "C가2형", primaryEmployeeId: 11 });
  choose(fetalSelect(), "TRIPLETS");
  choose(providerPicker(2), "13");
  choose(screen.getByRole("combobox", { name: "기간" }), "10");
  const draft = store.getState().babyDraft;
  choose(typeSelect(), "B가2형");
  expect(store.getState()).toMatchObject({ duration: null, fullPrice: "", grant: "", actualPrice: "" });
  expect(fetalSelect()).toHaveDisplayValue("태아 유형 선택");
  expect(store.getState().babyDraft).toBe(draft);
  expect(byPath(providerBase(2))).not.toBeInTheDocument();
  choose(typeSelect(), "C가2형");
  expect(fetalSelect()).toHaveDisplayValue("삼태아");
  expect(providerPicker(2)).toHaveValue("13");
  choose(screen.getByRole("combobox", { name: "바우처 연도" }), "2027");
  expect(fetalSelect()).toBeDisabled();
  expect(store.getState().babyDraft).toBe(draft);
  fireEvent.click(screen.getByRole("tab", { name: "자부담 고객" }));
  expect(store.getState().type).toBe("");
  expect(screen.queryByLabelText("태아 유형")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
  expect(store.getState().type).toBe("");
  expect(store.getState().babyDraft).toBe(draft);
});

it("locks a single record as 아기 기록지 · 주 제공인력 · 이름", () => {
  openWizard({ type: "A가1형", primaryEmployeeId: 11 });
  const owner = screen.getByRole("textbox", { name: "아기 기록지 담당자" });
  expect(owner).toHaveValue("주 제공인력 · 박주");
  expect(owner).toHaveAttribute("readonly");
  expect(byPath("record-owner-card")?.previousElementSibling).toBe(byPath("employee-card"));
  expect(byPath("record-owner-card_card-title")).toHaveTextContent("서비스 제공기록지 담당");
  expect(byPath("record-owner-card")).not.toHaveTextContent("아기별 제공기록지를 작성할 제공인력을 지정해 주세요.");
});

it("locks 첫째 기록지 and offers a select for 둘째 기록지, retaining an explicit owner until replaced", () => {
  readyTwins();
  const first = screen.getByRole("textbox", { name: "첫째 기록지 담당자" });
  const second = () => screen.getByRole("combobox", { name: "둘째 기록지 담당자" });
  expect(first).toHaveValue("주 제공인력 · 박주");
  expect(first).toHaveAttribute("readonly");
  expect(second()).toHaveDisplayValue("보조 제공인력 1 · 김보조");
  expect(second()).toHaveAttribute("data-component", `${prefix}_record-owner-card_baby-2-field_record-owner_select-wrap_select`);
  choose(second(), "0");
  choose(providerPicker(0), "13");
  expect(second()).toHaveDisplayValue("주 제공인력 · 이보조");
  choose(second(), "1");
  choose(providerPicker(1), "");
  expect(second()).toHaveDisplayValue("담당자 선택");
  next();
  expect(second()).toHaveAccessibleDescription("담당 제공인력을 다시 선택해 주세요.");
  choose(second(), "0");
  expect(screen.getByRole("textbox", { name: "둘째 기록지 담당자" })).toHaveValue("주 제공인력 · 이보조");
});

it("blocks 다음 on step 2 with the message on the offending field and clears it when edited", () => {
  openWizard({ type: "B가2형" });
  next();
  expect(store.getState().currentStep).toBe(1);
  expect(fetalSelect()).toHaveAccessibleDescription("태아 유형 선택");
  expect(fetalSelect()).toHaveFocus();
  choose(fetalSelect(), "TWINS");
  expect(fetalSelect()).not.toHaveAttribute("aria-invalid", "true");
  expect(byPath("voucher-card_fetal-type-field_helper")).toBeEmptyDOMElement();
  next();
  expect(store.getState().currentStep).toBe(2);
});

it("posts the allocation body without legacy ids for a voucher create", async () => {
  readyTwins();
  next();
  save();
  await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
  const body = mockCreateClient.mock.calls[0][0];
  expect(body).toMatchObject({
    voucherClient: true, type: "B가2형", fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: 2026,
    providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
    babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 1 }],
  });
  expect(body).not.toHaveProperty("primaryEmployeeId");
  expect(body).not.toHaveProperty("secondaryEmployeeId");
});

it.each([false, true])("keeps the legacy body with no type (voucherClient=%s)", async (voucherClient) => {
  openWizard({ voucherClient, primaryEmployeeId: 11 });
  next();
  save();
  await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
  expect(mockCreateClient).toHaveBeenCalledWith({
    name: "테스트 고객", birthday: null, dueDate: null, birthDate: null, address: null, phone: null,
    primaryEmployeeId: 11, secondaryEmployeeId: null, type: null, duration: null, fullPrice: null,
    grant: voucherClient ? null : "0", actualPrice: null, startDate: null, endDate: "2026-12-15",
    careCenter: false, voucherClient, breastPump: false, allowSaturdayService: false, allowSundayService: false,
    allowHolidayService: false, serviceStatus: "pre_booking", areaId: null,
  });
});

it("renders 본인부담금 수령일 directly after 종료일 on the wizard contract step and sends the typed date", async () => {
  openWizard({ voucherClient: false, primaryEmployeeId: 11 });
  next();
  const receivedDate = screen.getByLabelText("본인부담금 수령일");
  const endDate = screen.getByLabelText("종료일");
  expect(endDate.closest('[data-slot="form-row"]')?.nextElementSibling).toContainElement(receivedDate);
  expect(receivedDate).toHaveValue("");

  choose(receivedDate, "20261210");
  expect(receivedDate).toHaveValue("2026-12-10");
  save();

  await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(
    expect.objectContaining({ copaymentReceivedDate: "2026-12-10" }),
  ));
});

it("omits an empty co-payment received date when creating from the wizard", async () => {
  openWizard({ voucherClient: false, primaryEmployeeId: 11 });
  next();
  expect(screen.getByLabelText("본인부담금 수령일")).toHaveValue("");
  save();

  await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
  expect(mockCreateClient.mock.calls[0][0]).not.toHaveProperty("copaymentReceivedDate");
});

it("blocks a malformed co-payment received date and focuses it on the wizard contract step", async () => {
  openWizard({ voucherClient: false, primaryEmployeeId: 11 });
  next();
  const receivedDate = screen.getByLabelText("본인부담금 수령일");
  choose(receivedDate, "2026-13-40");
  save();

  expect(store.getState().currentStep).toBe(2);
  await waitFor(() => expect(receivedDate).toHaveFocus());
  fireEvent.blur(receivedDate);
  expect(receivedDate).toHaveAccessibleDescription("존재하지 않는 날짜예요");
  expect(mockCreateClient).not.toHaveBeenCalled();
});

it("shows the malformed co-payment received date message underneath its input on the wizard contract step", async () => {
  openWizard({ voucherClient: false, primaryEmployeeId: 11 });
  next();
  const receivedDate = screen.getByLabelText("본인부담금 수령일");
  const endDate = screen.getByLabelText("종료일");

  choose(receivedDate, "2026-13-40");
  choose(endDate, "2026-13-40");
  save();

  expect(store.getState().currentStep).toBe(2);
  await waitFor(() => expect(endDate).toHaveFocus());
  fireEvent.blur(endDate);

  expect(receivedDate).toHaveAccessibleDescription("존재하지 않는 날짜예요");
  const receivedDateMessage = document.getElementById(receivedDate.getAttribute("aria-describedby") ?? "");
  expect(receivedDateMessage).toHaveAttribute("data-placement", "underneath");

  expect(endDate).toHaveAccessibleDescription("존재하지 않는 날짜예요");
  const endDateMessage = document.getElementById(endDate.getAttribute("aria-describedby") ?? "");
  expect(endDateMessage?.closest('[data-slot="form-field-header"]')).toContainElement(
    screen.getByText("종료일", { selector: "label" }),
  );
  expect(mockCreateClient).not.toHaveBeenCalled();
});

it("confirms an unavailable provider and re-posts providers with confirmedUnavailableEmployeeIds", async () => {
  mockCreateClient.mockRejectedValueOnce({ response: { status: 409, data: {
    code: "EMPLOYEE_ACTIVATION_CONFIRMATION_REQUIRED", unavailableEmployees: [{ id: 12, name: "김보조" }],
  } } });
  readyTwins();
  next();
  save();
  const dialog = await screen.findByRole("dialog", { name: "제공인력 배정 확인" });
  expect(within(dialog).getByText(/김보조 제공인력은/)).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
  await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(2));
  expect(mockCreateClient.mock.calls[1][0]).toEqual({
    ...mockCreateClient.mock.calls[0][0], confirmedUnavailableEmployeeIds: [12],
  });
  expect(mockCreateClient.mock.calls[1][0]).not.toHaveProperty("secondaryEmployeeId");
});

it.each([false, true])("blocks an oversized D allocation at 실제 아기 수 (provider confirmation: %s)", async (afterConfirmation) => {
  const check = jest.mocked(isClientAllocationBodyTooLarge);
  const detail = "실제 아기 수를 확인해 주세요.";
  if (afterConfirmation) {
    mockCreateClient.mockRejectedValueOnce({ response: { status: 409, data: {
      code: "EMPLOYEE_ACTIVATION_CONFIRMATION_REQUIRED", unavailableEmployees: [{ id: 11, name: "박주" }],
    } } });
  } else {
    check.mockReturnValueOnce(true);
  }
  openWizard({ type: "D가2형", primaryEmployeeId: 11 });
  choose(fetalSelect(), "QUADRUPLETS_PLUS");
  choose(screen.getByRole("spinbutton", { name: "실제 아기 수" }), "4");
  next();
  save();
  if (afterConfirmation) {
    const dialog = await screen.findByRole("dialog", { name: "제공인력 배정 확인" });
    check.mockReturnValueOnce(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
  }

  expect(await screen.findByText(detail)).toBeVisible();
  const count = screen.getByRole("spinbutton", { name: "실제 아기 수" });
  expect(count).toHaveAccessibleDescription(detail);
  expect(count).toHaveAttribute("aria-invalid", "true");
  await waitFor(() => expect(count).toHaveFocus());
  expect(store.getState().currentStep).toBe(1);
  expect(mockCreateClient).toHaveBeenCalledTimes(afterConfirmation ? 1 : 0);
  expect(check).toHaveBeenLastCalledWith(expect.objectContaining({
    name: "테스트 고객", babyCount: 4, babyAssignments: expect.any(Array),
    ...(afterConfirmation ? { confirmedUnavailableEmployeeIds: [11] } : {}),
  }));
  choose(count, "5");
  expect(count).not.toHaveAccessibleDescription(detail);
});

it("returns to step 2 when the end date moves the voucher year out of the catalog", async () => {
  openWizard({ type: "A가1형" });
  next();
  fireEvent.change(screen.getByLabelText("종료일"), { target: { value: "2027-01-08" } });
  expect(store.getState().endDate).toBe("2027-01-08");
  save();
  expect(store.getState().currentStep).toBe(1);
  expect(typeSelect()).toHaveAccessibleDescription("해당 연도에 등록된 바우처 유형을 선택해 주세요.");
  await waitFor(() => expect(typeSelect()).toHaveFocus());
  expect(mockCreateClient).not.toHaveBeenCalled();
});

it("shows the server /providers/1/employeeId error on 보조 제공인력 1 and clears it on edit", async () => {
  mockCreateClient.mockRejectedValueOnce({ response: { status: 400, data: createProblemDetails({
    code: "VALIDATION_FAILED", requestId: "qa-allocation-error", outcome: "NOT_APPLIED",
    errors: [{ pointer: "/providers/1/employeeId", code: "INVALID_VALUE", detail: "보조 제공인력을 확인해 주세요.", location: "body" }],
  }) } });
  readyTwins();
  next();
  save();
  const secondary = await screen.findByRole("combobox", { name: "보조 제공인력 1" });
  expect(secondary).toHaveAccessibleDescription("허용되지 않는 값이에요.");
  expect(byPath("employee-card_secondary-field_helper")).toHaveTextContent("허용되지 않는 값이에요.");
  expect(byPath("employee-card_primary-field_helper")).toBeEmptyDOMElement();
  choose(providerPicker(1), "13");
  expect(byPath("employee-card_secondary-field_helper")).toBeEmptyDOMElement();
});

it("places an inline-registered employee into the slot that opened the dialog, through the guarded change", () => {
  openWizard({ type: "B가2형", primaryEmployeeId: 11 });
  openRegistration(1);
  const dialog = () => screen.getByRole("dialog", { name: "보조 제공인력 1에 배정" });
  fireEvent.click(within(dialog()).getByRole("button", { name: "박주" }));
  expect(store.getState().secondaryEmployeeId).toBeNull();
  openRegistration(1);
  fireEvent.click(within(dialog()).getByRole("button", { name: "김보조" }));
  expect(store.getState()).toMatchObject({ primaryEmployeeId: 11, secondaryEmployeeId: 12 });
  expect(providerPicker(1)).toHaveValue("12");
});
