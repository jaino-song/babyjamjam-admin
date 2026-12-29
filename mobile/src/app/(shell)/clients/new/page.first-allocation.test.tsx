import { createProblemDetails } from "@babyjamjam/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { isClientAllocationBodyTooLarge } from "@/components/app/clients/client-baby-allocation";
import { buildClientUpdatePayload } from "@/components/app/clients/client-update-payload";
import { hasLegacyLinkPeriodChange } from "@/components/app/clients/first-allocation-gate";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { AuthUser } from "@/hooks/useGetAuthUser";
import { api } from "@/lib/api/client";
import type { Client, UpdateClientDto } from "@/lib/client/types";
import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import { CLIENT_WIZARD_ERROR_SUMMARY_ID } from "./error-presentation";
import NewClientPage from "./page";

const clientId = 7;
const caseId = "18c2f310-a2db-4b42-a681-3f6f26969880";
const overviewUrl = `/admin/service-records/client/${clientId}`;
const editorUrl = `${overviewUrl}/editor?caseId=${caseId}`;
const fieldLabel = "기존 제공기록지를 이어 쓸 아기";
const chooseMessage = "아기를 선택해 주세요";
const periodMessage = "기존 기록지는 서비스 기간, 상태, 서비스 요일을 유지한 상태에서 연결할 수 있어요.";
const removedMessage = "이미 서비스 중인 고객의 아기별 기록지 배정은 PC 화면에서 해 주세요.";
const loadingMessage = "기존 제공기록지 확인 중";
const failedMessage = "기존 제공기록지를 확인하지 못했어요.";
const changedMessage = "기존 제공기록지나 배정이 바뀌었어요. 연결할 아기를 다시 확인해 주세요.";
const optOutLabel = "기존 기록지를 연결하지 않고 배정";
const optOutValue = "leave-unlinked";
const optOutGuidance = "연결하지 않고 저장하면 기존 링크가 작동하지 않을 수 있어요. 서명된 기존 기록지는 별도로 남아요.";
const invalidMessage = "입력 내용을 확인해 주세요.";
const startedTitle = "서비스 시작 후 변경";
const recordsTitle = "제공기록지 회차 처리";
const recordOwnerCard = "mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card";

const mockSearchParams = new URLSearchParams(`clientId=${clientId}`);
const mockEmployees = [
  { id: 11, name: "주 제공인력", phone: "01000000011", workArea: [] },
  { id: 12, name: "다른 제공인력", phone: "01000000012", workArea: [] },
];
const mockPrices = [{ type: "B가2형", duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }];
let mockPriceRows: ((typeof mockPrices)[number] & { id?: number })[] = mockPrices;
const mockYears = [2026];
const mockEmpty: never[] = [];
const mockPush = jest.fn();
const mockRefetch = jest.fn();
const mockRecheck = jest.fn();
const mockUpdateClient = jest.fn<Promise<unknown>, [{ id: number; dto: UpdateClientDto }]>();

const manager: AuthUser = { id: "user-1", name: "관리자", branchId: "branch-1", role: "staff", branchRole: "manager" };
const staff: AuthUser = { ...manager, branchRole: "staff" };
let mockAuth: {
  data: AuthUser;
  status: "success" | "error";
  fetchStatus: "idle" | "fetching" | "paused";
  refetch: typeof mockRefetch;
};
let mockEditingClient: Client;
let mockIsPending: boolean;

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => mockAuth,
}));
jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient, refetch: mockRefetch }),
  useCreateClient: () => ({ isPending: false }),
  useUpdateClient: () => ({ isPending: mockIsPending, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees, isLoading: false }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useVoucherYears: () => ({ data: mockYears }),
  useVoucherPriceInfos: () => ({ data: mockPriceRows }),
  useOutOfPocketPriceInfos: () => ({ data: mockEmpty }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({ value, onChange, inputId }: Pick<
    React.ComponentProps<typeof import("@/components/app/clients/EmployeeAutocomplete")["EmployeeAutocomplete"]>,
    "value" | "onChange" | "inputId"
  >) => (
    <select id={inputId} value={value ?? ""} onChange={(event) => onChange(Number(event.target.value) || null, null)}>
      <option value="">미배정</option>
      {mockEmployees.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select>
  ),
}));
jest.mock("@/components/app/clients/client-baby-allocation", () => {
  const actual = jest.requireActual<typeof import("@/components/app/clients/client-baby-allocation")>(
    "@/components/app/clients/client-baby-allocation",
  );
  return { ...actual, isClientAllocationBodyTooLarge: jest.fn(actual.isClientAllocationBodyTooLarge) };
});
jest.mock("@/components/app/clients/client-update-payload", () => {
  const actual = jest.requireActual<typeof import("@/components/app/clients/client-update-payload")>(
    "@/components/app/clients/client-update-payload",
  );
  return { ...actual, buildClientUpdatePayload: jest.fn(actual.buildClientUpdatePayload) };
});
jest.mock("@/components/app/clients/first-allocation-gate", () => {
  const actual = jest.requireActual<typeof import("@/components/app/clients/first-allocation-gate")>(
    "@/components/app/clients/first-allocation-gate",
  );
  return { ...actual, hasLegacyLinkPeriodChange: jest.fn(actual.hasLegacyLinkPeriodChange) };
});
jest.mock("@/components/app/clients/use-first-allocation", () => {
  const actual = jest.requireActual<typeof import("@/components/app/clients/use-first-allocation")>(
    "@/components/app/clients/use-first-allocation",
  );
  return {
    ...actual,
    useFirstAllocation(input: Parameters<typeof actual.useFirstAllocation>[0]) {
      const hook = actual.useFirstAllocation(input);
      return {
        ...hook,
        recheck(token: Parameters<typeof hook.recheck>[0]) {
          mockRecheck(token);
          return hook.recheck(token);
        },
      };
    },
  };
});

