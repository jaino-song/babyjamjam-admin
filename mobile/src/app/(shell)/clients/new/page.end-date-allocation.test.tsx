import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createProblemDetails } from "@babyjamjam/shared";
import type { ClientEndDateChangePreview, ServiceRecordPlannedSession } from "@babyjamjam/shared/types/service-record";
import type { AxiosResponse } from "axios";

import { TRIM_PRICING_CHANGE_MESSAGE } from "@/components/app/clients/end-date-change";
import { clientsApi } from "@/features/clients/api/clients.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockUpdateClient = jest.fn();
const mockPush = jest.fn();
const mockSearchParams = new URLSearchParams("clientId=7");
const mockEmployees = [
  { id: 11, name: "박주", phone: "01000000011", workArea: [] },
  { id: 12, name: "김보조", phone: "01000000012", workArea: [] },
  { id: 13, name: "이보조", phone: "01000000013", workArea: [] },
  { id: 14, name: "최보조", phone: "01000000014", workArea: [] },
  { id: 15, name: "새담당", phone: "01000000015", workArea: [] },
];
const mockPrices = Object.fromEntries(["B가1형", "B가2형", "D가2형"].map((type) => [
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
jest.mock("@/hooks/useClients", () => ({
  ...jest.requireActual("@/hooks/useClients"),
  useCreateClient: () => ({ isPending: false }),
  useUpdateClient: () => {
    const { useState } = jest.requireActual<typeof import("react")>("react");
    const [isPending, setPending] = useState(false);
    return {
      isPending,
      mutateAsync: async (...args: Parameters<typeof mockUpdateClient>) => {
        setPending(true);
        try {
          return await mockUpdateClient(...args);
        } finally {
          setPending(false);
        }
      },
    };
  },
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees, isLoading: false, refetch: jest.fn() }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  ...jest.requireActual("@/hooks/useVoucherData"),
  useOutOfPocketPriceInfos: () => ({ data: mockEmpty }),
  useVoucherPriceInfos: (type: string) => ({ data: mockPrices[type] }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/clients/api/clients.api", () => {
  const actual = jest.requireActual("@/features/clients/api/clients.api");
  return { ...actual, clientsApi: { ...actual.clientsApi, previewEndDateChange: jest.fn() } };
});
jest.mock("@/hooks/useServiceRecords", () => ({ useClientServiceRecords: () => ({}) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({
    value, onChange, inputId,
  }: React.ComponentProps<typeof import("@/components/app/clients/EmployeeAutocomplete").EmployeeAutocomplete>) => (
    <select id={inputId} value={value ?? ""} onChange={(event) => onChange(Number(event.target.value) || null, null)}>
      <option value="">미배정</option>
      {mockEmployees.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select>
  ),
}));

const preview = jest.mocked(clientsApi.previewEndDateChange);
const before = { startDate: "2026-11-02", endDate: "2026-11-13" };
const after = { startDate: before.startDate, endDate: "2026-11-12" };
const periodBody = { ...after, duration: 10, expectedEndDate: before.endDate };
const slide: ClientEndDateChangePreview = {
  kind: "SLIDE",
  period: { before, after: { ...after, startDate: "2026-10-30" } },
  decisionKey: "slide-key",
  sessionCount: 10,
  refusal: null,
  preview: null,
};
const removedSession: ServiceRecordPlannedSession = {
  sessionIndex: 10, serviceDate: before.endDate, originalDate: before.endDate, assignmentId: "assignment",
  scheduleId: 1, employeeId: 11, provenanceVersion: "1",
};
const trim: ClientEndDateChangePreview = {
  ...slide,
  kind: "TRIM",
  period: { before, after },
  decisionKey: "trim-key",
  preview: {
    requiredSessionCount: 10,
    before: { ...before, sessions: [removedSession] },
    after: { ...after, sessions: [] },
    removedSessionIndexes: [10],
    sessionCount: { before: 10, after: 9 },
    contentChanges: { headerChanged: false, changedSessionIndexes: [] },
    impactedAssignments: [],
    blockingReasons: [],
    signatureMetadata: { treatment: "preserve_existing", evidence: "observed", sessions: [] },
    documentScope: {
      evidence: "observed",
      serviceRecordSnapshot: { documentIds: [], snapshotVersion: null, chunks: [] },
      currentRevision: { id: null, revisionNumber: null, formVersion: null },
      form: { version: null },
      contract: { currentDocumentId: null, stage: null },
    },
  },
};

const answer = (data: ClientEndDateChangePreview) => ({ data } as AxiosResponse<ClientEndDateChangePreview>);
const household = (count: number) => Array.from({ length: count }, (_, i) => ({ babyId: `saved-${i + 1}`, ordinal: i + 1 }));
const providers = [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }] as const;
const twins = household(2);

function confirmed(overrides: Partial<Client> = {}): Client {
  return {
    id: 7,
    name: "테스트 고객",
    birthday: "1990-01-01",
    dueDate: null,
    birthDate: null,
    address: "인천시 남동구",
    phone: "010-1234-5678",
    primaryEmployee: mockEmployees[0],
    secondaryEmployee: mockEmployees[1],
    voucherClient: true,
    type: "B가2형",
    duration: 10,
    fullPrice: "100",
    grant: "75",
    actualPrice: "25",
    ...before,
    careCenter: false,
    breastPump: false,
    serviceStatus: "pre_booking",
    bookingConfirmedAt: null,
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    fetalType: "TWINS",
    fetalConfirmation: "CONFIRMED",
    babyCount: 2,
    babies: twins,
    providers,
    historicalMaxOrdinal: 2,
    babyAssignments: [{ ...twins[0], providerSlot: 0 }, { ...twins[1], providerSlot: 1 }],
    allocationVersion: "opening-version",
    ...overrides,
  };
}

function unconfirmed(overrides: Partial<Client> = {}): Client {
  return confirmed({
    fetalType: null, fetalConfirmation: "UNCONFIRMED", babyCount: 0, babies: [], babyAssignments: [], historicalMaxOrdinal: 0,
    ...overrides,
  });
}

function quadruplets(): Client {
  const babies = household(5);
  return confirmed({
    type: "D가2형", fetalType: "QUADRUPLETS_PLUS", babyCount: 5, babies, historicalMaxOrdinal: 5,
    providers: [...providers, { slot: 2, employeeId: 13 }, { slot: 3, employeeId: 14 }],
    babyAssignments: babies.map((baby, index) => ({ ...baby, providerSlot: index === 0 ? 0 : index === 1 ? 3 : 2 })),
  });
}

async function open(client: Client) {
  jest.mocked(api.get).mockImplementation(async (path) => ({
    data: path === "/voucher-price-infos/years" ? [2026] : client,
  }));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: 30 * 60 * 1000, retry: false } },
  });
  render(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  await waitFor(() => expect(screen.getByDisplayValue(client.name)).toBeVisible());
}

const go = (step: number) => act(() => useClientWizardStore.getState().setCurrentStep(step));
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const saveButton = () => screen.getByRole("button", { name: "저장" });
const click = async (button: HTMLElement) => {
  await act(async () => { fireEvent.click(button); });
};

function deferPreview() {
  let finish!: (response: AxiosResponse<ClientEndDateChangePreview>) => void;
  preview.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  return async (data: ClientEndDateChangePreview) => {
    await act(async () => finish(answer(data)));
  };
}

function trackCalendarRefresh() {
  const hook = jest.mocked(useBusinessDayCalendar);
  const implementation = hook.getMockImplementation();
  if (!implementation) throw new Error("Expected the calendar mock implementation");
  const calendar = implementation();
  const refresh = jest.fn(calendar.refreshForSave);
  const held = { ...calendar, refreshForSave: refresh };
  hook.mockImplementation(() => held);
  return {
    refresh,
    refreshCalendar: calendar.refreshForSave,
    restore: () => hook.mockImplementation(implementation),
  };
}

async function saveWithEndDate(value: string) {
  go(2);
  const endDate = document.getElementById("endDate");
  if (!endDate) throw new Error("Expected the end-date field in the service period step");
  change(endDate, value);
  await click(saveButton());
}

async function changeEndAndSave() {
  await saveWithEndDate(after.endDate);
}

function expectPreviewRequest() {
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith(7, { endDate: after.endDate, expectedEndDate: before.endDate });
}

async function confirmSlide() {
  const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
  await click(within(modal).getByRole("button", { name: "수정" }));
}

async function confirmTrim() {
  expectPreviewRequest();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
  await click(within(modal).getByRole("button", { name: "수정 확정" }));
  expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
}

async function confirmDurationWithoutEndDatePreview() {
  expect(preview).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: /^(서비스 기간 변경|수정 내용 확인)$/ })).not.toBeInTheDocument();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  const modal = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
  await click(within(modal).getByRole("button", { name: "확인" }));
}

