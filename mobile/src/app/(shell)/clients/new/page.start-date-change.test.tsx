import { testClientSaveConfirmations } from "@/components/app/clients/save-confirmation.test-support";
import userEvent from "@testing-library/user-event";
import { createProblemDetails } from "@babyjamjam/shared";
import { CLIENT_END_DATE_CHANGED_MESSAGE } from "@/components/app/clients/client-update-payload";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { clientsApi } from "@/features/clients/api/clients.api";
import { api } from "@/lib/api/client";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { Client } from "@/lib/client/types";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockPush = jest.fn();
let mockSearchParams = new URLSearchParams();
let mockEditingClient: Client | undefined;
let mockEmployees: Array<{
  id: number;
  name: string;
  phone: string;
  openToNextWork?: boolean;
}> = [];
const mockedCalendarHook = useBusinessDayCalendar as jest.MockedFunction<typeof useBusinessDayCalendar>;
const defaultCalendarHook = mockedCalendarHook.getMockImplementation();
const mockOutOfPocketPrices = [{ id: 1, duration: 10, fullPrice: "1" }];
const mockEmptyPrices: never[] = [];

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/clients/api/clients.api", () => ({
  ...jest.requireActual("@/features/clients/api/clients.api"),
  clientsApi: {
    previewEndDateChange: jest.fn(async (_clientId: number, { endDate, expectedEndDate }: {
      endDate: string;
      expectedEndDate: string | null;
    }) => ({
      data: {
        kind: "NONE",
        period: {
          before: { startDate: initialForm.startDate, endDate: expectedEndDate },
          after: { startDate: initialForm.startDate, endDate },
        },
        decisionKey: null,
        sessionCount: null,
        refusal: null,
        preview: null,
      },
    })),
  },
}));

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useServiceRecords", () => ({
  useClientServiceRecords: () => ({ data: undefined, isPlaceholderData: false }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees, isLoading: false, refetch: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPrices: () => ({ data: mockEmptyPrices, isLoading: false, isFetching: false }),
  useOutOfPocketPriceInfos: () => ({
    data: mockOutOfPocketPrices,
    isLoading: false,
    isError: false,
  }),
  useVoucherPriceInfos: () => ({ data: mockEmptyPrices, isLoading: false }),
  useVoucherYears: () => ({ data: mockEmptyPrices }),
}));

jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => null,
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: () => null,
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/hooks/use-toast", () => ({
  toast: jest.fn(),
}));

jest.mock("@/lib/errors/api-error-mapper", () => ({
  getErrorMessage: () => "save failed",
}));

jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));

jest.mock("@/lib/api/client", () => ({
  api: { get: jest.fn() },
}));

const initialForm = {
  name: "기간 확인 고객",
  birthday: "1958-03-03",
  dueDate: "2026-08-01",
  birthDate: "",
  address: "인천시",
  phone: "",
  primaryEmployeeId: null,
  secondaryEmployeeId: null,
  type: "",
  duration: 10,
  fullPrice: "1",
  grant: "0",
  actualPrice: "1",
  startDate: "2026-11-02",
  endDate: "2026-11-13",
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: "pre_booking" as const,
  areaId: "",
  currentStep: 2,
  pricesManuallyEdited: false,
  voucherYear: null,
};

function editingClient(): Client {
  return {
    id: 7,
    name: initialForm.name,
    birthday: initialForm.birthday,
    dueDate: initialForm.dueDate,
    birthDate: null,
    address: initialForm.address,
    phone: null,
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: initialForm.duration,
    fullPrice: initialForm.fullPrice,
    grant: initialForm.grant,
    actualPrice: initialForm.actualPrice,
    startDate: initialForm.startDate,
    endDate: initialForm.endDate,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: "pre_booking",
    bookingConfirmedAt: null,
    eDocId: null,
    areaId: null,
    hasSigned: false,
    documentStatus: null,
  };
}

