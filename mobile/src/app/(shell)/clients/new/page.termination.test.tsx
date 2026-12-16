import { createProblemDetails } from "@babyjamjam/shared/errors/problem-details";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AxiosHeaders } from "axios";

import { clientsApi } from "@/features/clients/api/clients.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { Client } from "@/lib/client/types";
import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import { useClientWizardStore as store } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockTerminateClient = jest.fn();
const mockRefreshAfterStale = jest.fn();
const mockRefreshForSave = jest.fn();
const mockRefetchClient = jest.fn();
const mockStartNavigation = jest.fn();
const mockPush = jest.fn();
const mockEmployees = [
  { id: 11, name: "주 담당자" },
  { id: 12, name: "보조 담당자" },
  { id: 13, name: "새 담당자" },
];
const mockOutOfPocketPrices = [{ id: 1, duration: 10, fullPrice: "900000" }];
const mockVoucherPrices = [{ type: "B가2형", duration: "10", fullPrice: "900000", grant: "400000", actualPrice: "500000" }];
const mockVoucherYears = [2026];
let mockSearchParams: URLSearchParams;
let mockEditingClient: Client;

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined }) }));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success", fetchStatus: "idle", refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient, refetch: mockRefetchClient }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ isPending: false, mutateAsync: mockTerminateClient, refreshAfterStale: mockRefreshAfterStale }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees, isLoading: false }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useOutOfPocketPriceInfos: () => ({ data: mockOutOfPocketPrices }),
  useVoucherPriceInfos: (type: string) => ({ data: type ? mockVoucherPrices : undefined }),
  useVoucherYears: () => ({ data: mockVoucherYears }),
}));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({ inputId, value, onChange }: {
    inputId: string;
    value: number | null;
    onChange: (id: number | null) => void;
  }) => (
    <select id={inputId} value={value ?? ""} onChange={(event) => onChange(Number(event.target.value) || null)}>
      <option value="">미배정</option>
      {mockEmployees.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select>
  ),
}));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: mockStartNavigation }),
}));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/lib/api/client", () => ({
  api: { get: jest.fn().mockResolvedValue({ data: { exists: false } }) },
}));
jest.mock("@/features/clients/api/clients.api", () => ({
  clientsApi: { previewTermination: jest.fn(), previewEndDateChange: jest.fn() },
}));

const client: Client = {
  id: 77,
  name: "테스트 고객",
  birthday: "1990-01-01",
  dueDate: "2026-10-20",
  birthDate: null,
  address: "인천시 남동구",
  phone: "010-0000-0000",
  areaId: null,
  primaryEmployee: null,
  secondaryEmployee: null,
  type: null,
  duration: 10,
  fullPrice: "900000",
  grant: "0",
  actualPrice: "900000",
  startDate: "2026-11-02",
  endDate: "2026-11-13",
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: "active",
  bookingConfirmedAt: "2026-10-01T00:00:00Z",
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
};

const babies = [{ babyId: "saved-1", ordinal: 1 }, { babyId: "saved-2", ordinal: 2 }];
const allocatedClient: Partial<Client> = {
  primaryEmployee: mockEmployees[0],
  secondaryEmployee: mockEmployees[1],
  voucherClient: true,
  type: "B가2형",
  grant: "400000",
  actualPrice: "500000",
  fetalType: "TWINS",
  fetalConfirmation: "CONFIRMED",
  babyCount: 2,
  babies,
  historicalMaxOrdinal: 2,
  providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
  babyAssignments: [{ ...babies[0], providerSlot: 0 }, { ...babies[1], providerSlot: 1 }],
  allocationVersion: "opening-version",
};

const estimate: Extract<ClientTerminationPreview, { state: "estimate" }> = {
  state: "estimate",
  terminatedOn: "2026-11-10",
  recordWindowClosesAt: "2026-11-10T14:59:59Z",
  endDate: { before: "2026-11-13", estimate: "2026-11-10", basis: "SETTLE" },
  sessionCount: { before: 10, estimate: 7 },
  sessionCut: {
    duration: { before: 10, after: 7 },
    fullPrice: { before: "900000", after: "630000" },
    grant: { before: "400000", after: "280000" },
    actualPrice: { before: "500000", after: "350000" },
  },
  cases: [],
};

const TITLE = "서비스를 중단할까요?";
const MIXED_MESSAGE = "중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.";
const CONFLICT_MESSAGE = "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.";
const preview = jest.mocked(clientsApi.previewTermination);