beforeEach(() => {
  useClientWizardStore.getState().reset();
  jest.mocked(api.get).mockReset();
  mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
  preview.mockReset().mockResolvedValue(answer(slide));
});

it("E1 saves just the service period and decision for an end-date-only edit", async () => {
  await open(confirmed());
  await changeEndAndSave();

  expectPreviewRequest();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  await confirmSlide();

  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: { ...periodBody, endDateChange: { kind: "SLIDE", decisionKey: "slide-key" } },
  });
  const { dto } = mockUpdateClient.mock.calls[0][0];
  for (const key of ["providers", "babyAssignments", "expectedAllocationVersion", "primaryEmployeeId", "secondaryEmployeeId"]) {
    expect(dto).not.toHaveProperty(key);
  }
  expectPreviewRequest();
});

it("E2 saves the changed primary provider with the end date after confirming the duration", async () => {
  await open(confirmed());
  go(1);
  change(screen.getByRole("combobox", { name: "주 제공인력" }), "15");
  await changeEndAndSave();

  await confirmDurationWithoutEndDatePreview();

  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: expect.objectContaining({
      ...periodBody,
      allowBusinessDayMismatch: true,
      providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 12 }],
      babyAssignments: [{ babyId: "saved-1", providerSlot: 0 }, { babyId: "saved-2", providerSlot: 1 }],
      expectedAllocationVersion: "opening-version",
    }),
  });
  expect(mockUpdateClient.mock.calls[0][0].dto).not.toHaveProperty("endDateChange");
  expect(preview).not.toHaveBeenCalled();
});