const startedTitle = "서비스 시작 후 변경";
const recordsTitle = "제공기록지 회차 처리";
// "서비스 시작 후 변경" is asked only while the saved service runs (2026-11-02 to 2026-11-13),
// so the clock is pinned inside it. Only Date is faked; timers stay real.
const DURING_SERVICE = new Date("2026-11-05T12:00:00+09:00");
const AFTER_SERVICE = new Date("2026-11-14T12:00:00+09:00");
const FAKE_DATE_ONLY = [
  "nextTick", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
  "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback",
  "hrtime", "performance",
] as const;
const base = "mobile_clients-new_screen_root";
const lock = { serviceStarted: true, recordedSessionCount: 3 };
const lockedError = (startDateLock: unknown = lock, status = 409) => ({
  response: {
    status,
    data: {
      ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-start-date-lock" }),
      status,
      ...(startDateLock !== null && { startDateLock }),
    },
  },
});
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name });
const modal = (title: string) => screen.getByRole("dialog", { name: title });

async function openEdit(overrides: Partial<Client> = {}) {
  mockSearchParams = new URLSearchParams("clientId=7");
  mockEditingClient = { ...editingClient(), ...overrides };
  const view = render(<NewClientPage />);
  await waitFor(() => expect(useClientWizardStore.getState().name).toBe(initialForm.name));
  act(() => useClientWizardStore.getState().setCurrentStep(2));
  return view;
}

async function saveChangedDate() {
  fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
  fireEvent.change(field("endDate"), { target: { value: "2026-11-16" } });
  fireEvent.click(button("저장"));
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalled());
}

function expectNoConfirmation() {
  expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
}

function expectKeptForm() {
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockPush).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(field("startDate")).toHaveValue("2026-11-03");
  expect(field("endDate")).toHaveValue("2026-11-16");
  expect(useClientWizardStore.getState()).toMatchObject({ ...initialForm, pricesManuallyEdited: true, startDate: "2026-11-03", endDate: "2026-11-16" });
}

function switchClient(view: ReturnType<typeof render>) {
  mockSearchParams = new URLSearchParams("clientId=8");
  mockEditingClient = { ...editingClient(), id: 8, name: "다음 고객" };
  view.rerender(<NewClientPage />);
  act(() => useClientWizardStore.getState().setCurrentStep(2));
}