function previewResponse(data: ClientTerminationPreview) {
  return { data, status: 200, statusText: "OK", headers: {}, config: { headers: new AxiosHeaders() } };
}

function conflict(allocation = false) {
  return {
    response: {
      status: 409,
      data: createProblemDetails({
        code: "REQUEST_CONFLICT",
        requestId: "req-termination",
        outcome: "NOT_APPLIED",
        ...(allocation && {
          errors: [{ pointer: "/expectedAllocationVersion", code: "INVALID_VALUE", location: "body", detail: "배정이 바뀌었어요." }],
        }),
      }),
    },
  };
}

const goToStep = (step: number) => act(() => store.getState().setCurrentStep(step));
const status = () => screen.getByLabelText("계약 상태");
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const saveButton = () => screen.getByRole("button", { name: "저장" });
const save = () => fireEvent.click(saveButton());
const dialogue = () => screen.queryByRole("dialog", { name: TITLE });
const selectTermination = () => change(status(), "terminated");

async function open(overrides: Partial<Client> = {}) {
  mockEditingClient = { ...client, ...overrides };
  mockSearchParams = new URLSearchParams(`clientId=${mockEditingClient.id}`);
  const view = render(<NewClientPage />);
  await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(mockEditingClient.name));
  return view;
}

async function previewConfirmation() {
  selectTermination();
  save();
  const modal = await screen.findByRole("dialog", { name: TITLE });
  const confirm = within(modal).getByRole("button", { name: "중단하기" });
  await waitFor(() => expect(confirm).toBeEnabled());
  return { modal, confirm };
}

function expectNoWrites() {
  expect(mockCreateClient).not.toHaveBeenCalled();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  expect(mockTerminateClient).not.toHaveBeenCalled();
}

function expectMixed() {
  const message = screen.getByText(MIXED_MESSAGE);
  const select = status();
  const selectWrapper = select.parentElement;
  expect(selectWrapper?.nextElementSibling).toBe(message);
  expect(message).toHaveAttribute("data-slot", "mixed-termination");
  expect(select.getAttribute("aria-describedby")?.split(" ")).toContain(message.id);
  expect(select).toHaveAccessibleDescription(expect.stringContaining(MIXED_MESSAGE));
  expect(select).toHaveAttribute("aria-invalid", "true");
  expect(preview).not.toHaveBeenCalled();
  expect(mockRefreshForSave).not.toHaveBeenCalled();
  expectNoWrites();
}

