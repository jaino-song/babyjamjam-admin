import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails, normalizeApiError, type ProblemCode, type ProblemError, type ProblemOutcome } from "@babyjamjam/shared";
import type { ClientEndDateChangePreview, ServiceRecordPlannedSession } from "@babyjamjam/shared/types/service-record";
import type { AxiosResponse } from "axios";

import { CLIENT_END_DATE_CHANGED_MESSAGE } from "@/components/app/clients/client-update-payload";
import { clientsApi } from "@/features/clients/api/clients.api";

import type { Client } from "@/lib/client/types";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockPush = jest.fn();
let mockSearchParams = new URLSearchParams();
let mockEditingClient: Client | undefined;
const mockOutOfPocketPrices = [{ id: 1, duration: 20, fullPrice: "1" }];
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

jest.mock("@/features/clients/api/clients.api", () => {
  const a = jest.requireActual("@/features/clients/api/clients.api");
  return { ...a, clientsApi: { ...a.clientsApi, previewEndDateChange: jest.fn() } };
});

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined }),
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false, refetch: jest.fn() }),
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

jest.mock("@/lib/i18n/translations", () => ({
  t: (_locale: string, key: string) => key,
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

jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn() },
}));

jest.mock("@/lib/eformsign/client-prefill", () => ({
  buildClientEditPrefillFromEformsignDocument: jest.fn(),
}));

const initialForm = {
  name: "기간 확인 고객",
  birthday: "1958-03-03",
  dueDate: "2026-03-20",
  birthDate: "",
  address: "인천시",
  phone: "",
  primaryEmployeeId: null,
  secondaryEmployeeId: null,
  type: "",
  duration: 20,
  fullPrice: "1",
  grant: "0",
  actualPrice: "1",
  startDate: "2026-04-03",
  endDate: "2026-04-30",
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: "pre_booking" as const,
  areaId: "",
  currentStep: 2,
  pricesManuallyEdited: false,
  voucherYear: null,
};

function renderCreate() {
  mockSearchParams = new URLSearchParams();
  mockEditingClient = undefined;
  render(<NewClientPage />);
  act(() => useClientWizardStore.setState(initialForm));
}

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

const preview = jest.mocked(clientsApi.previewEndDateChange);
const before = { startDate: initialForm.startDate, endDate: initialForm.endDate };
const after = { startDate: before.startDate, endDate: "2026-04-28" };
const previewBody = { endDate: after.endDate, expectedEndDate: before.endDate };
const none: ClientEndDateChangePreview = {
  kind: "NONE", period: { before, after }, decisionKey: null, sessionCount: null, refusal: null, preview: null,
};
const slide: ClientEndDateChangePreview = {
  ...none,
  kind: "SLIDE",
  period: { before, after: { ...after, startDate: "2026-04-01" } },
  decisionKey: "slide-key",
  sessionCount: 20,
};
const refusalTitle = "제출된 회차의 날짜보다 이전으로 수정할 수 없어요";
const refused: ClientEndDateChangePreview = {
  ...none,
  kind: "REFUSED",
  refusal: {
    code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION",
    title: refusalTitle,
    detail: "종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.",
  },
};

function removedSession(sessionIndex: number, serviceDate: string): ServiceRecordPlannedSession {
  return {
    sessionIndex, serviceDate, originalDate: serviceDate, assignmentId: "assignment",
    scheduleId: 1, employeeId: 2, provenanceVersion: "1",
  };
}