it("E3 confirms the baby reduction once before the duration and saves both changes in one request", async () => {
  const client = quadruplets();
  await open(client);
  go(1);
  change(screen.getByRole("spinbutton", { name: "실제 아기 수" }), "4");
  await changeEndAndSave();

  const retirementTitle = "아기 수 변경 확인";
  const retirement = await screen.findByRole("dialog", { name: retirementTitle });
  expect(preview).not.toHaveBeenCalled();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  await click(within(retirement).getByRole("button", { name: "확인" }));

  expect(screen.queryByRole("dialog", { name: retirementTitle })).not.toBeInTheDocument();
  await confirmDurationWithoutEndDatePreview();

  expect(screen.queryByRole("dialog", { name: retirementTitle })).not.toBeInTheDocument();
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: expect.objectContaining({
      ...periodBody,
      allowBusinessDayMismatch: true,
      babyCount: 4,
      providers: client.providers,
      babyAssignments: [
        { babyId: "saved-1", providerSlot: 0 },
        { babyId: "saved-2", providerSlot: 3 },
        { babyId: "saved-3", providerSlot: 2 },
        { babyId: "saved-4", providerSlot: 2 },
      ],
      expectedAllocationVersion: "opening-version",
    }),
  });
  expect(mockUpdateClient.mock.calls[0][0].dto).not.toHaveProperty("endDateChange");
  expect(preview).not.toHaveBeenCalled();
});