function mockCalendar(ready: boolean) {
  jest.mocked(useBusinessDayCalendar).mockReturnValue({
    calendar: KR_BUILTIN_CALENDAR, ready, error: null, retry: jest.fn(),
    refreshForSave: mockRefreshForSave, version: KR_BUILTIN_CALENDAR.version,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  store.getState().reset();
  mockCalendar(true);
  mockRefreshForSave.mockResolvedValue({ ok: true, calendar: KR_BUILTIN_CALENDAR, changed: false });
  mockUpdateClient.mockReset().mockResolvedValue(client);
  mockTerminateClient.mockReset().mockResolvedValue({ ...client, serviceStatus: "terminated" });
  preview.mockReset().mockResolvedValue(previewResponse(estimate));
});

it("shows a name edit below the status as mixed and clears it when the draft changes", async () => {
  await open();
  change(screen.getByLabelText(/이름/), "수정한 고객");
  goToStep(2);
  selectTermination();
  save();

  expectMixed();

  goToStep(0);
  goToStep(2);
  expect(screen.getByText(MIXED_MESSAGE)).toBeVisible();

  goToStep(0);
  change(screen.getByLabelText(/이름/), client.name);
  goToStep(2);
  expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
  expect(status()).toHaveAttribute("aria-invalid", "false");
});

it.each([["changed", "13"], ["cleared", ""]])("blocks termination with a %s primary provider", async (_, value) => {
  await open({ primaryEmployee: mockEmployees[0] });
  goToStep(1);
  change(screen.getByLabelText("주 제공인력"), value);
  goToStep(2);
  selectTermination();
  save();

  expectMixed();
});

it("blocks an allocation draft edit without previewing or saving", async () => {
  await open(allocatedClient);
  goToStep(1);
  const owner = screen.getByRole("combobox", { name: "둘째 기록지 담당자" });
  expect(owner).toHaveValue("1");
  change(owner, "0");
  expect(owner).toHaveValue("0");
  goToStep(2);
  selectTermination();
  save();

  expectMixed();
});

it("previews termination when an untouched voucher duration is inferred", async () => {
  await open({ ...allocatedClient, duration: null });
  await waitFor(() => expect(store.getState().duration).toBe(10));
  goToStep(2);

  await previewConfirmation();
  expect(preview).toHaveBeenCalledWith(77);
  expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
  expectNoWrites();
});

it("previews termination when an untouched end date is auto-filled", async () => {
  await open({ endDate: null });
  await waitFor(() => expect(store.getState().endDate).toBe(client.endDate));
  goToStep(2);

  await previewConfirmation();
  expect(preview).toHaveBeenCalledWith(77);
  expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
  expectNoWrites();
});

it("previews termination with both providers and a saved allocation left unchanged", async () => {
  await open(allocatedClient);
  goToStep(2);

  await previewConfirmation();
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith(77);
  expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
  expectNoWrites();
});

it("previews SETTLE once and shows the recording window and estimated amounts", async () => {
  await open({ fullPrice: null, grant: null, actualPrice: null });
  await waitFor(() => expect(store.getState().fullPrice).toBe("900000"));
  goToStep(2);
  selectTermination();
  await act(async () => {
    save();
    save();
  });

  const modal = within(await screen.findByRole("dialog", { name: TITLE }));
  expect(await modal.findByText("지금 기준 예상")).toBeVisible();
  expect(modal.getByText("오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.")).toBeVisible();
  expect(modal.getByText("자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.")).toBeVisible();
  for (const value of ["2026.11.10", "7일", "630,000원", "280,000원", "350,000원"]) {
    expect(modal.getByText(value)).toBeVisible();
  }
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith(77);
  expect(mockRefreshForSave).not.toHaveBeenCalled();
  expectNoWrites();
});

it("shows the NO_RECORD copy without amounts or a provider window", async () => {
  preview.mockResolvedValueOnce(previewResponse({
    ...estimate,
    recordWindowClosesAt: null,
    endDate: { ...estimate.endDate, basis: "NO_RECORD" },
    sessionCut: null,
  }));
  await open();
  goToStep(2);

  const { modal } = await previewConfirmation();
  const confirmation = within(modal);
  expect(confirmation.getByText("담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.")).toBeVisible();
  expect(confirmation.getByText("지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.")).toBeVisible();
  expect(confirmation.queryByText("지금 기준 예상")).not.toBeInTheDocument();
  expect(preview).toHaveBeenCalledTimes(1);
  expectNoWrites();
});

it("cancels without writing or changing the chosen status", async () => {
  await open();
  goToStep(2);
  const { modal } = await previewConfirmation();

  fireEvent.click(within(modal).getByRole("button", { name: "취소" }));

  expect(dialogue()).not.toBeInTheDocument();
  expect(status()).toHaveValue("terminated");
  expect(saveButton()).toBeEnabled();
  expect(mockPush).not.toHaveBeenCalled();
  expectNoWrites();
});

it("closes on a draft change and does not reopen if that change is reverted", async () => {
  await open();
  goToStep(2);
  await previewConfirmation();

  act(() => store.getState().setField("name", "수정한 고객"));
  expect(dialogue()).not.toBeInTheDocument();
  act(() => store.getState().setField("name", client.name));

  expect(dialogue()).not.toBeInTheDocument();
  expect(saveButton()).toBeEnabled();
  expect(preview).toHaveBeenCalledTimes(1);
  expectNoWrites();
});

it("sends the client id once on a double tap and returns to that client", async () => {
  await open();
  goToStep(2);
  const { confirm } = await previewConfirmation();

  await act(async () => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });

  expect(mockTerminateClient).toHaveBeenCalledTimes(1);
  expect(mockTerminateClient).toHaveBeenCalledWith(77);
  expect(mockUpdateClient).not.toHaveBeenCalled();
  expect(mockStartNavigation).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledWith("/clients?id=77");
  expect(dialogue()).not.toBeInTheDocument();
});

it.each(["failed", "stale"])("closes a %s preview, shows the conflict and enables save again", async (kind) => {
  if (kind === "failed") preview.mockRejectedValueOnce(conflict());
  else preview.mockResolvedValueOnce(previewResponse({ state: "settled", resolvedAt: "2026-11-11T00:00:00Z", details: null }));
  await open();
  goToStep(2);
  selectTermination();
  save();

  expect(await screen.findByRole("alert")).toHaveTextContent(CONFLICT_MESSAGE);
  expect(dialogue()).not.toBeInTheDocument();
  expect(saveButton()).toBeEnabled();
  expect(status()).toHaveValue("terminated");
  expect(preview).toHaveBeenCalledTimes(1);
  if (kind === "stale") expect(mockRefreshAfterStale).toHaveBeenCalledWith(77);
  else expect(mockRefreshAfterStale).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expectNoWrites();
});