const trim: ClientEndDateChangePreview = {
  ...none,
  kind: "TRIM",
  decisionKey: "trim-key",
  sessionCount: 20,
  preview: {
    requiredSessionCount: 20,
    before: { ...before, sessions: [removedSession(19, "2026-04-29"), removedSession(20, "2026-04-30")] },
    after: { ...after, sessions: [] },
    removedSessionIndexes: [19, 20],
    sessionCount: { before: 20, after: 18 },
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

const slideTitle = "서비스 기간 변경";
const durationTitle = "서비스 기간 확인";
const staleMessage = "그동안 제공기록지가 바뀌었어요. 변경 내용을 다시 확인해 주세요.";
const separateSaveMessage = "종료일 변경과 제공인력 변경은 따로 저장해 주세요.";
const genericConflictMessage = "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.";

const answer = (data: ClientEndDateChangePreview) => ({ data } as AxiosResponse<ClientEndDateChangePreview>);
const problem = (code: ProblemCode, status = 409, outcome?: ProblemOutcome, errors?: ProblemError[]) => ({
  response: { status, data: createProblemDetails({ code, status, requestId: "req-preview-test", outcome, errors }) },
});
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const click = async (button: HTMLElement) => {
  await act(async () => { fireEvent.click(button); });
};
const save = () => click(screen.getByRole("button", { name: "저장" }));
const dialog = (name: string) => screen.findByRole("dialog", { name });

async function openEdit(startDate = before.startDate) {
  mockSearchParams = new URLSearchParams("clientId=7");
  mockEditingClient = editingClient();
  const view = render(<NewClientPage />);
  await waitFor(() => expect(useClientWizardStore.getState().endDate).toBe(before.endDate));
  act(() => useClientWizardStore.getState().setCurrentStep(2));
  if (startDate !== before.startDate) {
    fireEvent.change(field("startDate"), { target: { value: startDate } });
  }
  fireEvent.change(field("endDate"), { target: { value: after.endDate } });
  return view;
}

async function confirmSlide() {
  await click(within(await dialog(slideTitle)).getByRole("button", { name: "수정" }));
}

async function rejectTrimSave(pointer: string) {
  preview.mockResolvedValue(answer(trim));
  mockUpdateClient.mockRejectedValueOnce(problem("REQUEST_CONFLICT", 409, "NOT_APPLIED", [
    { pointer, code: "INVALID_VALUE", location: "body", detail: "Rejected field" },
  ]));
  await openEdit();
  await save();
  await click(within(await dialog("수정 내용 확인")).getByRole("button", { name: "수정 확정" }));
}

describe("mobile client end-date change", () => {
  beforeEach(() => {
    preview.mockReset().mockResolvedValue(answer(slide));
    mockCreateClient.mockReset().mockResolvedValue({ id: 1 });
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockPush.mockReset();
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    act(() => {
      useClientDialogStore.getState().reset();
      useClientWizardStore.getState().reset();
    });
  });

  it("an end-date-only edit still opens the 서비스 기간 변경 window", async () => {
    await openEdit();
    await save();

    const modal = await dialog(slideTitle);
    expect(modal).toHaveAttribute("data-component", "mobile_clients-new_screen_root_end-date-change");
    expect(within(modal).getByText("20일 제공일을 유지한 채 시작일도 변경할까요?")).toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith(7, previewBody);
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("saves with the decision", async () => {
    await openEdit();
    await save();
    await confirmSlide();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: 7,
      dto: expect.objectContaining({
        ...previewBody,
        endDateChange: { kind: "SLIDE", decisionKey: slide.decisionKey },
      }),
    });
    expect(mockUpdateClient.mock.calls[0][0].dto).not.toHaveProperty("allowBusinessDayMismatch");
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it("cancelling saves nothing", async () => {
    await openEdit();
    await save();
    fireEvent.click(within(await dialog(slideTitle)).getByRole("button", { name: "취소" }));

    expect(screen.queryByRole("dialog", { name: slideTitle })).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();

    await save();
    await dialog(slideTitle);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("saves a trim", async () => {
    preview.mockResolvedValue(answer(trim));
    await openEdit();
    await save();

    const modal = await dialog("수정 내용 확인");
    expect(within(modal).getByText("19회차 04.29(수) 삭제")).toBeInTheDocument();
    expect(within(modal).getByText("20회차 04.30(목) 삭제")).toBeInTheDocument();
    await click(within(modal).getByRole("button", { name: "수정 확정" }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0].dto.endDateChange).toEqual({
      kind: "TRIM", decisionKey: trim.decisionKey,
    });
  });

  it.each([
    ["TRIM", after.endDate, "2026.04.03 ~ 2026.04.28"],
    ["EXTEND", "2026-05-06", "2026.04.03 ~ 2026.05.06"],
  ] as const)("shows the server period and saves a finalized-only %s decision", async (kind, endDate, displayedPeriod) => {
    const period = { before, after: { ...before, endDate } };
    const record = trim.preview!;
    const decision: ClientEndDateChangePreview = {
      ...none, kind, decisionKey: "finalized-decision", period,
      preview: {
        ...record, after: record.before, period, removedSessionIndexes: undefined, sessionCount: undefined,
      },
    };
    preview.mockResolvedValue(answer(decision));
    await openEdit();
    fireEvent.change(field("endDate"), { target: { value: endDate } });
    await save();

    const modal = await dialog("수정 내용 확인");
    expect(within(modal).getByText("2026.04.03 ~ 2026.04.30")).toBeVisible();
    expect(within(modal).getByText(displayedPeriod)).toBeVisible();
    expect(within(modal).queryByText(/삭제|회차 수/)).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    await click(within(modal).getByRole("button", { name: "수정 확정" }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0].dto).toMatchObject({ endDate, endDateChange: { kind, decisionKey: decision.decisionKey } });
  });

  it("shows the refusal to end before a finalized session and saves nothing", async () => {
    preview.mockResolvedValue(answer(refused));
    await openEdit();
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(refusalTitle);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("clears the refusal when the next preview opens the confirmation", async () => {
    preview.mockResolvedValueOnce(answer(refused)).mockResolvedValueOnce(answer(slide));
    await openEdit();
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(refusalTitle);

    await save();
    expect(await dialog(slideTitle)).toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert", { hidden: true })).not.toBeInTheDocument();
  });

  it.each([
    { name: "R1 clears an earlier refusal when a retry answer is discarded", failSave: false },
    { name: "R1 preserves a failed save's error when a retry answer is discarded", failSave: true },
  ])("$name", async ({ failSave }) => {
    preview.mockResolvedValueOnce(answer(refused));
    await openEdit();
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(refusalTitle);
    expect(mockUpdateClient).not.toHaveBeenCalled();

    if (failSave) {
      // Save a non-period edit so the mutation error replaces the refusal without another preview.
      mockUpdateClient.mockRejectedValueOnce(problem("REQUEST_CONFLICT", 409, "NOT_APPLIED"));
      fireEvent.change(field("endDate"), { target: { value: before.endDate } });
      act(() => useClientWizardStore.getState().setField("address", "인천시 남동구"));
      await save();
      expect(await screen.findByRole("alert")).toHaveTextContent(genericConflictMessage);
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    }

    let finish: (response: AxiosResponse<ClientEndDateChangePreview>) => void = () => {
      throw new Error("Preview retry was not started");
    };
    preview.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const retryEndDate = "2026-04-27";
    fireEvent.change(field("endDate"), { target: { value: retryEndDate } });
    await save();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenLastCalledWith(7, { ...previewBody, endDate: retryEndDate });
    expect(screen.getByRole("alert")).toHaveTextContent(failSave ? genericConflictMessage : refusalTitle);

    fireEvent.change(field("endDate"), { target: { value: "2026-04-29" } });
    await act(async () => finish(answer({
      ...slide,
      period: { before, after: { ...slide.period.after, endDate: retryEndDate } },
    })));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(failSave ? 1 : 0);
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    if (failSave) {
      expect(screen.getByRole("alert")).toHaveTextContent(genericConflictMessage);
    } else {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    }
  });

  it.each([
    { name: "R2 preserves the new refusal after switching clients (A to B)", clientId: 8 },
    { name: "R3 preserves the new refusal after switching back (A to B to A)", clientId: 7 },
  ])("$name", async ({ clientId }) => {
    let finish: (response: AxiosResponse<ClientEndDateChangePreview>) => void = () => {
      throw new Error("The first preview was not started");
    };
    preview.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    preview.mockResolvedValueOnce(answer(refused));
    const view = await openEdit();
    await save();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenLastCalledWith(7, previewBody);

    const nextClient = {
      ...editingClient(), id: 8, name: "다음 고객",
      // Give the intermediate form a distinct period so each switch settles the hydrated dates.
      endDate: clientId === 7 ? "2026-05-01" : before.endDate,
    };
    for (const client of clientId === 8 ? [nextClient] : [nextClient, editingClient()]) {
      mockSearchParams = new URLSearchParams({ clientId: String(client.id) });
      mockEditingClient = client;
      view.rerender(<NewClientPage />);
      await waitFor(() => {
        const { name, endDate } = useClientWizardStore.getState();
        expect(name).toBe(client.name);
        expect(endDate).toBe(client.endDate);
      });
    }

    act(() => useClientWizardStore.getState().setCurrentStep(2));
    fireEvent.change(field("endDate"), { target: { value: after.endDate } });
    expect(field("endDate")).toHaveValue(after.endDate);
    await save();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenLastCalledWith(clientId, previewBody);
    expect(await screen.findByRole("alert")).toHaveTextContent(refusalTitle);

    await act(async () => finish(answer(slide)));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(refusalTitle);
  });

  it("clears the refusal when the next preview answers outside act", async () => {
    let finish: (response: AxiosResponse<ClientEndDateChangePreview>) => void = () => {
      throw new Error("Preview was not started");
    };
    preview
      .mockResolvedValueOnce(answer(refused))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await openEdit();
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(refusalTitle);

    await save();
    expect(preview).toHaveBeenCalledTimes(2);
    finish(answer(slide));

    expect(await dialog(slideTitle)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alert", { hidden: true })).not.toBeInTheDocument());
  });

  it("clears the refusal when the next preview needs no decision", async () => {
    preview
      .mockResolvedValueOnce(answer(refused))
      .mockResolvedValueOnce(answer(none))
      .mockResolvedValueOnce(answer(none));
    let finishUpdate: (client: { id: number }) => void = () => {
      throw new Error("Update was not started");
    };
    mockUpdateClient.mockImplementationOnce(() => new Promise((resolve) => { finishUpdate = resolve; }));
    await openEdit();
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(refusalTitle);

    await save();
    const modal = await dialog(durationTitle);
    expect(mockUpdateClient).not.toHaveBeenCalled();
    await click(within(modal).getByRole("button", { name: "확인" }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(preview).toHaveBeenCalledTimes(3);
    try {
      expect(screen.queryByRole("alert", { hidden: true })).not.toBeInTheDocument();
    } finally {
      await act(async () => finishUpdate({ id: 7 }));
    }
  });

  it("saves as before when nothing needs deciding", async () => {
    preview.mockResolvedValue(answer(none));
    await openEdit();
    await save();

    const modal = await dialog(durationTitle);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).not.toHaveBeenCalled();
    await click(within(modal).getByRole("button", { name: "확인" }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenNthCalledWith(2, 7, previewBody);
    const { dto } = mockUpdateClient.mock.calls[0][0];
    expect(dto).toMatchObject({ ...previewBody, allowBusinessDayMismatch: true });
    expect(dto).not.toHaveProperty("endDateChange");
  });

  it("replaces the service-period dialog with a slide after duration confirmation", async () => {
    preview.mockResolvedValueOnce(answer(none)).mockResolvedValueOnce(answer(slide));
    await openEdit();
    await save();

    const durationModal = await dialog(durationTitle);
    expect(preview).toHaveBeenCalledTimes(1);
    await click(within(durationModal).getByRole("button", { name: "확인" }));

    expect(await dialog(slideTitle)).toBeInTheDocument();
    expect(durationModal).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenNthCalledWith(2, 7, previewBody);
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("does not ask when the start changes too", async () => {
    await openEdit("2026-04-01");
    await save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0].dto).toMatchObject({
      startDate: "2026-04-01",
      endDate: after.endDate,
    });
    expect(preview).not.toHaveBeenCalled();
  });

  it("asks again after a stale decision", async () => {
    preview.mockResolvedValueOnce(answer(slide)).mockResolvedValueOnce(answer(trim));
    mockUpdateClient.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openEdit();
    await save();
    await confirmSlide();

    expect(await dialog("수정 내용 확인")).toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenNthCalledWith(2, 7, previewBody);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "the same decision key", result: slide },
    { label: "NONE", result: none },
  ])("shows the stale save error when the next preview returns $label", async ({ result }) => {
    preview.mockResolvedValueOnce(answer(slide)).mockResolvedValueOnce(answer(result));
    mockUpdateClient.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openEdit();
    await save();
    await confirmSlide();

    expect(await screen.findByText(staleMessage)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("keeps the stale-decision message when the next preview answers", async () => {
    preview.mockResolvedValueOnce(answer(slide)).mockResolvedValueOnce(answer(slide));
    mockUpdateClient.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openEdit();
    await save();
    await confirmSlide();
    expect(await screen.findByRole("alert")).toHaveTextContent(staleMessage);

    await save();
    expect(await dialog(slideTitle)).toBeInTheDocument();
    expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(staleMessage);
    expect(preview).toHaveBeenCalledTimes(3);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("tells the user to save the end date and the caregiver separately", async () => {
    await rejectTrimSave("/endDateChange");

    expect(await screen.findByText(separateSaveMessage)).toBeVisible();
    expect(screen.queryByText(/허용되지 않는 값이에요\./)).not.toBeInTheDocument();
    expect(screen.queryByText(genericConflictMessage)).not.toBeInTheDocument();
    expect(within(screen.getByRole("alert")).queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();

    await save();
    expect(await dialog("수정 내용 확인")).toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("keeps the generic conflict for a caregiver-pointer refusal", async () => {
    await rejectTrimSave("/primaryEmployeeId");

    expect(await screen.findByText(genericConflictMessage)).toBeVisible();
    expect(screen.queryByText(separateSaveMessage)).not.toBeInTheDocument();
  });

  it("keeps a save error when the next preview opens the confirmation", async () => {
    const { response } = problem("REQUEST_CONFLICT", 409, "NOT_APPLIED");
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        ...response,
        data: { ...response.data, scheduleCode: "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE" },
      },
    });
    const instruction = "clients.form.error-manual-schedule";
    await openEdit();
    await save();
    await confirmSlide();
    expect(await screen.findByRole("alert")).toHaveTextContent(instruction);

    await save();
    const modal = await dialog(slideTitle);
    expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(instruction);

    await click(within(modal).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog", { name: slideTitle })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(instruction);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("shows the end-date-moved message when the preview is refused as stale", async () => {
    preview.mockRejectedValueOnce(problem("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
    await openEdit();
    await save();

    expect(await screen.findByText(
      "그동안 서비스 종료일이 바뀌어 저장하지 않았어요. 창을 닫고 다시 열어 최신 정보로 수정해 주세요.",
    )).toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("clears the preview's end-date-moved message when the next preview answers", async () => {
    preview
      .mockRejectedValueOnce(problem("SERVICE_RECORD_WRITE_TARGET_CHANGED"))
      .mockResolvedValueOnce(answer(slide));
    await openEdit();
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(CLIENT_END_DATE_CHANGED_MESSAGE);
    expect(mockUpdateClient).not.toHaveBeenCalled();

    await save();
    const modal = await dialog(slideTitle);
    expect(screen.queryByRole("alert", { hidden: true })).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);

    await click(within(modal).getByRole("button", { name: "취소" }));
    expect(modal).not.toBeInTheDocument();
    expect(screen.queryByRole("alert", { hidden: true })).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("keeps the end-date-moved message of a rejected save when the next preview answers", async () => {
    mockUpdateClient.mockRejectedValueOnce(problem("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
    await openEdit();
    await save();
    await confirmSlide();
    expect(await screen.findByRole("alert")).toHaveTextContent(CLIENT_END_DATE_CHANGED_MESSAGE);

    await save();
    expect(await dialog(slideTitle)).toBeInTheDocument();
    expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(CLIENT_END_DATE_CHANGED_MESSAGE);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("gives the error box its spacing and Korean word-break", async () => {
    preview.mockResolvedValueOnce(answer(refused));
    await openEdit();
    await save();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveClass("mb-2.5");
    expect(alert.querySelector('[data-component$="error-summary_description"]'))
      .toHaveClass("break-keep", "[overflow-wrap:anywhere]");
  });

  it.each([
    { label: "a network failure", error: new Error("Network Error") },
    { label: "a 500 problem with an unknown outcome", error: problem("INTERNAL_ERROR", 500, "UNKNOWN") },
  ])("lets the user try again after $label", async ({ error }) => {
    preview.mockRejectedValueOnce(error);
    await openEdit();
    await save();

    const { message } = normalizeApiError(error, { locale: "ko-KR", operation: "read" });
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();

    await save();
    await dialog(slideTitle);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("clears the preview's own read error when the next preview answers", async () => {
    const error = new Error("Network Error");
    preview.mockRejectedValueOnce(error).mockResolvedValueOnce(answer(slide));
    await openEdit();
    await save();
    const { message } = normalizeApiError(error, { locale: "ko-KR", operation: "read" });
    expect(await screen.findByRole("alert")).toHaveTextContent(message);

    await save();
    expect(await dialog(slideTitle)).toBeInTheDocument();
    expect(screen.queryByRole("alert", { hidden: true })).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("keeps the save button busy while the preview loads", async () => {
    let finish: (response: AxiosResponse<ClientEndDateChangePreview>) => void = () => {
      throw new Error("Preview was not started");
    };
    preview.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await openEdit();
    const saveButton = screen.getByRole("button", { name: "저장" });
    await click(saveButton);

    await waitFor(() => expect(saveButton).toHaveAttribute("aria-busy", "true"));
    expect(saveButton).toBeDisabled();
    await click(saveButton);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).not.toHaveBeenCalled();

    await act(async () => finish(answer(slide)));
    expect(await dialog(slideTitle)).toBeInTheDocument();
  });

  it("skips the service-period dialog for a decided save", async () => {
    await openEdit();
    await save();
    await confirmSlide();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: durationTitle })).not.toBeInTheDocument();
  });

  it("drops the modal when another client is loaded", async () => {
    const view = await openEdit();
    await save();
    await dialog(slideTitle);

    mockSearchParams = new URLSearchParams("clientId=8");
    mockEditingClient = { ...editingClient(), id: 8, name: "다음 고객" };
    view.rerender(<NewClientPage />);

    await waitFor(() => expect(useClientWizardStore.getState().name).toBe("다음 고객"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("does not ask in create mode", async () => {
    renderCreate();
    await click(screen.getByRole("button", { name: "등록" }));

    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
    expect(preview).not.toHaveBeenCalled();
  });
});