it("E4 saves a primary staff change with the TRIM decision and no allocation for an unconfirmed client", async () => {
  preview.mockResolvedValue(answer(trim));
  await open(unconfirmed());
  go(1);
  change(screen.getByRole("combobox", { name: "주 제공인력" }), "15");
  await changeEndAndSave();
  await confirmTrim();

  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: expect.objectContaining({
      ...periodBody,
      primaryEmployeeId: 15,
      endDateChange: { kind: "TRIM", decisionKey: "trim-key" },
    }),
  });
  const { dto } = mockUpdateClient.mock.calls[0][0];
  for (const key of ["fetalType", "babyCount", "providers", "babyAssignments", "voucherIssuanceYear", "expectedAllocationVersion"]) {
    expect(dto).not.toHaveProperty(key);
  }
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("E5 clears the saved secondary for an unconfirmed client switching to one provider with a SLIDE decision", async () => {
  preview.mockResolvedValue(answer(slide));
  await open(unconfirmed());
  go(1);
  expect(screen.getByRole("combobox", { name: "보조 제공인력 1" })).toHaveValue("12");
  change(screen.getByRole("combobox", { name: "바우처 유형" }), "B가1형");
  await changeEndAndSave();
  await confirmSlide();

  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: expect.objectContaining({
      ...periodBody,
      type: "B가1형",
      secondaryEmployeeId: null,
      endDateChange: { kind: "SLIDE", decisionKey: "slide-key" },
    }),
  });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("E5 refuses a TRIM when an unconfirmed client switches to one provider", async () => {
  preview.mockResolvedValue(answer(trim));
  await open(unconfirmed());
  go(1);
  change(screen.getByRole("combobox", { name: "바우처 유형" }), "B가1형");
  await changeEndAndSave();

  expectPreviewRequest();
  expect(await screen.findByText(TRIM_PRICING_CHANGE_MESSAGE)).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
  expect(mockUpdateClient).not.toHaveBeenCalled();
});

it("E6 saves a changed provider and matching end date without period confirmation", async () => {
  const storedEndDate = "2026-11-16";
  await open(confirmed({ endDate: storedEndDate }));
  go(1);
  change(screen.getByRole("combobox", { name: "주 제공인력" }), "15");
  await saveWithEndDate(before.endDate);

  expect(preview).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: expect.objectContaining({
      ...before,
      duration: 10,
      expectedEndDate: storedEndDate,
      providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 12 }],
      expectedAllocationVersion: "opening-version",
    }),
  });
  const { dto } = mockUpdateClient.mock.calls[0][0];
  expect(dto).not.toHaveProperty("allowBusinessDayMismatch");
  expect(dto).not.toHaveProperty("endDateChange");
});