describe("mobile edit page start-date confirmation", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.useFakeTimers({ now: DURING_SERVICE, doNotFake: [...FAKE_DATE_ONLY] });
    mockedCalendarHook.mockReset();
    if (defaultCalendarHook) mockedCalendarHook.mockImplementation(defaultCalendarHook);
    mockCreateClient.mockReset().mockResolvedValue({ id: 1 });
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockPush.mockReset();
    jest.mocked(clientsApi.previewEndDateChange).mockClear();
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    mockEmployees = [];
    act(() => useClientDialogStore.getState().reset());
    useClientWizardStore.getState().reset();
  });

  testClientSaveConfirmations({
    async open(overrides) {
      const openedClient = { phone: "010-1234-5678", ...overrides };
      const view = await openEdit(openedClient);
      return {
        async reopen() {
          view.unmount();
          await openEdit(openedClient);
        },
      };
    },
    async edit(id, value) {
      if (id === "phone" || id === "name" || id === "address") {
        act(() => useClientWizardStore.getState().setCurrentStep(0));
        if (id === "phone") jest.mocked(api.get).mockResolvedValueOnce({ data: { exists: false } });
        await act(async () => fireEvent.change(field(id), { target: { value } }));
        await waitFor(() => expect(button("다음")).toBeEnabled());
        act(() => useClientWizardStore.getState().setCurrentStep(2));
      } else {
        fireEvent.change(field(id), { target: { value } });
      }
    },
    update: mockUpdateClient,
  });

  const documentTitle = "확인이 필요해요";
  const contractList = "계약서와 달라지는 수정 사항";
  const recordList = "제공기록지와 달라지는 수정 사항";
  const bothCompleted = { documentStatus: "completed", serviceRecordCompleted: true } as const;
  const editEndDateAndSave = (value: string) => {
    fireEvent.change(field("endDate"), { target: { value } });
    fireEvent.click(button("저장"));
  };

  it("keeps the document question and both change lists while the dialog exits", async () => {
    const original = window.getComputedStyle.bind(window);
    const style = jest.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const computed = original(element);
      if (element.getAttribute("data-component") === "mobile_clients-new_screen_root_document-change-confirmation") {
        // Radix reads a live animation name in the browser. JSDOM returns a snapshot.
        Object.defineProperty(computed, "animationName", {
          get: () => element.getAttribute("data-state") === "closed" ? "test-exit" : "none",
        });
      }
      return computed;
    });
    try {
      await openEdit(bothCompleted);
      editEndDateAndSave("2026-11-15");
      const dialog = await screen.findByRole("dialog", { name: documentTitle });
      expect(clientsApi.previewEndDateChange).toHaveBeenCalledWith(7, {
        endDate: "2026-11-15", expectedEndDate: initialForm.endDate,
      });
      const copy = "계약서와 제공기록지 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?";
      expect(dialog).toHaveAccessibleDescription(copy);
      fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));

      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute("data-state", "closed");
      expect(within(dialog).getByText(copy)).toBeInTheDocument();
      expect(within(dialog).getByText(contractList)).toBeInTheDocument();
      expect(within(dialog).getByText(recordList)).toBeInTheDocument();
      expect(within(dialog).getAllByText("2026.11.15", { selector: "strong" })).toHaveLength(2);
    } finally {
      style.mockRestore();
    }
  });

  it("uses the next document question and change lists after reopening", async () => {
    await openEdit({ ...bothCompleted, phone: "010-1234-5678" });
    editEndDateAndSave("2026-11-15");
    const first = await screen.findByRole("dialog", { name: documentTitle });
    expect(within(first).getByText(recordList)).toBeInTheDocument();
    fireEvent.click(within(first).getByRole("button", { name: "취소" }));

    fireEvent.change(field("endDate"), { target: { value: "2026-11-13" } });
    act(() => useClientWizardStore.getState().setCurrentStep(0));
    jest.mocked(api.get).mockResolvedValueOnce({ data: { exists: false } });
    await act(async () => fireEvent.change(field("phone"), { target: { value: "010-1234-9876" } }));
    await waitFor(() => expect(button("다음")).toBeEnabled());
    act(() => useClientWizardStore.getState().setCurrentStep(2));
    fireEvent.click(button("저장"));
    const second = await screen.findByRole("dialog", { name: documentTitle });
    expect(second).toHaveAccessibleDescription("계약서 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?");
    expect(within(second).getByText(contractList)).toBeInTheDocument();
    expect(within(second).getByText("010-1234-9876", { selector: "strong" })).toBeInTheDocument();
    expect(within(second).queryByText(recordList)).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("saves without asking when a completed contract's fields are unchanged, then asks about an admin edit", async () => {
    const savedAddress = "저장된 주소";
    await openEdit({ address: savedAddress, eDocId: "test-contract", documentStatus: "completed" });

    expect(useClientWizardStore.getState().address).toBe(savedAddress);
    fireEvent.click(button("저장"));
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: {} });
    expect(screen.queryByRole("dialog", { name: "확인이 필요해요" })).not.toBeInTheDocument();

    act(() => useClientWizardStore.getState().setCurrentStep(0));
    fireEvent.change(field("address"), { target: { value: "수정 주소" } });
    act(() => useClientWizardStore.getState().setCurrentStep(2));
    fireEvent.click(button("저장"));
    const confirmation = await screen.findByRole("dialog", { name: "확인이 필요해요" });
    expect(within(confirmation).getByText(savedAddress, { selector: "del" })).toBeInTheDocument();
    expect(within(confirmation).getByText("수정 주소", { selector: "strong" })).toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it.each([["모두 옮기기", "MOVE"], ["처음부터 시작", "RESTART"]])(
    "opens records directly and sends %s using the remembered request", async (label, mode) => {
      mockUpdateClient.mockRejectedValueOnce(lockedError());
      await openEdit();
      await saveChangedDate();
      const records = await screen.findByRole("dialog", { name: recordsTitle });
      expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
      expect(records).toHaveAttribute("data-component", `${base}_start-date-records-confirmation`);
      expect(records).toHaveTextContent("이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?");
      expect(within(records).getAllByRole("button").map((item) => item.textContent)).toEqual(["처음부터 시작", "모두 옮기기"]);
      fireEvent.click(screen.getByRole("button", { name: "저장", hidden: true }));
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      const firstRequest = mockUpdateClient.mock.calls[0][0];
      act(() => useClientWizardStore.getState().setField("address", "확인 중 바꾼 주소"));
      fireEvent.click(button(label));
      await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/clients?id=7"));
      expect(mockUpdateClient).toHaveBeenCalledTimes(2);
      expect(mockUpdateClient.mock.calls[1][0]).toEqual({ id: 7, dto: { ...firstRequest.dto, startDateChangeMode: mode } });
      expect(firstRequest.dto).not.toHaveProperty("startDateChangeMode");
      expectNoConfirmation();
    },
  );

  it("confirms started with no records without opening records", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
    await openEdit();
    await saveChangedDate();
    const started = await screen.findByRole("dialog", { name: startedTitle });
    expect(started).toHaveAttribute("data-component", `${base}_start-date-started-confirmation`);
    expect(started).toHaveTextContent("서비스가 이미 시작되었어요. 그래도 변경할까요?");
    expect(within(started).getAllByRole("button").map((item) => item.textContent)).toEqual(["취소", "진행"]);
    fireEvent.click(button("진행"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/clients?id=7"));
    expect(mockUpdateClient.mock.calls[1][0]).toEqual({ id: 7, dto: { ...mockUpdateClient.mock.calls[0][0].dto, startDateChangeMode: "CONFIRM_STARTED" } });
    expectNoConfirmation();
  });

  it("asks about a running service when the period question was skipped", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
    await openEdit({ endDate: "2026-11-17" });
    fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
    fireEvent.click(button("저장"));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalled());
    const firstRequest = mockUpdateClient.mock.calls[0][0];
    expect(firstRequest.dto).toMatchObject({
      startDate: "2026-11-03", endDate: "2026-11-18", allowBusinessDayMismatch: true,
    });
    expect(firstRequest.dto).not.toHaveProperty("startDateChangeMode");
    expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
    const started = await screen.findByRole("dialog", { name: startedTitle });
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    fireEvent.click(within(started).getByRole("button", { name: "진행" }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/clients?id=7"));
    expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).toHaveBeenLastCalledWith({
      id: 7, dto: { ...firstRequest.dto, startDateChangeMode: "CONFIRM_STARTED" },
    });
  });

  it("automatically confirms a running service after the period question", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
    await openEdit();
    fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
    fireEvent.change(field("endDate"), { target: { value: "2026-11-17" } });
    fireEvent.click(button("저장"));

    const period = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
    expect(mockUpdateClient).not.toHaveBeenCalled();
    fireEvent.click(within(period).getByRole("button", { name: "확인" }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/clients?id=7"));
    expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    const firstRequest = mockUpdateClient.mock.calls[0][0];
    expect(firstRequest.dto).toMatchObject({ startDate: "2026-11-03", endDate: "2026-11-17", allowBusinessDayMismatch: true });
    expect(firstRequest.dto).not.toHaveProperty("startDateChangeMode");
    expect(mockUpdateClient.mock.calls[1][0]).toEqual({
      id: 7, dto: { ...firstRequest.dto, startDateChangeMode: "CONFIRM_STARTED" },
    });
    expectNoConfirmation();
  });

  it("opens records directly for an unstarted service with records", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 3 }));
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expectKeptForm();
  });

  it("opens records directly once the service has ended", async () => {
    jest.setSystemTime(AFTER_SERVICE);
    mockUpdateClient.mockRejectedValueOnce(lockedError());
    await openEdit();
    await saveChangedDate();
    const records = await screen.findByRole("dialog", { name: recordsTitle });
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(within(records).getByRole("button", { name: "처음부터 시작" })).toBeEnabled();
    expectKeptForm();
    fireEvent.click(button("모두 옮기기"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/clients?id=7"));
    expect(mockUpdateClient.mock.calls[1][0]).toEqual({ id: 7, dto: { ...mockUpdateClient.mock.calls[0][0].dto, startDateChangeMode: "MOVE" } });
  });

  it("saves an ended service with no records without asking", async () => {
    jest.setSystemTime(AFTER_SERVICE);
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
    await openEdit();
    await saveChangedDate();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/clients?id=7"));
    expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient.mock.calls[1][0]).toEqual({ id: 7, dto: { ...mockUpdateClient.mock.calls[0][0].dto, startDateChangeMode: "CONFIRM_STARTED" } });
    expectNoConfirmation();
  });

  it("asks a finalized household the records question with 처음부터 시작 disabled, and 모두 옮기기 sends MOVE", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ ...lock, finalized: true }));
    await openEdit();
    await saveChangedDate();
    const records = await screen.findByRole("dialog", { name: recordsTitle });
    expect(records).toHaveAttribute("data-component", `${base}_start-date-records-confirmation`);
    expect(records).toHaveTextContent("이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?");
    expect(within(records).getAllByRole("button").map((item) => item.textContent)).toEqual(["처음부터 시작", "모두 옮기기"]);
    expect(button("처음부터 시작")).toBeDisabled();
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expectKeptForm();
    fireEvent.click(button("모두 옮기기"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/clients?id=7"));
    expect(mockUpdateClient.mock.calls[1][0]).toEqual({ id: 7, dto: { ...mockUpdateClient.mock.calls[0][0].dto, startDateChangeMode: "MOVE" } });
    expectNoConfirmation();
  });

  it("dismisses the finalized records question via Escape without another request", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 0, finalized: true }));
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    expect(button("처음부터 시작")).toBeDisabled();
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expectNoConfirmation());
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expectKeptForm();
  });

  it("silently retries an unstarted service with no records and never renders a modal", async () => {
    let finishRetry!: () => void;
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 0 }))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishRetry = resolve; }));
    const addedModals: Element[] = [];
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches('[role="dialog"]')) addedModals.push(node);
        addedModals.push(...node.querySelectorAll('[role="dialog"]'));
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      await openEdit();
      await saveChangedDate();
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
      expectNoConfirmation();
      expect(mockUpdateClient.mock.calls[1][0]).toEqual({ id: 7, dto: { ...mockUpdateClient.mock.calls[0][0].dto, startDateChangeMode: "CONFIRM_STARTED" } });
      fireEvent.click(button("저장 중"));
      expect(mockUpdateClient).toHaveBeenCalledTimes(2);
      await act(async () => finishRetry());
      expect(mockPush).toHaveBeenCalledWith("/clients?id=7");
      expect(addedModals).toEqual([]);
    } finally {
      observer.disconnect();
    }
  });

  it.each(["cancel", "escape", "backdrop"])("dismisses started via %s and preserves all edits", async (action) => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: startedTitle });
    const user = userEvent.setup();
    if (action === "cancel") await user.click(button("취소"));
    else if (action === "escape") await user.keyboard("{Escape}");
    else await user.click(document.querySelector(`[data-component="${base}_start-date-started-confirmation_overlay"]`)!);
    await waitFor(() => expectNoConfirmation());
    expectKeptForm();
  });

  it.each(["escape", "backdrop"])("dismisses records via %s without sending RESTART", async (action) => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 3 }));
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    const user = userEvent.setup();
    if (action === "escape") await user.keyboard("{Escape}");
    else await user.click(document.querySelector(`[data-component="${base}_start-date-records-confirmation_overlay"]`)!);
    await waitFor(() => expectNoConfirmation());
    expectKeptForm();
  });

  it("uses normal errors when the retry is rejected with another lock", async () => {
    mockUpdateClient.mockRejectedValue(lockedError());
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    fireEvent.click(button("모두 옮기기"));
    expect(await screen.findByRole("alert")).toHaveTextContent("요청 ID: req-start-date-lock");
    expectNoConfirmation();
    expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("sends one retry on double click and prevents dismissal while pending", async () => {
    let finishRetry!: () => void;
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 3 }))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishRetry = resolve; }));
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    const move = button("모두 옮기기");
    fireEvent.click(move);
    fireEvent.click(move);
    expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    expect(move).toBeDisabled();
    expect(button("처음부터 시작")).toBeDisabled();
    const user = userEvent.setup();
    await user.keyboard("{Escape}");
    await user.click(document.querySelector(`[data-component="${base}_start-date-records-confirmation_overlay"]`)!);
    expect(modal(recordsTitle)).toHaveAttribute("aria-busy", "true");
    await act(async () => finishRetry());
    expect(mockPush).toHaveBeenCalledWith("/clients?id=7");
  });

  it.each([
    ["missing lock", null, 409],
    ["malformed lock", { serviceStarted: true, recordedSessionCount: -1 }, 409],
    ["non-409 status", lock, 400],
  ])("uses today's inline error for %s", async (_label, unusableLock, status) => {
    mockUpdateClient.mockRejectedValueOnce(lockedError(unusableLock, status as number));
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("alert");
    expectNoConfirmation();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("preserves the end-date guard error on retry", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 3 }))
      .mockRejectedValueOnce({ response: { status: 409, data: createProblemDetails({
        code: "SERVICE_RECORD_WRITE_TARGET_CHANGED", requestId: "req-end-date-moved", status: 409,
      }) } });
    await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    expect(mockUpdateClient.mock.calls[0][0].dto).toHaveProperty("expectedEndDate");
    fireEvent.click(button("모두 옮기기"));
    expect(await screen.findByText(CLIENT_END_DATE_CHANGED_MESSAGE)).toBeInTheDocument();
    expectNoConfirmation();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("clears pending confirmation on a client switch", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockedError());
    const view = await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    switchClient(view);
    expectNoConfirmation();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it.each(["resolve", "reject"])("ignores a stale retry %s and releases the guard so client B can save", async (outcome) => {
    let finishRetry!: () => void;
    mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 3 }))
      .mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
        finishRetry = () => outcome === "resolve" ? resolve() : reject(lockedError());
      }));
    const view = await openEdit();
    await saveChangedDate();
    await screen.findByRole("dialog", { name: recordsTitle });
    fireEvent.click(button("모두 옮기기"));
    switchClient(view);
    await act(async () => finishRetry());
    expectNoConfirmation();
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.change(field("startDate"), { target: { value: "2026-11-04" } });
    fireEvent.change(field("endDate"), { target: { value: "2026-11-17" } });
    fireEvent.click(button("저장"));
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(3));
    expect(mockUpdateClient.mock.calls[2][0].id).toBe(8);
    expect(mockPush).toHaveBeenCalledWith("/clients?id=8");
  });

  it.each([lock, { serviceStarted: false, recordedSessionCount: 0 }])(
    "ignores a stale initial lock without opening confirmation or silently retrying: %j", async (staleLock) => {
      let rejectSave!: (error: unknown) => void;
      mockUpdateClient.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
      const view = await openEdit();
      await saveChangedDate();
      switchClient(view);
      await act(async () => rejectSave(lockedError(staleLock)));
      expectNoConfirmation();
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each(["initial lock", "retry success", "retry failure"])("ignores %s after unmount", async (stage) => {
    let finish!: () => void;
    const deferred = () => new Promise<void>((resolve, reject) => {
      finish = () => stage === "retry success" ? resolve() : reject(lockedError());
    });
    if (stage === "initial lock") mockUpdateClient.mockImplementationOnce(deferred);
    else mockUpdateClient.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 3 }))
      .mockImplementationOnce(deferred);
    const view = await openEdit();
    await saveChangedDate();
    if (stage !== "initial lock") {
      await screen.findByRole("dialog", { name: recordsTitle });
      fireEvent.click(button("모두 옮기기"));
    }
    view.unmount();
    await act(async () => finish());
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockUpdateClient).toHaveBeenCalledTimes(stage === "initial lock" ? 1 : 2);
  });
});