const get = jest.mocked(api.get);
const sizeGuard = jest.mocked(isClientAllocationBodyTooLarge);
const actualSizeGuard = jest.requireActual<typeof import("@/components/app/clients/client-baby-allocation")>(
  "@/components/app/clients/client-baby-allocation",
).isClientAllocationBodyTooLarge;
const calendar = { ok: true as const, calendar: KR_BUILTIN_CALENDAR, changed: false };
const refreshForSave = jest.fn<Promise<typeof calendar>, []>();
const periodCheck = jest.mocked(hasLegacyLinkPeriodChange);
const actualPeriodCheck = jest.requireActual<typeof import("@/components/app/clients/first-allocation-gate")>(
  "@/components/app/clients/first-allocation-gate",
).hasLegacyLinkPeriodChange;

function client(overrides: Partial<Client> = {}): Client {
  return {
    id: clientId,
    name: "테스트 고객",
    birthday: "1990-01-01",
    dueDate: null,
    birthDate: null,
    address: "인천시 남동구",
    phone: "010-1234-5678",
    primaryEmployee: mockEmployees[0],
    secondaryEmployee: null,
    voucherClient: true,
    type: "B가2형",
    duration: 10,
    fullPrice: "100",
    grant: "75",
    actualPrice: "25",
    startDate: "2026-11-02",
    endDate: "2026-11-13",
    careCenter: false,
    breastPump: false,
    serviceStatus: "active",
    bookingConfirmedAt: "2026-10-01",
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    fetalType: null,
    fetalConfirmation: "UNCONFIRMED",
    babyCount: 0,
    babies: [],
    providers: [{ slot: 0, employeeId: 11 }],
    historicalMaxOrdinal: 0,
    babyAssignments: [],
    allocationVersion: "opening-version",
    ...overrides,
  };
}

function recordFixture(signer = 11, id = caseId) {
  const status = "IN_PROGRESS";
  const primary = { scheduleId: 31, employeeId: 11 };
  const record = { id, status, finalizedAt: null };
  const overview = {
    cases: [{ caseId: id, babyId: null, retired: false, status, submittedSessions: 1, assignees: [{ id: 11 }] }],
    record,
    legacyLinkAssignment: primary,
    assignments: [{ scheduleId: 31, replaced: false, employee: { id: 11 } }],
  };
  const editor = {
    ...overview,
    record: {
      ...record,
      sessions: [{
        locked: true, hasMomApproval: true, employeeId: signer,
        clientSignedAt: "2026-11-03T00:00:00.000Z", clientSignature: "fixture-signature",
      }],
    },
  };
  return { overview, editor };
}

const noRecord = { cases: [], assignments: [], record: null };
let record: { overview: object; editor: object };
const recordGets = () => get.mock.calls.map(([url]) => url).filter((url) => url.startsWith("/admin/service-records/client/"));
const recordGetOrder = () => get.mock.calls.flatMap(([url], index) => url.startsWith("/admin/service-records/client/")
  ? [get.mock.invocationCallOrder[index]] : []);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

const choose = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const go = (step: number) => act(() => useClientWizardStore.getState().setCurrentStep(step));
const next = () => click("다음");
const save = () => click("저장");
const select = () => screen.getByRole("combobox", { name: fieldLabel });
const findSelect = () => screen.findByRole("combobox", { name: fieldLabel });
const optOutOption = () => within(select()).queryByRole("option", { name: optOutLabel });
const changeProvider = (label: string, value: string) => choose(screen.getByRole("combobox", { name: label }), value);
const loading = () => screen.getByRole("group", { name: loadingMessage });
const summary = () => document.getElementById(CLIENT_WIZARD_ERROR_SUMMARY_ID);
const expectStep = (step: number) => expect(useClientWizardStore.getState().currentStep).toBe(step);

async function open(overrides: Partial<Client> = {}) {
  mockEditingClient = client(overrides);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wizard = () => <QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>;
  const rendered = render(wizard());
  await waitFor(() => expect(screen.getByRole("textbox", { name: /^이름/ })).toHaveValue(mockEditingClient.name));
  go(1);
  choose(screen.getByRole("combobox", { name: "태아 유형" }), "TWINS");
  return { refresh: () => rendered.rerender(wizard()) };
}

async function saved() {
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
  return mockUpdateClient.mock.calls[0][0].dto;
}

async function expectHeldAt(target: () => HTMLElement) {
  await waitFor(() => expect(target()).toHaveFocus());
  expectStep(1);
  expect(mockUpdateClient).not.toHaveBeenCalled();
}

function saveError(pointer: string, detail: string, status: 409 | 422, outcome: "NOT_APPLIED" | "UNKNOWN" = "NOT_APPLIED") {
  const data = createProblemDetails({
    code: status === 409 ? "REQUEST_CONFLICT" : "VALIDATION_FAILED",
    status,
    requestId: "req-first-allocation",
    outcome,
    errors: [{ pointer, code: "INVALID_VALUE", detail, location: "body" }],
  });
  return { response: { status, data } };
}

function rejectSave(pointer: string, detail: string, status: 409 | 422) {
  mockUpdateClient.mockRejectedValueOnce(saveError(pointer, detail, status));
}

function rejectStartDateLock(serviceStarted: boolean) {
  const data = {
    ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-allocation-lock" }),
    startDateLock: { serviceStarted, recordedSessionCount: 0 },
  };
  mockUpdateClient.mockRejectedValueOnce({ response: { status: 409, data } });
}

async function openBound() {
  const wizard = await open();
  choose(await findSelect(), "1");
  next();
  return wizard;
}

async function offerOptOut() {
  rejectSave("/legacyRecordBinding", "연결할 수 없어요.", 409);
  save();
  await waitFor(() => expect(optOutOption()).toBeInTheDocument());
  expectStep(1);
}

async function expectChanged() {
  await waitFor(() => expect(summary()).toHaveTextContent(changedMessage));
  expectStep(1);
}

function expectRecheckBetweenRefreshAndPatch() {
  const recheckOrder = recordGetOrder().filter((order) => order > refreshForSave.mock.invocationCallOrder[0]);
  expect(recheckOrder.length).toBeGreaterThan(0);
  for (const order of recheckOrder) expect(order).toBeLessThan(mockUpdateClient.mock.invocationCallOrder[0]);
}