it("closes a refused mutation, shows the error and leaves save enabled in the wizard", async () => {
  mockTerminateClient.mockRejectedValueOnce(conflict());
  await open();
  goToStep(2);
  const { confirm } = await previewConfirmation();
  fireEvent.click(confirm);

  expect(await screen.findByRole("alert")).toHaveTextContent(CONFLICT_MESSAGE);
  expect(dialogue()).not.toBeInTheDocument();
  expect(saveButton()).toBeEnabled();
  expect(status()).toHaveValue("terminated");
  expect(mockTerminateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
});

it("ignores a late mutation result after switching away and reopening the same client", async () => {
  let resolveWrite!: (updated: Client) => void;
  mockTerminateClient.mockReturnValueOnce(new Promise<Client>((resolve) => { resolveWrite = resolve; }));
  const { rerender } = await open();
  goToStep(2);
  const { confirm } = await previewConfirmation();
  fireEvent.click(confirm);

  mockEditingClient = { ...client, id: 88, name: "다른 고객" };
  mockSearchParams = new URLSearchParams("clientId=88");
  rerender(<NewClientPage />);
  await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue("다른 고객"));
  mockEditingClient = client;
  mockSearchParams = new URLSearchParams("clientId=77");
  rerender(<NewClientPage />);
  await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(client.name));
  await act(async () => { resolveWrite({ ...client, serviceStatus: "terminated" }); });

  expect(mockTerminateClient).toHaveBeenCalledWith(77);
  expect(mockPush).not.toHaveBeenCalled();
  expect(dialogue()).not.toBeInTheDocument();
});

it("blocks a service-day toggle and revert when the recalculation changes the stored end date", async () => {
  const storedEnd = "2026-12-31";
  await open({ startDate: "2026-12-14", endDate: storedEnd });
  expect(store.getState().endDate).toBe(storedEnd);
  goToStep(1);
  const saturday = screen.getByRole("button", { name: "토요일 서비스" });

  fireEvent.click(saturday);
  await waitFor(() => expect(store.getState().endDate).toBe("2026-12-24"));
  fireEvent.click(saturday);
  await waitFor(() => expect(store.getState().endDate).toBe("2026-12-28"));
  expect(store.getState().allowSaturdayService).toBe(false);
  goToStep(2);
  selectTermination();
  save();

  expectMixed();
});

it("allows termination but blocks ordinary saves while the calendar is loading", async () => {
  mockCalendar(false);
  await open();
  goToStep(2);

  change(status(), "completed");
  expect(saveButton()).toBeDisabled();
  save();
  expectNoWrites();

  selectTermination();
  expect(saveButton()).toBeEnabled();
  await previewConfirmation();
  expect(preview).toHaveBeenCalledTimes(1);
  expect(mockRefreshForSave).not.toHaveBeenCalled();
  expectNoWrites();
});

it("allows status-only termination after an ordinary save found a stale allocation", async () => {
  mockUpdateClient.mockRejectedValueOnce(conflict(true));
  await open(allocatedClient);
  goToStep(1);
  const provider = () => screen.getByLabelText("보조 제공인력 1");
  change(provider(), "13");
  goToStep(2);
  save();

  expect(await screen.findByRole("alert")).toHaveTextContent("담당 배정 정보가 바뀌었어요.");
  expect(mockRefetchClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 77, dto: expect.objectContaining({ expectedAllocationVersion: "opening-version" }),
  });
  change(provider(), "12");
  goToStep(2);
  expect(saveButton()).toBeDisabled();

  selectTermination();
  expect(saveButton()).toBeEnabled();
  await previewConfirmation();
  expect(preview).toHaveBeenCalledWith(77);
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockTerminateClient).not.toHaveBeenCalled();
});

it.each(["name edit", "status revert"])("uses the ordinary save for a stored-terminated client's %s", async (edit) => {
  await open({ serviceStatus: "terminated" });
  if (edit === "name edit") change(screen.getByLabelText(/이름/), "수정한 고객");
  goToStep(2);
  if (edit === "status revert") change(status(), "active");
  save();

  const dto = edit === "name edit" ? { name: "수정한 고객" } : { serviceStatus: "active" };
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({ id: 77, dto }));
  expect(preview).not.toHaveBeenCalled();
  expect(mockTerminateClient).not.toHaveBeenCalled();
});