describe("end-date preview draft ownership", () => {
  function expectDiscardedPreview() {
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(saveButton()).toBeEnabled();
  }

  it("P1 disables 이전 and shows a busy save while the preview loads", async () => {
    const finish = deferPreview();
    await open(confirmed());
    await changeEndAndSave();

    expectPreviewRequest();
    expect(screen.getByRole("button", { name: "이전" })).toBeDisabled();
    const busySave = screen.getByRole("button", { name: "저장 중" });
    expect(busySave).toBeDisabled();
    expect(busySave).toHaveAttribute("aria-busy", "true");

    await finish(slide);
    const modal = screen.getByRole("dialog", { name: "서비스 기간 변경" });
    await click(within(modal).getByRole("button", { name: "취소" }));
    expect(screen.getByRole("button", { name: "이전" })).toBeEnabled();
    expect(saveButton()).toBeEnabled();
  });

  it("P2a discards a pending preview after a provider edit adds allocation to the draft", async () => {
    const finish = deferPreview();
    await open(confirmed());
    await changeEndAndSave();

    expectPreviewRequest();
    act(() => useClientWizardStore.getState().setField("primaryEmployeeId", 15));
    await finish(slide);
    expectDiscardedPreview();

    await click(saveButton());
    expectPreviewRequest();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    const modal = screen.getByRole("dialog", { name: "서비스 기간 확인" });
    await click(within(modal).getByRole("button", { name: "확인" }));
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: 7,
      dto: expect.objectContaining({
        ...periodBody,
        allowBusinessDayMismatch: true,
        providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 12 }],
        expectedAllocationVersion: "opening-version",
      }),
    });
    expect(mockUpdateClient.mock.calls[0][0].dto).not.toHaveProperty("endDateChange");
    expectPreviewRequest();
  });

  it("P2b discards a pending preview after the start date is edited", async () => {
    const finish = deferPreview();
    await open(confirmed());
    await changeEndAndSave();

    expectPreviewRequest();
    change(screen.getByRole("textbox", { name: "시작일" }), "2026-11-03");
    await finish(slide);
    expectDiscardedPreview();

    await click(saveButton());
    expectPreviewRequest();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    const duration = screen.getByRole("dialog", { name: "서비스 기간 확인" });
    await click(within(duration).getByRole("button", { name: "확인" }));
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: 7,
      dto: expect.objectContaining({
        startDate: "2026-11-03",
        endDate: before.endDate,
        expectedEndDate: before.endDate,
        allowBusinessDayMismatch: true,
      }),
    });
    expect(useClientWizardStore.getState().endDate).toBe(before.endDate);
    expect(mockUpdateClient.mock.calls[0][0].dto).not.toHaveProperty("endDateChange");
  });

  it("P2b-none discards a NONE answer instead of saving an older draft", async () => {
    const finish = deferPreview();
    const storedPeriod = { ...before, endDate: "2026-11-16" };
    await open(confirmed(storedPeriod));
    await saveWithEndDate(before.endDate);

    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith(7, { endDate: before.endDate, expectedEndDate: storedPeriod.endDate });
    change(screen.getByRole("textbox", { name: "시작일" }), "2026-11-03");
    await finish({
      kind: "NONE",
      period: { before: storedPeriod, after: before },
      decisionKey: null,
      sessionCount: null,
      refusal: null,
      preview: null,
    });
    expectDiscardedPreview();
  });

  it("P2c publishes a deferred answer for the unchanged draft and saves its decision", async () => {
    const finish = deferPreview();
    await open(confirmed());
    await changeEndAndSave();

    expectPreviewRequest();
    await finish(slide);
    expect(mockUpdateClient).not.toHaveBeenCalled();
    await confirmSlide();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: 7,
      dto: { ...periodBody, endDateChange: { kind: "SLIDE", decisionKey: "slide-key" } },
    });
    expectPreviewRequest();
  });

  it("P2d discards a stale-decision retry when the draft changed during the PATCH", async () => {
    let fail!: (error: unknown) => void;
    mockUpdateClient.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await open(confirmed());
    await changeEndAndSave();
    expectPreviewRequest();
    await confirmSlide();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient.mock.calls[0][0].dto).toHaveProperty("endDateChange");

    const finish = deferPreview();
    change(screen.getByRole("textbox", { name: "시작일" }), "2026-11-03");
    await act(async () => fail({
      response: {
        status: 409,
        data: createProblemDetails({ code: "CLIENT_END_DATE_CHANGE_STALE", status: 409, requestId: "stale-preview" }),
      },
    }));
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenLastCalledWith(7, { endDate: after.endDate, expectedEndDate: before.endDate });
    await finish(slide);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(saveButton()).toBeEnabled();
  });

  it("P3 returns to the form if the confirmed decision cannot be applied", async () => {
    await open(confirmed());
    await changeEndAndSave();
    expectPreviewRequest();
    expect(screen.getByRole("dialog", { name: "서비스 기간 변경" })).toBeVisible();

    act(() => useClientWizardStore.getState().setField("primaryEmployeeId", 15));
    await confirmSlide();
    expectDiscardedPreview();

    await click(saveButton());
    expectPreviewRequest();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    const modal = screen.getByRole("dialog", { name: "서비스 기간 확인" });
    await click(within(modal).getByRole("button", { name: "확인" }));
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient.mock.calls[0][0].dto).not.toHaveProperty("endDateChange");
    expectPreviewRequest();
  });

  it("P3 does not replace an inapplicable decision with a baby retirement dialog", async () => {
    await open(quadruplets());
    await changeEndAndSave();
    expectPreviewRequest();

    act(() => useClientWizardStore.getState().setBabyDraft((draft) => ({ ...draft, count: "4" })));
    await confirmSlide();
    expectDiscardedPreview();
  });

  it("P3 drops a decision whose end date changed while the dialog was open", async () => {
    const storedPeriod = { ...before, endDate: "2026-11-16" };
    await open(confirmed(storedPeriod));
    await changeEndAndSave();
    expect(preview).toHaveBeenCalledTimes(1);

    act(() => useClientWizardStore.getState().setField("endDate", before.endDate));
    await confirmSlide();

    expect(preview).toHaveBeenCalledTimes(1);
    expectDiscardedPreview();
  });

  it("D1 drops a decision after prices arrive and previews the priced draft on the next save", async () => {
    const { refresh, restore } = trackCalendarRefresh();
    try {
      const storedPeriod = { ...before, endDate: "2026-11-16" };
      const prices = { fullPrice: "100", grant: "75", actualPrice: "25" };
      const previewInput = { endDate: before.endDate, expectedEndDate: storedPeriod.endDate };
      const trimWithLaterEnd: ClientEndDateChangePreview = {
        ...trim,
        period: { before: storedPeriod, after: before },
        preview: trim.preview && {
          ...trim.preview,
          before: { ...storedPeriod, sessions: [{ ...removedSession, serviceDate: storedPeriod.endDate }] },
          after: { ...before, sessions: [] },
        },
      };
      preview.mockResolvedValue(answer(trimWithLaterEnd));
      await open(confirmed({ ...storedPeriod, fullPrice: null, grant: null, actualPrice: null }));
      // The synchronous catalog mock fills the store on open. Recreate the held-catalog draft.
      act(() => {
        const { setField } = useClientWizardStore.getState();
        setField("fullPrice", "");
        setField("grant", "");
        setField("actualPrice", "");
      });
      await saveWithEndDate(before.endDate);
      const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
      expect(preview).toHaveBeenCalledTimes(1);
      expect(preview).toHaveBeenLastCalledWith(7, previewInput);

      act(() => {
        const { setField } = useClientWizardStore.getState();
        setField("fullPrice", prices.fullPrice);
        setField("grant", prices.grant);
        setField("actualPrice", prices.actualPrice);
      });
      await click(within(modal).getByRole("button", { name: "수정 확정" }));
      expectDiscardedPreview();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(preview).toHaveBeenCalledTimes(1);

      await click(saveButton());
      expect(preview).toHaveBeenCalledTimes(2);
      expect(preview).toHaveBeenLastCalledWith(7, previewInput);
      expect(mockUpdateClient).not.toHaveBeenCalled();
      const freshModal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
      await click(within(freshModal).getByRole("button", { name: "수정 확정" }));
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(mockUpdateClient).toHaveBeenCalledWith({
        id: 7,
        dto: {
          ...before,
          duration: 10,
          expectedEndDate: storedPeriod.endDate,
          endDateChange: { kind: "TRIM", decisionKey: "trim-key" },
        },
      });
      const { dto } = mockUpdateClient.mock.calls[0][0];
      expect(dto).not.toHaveProperty("fullPrice");
      expect(dto).not.toHaveProperty("grant");
      expect(dto).not.toHaveProperty("actualPrice");
      expect(preview).toHaveBeenCalledTimes(2);
    } finally {
      restore();
    }
  });

  it("D2 drops a decision if a provider changes during its calendar refresh", async () => {
    const { refresh, refreshCalendar, restore } = trackCalendarRefresh();
    try {
      let finishRefresh: () => void = () => { throw new Error("Calendar refresh was not started"); };
      refresh.mockImplementationOnce(refreshCalendar).mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { finishRefresh = resolve; });
        return refreshCalendar();
      });
      await open(confirmed());
      await changeEndAndSave();
      expectPreviewRequest();
      await confirmSlide();
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: "이전" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "고객 목록으로 돌아가기" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "고객 정보 수정 닫기" })).toBeEnabled();
      const busySave = screen.getByRole("button", { name: "저장 중" });
      expect(busySave).toBeDisabled();
      await click(busySave);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockUpdateClient).not.toHaveBeenCalled();

      act(() => useClientWizardStore.getState().setField("primaryEmployeeId", 15));
      await act(async () => finishRefresh());
      expectPreviewRequest();
      expectDiscardedPreview();
    } finally {
      restore();
    }
  });

  it("leaves a decision refresh without saving when Close is pressed", async () => {
    const { refresh, refreshCalendar, restore } = trackCalendarRefresh();
    try {
      let finishRefresh: () => void = () => { throw new Error("Calendar refresh was not started"); };
      refresh.mockImplementationOnce(refreshCalendar).mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { finishRefresh = resolve; });
        return refreshCalendar();
      });
      await open(confirmed());
      await changeEndAndSave();
      await confirmSlide();
      expect(refresh).toHaveBeenCalledTimes(2);

      await click(screen.getByRole("button", { name: "고객 정보 수정 닫기" }));
      expect(mockPush).toHaveBeenCalledWith("/clients?id=7");
      await act(async () => finishRefresh());
      expect(mockUpdateClient).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it.each([
    ["D4a drops the stale retry's new decision when its draft changes", true],
    ["D4b saves the stale retry's new decision when its draft is unchanged", false],
  ])("%s", async (_name, changeDraft) => {
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 409,
        data: createProblemDetails({ code: "CLIENT_END_DATE_CHANGE_STALE", status: 409, requestId: "stale-preview" }),
      },
    });
    preview.mockResolvedValueOnce(answer(slide)).mockResolvedValueOnce(answer(trim));
    await open(confirmed());
    await changeEndAndSave();
    expectPreviewRequest();
    await confirmSlide();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient.mock.calls[0][0].dto.endDateChange).toEqual({ kind: "SLIDE", decisionKey: "slide-key" });
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenLastCalledWith(7, { endDate: after.endDate, expectedEndDate: before.endDate });

    const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
    if (changeDraft) {
      act(() => useClientWizardStore.getState().setField("fullPrice", "101"));
    }
    await click(within(modal).getByRole("button", { name: "수정 확정" }));

    expect(preview).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    if (changeDraft) {
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(saveButton()).toBeEnabled();
    } else {
      expect(mockUpdateClient).toHaveBeenCalledTimes(2);
      expect(mockUpdateClient).toHaveBeenLastCalledWith({
        id: 7,
        dto: { ...periodBody, endDateChange: { kind: "TRIM", decisionKey: "trim-key" } },
      });
    }
  });

  describe("signature checks for a pending preview", () => {
    const storedPeriod = { ...before, endDate: "2026-11-16" };
    const previewInput = { endDate: before.endDate, expectedEndDate: storedPeriod.endDate };
    const none: ClientEndDateChangePreview = {
      kind: "NONE",
      period: { before: storedPeriod, after: before },
      decisionKey: null,
      sessionCount: null,
      refusal: null,
      preview: null,
    };

    function expectNonePreviewRequest() {
      expect(preview).toHaveBeenCalledTimes(1);
      expect(preview).toHaveBeenCalledWith(7, previewInput);
    }

    function editStartKeepingEndDate() {
      const startDate = screen.getByRole("textbox", { name: "시작일" });
      change(startDate, "2026-11-01");
      expect(startDate).toHaveValue("2026-11-01");
      expect(document.getElementById("endDate")).toHaveValue(before.endDate);
    }

    it("S1 discards a NONE answer after only the start date changes during preview", async () => {
      const finish = deferPreview();
      await open(confirmed(storedPeriod));
      await saveWithEndDate(before.endDate);
      expectNonePreviewRequest();

      editStartKeepingEndDate();
      await finish(none);
      expectDiscardedPreview();

      await click(saveButton());
      expectNonePreviewRequest();
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(mockUpdateClient).toHaveBeenCalledWith({
        id: 7,
        dto: { ...previewInput, startDate: "2026-11-01", duration: 10 },
      });
    });

    it("S2 discards a NONE answer after the start date changes during the first calendar refresh", async () => {
      const { refresh, refreshCalendar, restore } = trackCalendarRefresh();
      try {
        let finishRefresh: () => void = () => { throw new Error("Calendar refresh was not started"); };
        refresh.mockImplementationOnce(async () => {
          await new Promise<void>((resolve) => { finishRefresh = resolve; });
          return refreshCalendar();
        });
        const finish = deferPreview();
        await open(confirmed(storedPeriod));
        await saveWithEndDate(before.endDate);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(preview).not.toHaveBeenCalled();

        editStartKeepingEndDate();
        await act(async () => finishRefresh());
        expectNonePreviewRequest();
        await finish(none);
        expectDiscardedPreview();
      } finally {
        restore();
      }
    });

    it("S3 discards a NONE answer after only a baby's record owner changes", async () => {
      const finish = deferPreview();
      await open(confirmed(storedPeriod));
      await saveWithEndDate(before.endDate);
      expectNonePreviewRequest();

      act(() => useClientWizardStore.getState().setBabyDraft((draft) => ({
        ...draft,
        owners: { ...draft.owners, "baby-saved-2": 0 },
      })));
      await finish(none);
      expectDiscardedPreview();

      await click(saveButton());
      expectNonePreviewRequest();
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(mockUpdateClient).toHaveBeenCalledWith({
        id: 7,
        dto: expect.objectContaining({
          ...previewInput,
          babyAssignments: twins.map(({ babyId }) => ({ babyId, providerSlot: 0 })),
          expectedAllocationVersion: "opening-version",
        }),
      });
    });

    it("S4 discards a NONE answer after the end date is retyped during preview", async () => {
      const finish = deferPreview();
      await open(confirmed(storedPeriod));
      await saveWithEndDate(before.endDate);
      expectNonePreviewRequest();

      change(screen.getByRole("textbox", { name: "종료일" }), after.endDate);
      await finish(none);
      expectDiscardedPreview();
    });

    it("S5 discards a NONE answer after the voucher year changes during preview", async () => {
      const finish = deferPreview();
      await open(confirmed(storedPeriod));
      await saveWithEndDate(before.endDate);
      expectNonePreviewRequest();

      expect(useClientWizardStore.getState().voucherYear).toBeNull();
      act(() => useClientWizardStore.getState().setVoucherYear(2026));
      await finish(none);
      expectDiscardedPreview();
    });

    it("S7 opens the preview dialog after only the current step changes", async () => {
      const finish = deferPreview();
      await open(confirmed());
      await changeEndAndSave();
      expectPreviewRequest();

      go(1);
      await finish(slide);
      expect(screen.getByRole("dialog", { name: "서비스 기간 변경" })).toBeVisible();
      expect(mockUpdateClient).not.toHaveBeenCalled();
    });
  });

  it("B1 disables 이전 during a pending PATCH and re-enables it after an error", async () => {
    let fail!: (error: unknown) => void;
    mockUpdateClient.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await open(confirmed());
    const address = "인천시 연수구";
    change(screen.getByRole("textbox", { name: /^주소/ }), address);
    go(2);
    const backButton = () => screen.getByRole("button", { name: "이전" });
    expect(backButton()).toBeEnabled();

    await click(saveButton());
    expect(preview).not.toHaveBeenCalled();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: { address } });
    expect(backButton()).toBeDisabled();

    await act(async () => fail({
      response: {
        status: 409,
        data: createProblemDetails({ code: "REQUEST_CONFLICT", status: 409, requestId: "address-conflict" }),
      },
    }));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(backButton()).toBeEnabled();
  });
});