beforeEach(() => {
  jest.clearAllMocks();
  useClientWizardStore.getState().reset();
  mockPriceRows = mockPrices;
  mockAuth = { data: manager, status: "success", fetchStatus: "idle", refetch: mockRefetch };
  mockIsPending = false;
  record = recordFixture();
  refreshForSave.mockReset().mockResolvedValue(calendar);
  jest.mocked(useBusinessDayCalendar).mockReturnValue({
    calendar: calendar.calendar, ready: true, error: null, retry: jest.fn(), refreshForSave,
    version: calendar.calendar.version,
  });
  mockUpdateClient.mockReset().mockResolvedValue({ id: clientId });
  get.mockReset().mockImplementation(async (url) => {
    if (url === overviewUrl) return { data: record.overview };
    if (url.startsWith(`${overviewUrl}/editor?caseId=`)) return { data: record.editor };
    return { data: { exists: false } };
  });
});

it("S0 saves a manager's non-first allocation edit without a binding or a record read", async () => {
  await open({ bookingConfirmedAt: null, serviceStatus: "pre_booking" });
  expect(screen.queryByLabelText(fieldLabel)).not.toBeInTheDocument();
  next();
  save();
  const body = await saved();
  expect(body).toHaveProperty("expectedAllocationVersion", "opening-version");
  expect(body).not.toHaveProperty("legacyRecordBinding");
  expect(recordGets()).toEqual([]);
  expect(mockRecheck).not.toHaveBeenCalled();
});

it("S1 saves a non-manager's first allocation without a question, binding or record read", async () => {
  mockAuth.data = staff;
  await open();
  expect(screen.queryByLabelText(fieldLabel)).not.toBeInTheDocument();
  next();
  save();
  const body = await saved();
  expect(body).toHaveProperty("expectedAllocationVersion", "opening-version");
  expect(body).not.toHaveProperty("legacyRecordBinding");
  expect(recordGets()).toEqual([]);
  expect(mockRecheck).not.toHaveBeenCalled();
  expect(screen.queryByText(removedMessage)).not.toBeInTheDocument();
});

it.each(["fetching", "paused"] as const)("S2 holds a staff save while auth is %s", async (fetchStatus) => {
  mockAuth = { ...mockAuth, data: staff, fetchStatus };
  await open();
  next();
  save();
  await expectHeldAt(loading);
  expect(recordGets()).toEqual([]);
});

it("S2 and S3 hold during a manager's pending or failed read and retry into a choice", async () => {
  const pending = deferred<{ data: object }>();
  get.mockReturnValueOnce(pending.promise);
  await open();
  next();
  save();
  await expectHeldAt(loading);
  await act(async () => pending.reject(new Error("Record read failed")));
  expect(await screen.findByText("기존 제공기록지를 확인하지 못했어요.")).toBeVisible();
  next();
  save();
  const retry = () => screen.getByRole("button", { name: "다시 확인" });
  await expectHeldAt(retry);
  fireEvent.click(retry());
  expect(await findSelect()).toBeVisible();
  expect(recordGets()).toEqual([overviewUrl, overviewUrl, editorUrl]);
  expect(mockRefetch).not.toHaveBeenCalled();
});

it("S4 saves without a binding when the read finds no record", async () => {
  record.overview = noRecord;
  await open();
  await waitFor(() => expect(screen.queryByRole("group", { name: loadingMessage })).not.toBeInTheDocument());
  expect(screen.queryByLabelText(fieldLabel)).not.toBeInTheDocument();
  next();
  save();
  expect(await saved()).not.toHaveProperty("legacyRecordBinding");
  expect(recordGets()).toEqual([overviewUrl, overviewUrl]);
  expectRecheckBetweenRefreshAndPatch();
});

it("S5 explains that a record cannot carry over but saves without a binding", async () => {
  record = recordFixture(12);
  await open();
  const note = await screen.findByText("이 변경에서는 기존 제공기록지 링크가 새 아기 기록지에 연결되지 않아요.");
  expect(note).toHaveClass("muted");
  next();
  save();
  expect(await saved()).not.toHaveProperty("legacyRecordBinding");
});

it.each([
  ["S6a", "주 제공인력", "기존 제공기록지를 이어 쓰려면 지금의 주 제공인력을 아기 한 명 이상에게 배정해 주세요."],
  ["S6b", "보조 제공인력 1", "기존 기록지를 연결하는 동안 보조 제공인력을 유지해 주세요."],
])("%s holds and focuses the explanation after a provider change", async (_state, provider, text) => {
  await open();
  await findSelect();
  changeProvider(provider, "12");
  expect(screen.getByText(text)).toBeVisible();
  next();
  save();
  await expectHeldAt(() => screen.getByText(text));
});

it("S7 shows a described validation message only after a held save and clears it on selection", async () => {
  await open();
  const control = await findSelect();
  expect(control).not.toHaveAttribute("aria-invalid");
  expect(screen.getAllByText(chooseMessage)).toEqual([within(control).getByRole("option", { name: chooseMessage })]);
  next();
  save();
  await expectHeldAt(select);
  const invalid = select();
  expect(invalid).toHaveAttribute("aria-invalid", "true");
  expect(invalid).toHaveAccessibleDescription(chooseMessage);
  expect(document.getElementById(invalid.getAttribute("aria-describedby") ?? "")).toHaveClass("error");
  choose(invalid, "2");
  expect(select()).not.toHaveAttribute("aria-invalid");
  expect(select()).not.toHaveAccessibleDescription();
  next();
  save();
  expect(await saved()).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 2 });
});

it("S8 renders the gate's options inside the owner card and passes the binding through the builder", async () => {
  await open();
  const control = await findSelect();
  const card = screen.getByText("서비스 제공기록지 담당").closest('[data-slot="form-card"]');
  expect(card).toHaveAttribute("data-component", recordOwnerCard);
  expect(control.closest('[data-source-component="ClientLegacyRecordField"]')).toHaveAttribute(
    "data-component", `${recordOwnerCard}_legacy-record-field`,
  );
  expect(card).toContainElement(control);
  expect(within(control).getAllByRole("option").map((option) => option.textContent)).toEqual([
    chooseMessage, "첫째 기록지 · 주 제공인력", "둘째 기록지 · 주 제공인력",
  ]);

  choose(control, "2");
  expect(control).toHaveValue("2");
  next();
  save();
  const binding = { caseId, babyOrdinal: 2 };
  expect(await saved()).toMatchObject({ legacyRecordBinding: binding, expectedAllocationVersion: "opening-version" });
  expect(buildClientUpdatePayload).toHaveBeenCalledWith(expect.objectContaining({
    allocation: expect.objectContaining({ legacyRecordBinding: binding }),
  }));
});

