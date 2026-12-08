import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createProblemDetails } from "@babyjamjam/shared";
import type { ClientEndDateChangePreview, ServiceRecordPlannedSession } from "@babyjamjam/shared/types/service-record";
import type { AxiosResponse } from "axios";

import { clientsApi } from "@/features/clients/api/clients.api";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockUpdateClient = jest.fn();
const mockSearchParams = new URLSearchParams("clientId=7");
const mockEmployees = [
  { id: 11, name: "박주", phone: "01000000011", workArea: [] },
  { id: 12, name: "김보조", phone: "01000000012", workArea: [] },
  { id: 13, name: "이보조", phone: "01000000013", workArea: [] },
  { id: 14, name: "최보조", phone: "01000000014", workArea: [] },
  { id: 15, name: "새담당", phone: "01000000015", workArea: [] },
];
const mockPrices = Object.fromEntries(["B가2형", "D가2형"].map((type) => [
  type, [{ type, duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }],
]));
const mockEmpty: never[] = [];

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@/hooks/useClients", () => ({
  ...jest.requireActual("@/hooks/useClients"),
  useCreateClient: () => ({ isPending: false }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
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
jest.mock("@/hooks/useServiceRecords", () => ({}));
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

async function changeEndAndSave() {
  go(2);
  const endDate = document.getElementById("endDate");
  if (!endDate) throw new Error("Expected the end-date field in the service period step");
  change(endDate, after.endDate);
  await click(saveButton());
}

function expectPreviewRequest() {
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith(7, { endDate: after.endDate, expectedEndDate: before.endDate });
}

async function confirmSlide() {
  const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
  await click(within(modal).getByRole("button", { name: "수정" }));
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

it("E2 sends the changed primary provider with the TRIM decision and stays editable on conflict", async () => {
  preview.mockResolvedValue(answer(trim));
  mockUpdateClient.mockRejectedValueOnce({
    response: {
      status: 409,
      data: createProblemDetails({
        code: "REQUEST_CONFLICT", requestId: "req-end-date-allocation", outcome: "NOT_APPLIED",
        errors: [{ pointer: "/endDateChange", code: "INVALID_VALUE", location: "body", detail: "Rejected field" }],
      }),
    },
  });
  await open(confirmed());
  go(1);
  change(screen.getByRole("combobox", { name: "주 제공인력" }), "15");
  await changeEndAndSave();

  expectPreviewRequest();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
  await click(within(modal).getByRole("button", { name: "수정 확정" }));

  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: expect.objectContaining({
      ...periodBody,
      providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 12 }],
      babyAssignments: [{ babyId: "saved-1", providerSlot: 0 }, { babyId: "saved-2", providerSlot: 1 }],
      expectedAllocationVersion: "opening-version",
      endDateChange: { kind: "TRIM", decisionKey: "trim-key" },
    }),
  });
  expect(await screen.findByText("종료일 변경과 제공인력 변경은 따로 저장해 주세요.")).toBeVisible();
  expect(saveButton()).toBeEnabled();
  expectPreviewRequest();
});

it("E3 confirms the baby reduction once before the end-date decision and saves both in one request", async () => {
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

  expectPreviewRequest();
  expect(screen.queryByRole("dialog", { name: retirementTitle })).not.toBeInTheDocument();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  await confirmSlide();

  expect(screen.queryByRole("dialog", { name: retirementTitle })).not.toBeInTheDocument();
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(mockUpdateClient).toHaveBeenCalledWith({
    id: 7,
    dto: expect.objectContaining({
      ...periodBody,
      babyCount: 4,
      providers: client.providers,
      babyAssignments: [
        { babyId: "saved-1", providerSlot: 0 },
        { babyId: "saved-2", providerSlot: 3 },
        { babyId: "saved-3", providerSlot: 2 },
        { babyId: "saved-4", providerSlot: 2 },
      ],
      expectedAllocationVersion: "opening-version",
      endDateChange: { kind: "SLIDE", decisionKey: "slide-key" },
    }),
  });
  expectPreviewRequest();
});
