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
const recordOwnerCard = "mobile_clients-new_screen_root_page_wizard_form-scroll_record-owner-card";

const mockSearchParams = new URLSearchParams(`clientId=${clientId}`);
const mockEmployees = [
  { id: 11, name: "주 제공인력", phone: "01000000011", workArea: [] },
  { id: 12, name: "다른 제공인력", phone: "01000000012", workArea: [] },
];
const mockPrices = [{ type: "B가2형", duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }];
const mockYears = [2026];
const mockEmpty: never[] = [];
const mockPush = jest.fn();
const mockRefetch = jest.fn();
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
  useClient: () => ({ data: mockEditingClient }),
  useCreateClient: () => ({ isPending: false }),
  useUpdateClient: () => ({ isPending: mockIsPending, mutateAsync: mockUpdateClient }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees, isLoading: false }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useVoucherYears: () => ({ data: mockYears }),
  useVoucherPriceInfos: () => ({ data: mockPrices }),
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

function recordFixture(signer = 11) {
  const status = "IN_PROGRESS";
  const primary = { scheduleId: 31, employeeId: 11 };
  const record = { id: caseId, status, finalizedAt: null };
  const overview = {
    cases: [{ caseId, babyId: null, retired: false, status, submittedSessions: 1, assignees: [{ id: 11 }] }],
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

const choose = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const go = (step: number) => act(() => useClientWizardStore.getState().setCurrentStep(step));
const next = () => click("다음");
const save = () => click("저장");
const select = () => screen.getByRole("combobox", { name: fieldLabel });
const findSelect = () => screen.findByRole("combobox", { name: fieldLabel });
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

function rejectSave(pointer: string, detail: string, status: 409 | 422) {
  const data = createProblemDetails({
    code: status === 409 ? "REQUEST_CONFLICT" : "VALIDATION_FAILED",
    status,
    requestId: "req-first-allocation",
    outcome: "NOT_APPLIED",
    errors: [{ pointer, code: "INVALID_VALUE", detail, location: "body" }],
  });
  mockUpdateClient.mockRejectedValueOnce({ response: { status, data } });
}

beforeEach(() => {
  jest.clearAllMocks();
  useClientWizardStore.getState().reset();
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
    if (url === editorUrl) return { data: record.editor };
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
  expect(recordGets()).toEqual([overviewUrl]);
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

it("S10 links the server detail to the field and clears it when a baby is picked without offering opt-out", async () => {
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
  expect(select()).toHaveAccessibleDescription(detail);
  expect(within(select()).queryByRole("option", { name: "기존 기록지를 연결하지 않고 배정" })).not.toBeInTheDocument();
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
  expect(select()).toBeEnabled();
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
  expect(screen.getByRole("button", { name: "다시 확인" })).toBeEnabled();
  click("다시 확인");
  expect(mockRefetch).not.toHaveBeenCalled();
  await act(async () => fresh.resolve(calendar));
  expect(await saved()).toHaveProperty("legacyRecordBinding", { caseId, babyOrdinal: 1 });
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
});