it("measures the final PATCH body with the binding at the size guard", async () => {
  await open();
  choose(await findSelect(), "1");
  // Jest retains the argument object by reference, so snapshot it at the guard boundary.
  let measuredBody: object | undefined;
  sizeGuard.mockImplementationOnce((body) => {
    measuredBody = { ...body };
    return actualSizeGuard(body);
  });
  next();
  save();
  const binding = { caseId, babyOrdinal: 1 };
  expect(await saved()).toHaveProperty("legacyRecordBinding", binding);
  expect(sizeGuard).toHaveBeenCalledTimes(1);
  expect(measuredBody).toHaveProperty("legacyRecordBinding", binding);
});

it.each(["service status", "holiday switch"])("S9 holds on the same step when the %s changes", async (change) => {
  await open();
  await findSelect();
  if (change === "holiday switch") click("공휴일 서비스");
  next();
  if (change === "service status") choose(screen.getByRole("combobox", { name: "계약 상태" }), "completed");
  save();
  expect(summary()).toHaveTextContent(periodMessage);
  expectStep(2);
  expect(mockUpdateClient).not.toHaveBeenCalled();
});

it("preserves a previous server error for a field hold and replaces it for a period hold", async () => {
  const previous = "입력 내용을 확인해 주세요.";
  rejectSave("/unmapped", "허용되지 않는 값이에요.", 422);
  const wizard = await open();
  choose(await findSelect(), "1");
  next();
  save();
  await waitFor(() => expect(summary()).toHaveTextContent(previous));
  expectStep(2);

  mockAuth = { ...mockAuth, fetchStatus: "fetching" };
  wizard.refresh();
  save();
  await waitFor(() => expect(loading()).toHaveFocus());
  expectStep(1);
  expect(summary()).toHaveTextContent(previous);
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);

  mockAuth = { ...mockAuth, fetchStatus: "idle" };
  wizard.refresh();
  next();
  choose(screen.getByRole("combobox", { name: "계약 상태" }), "completed");
  save();
  expect(summary()).toHaveTextContent(periodMessage);
  expect(summary()).not.toHaveTextContent(previous);
  expectStep(2);
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
});

it("closes an open duration confirmation when the confirmed save is held", async () => {
  mockAuth.data = staff;
  const wizard = await open();
  next();
  choose(screen.getByRole("textbox", { name: "종료일" }), "2026-11-12");
  save();
  const confirmation = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
  mockAuth = { ...mockAuth, fetchStatus: "fetching" };
  wizard.refresh();
  fireEvent.click(within(confirmation).getByRole("button", { name: "확인" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument());
  await expectHeldAt(loading);
});

it("drops a choice when a manager refetch settles as staff", async () => {
  const wizard = await open();
  choose(await findSelect(), "1");
  mockAuth = { ...mockAuth, fetchStatus: "fetching" };
  wizard.refresh();
  expect(loading()).toBeVisible();
  mockAuth = { ...mockAuth, data: staff, fetchStatus: "idle" };
  wizard.refresh();
  expect(screen.queryByLabelText(fieldLabel)).not.toBeInTheDocument();
  next();
  save();
  expect(await saved()).not.toHaveProperty("legacyRecordBinding");
  expect(recordGets()).toEqual([overviewUrl, editorUrl]);
});

it("S10 links the server detail, offers opt-out, and clears both when a different baby is picked", async () => {
  const detail = "허용되지 않는 값이에요.";
  rejectSave("/legacyRecordBinding", detail, 409);
  await open();
  choose(await findSelect(), "1");
  next();
  save();

  const link = await screen.findByRole("link", { name: `${fieldLabel}: ${detail}` });
  expectStep(1);
  expect(summary()).toContainElement(link);
  expect(link).toHaveAttribute("href", "#legacy-record-baby");
  fireEvent.click(link);
  expect(select()).toHaveFocus();
  expect(select()).toHaveAttribute("aria-invalid", "true");
  expect(select()).toHaveAccessibleDescription(`${detail} ${optOutGuidance}`);
  expect(optOutOption()).toBeInTheDocument();
  choose(select(), "2");
  expect(select()).not.toHaveAttribute("aria-invalid");
  expect(select()).not.toHaveAccessibleDescription();
  expect(screen.queryByText(detail)).not.toBeInTheDocument();
  expect(link).not.toBeInTheDocument();
});

it("ignores a choice during calendar refresh, sends the pressed binding and disables the select during the PATCH", async () => {
  const fresh = deferred<typeof calendar>();
  const patch = deferred<unknown>();
  refreshForSave.mockReturnValueOnce(fresh.promise);
  mockUpdateClient.mockReturnValueOnce(patch.promise);
  const wizard = await open();
  choose(await findSelect(), "1");
  next();
  save();
  expect(refreshForSave).toHaveBeenCalled();
  go(1);
  expect(select()).toBeDisabled();
  choose(select(), "2");
  expect(select()).toHaveValue("1");

  await act(async () => fresh.resolve(calendar));
  expect(await saved()).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 1 });
  mockIsPending = true;
  wizard.refresh();
  expect(select()).toBeDisabled();
  await act(async () => patch.resolve({ id: clientId }));
});

it("ignores retry during a calendar refresh when auth fails mid-save", async () => {
  const fresh = deferred<typeof calendar>();
  refreshForSave.mockReturnValueOnce(fresh.promise);
  const wizard = await open();
  choose(await findSelect(), "1");
  next();
  save();
  expect(refreshForSave).toHaveBeenCalled();
  go(1);
  mockAuth = { ...mockAuth, status: "error" };
  wizard.refresh();
  expect(button("다시 확인")).toBeDisabled();
  click("다시 확인");
  expect(mockRefetch).not.toHaveBeenCalled();
  await act(async () => fresh.resolve(calendar));
  expect(mockUpdateClient).not.toHaveBeenCalled();
  expect(summary()).not.toBeInTheDocument();
});

describe("defensive body hold independently of the render period gate", () => {
  beforeEach(() => periodCheck.mockReturnValue(false));
  afterEach(() => periodCheck.mockImplementation(actualPeriodCheck));

  it("refuses a built bound allocation body with a changed start date", async () => {
    await open();
    choose(await findSelect(), "1");
    next();
    choose(screen.getByRole("textbox", { name: "시작일" }), "2026-11-03");
    save();
    await waitFor(() => expect(summary()).toHaveTextContent(periodMessage));
    expect(buildClientUpdatePayload).toHaveReturnedWith(expect.objectContaining({
      startDate: "2026-11-03", legacyRecordBinding: { caseId, babyOrdinal: 1 },
    }));
    expect(isClientAllocationBodyTooLarge).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("sends the same bound save if the period is unchanged", async () => {
    await open();
    choose(await findSelect(), "1");
    next();
    save();
    const body = await saved();
    expect(body).not.toHaveProperty("startDate");
    expect(body).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 1 });
  });

  it.each([
    ["endDate", "2026-11-12"],
    ["duration", 9],
    ["serviceStatus", "completed"],
    ["allowSaturdayService", true],
    ["allowSundayService", true],
    ["allowHolidayService", true],
  ] as const)("holds a built bound allocation containing just %s and replaces the earlier error", async (key, value) => {
    rejectSave("/unmapped", "허용되지 않는 값이에요.", 422);
    await openBound();
    save();
    await waitFor(() => expect(summary()).toHaveTextContent(invalidMessage));
    const original = jest.requireActual<typeof import("@/components/app/clients/client-update-payload")>(
      "@/components/app/clients/client-update-payload",
    ).buildClientUpdatePayload;
    jest.mocked(buildClientUpdatePayload).mockImplementationOnce((input) => ({ ...original(input), [key]: value }));
    save();
    await waitFor(() => expect(summary()).toHaveTextContent(periodMessage));
    expect(summary()).not.toHaveTextContent(invalidMessage);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });
});

it("locks keyless controls during the save-time calendar refresh and saves the values at the press", async () => {
  const fresh = deferred<typeof calendar>();
  const patch = deferred<unknown>();
  refreshForSave.mockReturnValueOnce(fresh.promise);
  mockUpdateClient.mockReturnValueOnce(patch.promise);
  await open({ bookingConfirmedAt: null, serviceStatus: "pre_booking" });
  next();
  const editAddress = (address: string) => act(() => useClientWizardStore.getState().setField("address", address));
  editAddress("인천시 연수구");
  save();
  expect(button("저장 중")).toBeDisabled();
  expect(button("이전")).toBeDisabled();
  expect(button("고객 목록으로 돌아가기")).toBeDisabled();
  expect(button("고객 정보 수정 닫기")).toBeDisabled();
  click("저장 중");
  expect(refreshForSave).toHaveBeenCalledTimes(1);
  editAddress("인천시 서구");
  await act(async () => fresh.resolve(calendar));
  expect(await saved()).toHaveProperty("address", "인천시 연수구");
  expect(button("저장 중")).toBeDisabled();
  expect(button("이전")).toBeDisabled();
  expect(button("고객 목록으로 돌아가기")).toBeDisabled();
  expect(button("고객 정보 수정 닫기")).toBeDisabled();
  await act(async () => patch.resolve({ id: clientId }));
  expect(button("저장")).toBeEnabled();
  expect(button("이전")).toBeEnabled();
  expect(button("고객 목록으로 돌아가기")).toBeEnabled();
  expect(button("고객 정보 수정 닫기")).toBeEnabled();
  expect(mockRecheck).not.toHaveBeenCalled();
  expect(recordGets()).toEqual([]);
});

it("locks bound save controls through refresh and PATCH, then unlocks them", async () => {
  const fresh = deferred<typeof calendar>();
  const patch = deferred<unknown>();
  refreshForSave.mockReturnValueOnce(fresh.promise);
  mockUpdateClient.mockReturnValueOnce(patch.promise);
  await openBound();
  save();
  expect(button("저장 중")).toBeDisabled();
  expect(button("이전")).toBeDisabled();
  expect(button("고객 목록으로 돌아가기")).toBeDisabled();
  expect(button("고객 정보 수정 닫기")).toBeDisabled();
  go(1);
  expect(select()).toBeDisabled();
  await act(async () => fresh.resolve(calendar));
  expect(await saved()).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 1 });
  expect(select()).toBeDisabled();
  await act(async () => patch.resolve({ id: clientId }));
  expect(select()).toBeEnabled();
  expect(button("고객 목록으로 돌아가기")).toBeEnabled();
  expect(button("고객 정보 수정 닫기")).toBeEnabled();
  next();
  expect(button("이전")).toBeEnabled();
  expect(button("저장")).toBeEnabled();
});

it("rechecks both record endpoints after refresh and before a bound PATCH", async () => {
  await openBound();
  save();
  expect(await saved()).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 1 });
  expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl, editorUrl]);
  const orders = recordGetOrder();
  expect(orders[1]).toBeLessThan(refreshForSave.mock.invocationCallOrder[0]);
  expect(orders[2]).toBeGreaterThan(refreshForSave.mock.invocationCallOrder[0]);
  expectRecheckBetweenRefreshAndPatch();
});

it("S5 rechecks the non-bindable record after refresh before sending no binding", async () => {
  record = recordFixture(12);
  await open();
  await screen.findByText("이 변경에서는 기존 제공기록지 링크가 새 아기 기록지에 연결되지 않아요.");
  next();
  save();
  expect(await saved()).not.toHaveProperty("legacyRecordBinding");
  expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl, editorUrl]);
  expectRecheckBetweenRefreshAndPatch();
});

it("S12 holds a different case, forgets the choice, and replaces a previous server error", async () => {
  rejectSave("/unmapped", "허용되지 않는 값이에요.", 422);
  await openBound();
  save();
  await waitFor(() => expect(summary()).toHaveTextContent(invalidMessage));
  record = recordFixture(11, "587bfe62-ba47-4a72-a89d-9b7fe46e8500");
  save();
  await expectChanged();
  expect(summary()).not.toHaveTextContent(invalidMessage);
  expect(select()).toHaveValue("");
  expect(within(select()).getByRole("option", { name: "둘째 기록지 · 주 제공인력" })).toBeInTheDocument();
  expect(optOutOption()).not.toBeInTheDocument();
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  next();
  expect(button("저장")).toBeEnabled();
});

it("S12 publishes a failed read without an unknown write outcome and allows a fresh choice and save", async () => {
  await openBound();
  get.mockRejectedValueOnce(new Error("Record recheck failed"));
  save();
  await expectChanged();
  expect(screen.getByText(failedMessage)).toBeVisible();
  expect(button("다시 확인")).toBeEnabled();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  next();
  expect(button("저장")).toBeEnabled();
  click("이전");
  click("다시 확인");
  const choice = await findSelect();
  expect(choice).toHaveValue("");
  choose(choice, "2");
  next();
  save();
  expect(await saved()).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 2 });
});

it("silently drops a held recheck when the client changes and leaves the new form usable", async () => {
  const pending = deferred<{ data: object }>();
  const wizard = await openBound();
  get.mockReturnValueOnce(pending.promise);
  save();
  await waitFor(() => expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl]));
  mockEditingClient = client({ id: 8, name: "새 고객", bookingConfirmedAt: null, serviceStatus: "pre_booking" });
  mockSearchParams.set("clientId", "8");
  try {
    wizard.refresh();
    await waitFor(() => expect(screen.getByRole("textbox", { name: /^이름/ })).toHaveValue("새 고객"));
    await act(async () => pending.resolve({ data: record.overview }));
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(summary()).not.toBeInTheDocument();
    go(2);
    expect(button("저장")).toBeEnabled();
  } finally {
    mockSearchParams.set("clientId", String(clientId));
  }
});

it("S12 holds when the allocation changes during the recheck for the same client", async () => {
  const pending = deferred<{ data: object }>();
  await openBound();
  get.mockReturnValueOnce(pending.promise);
  save();
  await waitFor(() => expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl]));
  go(1);
  changeProvider("주 제공인력", "12");
  await act(async () => pending.resolve({ data: record.overview }));
  await expectChanged();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  expect(screen.getByText("기존 제공기록지를 이어 쓰려면 지금의 주 제공인력을 아기 한 명 이상에게 배정해 주세요.")).toBeVisible();
});

it("silently discards the pressed body if a non-allocation draft field changes during an equal recheck", async () => {
  const pending = deferred<{ data: object }>();
  await openBound();
  get.mockReturnValueOnce(pending.promise);
  save();
  await waitFor(() => expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl]));
  act(() => useClientWizardStore.getState().setField("address", "인천시 연수구"));
  await act(async () => pending.resolve({ data: record.overview }));
  expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl, editorUrl]);
  expect(mockUpdateClient).not.toHaveBeenCalled();
  expect(summary()).not.toBeInTheDocument();
  expect(button("저장")).toBeEnabled();
});

it("silently drops a save if auth settles as staff during refresh", async () => {
  const fresh = deferred<typeof calendar>();
  refreshForSave.mockReturnValueOnce(fresh.promise);
  const wizard = await openBound();
  save();
  mockAuth.data = staff;
  wizard.refresh();
  await act(async () => fresh.resolve(calendar));
  expect(mockRecheck).not.toHaveBeenCalled();
  expect(recordGets()).toEqual([overviewUrl, editorUrl]);
  expect(mockUpdateClient).not.toHaveBeenCalled();
  expect(summary()).not.toBeInTheDocument();
  expect(button("저장")).toBeEnabled();
});

it("S10 withdraws an offer at the start of a bound attempt and only renews it for a new refusal", async () => {
  await openBound();
  await offerOptOut();
  expect(screen.getByText(optOutGuidance)).toBeVisible();
  expect(select()).toHaveValue("1");
  choose(select(), "1");
  next();
  const fresh = deferred<typeof calendar>();
  refreshForSave.mockReturnValueOnce(fresh.promise);
  rejectSave("/unmapped", "허용되지 않는 값이에요.", 422);
  save();
  go(1);
  expect(optOutOption()).not.toBeInTheDocument();
  expect(select()).toHaveValue("1");
  await act(async () => fresh.resolve(calendar));
  expect(mockUpdateClient.mock.calls[1][0].dto).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 1 });
  expect(summary()).toHaveTextContent(invalidMessage);
  expect(optOutOption()).not.toBeInTheDocument();
  next();
  await offerOptOut();
  expect(mockUpdateClient.mock.calls[2][0].dto).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 1 });
  choose(select(), optOutValue);
  next();
  save();
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(4));
  expect(mockUpdateClient.mock.calls[3][0].dto).not.toHaveProperty("legacyRecordBinding");
  expect(mockUpdateClient.mock.calls[3][0].dto).toHaveProperty("expectedAllocationVersion", "opening-version");
});

it("S11 consumes the opt-out after a known failed allocation sent without the binding key", async () => {
  await openBound();
  await offerOptOut();
  choose(select(), optOutValue);
  next();
  rejectSave("/unmapped", "허용되지 않는 값이에요.", 422);
  save();
  await waitFor(() => expect(summary()).toHaveTextContent(invalidMessage));
  expect(mockUpdateClient).toHaveBeenCalledTimes(2);
  expect(mockUpdateClient.mock.calls[1][0].dto).not.toHaveProperty("legacyRecordBinding");
  expect(mockUpdateClient.mock.calls[1][0].dto).toHaveProperty("providers", [{ slot: 0, employeeId: 11 }]);
  click("이전");
  expect(optOutOption()).not.toBeInTheDocument();
  expect(select()).toBeEnabled();
});

it("S11 shows a start-date lock as an error without opening confirmation or retrying", async () => {
  await openBound();
  await offerOptOut();
  choose(select(), optOutValue);
  next();
  rejectStartDateLock(true);
  save();
  await waitFor(() => expect(summary()).toBeVisible());
  expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
  expect(mockUpdateClient).toHaveBeenCalledTimes(2);
  expect(mockUpdateClient.mock.calls[1][0].dto).not.toHaveProperty("legacyRecordBinding");
});

it.each([
  ["/expectedAllocationVersion", "NOT_APPLIED"],
  ["/legacyRecordBinding", "UNKNOWN"],
] as const)("does not offer opt-out for a 409 on %s with outcome %s", async (pointer, outcome) => {
  mockUpdateClient.mockRejectedValueOnce(saveError(pointer, "저장이 거부됐어요.", 409, outcome));
  await openBound();
  save();
  await waitFor(() => expect(summary()).toBeVisible());
  expectStep(1);
  expect(optOutOption()).not.toBeInTheDocument();
  if (pointer === "/expectedAllocationVersion") {
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    next();
    expect(button("저장")).toBeDisabled();
  } else {
    expect(button("다음")).toBeDisabled();
  }
});

it.each(["draft edit", "live allocation version"])("does not offer opt-out after a %s during the PATCH", async (change) => {
  const patch = deferred<unknown>();
  mockUpdateClient.mockReturnValueOnce(patch.promise);
  const wizard = await openBound();
  save();
  await saved();
  if (change === "draft edit") {
    act(() => useClientWizardStore.getState().setField("address", "인천시 연수구"));
  } else {
    mockEditingClient = { ...mockEditingClient, allocationVersion: "new-version" };
    wizard.refresh();
  }
  await act(async () => patch.reject(saveError("/legacyRecordBinding", "연결할 수 없어요.", 409)));
  expectStep(1);
  expect(select()).toHaveValue("1");
  expect(optOutOption()).not.toBeInTheDocument();
  expect(summary()).toContainElement(screen.getByRole("link", { name: new RegExp(fieldLabel) }));
});

it("S10 falls back to the period hold after a service-day edit", async () => {
  await openBound();
  await offerOptOut();
  click("공휴일 서비스");
  next();
  save();
  expect(summary()).toHaveTextContent(periodMessage);
  expectStep(2);
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
});

describe("R8 start-date retries of a remembered bound save", () => {
  beforeEach(() => {
    // The started question is shown only while the saved service is running.
    jest.useFakeTimers({
      now: new Date("2026-11-05T12:00:00+09:00"),
      doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "setImmediate", "clearImmediate", "nextTick"],
    });
  });
  afterEach(() => jest.useRealTimers());

  async function openConfirmation() {
    rejectStartDateLock(true);
    const wizard = await openBound();
    save();
    const modal = await screen.findByRole("dialog", { name: startedTitle });
    return { wizard, modal };
  }

  const confirm = (modal: HTMLElement) => fireEvent.click(within(modal).getByRole("button", { name: "진행" }));

  it("rechecks before retrying and keeps the field disabled through the retry", async () => {
    const pending = deferred<{ data: object }>();
    const patch = deferred<unknown>();
    const { modal } = await openConfirmation();
    get.mockReturnValueOnce(pending.promise);
    mockUpdateClient.mockReturnValueOnce(patch.promise);
    go(1);
    const control = screen.getByLabelText(fieldLabel);
    expect(control).toBeEnabled();
    confirm(modal);
    expect(control).toBeDisabled();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ data: record.overview }));
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
    const reads = recordGetOrder();
    const [firstPatch, retryPatch] = mockUpdateClient.mock.invocationCallOrder;
    expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl, editorUrl, overviewUrl, editorUrl]);
    expect(reads[4]).toBeGreaterThan(firstPatch);
    expect(reads[5]).toBeLessThan(retryPatch);
    expect(mockUpdateClient.mock.calls[1][0].dto).toEqual({
      ...mockUpdateClient.mock.calls[0][0].dto, startDateChangeMode: "CONFIRM_STARTED",
    });
    expect(control).toBeDisabled();
    await act(async () => patch.resolve({ id: clientId }));
    expect(select()).toBeEnabled();
  });

  it("closes the confirmation and shows S12 instead of retrying after a changed result", async () => {
    const { modal } = await openConfirmation();
    record.overview = noRecord;
    confirm(modal);
    await expectChanged();
    expect(modal).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("closes a stale retry silently when the manager changes roles", async () => {
    const pending = deferred<{ data: object }>();
    const { wizard, modal } = await openConfirmation();
    get.mockReturnValueOnce(pending.promise);
    confirm(modal);
    await waitFor(() => expect(recordGets()).toHaveLength(5));
    mockAuth.data = staff;
    wizard.refresh();
    await act(async () => pending.resolve({ data: record.overview }));
    expect(modal).not.toBeInTheDocument();
    expect(summary()).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("rechecks before the automatic retry of an unstarted, empty record", async () => {
    rejectStartDateLock(false);
    await openBound();
    save();
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
    const reads = recordGetOrder();
    const [firstPatch, retryPatch] = mockUpdateClient.mock.invocationCallOrder;
    expect(recordGets()).toEqual([overviewUrl, editorUrl, overviewUrl, editorUrl, overviewUrl, editorUrl]);
    expect(reads[4]).toBeGreaterThan(firstPatch);
    expect(reads[5]).toBeLessThan(retryPatch);
    expect(mockUpdateClient.mock.calls[1][0].dto).toHaveProperty("startDateChangeMode", "CONFIRM_STARTED");
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
  });
});

it("withdraws an opt-out offer after the draft is edited and restored", async () => {
  await openBound();
  await offerOptOut();
  const address = useClientWizardStore.getState().address;
  act(() => useClientWizardStore.getState().setField("address", "인천시 연수구"));
  act(() => useClientWizardStore.getState().setField("address", address));
  expect(select()).toHaveValue("1");
  expect(optOutOption()).not.toBeInTheDocument();
});

it("S7 holds before confirming retirement on a first allocation with an extra baby", async () => {
  await open({
    babyCount: 3,
    historicalMaxOrdinal: 3,
    babies: [1, 2, 3].map((ordinal) => ({ babyId: `existing-baby-${ordinal}`, ordinal })),
  });
  await findSelect();
  next();
  save();
  await expectHeldAt(select);
  expect(select()).toHaveAccessibleDescription(chooseMessage);
  expect(screen.queryByRole("dialog", { name: "아기 수 변경 확인" })).not.toBeInTheDocument();
});

it("a period hold closes an already open duration confirmation", async () => {
  mockAuth.data = staff;
  const wizard = await open();
  next();
  choose(screen.getByRole("textbox", { name: "종료일" }), "2026-11-12");
  save();
  const confirmation = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
  mockAuth.data = manager;
  wizard.refresh();
  await waitFor(() => expect(recordGets()).toEqual([overviewUrl, editorUrl]));
  // Once the record read settles, the gate prioritizes the edited period.
  await waitFor(() => expect(screen.queryByText(loadingMessage)).not.toBeInTheDocument());
  fireEvent.click(within(confirmation).getByRole("button", { name: "확인" }));
  expect(confirmation).not.toBeInTheDocument();
  expect(summary()).toHaveTextContent(periodMessage);
  expect(mockUpdateClient).not.toHaveBeenCalled();
});

it("a hold before a choice exists does not mark the later select invalid", async () => {
  const pending = deferred<{ data: object }>();
  get.mockReturnValueOnce(pending.promise);
  await open();
  next();
  save();
  await expectHeldAt(loading);
  await act(async () => pending.resolve({ data: record.overview }));
  const control = await findSelect();
  expect(control).not.toHaveAttribute("aria-invalid");
  expect(control).not.toHaveAccessibleDescription();
});

it.each([
  ["the same amounts", "100"],
  ["new amounts", "110"],
])("says why when the price rows change during the record recheck (%s)", async (_case, fullPrice) => {
  const wizard = await open({ fullPrice: null, grant: null, actualPrice: null });
  // Moving the start date away and back makes the filled table amounts part of the save.
  go(2);
  choose(screen.getByRole("textbox", { name: /^시작일/ }), "2026-11-03");
  choose(screen.getByRole("textbox", { name: /^시작일/ }), "2026-11-02");
  go(1);
  choose(await findSelect(), "1");
  next();
  const read = deferred<void>();
  const answer = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => { await read.promise; return answer(url, config); });
  save();
  await waitFor(() => expect(mockRecheck).toHaveBeenCalled());

  // A refreshed row has its own id, so the save key changes even when the amounts are the same.
  mockPriceRows = [{ ...mockPrices[0], id: 2, fullPrice }];
  await act(async () => { wizard.refresh(); });
  await act(async () => read.resolve());

  expect(mockUpdateClient).not.toHaveBeenCalled();
  go(2);
  expect(screen.getByText("요금 정보가 바뀌었어요. 금액을 확인한 뒤 다시 저장해 주세요.")).toBeInTheDocument();
});

describe("says the prices changed when a first-allocation save is stopped", () => {
  const priceMessage = () => screen.queryByText("요금 정보가 바뀌었어요. 금액을 확인한 뒤 다시 저장해 주세요.");
  const otherUser: AuthUser = { ...manager, id: "user-2" };

  beforeEach(() => {
    // The started question is shown only while the saved service is running.
    jest.useFakeTimers({
      now: new Date("2026-11-05T12:00:00+09:00"),
      doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "setImmediate", "clearImmediate", "nextTick"],
    });
  });
  afterEach(() => jest.useRealTimers());

  // Moving the start date away and back makes the filled table amounts part of the save.
  async function openRepricedBound() {
    const wizard = await open({ fullPrice: null, grant: null, actualPrice: null });
    go(2);
    choose(screen.getByRole("textbox", { name: /^시작일/ }), "2026-11-03");
    choose(screen.getByRole("textbox", { name: /^시작일/ }), "2026-11-02");
    go(1);
    choose(await findSelect(), "1");
    next();
    return wizard;
  }

  // A refreshed row has its own id, so the save key changes.
  async function changePriceRows(wizard: { refresh: () => void }) {
    mockPriceRows = [{ ...mockPrices[0], id: 2 }];
    await act(async () => { wizard.refresh(); });
  }

  function holdRecordReads() {
    const read = deferred<void>();
    const answer = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => { await read.promise; return answer(url, config); });
    return () => act(async () => read.resolve());
  }

  it.each(["changed", "stale"])("when the recheck before the update answers %s", async (outcome) => {
    const wizard = await openRepricedBound();
    const release = holdRecordReads();
    save();
    await waitFor(() => expect(mockRecheck).toHaveBeenCalled());

    await changePriceRows(wizard);
    if (outcome === "changed") {
      record = recordFixture(12);
    } else {
      mockAuth = { ...mockAuth, data: otherUser };
      await act(async () => { wizard.refresh(); });
    }
    await release();

    expect(mockUpdateClient).not.toHaveBeenCalled();
    if (outcome === "changed") expect(summary()).toHaveTextContent(changedMessage);
    go(2);
    expect(priceMessage()).toBeInTheDocument();
  });

  it.each(["ok", "changed", "stale"])("when the recheck before a start-date retry answers %s", async (outcome) => {
    rejectStartDateLock(true);
    const wizard = await openRepricedBound();
    save();
    const modal = await screen.findByRole("dialog", { name: startedTitle });
    await changePriceRows(wizard);
    const release = holdRecordReads();
    if (outcome === "changed") record = recordFixture(12);
    fireEvent.click(within(modal).getByRole("button", { name: "진행" }));
    await waitFor(() => expect(mockRecheck).toHaveBeenCalledTimes(2));
    if (outcome === "stale") {
      mockAuth = { ...mockAuth, data: otherUser };
      await act(async () => { wizard.refresh(); });
    }
    await release();

    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(modal).not.toBeInTheDocument();
    go(2);
    expect(priceMessage()).toBeInTheDocument();
  });

  it("stays silent on the client opened while the recheck was out", async () => {
    const wizard = await openRepricedBound();
    const release = holdRecordReads();
    save();
    await waitFor(() => expect(mockRecheck).toHaveBeenCalled());
    await changePriceRows(wizard);
    mockEditingClient = client({ id: 8, name: "새 고객", bookingConfirmedAt: null, serviceStatus: "pre_booking" });
    mockSearchParams.set("clientId", "8");
    try {
      await act(async () => { wizard.refresh(); });
      await waitFor(() => expect(screen.getByRole("textbox", { name: /^이름/ })).toHaveValue("새 고객"));
      await release();

      expect(mockUpdateClient).not.toHaveBeenCalled();
      go(2);
      expect(priceMessage()).not.toBeInTheDocument();
    } finally {
      mockSearchParams.set("clientId", String(clientId));
    }
  });
});
