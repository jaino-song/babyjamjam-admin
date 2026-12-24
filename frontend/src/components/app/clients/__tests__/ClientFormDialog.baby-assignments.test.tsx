import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createProblemDetails } from "@babyjamjam/shared";
import { api } from "@/lib/api/client";
import type { Client, ClientFormData, UpdateClientDto } from "@/features/clients/types";
import { AUTH_USER_QUERY_KEY } from "@/lib/auth/query-keys";
import { REGISTRATION_BRANCH_HEADER, REGISTRATION_USER_HEADER } from "@/features/clients/api/registration-scope";
import { useBusinessDayCalendar, type RefreshForSaveResult } from "@/hooks/useBusinessDayCalendar";
import { employeeQueryKeys, type Employee } from "@/hooks/useEmployees";
import { fetchAuthUser, type AuthUser } from "@/hooks/useGetAuthUser";
import { DetailPanel } from "@/components/app/v3/DetailPanel";
import { SteppedWizardStepper } from "@/components/app/v3/SteppedWizardStepper";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { CLIENT_FORM_STEPPER_STEPS, ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";
import { ClientBabyRecordOwners } from "../ClientBabyRecordOwners";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), post: jest.fn(), patch: jest.fn() } }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: ({ open, onClose, onSuccess }: {
    open: boolean;
    onClose: () => void;
    onSuccess: (employee: Employee) => void;
  }) => (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent data-component="desktop_clients_fixture_employee-registration">
        <DialogTitle>새 제공인력 등록</DialogTitle>
        <DialogDescription>제공인력 등록 테스트</DialogDescription>
        <button type="button" onClick={() => { onSuccess(providers[4]); onClose(); }}>제공인력 등록 완료</button>
        <button type="button" onClick={onClose}>제공인력 등록 취소</button>
      </DialogContent>
    </Dialog>
  ),
}));

const providers = ["김봄", "박여름", "이하늘", "최가을", "한겨울"].map((name, index): Employee => ({
  id: 11 + index,
  name,
  phone: "",
  workArea: ["인천"],
  grade: "A",
  openToNextWork: true,
  registeredDate: "2026-01-01",
  status: "available",
}));
const roles = ["주 제공인력", "보조 제공인력 1", "보조 제공인력 2", "보조 제공인력 3"];
const year = 2026;
// Only Date is faked when a test pins the clock; timers stay real.
const FAKE_DATE_ONLY = [
  "nextTick", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
  "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback",
  "hrtime", "performance",
] as const;
const firstBranch = "11111111-1111-4111-8111-111111111111";
const secondBranch = "22222222-2222-4222-8222-222222222222";
const originalUserId = "qa-user";
const replacementIdentities = [
  { change: "the authenticated branch changes", branchId: secondBranch, userId: originalUserId },
  { change: "the authenticated user changes", branchId: firstBranch, userId: "qa-other-user" },
];
const authSessionChanges = replacementIdentities.flatMap((change) => [
  { ...change, selection: "explicit" },
  { ...change, selection: "automatic" },
]);
const grades = ["A가1형", "B가1형", "B가2형", "C가1형", "C가2형", "D가1형", "D가2형"];
const baby1 = { babyId: "c3a70030-e4a1-4dc0-976f-7d483fb4c4f1", ordinal: 1 };
const baby2 = { babyId: "cd19b5cd-e4c9-4f04-81e8-ad0a065db5ad", ordinal: 3 };
const basicInfo = {
  name: "QA-등록 폼 고객",
  birthday: "1990-01-01",
  dueDate: "2026-10-20",
  phone: "01000006621",
  address: "인천광역시 서구",
};
const savedTwins: Client = {
  ...basicInfo,
  id: 523,
  birthDate: null,
  primaryEmployee: providers[0],
  secondaryEmployee: providers[1],
  type: "B가2형",
  duration: 10,
  fullPrice: "1000000",
  grant: "800000",
  actualPrice: "200000",
  startDate: "2026-08-03",
  endDate: "2026-08-14",
  careCenter: false,
  voucherClient: true,
  breastPump: false,
  serviceStatus: "active",
  bookingConfirmedAt: "2026-07-29",
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
  fetalType: "TWINS",
  fetalConfirmation: "CONFIRMED",
  babyCount: 2,
  babies: [baby1, baby2],
  historicalMaxOrdinal: 4,
  providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
  babyAssignments: [{ ...baby1, providerSlot: 0 }, { ...baby2, providerSlot: 0 }],
  allocationVersion: "fixture-version-1",
  voucherIssuanceYear: year,
};
const unconfirmedTwins: Client = {
  ...savedTwins, fetalConfirmation: "UNCONFIRMED", fetalType: null, babyCount: null,
  babies: [], babyAssignments: [], providers: undefined, historicalMaxOrdinal: 0,
};
const firstCaseId = "18c2f310-a2db-4b42-a681-3f6f26969880";
const secondCaseId = "d3f9d426-bb7f-423b-a957-325d141cd727";
const legacyBabyLabel = "기존 제공기록지를 이어 쓸 아기";
const legacyOptOutLabel = "기존 기록지를 연결하지 않고 배정";
const legacyOptOutGuidance = "연결하지 않고 저장하면 기존 링크가 작동하지 않을 수 있어요. 서명된 기존 기록지는 별도로 남아요.";
const legacyOverviewUrl = "/admin/service-records/client/523";
const legacyEditorUrl = `${legacyOverviewUrl}/editor?caseId=${firstCaseId}`;
const firstBabyBinding = { caseId: firstCaseId, babyOrdinal: 1 };

function allocationConflict(pointers: string[], outcome?: "UNKNOWN" | "PARTIALLY_APPLIED") {
  return { response: { status: 409, data: createProblemDetails({
    code: "REQUEST_CONFLICT", requestId: "req-allocation-conflict", outcome,
    errors: pointers.map((pointer) => ({ pointer, code: "INVALID_VALUE", detail: "Conflict", location: "body" })),
  }) } };
}

function legacyOverview(caseId: string, signed = true, status = "IN_PROGRESS", signedBy = providers[0].id) {
  return {
    cases: [{ caseId, babyId: null, retired: false, status, submittedSessions: 1, assignees: [{ id: providers[0].id }] }],
    record: {
      id: caseId, status,
      completedAt: status === "IN_PROGRESS" ? null : "2026-08-14T00:00:00.000Z",
      finalizedAt: status === "FINALIZED" ? "2026-08-15T00:00:00.000Z" : null,
      sessions: [{ locked: true, hasMomApproval: true, employeeId: signedBy,
        clientSignedAt: signed ? "2026-08-04T00:00:00.000Z" : null, clientSignature: signed ? "qa-signature" : null }],
    },
    legacyLinkAssignment: status === "IN_PROGRESS" ? { scheduleId: 31, employeeId: providers[0].id } : null,
    assignments: [{ scheduleId: 31, replaced: false, employee: { id: providers[0].id } }],
  };
}

type Surface = "panel" | "dialog";
function FormFixture({
  surface = "panel", client, prefill = basicInfo, initialStep = 0, onSuccess,
}: {
  surface?: Surface;
  client?: Client;
  prefill?: Partial<ClientFormData>;
  initialStep?: number;
  onSuccess?: (client: Client) => void;
}) {
  const [step, setStep] = useState(initialStep);
  const [open, setOpen] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const close = () => setOpen(false);
  const props = { client, prefill, open, onClose: close, onSuccess };
  return surface === "dialog" ? <ClientFormDialog {...props} /> : (
    <>
      <ClientFormPanel {...props} activeStep={step} onActiveStepChange={setStep} onDirtyChange={setDirty}
        onBeforeClose={() => {
          if (dirty) setConfirmDiscard(true);
          return !dirty;
        }}
        renderLayout={({ content, footer }) => (
          <DetailPanel data-component="desktop_clients_fixture_detail-panel"
            title={client ? "고객 수정" : "고객 등록"}
            footer={footer} stepper={<SteppedWizardStepper steps={CLIENT_FORM_STEPPER_STEPS} currentStep={step} />}>
            {content}
          </DetailPanel>
        )}
      />
      <TwoButtonModal open={confirmDiscard} onOpenChange={setConfirmDiscard}
        title="작성 중인 고객 정보를 버리시겠습니까?" description="고객 폼을 닫습니다."
        approvalLabel="버리기" onApprove={() => { setConfirmDiscard(false); close(); }} />
    </>
  );
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const selectBranch = (branchId: string) => {
  document.cookie = `selected_branch_id=${branchId}; path=/`;
  window.dispatchEvent(new Event("focus"));
};
const clearBranchSelection = () => { document.cookie = "selected_branch_id=; max-age=0; path=/"; };
const next = () => click("다음");
const previous = () => click("이전");
const select = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fetusSelect = () => screen.getByRole("combobox", { name: "태아 유형" });
const ownerSelect = (row: string) => screen.getByRole("combobox", { name: row + " 담당자" });
const ownerInput = (row: string) => screen.getByRole("textbox", { name: row + " 담당자" });

function expectStackedRecordOwner(labelText: string, control: HTMLElement) {
  const label = screen.getByText(labelText, { exact: true });
  expect(label).toBeVisible();
  expect(label).toHaveAttribute("for", control.id);

  const row = control.closest('[data-source-component="FormField"]');
  for (const sideBySideClass of ["min-h-8", "grid-cols-2", "items-center"]) {
    expect(row).not.toHaveClass(sideBySideClass);
  }
  const labelBlock = row?.firstElementChild;
  expect(labelBlock).toContainElement(label);
  expect(labelBlock?.nextElementSibling).toContainElement(control);
  return row;
}

async function selectProvider(slot: number, employee: Employee) {
  const trigger = screen.getByRole("combobox", { name: roles[slot] });
  const clear = within(trigger).queryByRole("button", { name: "제공인력 선택 해제" });
  if (clear) fireEvent.click(clear);
  fireEvent.click(trigger);
  const search = await screen.findByRole("combobox", { name: roles[slot] + " 검색" });
  fireEvent.change(search, { target: { value: employee.name } });
  const option = await screen.findByRole("option", { name: new RegExp(employee.name) });
  fireEvent.click(option);
  await waitFor(() => expect(trigger).toHaveTextContent(employee.name));
}

function expectInactiveSlots(capacity: number) {
  for (const label of roles.slice(capacity, 2)) {
    const box = screen.getByRole("textbox", { name: label });
    expect(box).toBeDisabled();
    expect(box).toHaveValue("");
    expect(box).not.toHaveAttribute("placeholder");
  }
  for (const label of roles.slice(Math.max(2, capacity))) {
    expect(screen.queryByText(label, { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: label })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: label })).not.toBeInTheDocument();
  }
  for (const label of roles.slice(0, capacity)) {
    expect(screen.getByRole("combobox", { name: label })).toBeEnabled();
  }
}

describe("desktop client service-record allocation", () => {
  let queries: QueryClient;
  let currentClient: Client;
  let recordedSessions: { sessionIndex: number }[];
  let retiredSetting: boolean | undefined;
  let legacyCaseId: string | undefined;
  let isLegacySigned: boolean;
  let legacyStatus: string;
  let signedBy: number;
  const calendarHook = jest.mocked(useBusinessDayCalendar);
  const defaultCalendar = calendarHook.getMockImplementation()!;
  const get = jest.mocked(api.get);
  const post = jest.mocked(api.post);
  const patch = jest.mocked(api.patch);

  beforeAll(() => {
    global.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    HTMLElement.prototype.scrollTo = jest.fn();
    HTMLElement.prototype.scrollIntoView = jest.fn();
  });

  beforeEach(() => {
    selectBranch(firstBranch);
    retiredSetting = undefined;
    legacyCaseId = undefined;
    isLegacySigned = true;
    legacyStatus = "IN_PROGRESS";
    signedBy = providers[0].id;
    queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    queries.setQueryDefaults(AUTH_USER_QUERY_KEY, { gcTime: Infinity });
    alignAuth(firstBranch);
    queries.setQueryData(employeeQueryKeys.lists(), providers);
    currentClient = savedTwins;
    recordedSessions = [{ sessionIndex: 1 }];
    get.mockReset().mockImplementation(async (url, config) => {
      if (url === "/clients/baby-record-capability" && retiredSetting === false) {
        return { data: { enabled: retiredSetting } };
      }
      if (url === "/employees") return { data: providers };
      if (url === "/clients/check-phone") return { data: { exists: false } };
      if (url === "/area-templates/available-areas") return { data: [{ id: "Incheon", koreanName: "인천", name: "Incheon" }] };
      if (url === "/out-of-pocket-price-infos") return { data: [] };
      if (url === "/voucher-price-infos/years") return { data: [year] };
      if (url === "/voucher-price-infos/type") {
        const { type, year: requestedYear } = (config?.params ?? {}) as { type?: string; year?: number };
        return { data: requestedYear === year && type && grades.includes(type) ? [{
          id: grades.indexOf(type) + 1, type, duration: "10",
          fullPrice: "1000000", grant: "800000", actualPrice: "200000",
        }] : [] };
      }
      if (url === "/clients/523") return { data: currentClient };
      if (url === legacyOverviewUrl && legacyCaseId) {
        const overview = legacyOverview(legacyCaseId, isLegacySigned, legacyStatus, signedBy);
        return { data: { ...overview, record: { ...overview.record, sessions: [] } } };
      }
      if (legacyCaseId && url === `/admin/service-records/client/523/editor?caseId=${legacyCaseId}`) {
        return { data: legacyOverview(legacyCaseId, isLegacySigned, legacyStatus, signedBy) };
      }
      if (url === "/admin/service-records/client/523") return {
        data: { record: { id: "existing-case", startDate: savedTwins.startDate, sessions: recordedSessions }, assignments: [] },
      };
      throw new Error("Unexpected fixture GET " + url);
    });
    post.mockReset().mockResolvedValue({ data: savedTwins });
    patch.mockReset().mockResolvedValue({ data: savedTwins });
  });

  afterEach(() => {
    jest.useRealTimers();
    calendarHook.mockImplementation(defaultCalendar);
    queries.clear();
    clearBranchSelection();
  });

  function alignAuth(branchId: string, userId = originalUserId, branchRole = "manager") {
    queries.setQueryData(AUTH_USER_QUERY_KEY, { id: userId, name: "QA", branchId, role: "manager", branchRole });
  }

  function selectScopedBranch(branchId: string) {
    selectBranch(branchId);
    alignAuth(branchId);
  }

  async function open(options: Parameters<typeof FormFixture>[0] = {}) {
    const view = render(<QueryClientProvider client={queries}><FormFixture {...options} /></QueryClientProvider>);
    await act(async () => {});
    if (!options.client) await screen.findByText("등록 가능한 번호입니다.");
    return view;
  }

  async function chooseGrade(type: string, surface: Surface = "panel") {
    if (surface === "panel") {
      await waitFor(() => expect(screen.getByRole("button", { name: "다음" })).toBeEnabled());
      next();
    }
    fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
    select("바우처 유형", type);
    await within(fetusSelect()).findByRole("option", { name: type.startsWith("A") ? "단태아" : /중증/ });
  }

  async function openSingletonRegistrationAtSave() {
    const view = await open();
    await chooseGrade("A가1형");
    next();
    next();
    return { view, submit: screen.getByRole("button", { name: "생성" }) };
  }

  async function draftFirstTwinAllocation() {
    legacyCaseId = firstCaseId;
    await open({ surface: "dialog", client: unconfirmedTwins });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
  }

  async function expectOrdinaryTwinSave() {
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({ fetalType: "TWINS", babyCount: 2 });
    expect(patch.mock.calls[0][1]).not.toHaveProperty("legacyRecordBinding");
  }

  async function rejectFirstBabyBinding() {
    patch.mockRejectedValueOnce(allocationConflict(["/legacyRecordBinding"]));
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    select(legacyBabyLabel, "1");
    click("저장");
    return await screen.findByRole<HTMLOptionElement>("option", { name: legacyOptOutLabel });
  }

  it("renders dialog sections in the same order as the panel steps", async () => {
    await open({ surface: "dialog" });

    const headings = within(screen.getByRole("dialog")).getAllByRole("heading", {
      name: /^(기본 정보|서비스 정보|담당 제공인력|계약 정보)$/,
    });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "기본 정보", "서비스 정보", "담당 제공인력", "계약 정보",
    ]);
  });

  it("uses input-height switch rows in the modal", async () => {
    await open({ surface: "dialog" });
    for (const name of ["산후조리원", "유축기 대여", "메시지 자동 전송", "토요일", "일요일", "공휴일"]) {
      const row = screen.getByRole("switch", { name }).closest('[data-source-component="FormSwitchRow"]');
      expect(row).toHaveClass("h-[calc(38px*var(--glint-ui-scale,1))]", "min-h-[calc(38px*var(--glint-ui-scale,1))]");
    }
  });

  it("centres the voucher toggle within the modal section", async () => {
    await open({ surface: "dialog" });
    expect(screen.getByRole("tablist", { name: "고객 유형" })).toHaveClass("justify-self-center");
  });

  it.each([
    ["dialog", 0],
    ["panel", 1],
    ["dialog", 2],
    ["panel", 3],
  ] as const)("registers a voucher provider from the %s picker in slot %i", async (surface, slot) => {
    await open({ surface });
    await chooseGrade("D가2형", surface);
    select("태아 유형", "QUADRUPLETS_PLUS");
    fireEvent.change(screen.getByRole("spinbutton", { name: "실제 아기 수" }), { target: { value: "4" } });
    if (surface === "panel") next();

    const picker = (index: number) => screen.getByRole("combobox", { name: roles[index] });
    async function openRegistration() {
      fireEvent.click(picker(slot));
      fireEvent.click(await screen.findByRole("button", { name: "새 제공인력 등록" }));
      const dialog = await screen.findByRole("dialog", { name: "새 제공인력 등록" });
      expect(document.querySelectorAll(
        '[data-component="desktop_clients_fixture_employee-registration"][data-state="open"]',
      )).toHaveLength(1);
      return within(dialog);
    }

    const registration = await openRegistration();
    fireEvent.click(registration.getByRole("button", { name: "제공인력 등록 완료" }));
    await waitFor(() => expect(picker(slot)).toHaveTextContent(providers[4].name));
    for (const index of roles.keys()) {
      const clear = within(picker(index)).queryByRole("button", { name: "제공인력 선택 해제" });
      expect(clear !== null).toBe(index === slot);
    }

    const reopened = await openRegistration();
    fireEvent.click(reopened.getByRole("button", { name: "제공인력 등록 취소" }));
    expect(screen.queryByRole("dialog", { name: "새 제공인력 등록" })).not.toBeInTheDocument();
    expect(picker(slot)).toHaveTextContent(providers[4].name);
  });

  it.each<Surface>(["panel", "dialog"])("omits the voucher capacity summary in the %s", async (surface) => {
    await open({ surface });
    await chooseGrade("B가2형", surface);
    select("태아 유형", "TWINS");
    if (surface === "panel") next();

    expect(screen.queryByText("B가2형 · 쌍생아 · 최대 2명 배정")).not.toBeInTheDocument();
  });

  it("keeps a saved read-only provider beyond the current capacity and hides an empty slot", async () => {
    alignAuth(secondBranch);
    await open({ surface: "dialog", client: {
      ...savedTwins,
      providers: [...savedTwins.providers!, { slot: 2, employeeId: providers[2].id }],
    } });

    const provider = screen.getByRole("textbox", { name: roles[2] });
    expect(provider).toBeDisabled();
    await waitFor(() => expect(provider).toHaveValue(providers[2].name));
    expect(screen.queryByText(roles[3], { exact: true })).not.toBeInTheDocument();
  });

  it("retains a provider field with a server message after lowering the voucher capacity", async () => {
    await open({ surface: "dialog" });
    await chooseGrade("C가2형", "dialog");
    select("태아 유형", "TRIPLETS");
    await selectProvider(0, providers[0]);
    await selectProvider(2, providers[2]);
    post.mockRejectedValueOnce(allocationConflict(["/providers/1/employeeId"]));
    click("생성");
    const message = "허용되지 않는 값이에요.";
    await waitFor(() => expect(screen.getByRole("combobox", { name: roles[2] })).toHaveAccessibleDescription(message));

    await chooseGrade("B가2형", "dialog");
    select("태아 유형", "TWINS");

    const provider = screen.getByRole("textbox", { name: roles[2] });
    expect(provider).toBeDisabled();
    expect(provider).toHaveAccessibleDescription(message);
    expect(screen.queryByText(roles[3], { exact: true })).not.toBeInTheDocument();
  });

  it("uses the section head and provider grid for record-owner controls", async () => {
    await open({ surface: "dialog", client: savedTwins });
    const base = "desktop_clients_form-dialog_section-employee_employee-grid_records";
    const heading = await screen.findByRole("heading", { name: "서비스 제공기록지 담당", level: 3 });
    expect(heading).toHaveAttribute("data-component", `${base}_head_title-row_title`);
    expect(heading.parentElement).toHaveAttribute("data-component", `${base}_head_title-row`);
    const head = heading.parentElement?.parentElement;
    expect(head).toHaveAttribute("data-component", `${base}_head`);
    expect(within(head!).getByText("아기별 제공기록지를 작성할 제공인력을 지정해 주세요."))
      .toHaveAttribute("data-component", `${base}_head_caption`);
    const grid = head?.nextElementSibling;
    expect(grid).toHaveAttribute("data-component", `${base}_grid`);
    expect(grid).toHaveClass("grid-cols-1", "sm:grid-cols-2", "gap-[calc(16px*var(--glint-ui-scale,1))]");
    const readOnlyRow = expectStackedRecordOwner("첫째 기록지", ownerInput("첫째 기록지"));
    expect(readOnlyRow?.parentElement).toBe(grid);
    const selectRow = expectStackedRecordOwner("둘째 기록지", ownerSelect("둘째 기록지"));
    expect(selectRow?.parentElement).toBe(grid);
    expect(selectRow).toHaveAttribute("data-component", `${base}_grid_baby-2`);
  });

  it("keeps a read-only record owner focusable and describes it with its row message", () => {
    const base = "desktop_clients_form-dialog_section-employee_employee-grid_records";
    const field = "baby-ordinal-1";
    render(
      <QueryClientProvider client={queries}>
        <ClientBabyRecordOwners
          base={base}
          idPrefix="records"
          locale="ko"
          rows={[{ field, providerSlot: 0 }]}
          providers={[{ slot: 0, employeeId: providers[0].id }]}
          knownEmployees={[providers[0]]}
          messages={{ [field]: { text: "담당자 확인이 필요해요." } }}
        />
      </QueryClientProvider>,
    );

    const owner = ownerInput("아기 기록지");
    expect(owner).toHaveAttribute("id", `records-${field}`);
    expect(owner).toHaveAttribute("data-component", `${base}_grid_baby-1_recipient-name`);
    expectStackedRecordOwner("아기 기록지", owner);
    expect(owner).toHaveAttribute("readonly");
    expect(owner).toHaveClass("bg-muted");
    expect(owner).toHaveValue("주 제공인력 · 김봄");
    owner.focus();
    expect(owner).toHaveFocus();
    expect(owner).toHaveAccessibleDescription("담당자 확인이 필요해요.");
  });

  it.each<Surface>(["panel", "dialog"])("registers B② severe singleton with secondary ownership through the %s", async (surface) => {
    await open({ surface });
    await chooseGrade("B가2형", surface);
    select("태아 유형", "SEVERE_SINGLETON");
    if (surface === "panel") next();
    expectInactiveSlots(2);
    expect(ownerSelect("아기 기록지")).toBeDisabled();
    expect(ownerSelect("아기 기록지").closest('[data-source-component="FormGrid"]'))
      .toHaveAttribute("data-component", expect.stringMatching(/_records_grid$/));
    expect(ownerSelect("아기 기록지")).toHaveValue("");
    await selectProvider(0, providers[0]);
    await selectProvider(1, providers[1]);
    expect(within(ownerSelect("아기 기록지")).getByRole("option", { name: "보조 제공인력 1 · 박여름" })).toHaveValue("1");
    select("아기 기록지 담당자", "1");
    expect(ownerSelect("아기 기록지")).toHaveValue("1");
    expect(screen.queryByText("둘째 기록지")).not.toBeInTheDocument();
    if (surface === "panel") {
      expect(screen.queryByRole("switch", { name: "메시지 자동 전송" })).not.toBeInTheDocument();
      next();
    }
    const automationSwitch = screen.getByRole("switch", { name: "메시지 자동 전송" });
    expect(automationSwitch).toBeChecked();
    fireEvent.click(automationSwitch);
    await waitFor(() => expect(screen.getByRole("button", { name: "생성" })).toBeEnabled());
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const body = post.mock.calls[0][1];
    expect(body).toMatchObject({
      type: "B가2형", voucherIssuanceYear: 2026, fetalType: "SEVERE_SINGLETON", babyCount: 1,
      applyMessageAutomation: false, smsAutomationEnabled: false,
      providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
      babyAssignments: [{ ordinal: 1, providerSlot: 1 }],
    });
    expect(body).not.toHaveProperty("legacyRecordBinding");
    expect(body).not.toHaveProperty("primaryEmployeeId");
    expect(body).not.toHaveProperty("secondaryEmployeeId");
  });

  it("shows the approved steps and preserves a B① twin draft with one provider through back, next and cancelled discard", async () => {
    await open();
    const stepLabels = screen.getAllByText(/^(이용자|바우처|제공인력|계약)\s+정보$/);
    expect(stepLabels.map((label) => label.textContent?.replace(/\s+/g, " "))).toEqual([
      "이용자 정보", "바우처 정보", "제공인력 정보", "계약 정보",
    ]);
    await chooseGrade("B가1형");
    next();
    expect(fetusSelect()).toHaveAttribute("aria-invalid", "true");
    select("태아 유형", "TWINS");
    next();
    expectInactiveSlots(1);
    await selectProvider(0, providers[0]);
    expect(ownerInput("첫째 기록지")).toHaveValue("주 제공인력 · 김봄");
    expect(ownerInput("둘째 기록지")).toHaveValue("주 제공인력 · 김봄");
    previous();
    previous();
    click("취소");
    const discard = screen.getByRole("dialog", { name: "작성 중인 고객 정보를 버리시겠습니까?" });
    fireEvent.click(within(discard).getByRole("button", { name: "취소" }));
    next();
    expect(fetusSelect()).toHaveValue("TWINS");
    next();
    expect(ownerInput("첫째 기록지")).toHaveValue("주 제공인력 · 김봄");
    expect(ownerInput("둘째 기록지")).toHaveValue("주 제공인력 · 김봄");
    next();
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({
      providers: [{ slot: 0, employeeId: 11 }],
      babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 0 }],
    });
  });

  it.each([
    ["A가1형", ["단태아"], "SINGLETON", 1, true],
    ["B가1형", ["중증 단태아", "쌍생아"], "SEVERE_SINGLETON", 1, true],
    ["C가1형", ["중증 쌍태아", "삼태아"], "SEVERE_TWINS", 2, true],
    ["C가2형", ["중증 쌍태아", "삼태아"], "TRIPLETS", 3, true],
  ] as const)("uses the shared fetal choices and staffing capacity for %s", async (code, labels, value, capacity, showsOwners) => {
    await open();
    await chooseGrade(code);
    expect(within(fetusSelect()).getAllByRole("option").filter((option) => (option as HTMLOptionElement).value)
      .map((option) => option.textContent)).toEqual(labels);
    if (code.startsWith("A")) {
      expect(fetusSelect()).toBeDisabled();
      expect(fetusSelect()).toHaveValue("SINGLETON");
    } else {
      select("태아 유형", value);
    }
    next();
    expectInactiveSlots(capacity);
    expect(screen.queryByRole("heading", { name: "서비스 제공기록지 담당" }) !== null).toBe(showsOwners);
  });

  it("accepts five D② babies, rejects an incomplete count, and excludes duplicate employees", async () => {
    await open();
    await chooseGrade("D가2형");
    expect(within(fetusSelect()).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["태아 유형 선택", "중증 삼태아 이상", "사태아 이상"]);
    select("태아 유형", "SEVERE_TRIPLETS_PLUS");
    expect(screen.getByRole("spinbutton", { name: "실제 아기 수" })).toHaveAttribute("min", "3");
    select("태아 유형", "QUADRUPLETS_PLUS");
    const count = screen.getByRole("spinbutton", { name: "실제 아기 수" });
    expect(count).toHaveAttribute("min", "4");
    next();
    expect(count).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(count, { target: { value: "5" } });
    next();
    expectInactiveSlots(4);
    await selectProvider(0, providers[0]);
    fireEvent.click(screen.getByRole("combobox", { name: roles[1] }));
    fireEvent.change(await screen.findByRole("combobox", { name: roles[1] + " 검색" }), { target: { value: "김봄" } });
    expect(screen.queryByRole("option", { name: /김봄/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: roles[1] }));
    for (const slot of [1, 2, 3]) await selectProvider(slot, providers[slot]);
    expect(screen.queryByRole("combobox", { name: "첫째 기록지 담당자" })).not.toBeInTheDocument();
    expect(ownerSelect("넷째 기록지")).toHaveValue("3");
    expect(ownerSelect("다섯째 기록지")).toHaveValue("0");
    select("다섯째 기록지 담당자", "2");
    next();
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({
      babyCount: 5,
      providers: providers.slice(0, 4).map(({ id }, slot) => ({ slot, employeeId: id })),
      babyAssignments: [0, 1, 2, 3, 2].map((providerSlot, index) => ({ ordinal: index + 1, providerSlot })),
    });
  });

  it("opens a booked twin case, confirms corrected dates, and saves both changes in exactly one PATCH", async () => {
    // Keep the service running to exercise the records question while it is active.
    jest.useFakeTimers({ now: new Date("2026-08-10T12:00:00+09:00"), doNotFake: [...FAKE_DATE_ONLY] });
    patch.mockImplementation(async (_url, body) => {
      const dto = body as UpdateClientDto;
      currentClient = {
        ...savedTwins,
        startDate: dto.startDate!,
        endDate: dto.endDate!,
        providers: dto.providers,
        babyAssignments: savedTwins.babies?.map((baby) => ({
          ...baby,
          providerSlot: dto.providers === undefined ? null
            : dto.babyAssignments.find(({ babyId }) => babyId === baby.babyId)?.providerSlot ?? null,
        })),
        allocationVersion: "fixture-version-2",
      };
      return { data: currentClient };
    });
    const before = (await api.get<Client>("/clients/523")).data;
    const onSuccess = jest.fn();
    const view = await open({ client: before, initialStep: 2, onSuccess });
    await selectProvider(0, providers[4]);
    expect(ownerSelect("둘째 기록지")).toHaveValue("0");
    select("둘째 기록지 담당자", "1");
    next();
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-08-04" } });
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-08-18"));
    click("저장");
    const records = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
    expect(screen.queryByRole("dialog", { name: "서비스 시작 후 변경" })).not.toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(within(records).getByRole("button", { name: "모두 옮기기" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("/clients/523", {
      startDate: "2026-08-04", endDate: "2026-08-18", duration: 10, expectedEndDate: "2026-08-14",
      startDateChangeMode: "MOVE", expectedAllocationVersion: "fixture-version-1",
      fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: 2026,
      providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 12 }],
      babyAssignments: [{ babyId: baby1.babyId, providerSlot: 0 }, { babyId: baby2.babyId, providerSlot: 1 }],
    });
    view.unmount();
    const after = (await api.get<Client>("/clients/523")).data;
    await open({ client: after, initialStep: 2 });
    expect(ownerSelect("둘째 기록지")).toHaveValue("1");
    await waitFor(() => expect(screen.getByRole("combobox", { name: roles[0] })).toHaveTextContent("한겨울"));
  });

  it.each(["확인", "취소"])("handles %s before the first PATCH for a running service without records", async (action) => {
    jest.useFakeTimers({ now: new Date("2026-08-10T12:00:00+09:00"), doNotFake: [...FAKE_DATE_ONLY] });
    recordedSessions = [];
    const onSuccess = jest.fn();
    await open({ client: savedTwins, initialStep: 2, onSuccess });
    await selectProvider(0, providers[4]);
    select("둘째 기록지 담당자", "1");
    next();
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-08-04" } });
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-08-18"));

    const confirmsPeriod = action === "확인";
    if (confirmsPeriod) select("종료일", "2026-08-19");
    click("저장");
    const title = confirmsPeriod ? "서비스 기간 확인" : "서비스 시작 후 변경";
    const confirmation = await screen.findByRole("dialog", { name: title });
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: action }));

    if (confirmsPeriod) {
      await waitFor(() => expect(onSuccess).toHaveBeenCalled());
      expect(patch).toHaveBeenCalledTimes(1);
      expect(patch).toHaveBeenCalledWith("/clients/523", expect.objectContaining({
        startDate: "2026-08-04", endDate: "2026-08-19", allowBusinessDayMismatch: true,
        startDateChangeMode: "CONFIRM_STARTED", expectedAllocationVersion: "fixture-version-1",
      }));
    } else {
      await waitFor(() => expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument());
      expect(patch).not.toHaveBeenCalled();
      expect(onSuccess).not.toHaveBeenCalled();
    }
    expect(screen.queryByRole("dialog", { name: "서비스 시작 후 변경" })).not.toBeInTheDocument();
  });

  it("skips 서비스 시작 후 변경 once the service has ended and asks only the records question", async () => {
    jest.useFakeTimers({ now: new Date("2026-08-20T12:00:00+09:00"), doNotFake: [...FAKE_DATE_ONLY] });
    const before = (await api.get<Client>("/clients/523")).data;
    const onSuccess = jest.fn();
    await open({ client: before, initialStep: 2, onSuccess });
    await selectProvider(0, providers[4]);
    select("둘째 기록지 담당자", "1");
    next();
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-08-04" } });
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-08-18"));
    click("저장");
    const records = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
    expect(screen.queryByRole("dialog", { name: "서비스 시작 후 변경" })).not.toBeInTheDocument();
    expect(within(records).getByRole("button", { name: "처음부터 시작" })).toBeEnabled();
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(within(records).getByRole("button", { name: "모두 옮기기" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0][1]).toMatchObject({ startDate: "2026-08-04", startDateChangeMode: "MOVE" });
  });

  it("asks the records question with only 모두 옮기기 for a finalized case before the one PATCH", async () => {
    const before = (await api.get<Client>("/clients/523")).data;
    const onSuccess = jest.fn();
    await open({ client: { ...before, serviceRecordFinalized: true }, initialStep: 2, onSuccess });
    await selectProvider(0, providers[4]);
    select("둘째 기록지 담당자", "1");
    next();
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-08-04" } });
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-08-18"));
    click("저장");
    const records = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
    expect(within(records).getByText(
      "이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?",
      { selector: "p:not(.sr-only)" },
    )).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "서비스 시작 후 변경" })).not.toBeInTheDocument();
    expect(within(records).getByRole("button", { name: "처음부터 시작" })).toBeDisabled();
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(within(records).getByRole("button", { name: "모두 옮기기" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0][1]).toMatchObject({ startDate: "2026-08-04", startDateChangeMode: "MOVE" });
  });

  it("retains explicit choices until valid and maps field errors to the correct submitted row and step", async () => {
    const client: Client = {
      ...savedTwins,
      providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
      babyAssignments: [{ ...baby1, providerSlot: 0 }, { ...baby2, providerSlot: 1 }],
    };
    const invalid = (pointer: string) => ({
      response: { status: 400, data: createProblemDetails({
        code: "VALIDATION_FAILED", status: 400, requestId: "req-fixture-allocation",
        errors: [{ pointer, code: "INVALID_VALUE", detail: "ignored" }],
      }) },
    });
    patch.mockRejectedValueOnce(invalid("/babyAssignments/1/providerSlot"))
      .mockRejectedValueOnce(invalid("/fetalType"));
    await open({ client, initialStep: 2 });
    fireEvent.click(within(screen.getByRole("combobox", { name: roles[1] }))
      .getByRole("button", { name: "제공인력 선택 해제" }));
    expect(await screen.findByText("담당 제공인력을 다시 선택해 주세요.")).toBeVisible();
    next();
    expect(ownerSelect("둘째 기록지")).toHaveValue("");
    select("둘째 기록지 담당자", "0");
    next();
    click("저장");
    expect(await screen.findByRole("combobox", { name: "둘째 기록지 담당자" })).toHaveAttribute("aria-invalid", "true");
    expect(ownerSelect("둘째 기록지")).toHaveValue("0");
    next();
    click("저장");
    expect(await screen.findByRole("combobox", { name: "태아 유형" })).toHaveAttribute("aria-invalid", "true");
    expect(fetusSelect()).toHaveValue("TWINS");
  });

  it("lets the first twin record replace the severe singleton's secondary owner with the primary owner", async () => {
    await open({
      client: {
        ...savedTwins,
        fetalType: "SEVERE_SINGLETON",
        babyCount: 1,
        babies: [baby1],
        babyAssignments: [{ ...baby1, providerSlot: 1 }],
      },
      initialStep: 1,
    });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    next();

    const firstOwner = ownerSelect("첫째 기록지");
    expect(firstOwner).toBeEnabled();
    expect(firstOwner).toHaveValue("");
    expect(firstOwner).toHaveAccessibleDescription("담당 제공인력을 다시 선택해 주세요.");
    expect(within(firstOwner).queryByRole("option", { name: /박여름/ })).not.toBeInTheDocument();
    next();
    expect(firstOwner).toBeVisible();

    select("첫째 기록지 담당자", "0");
    expect(firstOwner).not.toBeInTheDocument();
    expect(ownerInput("첫째 기록지")).toHaveValue("주 제공인력 · 김봄");
    next();
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({
      fetalType: "TWINS",
      babyCount: 2,
      expectedAllocationVersion: "fixture-version-1",
      babyAssignments: [{ babyId: baby1.babyId, providerSlot: 0 }, { ordinal: 5, providerSlot: 1 }],
    });
  });

  it("keeps given baby IDs and adds the new child after the historical maximum when the grade changes", async () => {
    await open({ client: savedTwins, initialStep: 1 });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("바우처 유형", "C가2형");
    await within(fetusSelect()).findByRole("option", { name: "삼태아" });
    expect(fetusSelect()).toHaveValue("");
    select("태아 유형", "TRIPLETS");
    next();
    expectInactiveSlots(3);
    await selectProvider(2, providers[2]);
    expect(ownerSelect("둘째 기록지")).toHaveValue("0");
    expect(ownerSelect("셋째 기록지")).toHaveValue("2");
    next();
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({
      type: "C가2형", expectedAllocationVersion: "fixture-version-1",
      babyAssignments: [
        { babyId: baby1.babyId, providerSlot: 0 },
        { babyId: baby2.babyId, providerSlot: 0 },
        { ordinal: 5, providerSlot: 2 },
      ],
    });
  });

  it("asks before reducing saved children and displays an authored-removal conflict on the voucher step", async () => {
    patch.mockRejectedValueOnce({
      response: { status: 409, data: createProblemDetails({
        code: "REQUEST_CONFLICT", requestId: "req-authored-removal",
        errors: [{ pointer: "/babyCount", code: "INVALID_VALUE", detail: "ignored" }],
      }) },
    });
    await open({ client: savedTwins, initialStep: 1 });
    select("바우처 유형", "A가1형");
    await within(fetusSelect()).findByRole("option", { name: "단태아" });
    next();
    expectInactiveSlots(1);
    next();
    click("저장");
    const modal = await screen.findByRole("dialog", { name: "아기 수 변경 확인" });
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(within(modal).getByRole("button", { name: "확인" }));
    await waitFor(() => expect(fetusSelect()).toHaveAttribute("aria-invalid", "true"));
    expect(screen.getByText("요청 ID: req-authored-removal")).toBeVisible();
    expect(patch.mock.calls[0][1]).toMatchObject({
      providers: [{ slot: 0, employeeId: 11 }],
      babyAssignments: [{ babyId: baby1.babyId, providerSlot: 0 }],
    });
  });

  it("matches record-owner names by active baby ID using one client overview", async () => {
    const defaultGet = get.getMockImplementation();
    get.mockImplementation((url, config) => url === legacyOverviewUrl
      ? Promise.resolve({ data: { assignments: [], cases: [
        { caseId: secondCaseId, babyId: baby2.babyId, rank: 2, babyCount: 2, babyName: " 이애기 ", retired: false },
        { caseId: firstCaseId, babyId: baby1.babyId, rank: 1, babyCount: 2, babyName: "이아기", retired: false },
        { caseId: "retired-case", babyId: baby2.babyId, rank: 2, babyCount: 2, babyName: "보관이름", retired: true },
      ] } })
      : defaultGet!(url, config));

    await open({ client: savedTwins, initialStep: 2 });
    await screen.findByText("둘째(이애기) 기록지");
    expect(ownerInput("첫째(이아기) 기록지")).toHaveAttribute("id", expect.stringContaining(baby1.babyId));
    expect(ownerSelect("둘째(이애기) 기록지")).toHaveAttribute("id", expect.stringContaining(baby2.babyId));
    expect(screen.queryByText(/보관이름/)).not.toBeInTheDocument();
    expect(get.mock.calls.filter(([url]) => url === legacyOverviewUrl)).toHaveLength(1);
    expect(patch).not.toHaveBeenCalled();
  });

  it("sends one legacy PATCH containing only the changed address for a confirmed twin client", async () => {
    const onSuccess = jest.fn();
    await open({ client: savedTwins, onSuccess });
    const address = "인천광역시 동구";
    fireEvent.change(screen.getByLabelText(/^주소/), { target: { value: address } });
    next();
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    expect(fetusSelect()).toHaveValue("TWINS");
    next();
    next();
    click("저장");
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls).toStrictEqual([["/clients/523", { address }]]);
  });

  it("terminated household retains historical staff without sending an allocation edit", async () => {
    const primaryEmployee = { id: 31, name: "과거 주 제공인력" };
    const secondaryEmployee = { id: 32, name: "과거 보조 제공인력" };
    const babies = [baby1, baby2,
      { babyId: "9c97b596-1e5e-43f8-88ff-657b46bddb33", ordinal: 4 },
      { babyId: "c97cd694-2203-4aa8-86e8-dee52dd40666", ordinal: 5 },
    ];
    const address = "인천광역시 동구";
    await open({ client: {
      ...savedTwins, type: "D가2형", serviceStatus: "terminated", fetalType: "QUADRUPLETS_PLUS",
      babyCount: babies.length, babies, historicalMaxOrdinal: 5, primaryEmployee, secondaryEmployee, providers: [],
      babyAssignments: babies.map((baby) => ({ ...baby, providerSlot: null })),
    } });

    fireEvent.change(screen.getByLabelText(/^주소/), { target: { value: address } });
    next();
    await within(fetusSelect()).findByRole("option", { name: "사태아 이상" });
    next();
    expect(screen.getByRole("textbox", { name: roles[0] })).toHaveValue(primaryEmployee.name);
    expect(screen.getByRole("textbox", { name: roles[1] })).toHaveValue(secondaryEmployee.name);
    for (const label of roles.slice(2)) {
      const field = screen.getByRole("combobox", { name: label });
      expect(within(field).queryByRole("button", { name: "제공인력 선택 해제" })).not.toBeInTheDocument();
    }
    const owners = screen.getByRole("heading", { name: "서비스 제공기록지 담당" }).closest("section")!;
    expect(within(owners).getAllByDisplayValue("미배정")).toHaveLength(babies.length);
    expect(within(owners).queryByRole("button", { name: "담당 변경" })).not.toBeInTheDocument();
    next();
    click("저장");

    await waitFor(() => expect(patch.mock.calls).toStrictEqual([["/clients/523", { address }]]));
  });

  it("active empty staff projection does not resurrect a historical employee", async () => {
    const address = "인천광역시 동구";
    await open({ surface: "dialog", client: {
      ...savedTwins, providers: [],
      babyAssignments: [{ ...baby1, providerSlot: null }, { ...baby2, providerSlot: null }],
    } });

    for (const [slot, employee] of providers.slice(0, 2).entries()) {
      const field = screen.getByRole("combobox", { name: roles[slot] });
      expect(field).not.toHaveTextContent(employee.name);
      expect(within(field).queryByRole("button", { name: "제공인력 선택 해제" })).not.toBeInTheDocument();
    }
    fireEvent.change(screen.getByLabelText(/^주소/), { target: { value: address } });
    click("저장");

    await waitFor(() => expect(patch.mock.calls).toStrictEqual([["/clients/523", { address }]]));
  });

  it("displays a historical secondary employee without enabling a disabled slot", async () => {
    await open({ surface: "dialog", client: {
      ...savedTwins, type: "B가1형", serviceStatus: "terminated", providers: [], babyAssignments: [],
    } });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });

    const secondary = screen.getByRole("textbox", { name: roles[1] });
    expect(secondary).toBeDisabled();
    expect(secondary).toHaveValue(providers[1].name);
    for (const label of roles.slice(2)) {
      expect(screen.queryByText(label, { exact: true })).not.toBeInTheDocument();
    }
  });

  it("uses the explicit provider projection for a terminated customer when it has current staff", async () => {
    await open({ surface: "dialog", client: {
      ...savedTwins, serviceStatus: "terminated", providers: [{ slot: 0, employeeId: providers[4].id }],
    } });

    expect(await screen.findByRole("combobox", { name: roles[0] })).toHaveTextContent(providers[4].name);
    expect(screen.getByRole("combobox", { name: roles[1] })).not.toHaveTextContent(providers[1].name);
  });

  it("keeps legacy B–D confirmation pending and sends only an unrelated partial edit", async () => {
    await open({ client: {
      ...savedTwins, type: "D가2형", fetalConfirmation: "UNCONFIRMED", fetalType: null,
      babyCount: null, babies: [], babyAssignments: [], providers: undefined, historicalMaxOrdinal: 0,
    } });
    fireEvent.change(screen.getByLabelText(/^주소/), { target: { value: "인천광역시 동구" } });
    next();
    await within(fetusSelect()).findByRole("option", { name: "사태아 이상" });
    expect(fetusSelect()).toHaveValue("");
    next();
    await waitFor(() => expect(screen.getByRole("combobox", { name: roles[0] })).toHaveTextContent(providers[0].name));
    expect(screen.getByRole("combobox", { name: roles[1] })).toHaveTextContent(providers[1].name);
    expect(screen.queryByRole("heading", { name: "서비스 제공기록지 담당" })).not.toBeInTheDocument();
    next();
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/clients/523", { address: "인천광역시 동구" }));
    expect(get).not.toHaveBeenCalledWith("/admin/service-records/client/523");
  });

  it("requires explicit confirmation of the only primary-owned baby on the normal edit panel", async () => {
    legacyCaseId = firstCaseId;
    await open({ client: unconfirmedTwins, initialStep: 1 });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    next();

    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });
    expect(choice).toHaveValue("");
    expect(within(choice).getByRole("option", { name: "첫째 기록지 · 주 제공인력" })).toHaveValue("1");
    expect(within(choice).queryByRole("option", { name: /둘째/ })).not.toBeInTheDocument();
    expect(within(choice).queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument();
    next();
    expect(choice).toHaveFocus();
    expect(patch).not.toHaveBeenCalled();

    select(legacyBabyLabel, "1");
    next();
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/clients/523", {
      fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: year,
      expectedAllocationVersion: unconfirmedTwins.allocationVersion,
      providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
      babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 1 }],
      legacyRecordBinding: { caseId: firstCaseId, babyOrdinal: 1 },
    });
    expect(post).not.toHaveBeenCalled();
  });

  it("offers the second baby when owned by the continuing primary and clears an invalidated choice", async () => {
    legacyCaseId = firstCaseId;
    await open({ surface: "dialog", client: { ...unconfirmedTwins, historicalMaxOrdinal: 4 } });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });

    select("둘째 기록지 담당자", "0");
    expect(within(choice).getByRole("option", { name: "둘째 기록지 · 주 제공인력" })).toHaveValue("6");
    select(legacyBabyLabel, "6");
    select("둘째 기록지 담당자", "1");
    expect(choice).toHaveValue("");
    select("둘째 기록지 담당자", "0");
    expect(choice).toHaveValue("");
    click("저장");
    expect(patch).not.toHaveBeenCalled();

    select(legacyBabyLabel, "6");
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({
      babyAssignments: [{ ordinal: 5, providerSlot: 0 }, { ordinal: 6, providerSlot: 0 }],
      legacyRecordBinding: { caseId: firstCaseId, babyOrdinal: 6 },
    });
    expect(post).not.toHaveBeenCalled();
  });

  it("blocks the allocation when the primary caregiver no longer continues", async () => {
    legacyCaseId = firstCaseId;
    await open({ surface: "dialog", client: unconfirmedTwins });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    const primary = screen.getByRole("combobox", { name: roles[0] });
    fireEvent.click(within(primary).getByRole("button", { name: "제공인력 선택 해제" }));
    expect(screen.getByText(/지금의 주 제공인력을 아기 한 명 이상에게 배정/)).toBeVisible();
    click("저장");
    expect(patch).not.toHaveBeenCalled();

    await selectProvider(0, providers[2]);
    expect(screen.queryByRole("combobox", { name: legacyBabyLabel })).not.toBeInTheDocument();
    expect(screen.getByText(/지금의 주 제공인력을 아기 한 명 이상에게 배정/)).toBeInTheDocument();
    click("저장");
    expect(patch).not.toHaveBeenCalled();
  });

  it("lets branch staff save an allocation without reading or claiming the signed record", async () => {
    alignAuth(firstBranch, originalUserId, "staff");
    await draftFirstTwinAllocation();

    await expectOrdinaryTwinSave();
    expect(get.mock.calls.some(([url]) => url.startsWith(legacyOverviewUrl))).toBe(false);
  });

  it("lets a manager save when a former caregiver signed the record", async () => {
    signedBy = providers[2].id;
    await draftFirstTwinAllocation();

    expect(await screen.findByText(/기존 제공기록지 링크가 새 아기 기록지에 연결되지 않아요/)).toBeVisible();
    expect(screen.queryByText(/지금의 주 제공인력을 아기 한 명 이상에게 배정/)).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: legacyBabyLabel })).not.toBeInTheDocument();
    await selectProvider(1, providers[3]);
    await expectOrdinaryTwinSave();
    expect(patch.mock.calls[0][1]).toMatchObject({ providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 14 }] });
  });

  it("requires binding a fully signed ready record even when the ordinary link action is unavailable", async () => {
    legacyStatus = "READY_TO_FINALIZE";
    await draftFirstTwinAllocation();

    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });
    click("저장");
    expect(choice).toHaveFocus();
    expect(patch).not.toHaveBeenCalled();
    select(legacyBabyLabel, "1");
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({ legacyRecordBinding: { caseId: firstCaseId, babyOrdinal: 1 } });
  });

  it.each(["FINALIZING", "FINALIZED"])("saves without binding a %s record", async (status) => {
    legacyStatus = status;
    await draftFirstTwinAllocation();
    await waitFor(() => expect(get).toHaveBeenCalledWith(legacyOverviewUrl));
    await waitFor(() => expect(screen.queryByRole("status", { name: "기존 제공기록지 확인 중" })).not.toBeInTheDocument());

    await expectOrdinaryTwinSave();
    expect(get).not.toHaveBeenCalledWith(legacyEditorUrl, expect.anything());
  });

  it("does not start the protected read after the branch role changes during the overview read", async () => {
    const defaultGet = get.getMockImplementation()!;
    let finishOverview!: (value: { data: ReturnType<typeof legacyOverview> }) => void;
    get.mockImplementation((url, config) => url === legacyOverviewUrl
      ? new Promise((resolve) => { finishOverview = resolve; })
      : defaultGet(url, config));
    await draftFirstTwinAllocation();
    await waitFor(() => expect(finishOverview).toBeDefined());

    await act(async () => {
      alignAuth(firstBranch, originalUserId, "staff");
      finishOverview({ data: legacyOverview(firstCaseId) });
    });
    await expectOrdinaryTwinSave();
    expect(get).not.toHaveBeenCalledWith(legacyEditorUrl, expect.anything());
  });

  it("discards the choice and pending PATCH when management rights are lost during save", async () => {
    await draftFirstTwinAllocation();
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    select(legacyBabyLabel, "1");
    const defaultGet = get.getMockImplementation()!;
    let finishEditor!: (value: { data: ReturnType<typeof legacyOverview> }) => void;
    get.mockImplementation((url, config) => url === legacyEditorUrl
      ? new Promise((resolve) => { finishEditor = resolve; })
      : defaultGet(url, config));
    click("저장");
    await waitFor(() => expect(finishEditor).toBeDefined());
    await act(async () => {
      // Both role changes can arrive before React commits another render.
      alignAuth(firstBranch, originalUserId, "staff");
      alignAuth(firstBranch);
      get.mockImplementation(defaultGet);
      finishEditor({ data: legacyOverview(firstCaseId) });
    });
    expect(patch).not.toHaveBeenCalled();

    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });
    expect(choice).toHaveValue("");
    click("저장");
    expect(choice).toHaveFocus();
    expect(patch).not.toHaveBeenCalled();

    await act(async () => alignAuth(firstBranch, originalUserId, "staff"));
    await expectOrdinaryTwinSave();
  });

  it("stops a pending ordinary save when the branch user gains management rights", async () => {
    alignAuth(firstBranch, originalUserId, "staff");
    const calendar = defaultCalendar().calendar;
    let finishRefresh!: (result: RefreshForSaveResult) => void;
    const refreshForSave = () => new Promise<RefreshForSaveResult>((resolve) => { finishRefresh = resolve; });
    calendarHook.mockReturnValue({ ...defaultCalendar(), refreshForSave });
    await draftFirstTwinAllocation();

    click("저장");
    await act(async () => {
      alignAuth(firstBranch);
      finishRefresh({ ok: true, changed: false, calendar });
    });
    expect(await screen.findByRole("combobox", { name: legacyBabyLabel })).toHaveValue("");
    expect(patch).not.toHaveBeenCalled();
  });

  it("focuses the pending check, then offers retry when the protected read fails", async () => {
    const defaultGet = get.getMockImplementation()!;
    let failEditor!: (cause: Error) => void;
    get.mockImplementation((url, config) => url === legacyEditorUrl
      ? new Promise((_resolve, reject) => { failEditor = reject; })
      : defaultGet(url, config));
    await draftFirstTwinAllocation();
    const loading = await screen.findByRole("status", { name: "기존 제공기록지 확인 중" });
    await waitFor(() => expect(failEditor).toBeDefined());
    click("저장");
    expect(loading.closest("[data-slot=legacy-record]")).toHaveFocus();
    expect(patch).not.toHaveBeenCalled();

    await act(async () => failEditor(new Error("Temporary read failure")));
    const retry = await screen.findByRole("button", { name: "다시 확인" });
    click("저장");
    expect(retry).toHaveFocus();
    expect(patch).not.toHaveBeenCalled();

    get.mockImplementation(defaultGet);
    fireEvent.click(retry);
    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });
    expect(choice).toHaveValue("");
    select(legacyBabyLabel, "1");
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({ legacyRecordBinding: { caseId: firstCaseId, babyOrdinal: 1 } });
  });

  it.each(["overview record", "editor sessions", "editor owner"])("requires a retry when the candidate is missing its %s", async (missing) => {
    const defaultGet = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
      const data = legacyOverview(firstCaseId);
      if (missing === "overview record" && url === legacyOverviewUrl) {
        return { data: { ...data, record: null } };
      }
      if (missing === "editor sessions" && url === legacyEditorUrl) {
        return { data: { ...data, record: { ...data.record, sessions: [] } } };
      }
      if (missing === "editor owner" && url === legacyEditorUrl) {
        return { data: { ...data, legacyLinkAssignment: undefined } };
      }
      return defaultGet(url, config);
    });
    await draftFirstTwinAllocation();

    const retry = await screen.findByRole("button", { name: "다시 확인" });
    click("저장");
    expect(retry).toHaveFocus();
    expect(patch).not.toHaveBeenCalled();
  });

  it("blocks changes to the secondary provider or service days while linking", async () => {
    await draftFirstTwinAllocation();
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    await selectProvider(1, providers[2]);
    const warning = screen.getByText(/보조 제공인력을 유지/);
    click("저장");
    expect(warning).toHaveFocus();
    expect(patch).not.toHaveBeenCalled();

    await selectProvider(1, providers[1]);
    select(legacyBabyLabel, "1");
    fireEvent.click(screen.getByRole("switch", { name: "토요일" }));
    click("저장");
    expect(await screen.findByText(/서비스 기간, 상태, 서비스 요일을 유지/)).toBeVisible();
    expect(patch).not.toHaveBeenCalled();
  });

  it("returns to the provider step and focuses the baby selector after a binding conflict", async () => {
    patch.mockRejectedValueOnce(allocationConflict(["/legacyRecordBinding"]));
    legacyCaseId = firstCaseId;
    await open({ client: unconfirmedTwins, initialStep: 1 });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    next();
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    select(legacyBabyLabel, "1");
    next();
    click("저장");

    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });
    await waitFor(() => expect(choice).toHaveFocus());
    expect(choice).toHaveAccessibleDescription(`허용되지 않는 값이에요. ${legacyOptOutGuidance}`);
    expect(choice).toHaveValue("1");
    expect(patch).toHaveBeenCalledTimes(1);

    next();
    click("저장");
    await waitFor(() => expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument());
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[1][1]).toEqual(patch.mock.calls[0][1]);
    expect(patch.mock.calls[1][1]).toMatchObject({ legacyRecordBinding: firstBabyBinding });
  });

  it("saves the ordinary allocation only after the manager chooses the warning-backed opt-out and saves separately", async () => {
    await draftFirstTwinAllocation();
    const option = await rejectFirstBabyBinding();
    const choice = screen.getByRole("combobox", { name: legacyBabyLabel });
    expect(option.selected).toBe(false);
    expect(choice).toHaveValue("1");
    expect(patch).toHaveBeenCalledTimes(1);
    expect(screen.getByText(legacyOptOutGuidance)).toBeVisible();
    expect(patch.mock.calls[0][1]).toMatchObject({ legacyRecordBinding: firstBabyBinding });

    select(legacyBabyLabel, option.value);
    expect(choice).toHaveValue(option.value);
    expect(choice).toHaveAccessibleDescription(legacyOptOutGuidance);
    expect(patch).toHaveBeenCalledTimes(1);

    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    const [failedPatch, ordinaryPatch] = patch.mock.invocationCallOrder;
    expect(get.mock.calls.some(([url], index) => {
      const read = get.mock.invocationCallOrder[index];
      return url === legacyEditorUrl && read > failedPatch && read < ordinaryPatch;
    })).toBe(true);
    expect(patch).toHaveBeenLastCalledWith("/clients/523", {
      fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: year,
      expectedAllocationVersion: unconfirmedTwins.allocationVersion,
      providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }],
      babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 1 }],
    });
  });

  it.each([
    ["a generic conflict", allocationConflict([])],
    ["stale allocation", allocationConflict(["/legacyRecordBinding", "/expectedAllocationVersion"])],
    ["an unverified conflict", { response: { status: 409, data: { errors: [{ pointer: "/legacyRecordBinding" }] } } }],
    ["a timeout", { code: "ECONNABORTED" }],
    ["an unknown binding outcome", allocationConflict(["/legacyRecordBinding"], "UNKNOWN")],
    ["a partially applied binding", allocationConflict(["/legacyRecordBinding"], "PARTIALLY_APPLIED")],
  ])("does not offer opt-out after %s", async (_scenario, failure) => {
    patch.mockRejectedValueOnce(failure);
    await draftFirstTwinAllocation();
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    select(legacyBabyLabel, "1");
    click("저장");

    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(screen.queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0][1]).toMatchObject({ legacyRecordBinding: firstBabyBinding });
  });

  it("clears selected opt-out when the draft changes even if the original values are restored", async () => {
    await draftFirstTwinAllocation();
    select(legacyBabyLabel, (await rejectFirstBabyBinding()).value);
    const address = screen.getByLabelText(/^주소/);
    fireEvent.change(address, { target: { value: "인천광역시 동구" } });
    fireEvent.change(address, { target: { value: unconfirmedTwins.address } });

    expect(screen.queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument();
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1][1]).toMatchObject({ legacyRecordBinding: firstBabyBinding });
  });

  it("requires a fresh rejection when the manager picks a different baby to link", async () => {
    await draftFirstTwinAllocation();
    select("둘째 기록지 담당자", "0");
    await rejectFirstBabyBinding();
    select(legacyBabyLabel, "2");
    expect(screen.queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument();

    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1][1]).toMatchObject({ legacyRecordBinding: { caseId: firstCaseId, babyOrdinal: 2 } });
  });

  it("ignores a late binding rejection after management rights change", async () => {
    let rejectPatch!: (cause: unknown) => void;
    patch.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPatch = reject; }));
    await draftFirstTwinAllocation();
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    select(legacyBabyLabel, "1");
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));

    await act(async () => {
      alignAuth(firstBranch, originalUserId, "staff");
      alignAuth(firstBranch);
      rejectPatch(allocationConflict(["/legacyRecordBinding"]));
    });
    expect(await screen.findByRole("combobox", { name: legacyBabyLabel })).toHaveValue("");
    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(screen.queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it.each(["client", "branch", "role"])("clears selected opt-out after a %s change", async (change) => {
    legacyCaseId = firstCaseId;
    const view = await open({ surface: "dialog", client: unconfirmedTwins });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    select(legacyBabyLabel, (await rejectFirstBabyBinding()).value);

    if (change === "client") {
      view.rerender(<QueryClientProvider client={queries}>
        <FormFixture surface="dialog" client={{ ...savedTwins, id: 524 }} />
      </QueryClientProvider>);
    } else if (change === "branch") {
      await act(async () => selectScopedBranch(secondBranch));
    } else {
      await act(async () => alignAuth(firstBranch, originalUserId, "staff"));
      await act(async () => alignAuth(firstBranch));
      expect(await screen.findByRole("combobox", { name: legacyBabyLabel })).toHaveValue("");
    }
    expect(screen.queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument();
    if (change !== "client") click("저장");
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it.each(["changed record", "failed read"])("does not send the opt-out when the final check finds a %s", async (change) => {
    await draftFirstTwinAllocation();
    select(legacyBabyLabel, (await rejectFirstBabyBinding()).value);
    if (change === "changed record") legacyCaseId = secondCaseId;
    else get.mockRejectedValueOnce(new Error("Temporary read failure"));

    click("저장");
    await screen.findByText(/기존 제공기록지나 배정이 바뀌었어요/);
    expect(screen.queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(1);

    if (change === "failed read") click("다시 확인");
    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });
    expect(choice).toHaveValue("");
    click("저장");
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a stale allocation response", allocationConflict(["/expectedAllocationVersion"])],
    ["a rejected ordinary PATCH", allocationConflict(["/legacyRecordBinding"])],
    ["an uncertain ordinary PATCH", { code: "ECONNABORTED" }],
  ])("revokes the opt-out after %s", async (_scenario, failure) => {
    await draftFirstTwinAllocation();
    select(legacyBabyLabel, (await rejectFirstBabyBinding()).value);
    patch.mockRejectedValueOnce(failure);
    click("저장");

    await waitFor(() => expect(screen.queryByRole("option", { name: legacyOptOutLabel })).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: legacyBabyLabel })).toHaveValue("1");
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[1][1]).not.toHaveProperty("legacyRecordBinding");
  });

  it("reads the case again before saving and requires a new choice after the record changes", async () => {
    legacyCaseId = firstCaseId;
    await open({ surface: "dialog", client: unconfirmedTwins });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    const choice = await screen.findByRole("combobox", { name: legacyBabyLabel });
    select(legacyBabyLabel, "1");
    legacyCaseId = secondCaseId;
    click("저장");
    await screen.findByText(/기존 제공기록지나 배정이 바뀌었어요/);
    expect(choice).toHaveValue("");
    expect(patch).not.toHaveBeenCalled();

    select(legacyBabyLabel, "1");
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({
      legacyRecordBinding: { caseId: secondCaseId, babyOrdinal: 1 },
    });
  });

  it("does not submit a pending binding after switching customers during the final read", async () => {
    legacyCaseId = firstCaseId;
    const view = await open({ surface: "dialog", client: unconfirmedTwins });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    await screen.findByRole("combobox", { name: legacyBabyLabel });
    select(legacyBabyLabel, "1");

    let finishRead!: (value: { data: ReturnType<typeof legacyOverview> }) => void;
    get.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    click("저장");
    await waitFor(() => expect(finishRead).toBeDefined());
    expect(screen.getByRole("combobox", { name: legacyBabyLabel })).toBeDisabled();

    view.rerender(<QueryClientProvider client={queries}>
      <FormFixture surface="dialog" client={{ ...savedTwins, id: 524 }} />
    </QueryClientProvider>);
    await act(async () => finishRead({ data: legacyOverview(firstCaseId) }));
    expect(screen.queryByRole("combobox", { name: legacyBabyLabel })).not.toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("confirms an ordinary first allocation without binding a locked day that lacks a signature", async () => {
    legacyCaseId = firstCaseId;
    isLegacySigned = false;
    await open({ surface: "dialog", client: unconfirmedTwins });
    await within(fetusSelect()).findByRole("option", { name: "쌍생아" });
    select("태아 유형", "TWINS");
    await waitFor(() => expect(get).toHaveBeenCalledWith(
      `/admin/service-records/client/523/editor?caseId=${firstCaseId}`, expect.anything(),
    ));
    expect(screen.queryByRole("combobox", { name: legacyBabyLabel })).not.toBeInTheDocument();
    click("저장");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0][1]).toMatchObject({ fetalType: "TWINS", babyCount: 2 });
    expect(patch.mock.calls[0][1]).not.toHaveProperty("legacyRecordBinding");
  });

  it("keeps an unconnected regional registration on the existing no-voucher payload", async () => {
    await open();
    await screen.findByRole("option", { name: "인천" });
    select("관할 지역", "Incheon");
    await waitFor(() => expect(screen.getByRole("button", { name: "다음" })).toBeEnabled());
    next();
    expect(screen.queryByLabelText("태아 유형")).not.toBeInTheDocument();
    next();
    expectInactiveSlots(2);
    next();
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const body = post.mock.calls[0][1];
    expect(body).toMatchObject({ voucherClient: false, type: null, areaId: "Incheon", primaryEmployeeId: null });
    expect(body).not.toHaveProperty("providers");
  });

  it.each([false, undefined])("registers A singleton with the full payload when the old setting is %s", async (setting) => {
    retiredSetting = setting;
    selectScopedBranch(secondBranch);
    await open();
    await chooseGrade("A가1형");
    expect(fetusSelect()).toBeDisabled();
    expect(fetusSelect()).toHaveValue("SINGLETON");
    next();
    expectInactiveSlots(1);
    expect(ownerInput("아기 기록지")).toHaveValue("미배정");
    await selectProvider(0, providers[0]);
    expect(ownerInput("아기 기록지")).toHaveValue("주 제공인력 · 김봄");
    next();
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledWith("/clients", expect.objectContaining({
      voucherClient: true, type: "A가1형", fetalType: "SINGLETON", babyCount: 1, voucherIssuanceYear: year,
      providers: [{ slot: 0, employeeId: 11 }],
      babyAssignments: [{ ordinal: 1, providerSlot: 0 }],
    })));
    expect(get.mock.calls.map(([url]) => url)).not.toContain("/clients/baby-record-capability");
  });

  it.each([
    ["A가1형", "SINGLETON", 1],
    ["B가1형", "SEVERE_SINGLETON", 1],
    ["C가1형", "SEVERE_TWINS", 2],
    ["D가1형", "SEVERE_TRIPLETS_PLUS", 3],
  ] as const)("registers %s in an authenticated branch without selection cookies", async (grade, fetalType, count) => {
    clearBranchSelection();
    queries.setQueryData(employeeQueryKeys.lists(), [{ ...providers[0], name: "다른 지점 제공인력" }]);
    await open();
    await chooseGrade(grade);
    if (fetalType !== "SINGLETON") select("태아 유형", fetalType);
    if (fetalType === "SEVERE_TRIPLETS_PLUS") {
      fireEvent.change(screen.getByRole("spinbutton", { name: "실제 아기 수" }), { target: { value: String(count) } });
    }
    next();
    const owners = screen.getByRole("heading", { name: "서비스 제공기록지 담당" }).closest("section")!;
    await selectProvider(0, providers[0]);
    expect(within(owners).getAllByDisplayValue("주 제공인력 · 김봄")).toHaveLength(count);
    next();
    await waitFor(() => expect(screen.getByRole("button", { name: "생성" })).toBeEnabled());
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const headers = { [REGISTRATION_BRANCH_HEADER]: firstBranch, [REGISTRATION_USER_HEADER]: originalUserId };
    expect(get).toHaveBeenCalledWith("/employees", { headers });
    expect(get.mock.calls.filter(([url]) => url === "/employees").every(([, config]) => config?.headers != null)).toBe(true);
    expect(post).toHaveBeenCalledWith("/clients", expect.objectContaining({
      type: grade, fetalType, babyCount: count,
      providers: [{ slot: 0, employeeId: 11 }],
      babyAssignments: Array.from({ length: count }, (_, index) => ({ ordinal: index + 1, providerSlot: 0 })),
    }), { headers });
    expect(document.cookie).not.toMatch(/selected_(branch|organization)_id/);
  });

  it.each(["an empty auth query", "matching invalidated auth"])("binds the open registration after %s resolves", async (initialAuth) => {
    clearBranchSelection();
    if (initialAuth === "an empty auth query") {
      queries.removeQueries({ queryKey: AUTH_USER_QUERY_KEY });
    } else {
      await queries.invalidateQueries({ queryKey: AUTH_USER_QUERY_KEY, refetchType: "none" });
    }
    await open();
    next();
    fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
    select("바우처 유형", "A가1형");
    expect(screen.queryByLabelText("태아 유형")).not.toBeInTheDocument();

    await act(async () => alignAuth(firstBranch));
    await within(fetusSelect()).findByRole("option", { name: "단태아" });
    expect(fetusSelect()).toHaveValue("SINGLETON");
    next();
    await selectProvider(0, providers[0]);
    next();
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith("/clients", expect.objectContaining({ name: basicInfo.name }), {
      headers: { [REGISTRATION_BRANCH_HEADER]: firstBranch, [REGISTRATION_USER_HEADER]: originalUserId },
    });
  });

  it.each(replacementIdentities.flatMap((identity) => [
    { ...identity, revalidation: "invalidated" },
    { ...identity, revalidation: "fetching" },
  ]))("requires reopening a cookieless form opened with $revalidation auth when $change", async ({ branchId, userId, revalidation }) => {
    clearBranchSelection();
    if (revalidation === "invalidated") {
      await queries.invalidateQueries({ queryKey: AUTH_USER_QUERY_KEY, refetchType: "none" });
    }
    let resolveAuth!: (user: AuthUser) => void;
    const authRequest = revalidation === "fetching" ? queries.fetchQuery({
      queryKey: AUTH_USER_QUERY_KEY,
      queryFn: () => new Promise<AuthUser>((resolve) => { resolveAuth = resolve; }),
    }) : undefined;
    const view = await open({ surface: "dialog" });
    const submit = screen.getByRole("button", { name: "생성" });
    expect(submit).toBeDisabled();

    await act(async () => {
      if (authRequest) {
        resolveAuth({ id: userId, name: "QA", branchId, branchRole: "manager" });
        await authRequest;
      } else {
        alignAuth(branchId, userId);
      }
    });
    await act(async () => { fireEvent.click(submit); });
    expect(post).not.toHaveBeenCalled();
    expect(submit).toBeDisabled();
    const reopenMessage = "선택한 지점이 바뀌었어요. 현재 지점에서 저장하려면 이 창을 닫고 다시 열어 주세요.";
    expect(screen.getByText(reopenMessage)).toHaveAttribute("role", "status");

    view.unmount();
    await open({ surface: "dialog" });
    expect(screen.getByRole("button", { name: "생성" })).toBeEnabled();
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith("/clients", expect.objectContaining({ name: basicInfo.name }), {
      headers: { [REGISTRATION_BRANCH_HEADER]: branchId, [REGISTRATION_USER_HEADER]: userId },
    });
  });

  it("hides previously selectable scoped providers after a denied refresh and recovers on success", async () => {
    clearBranchSelection();
    render(<QueryClientProvider client={queries}><FormFixture initialStep={2} /></QueryClientProvider>);

    const trigger = screen.getByRole("combobox", { name: roles[0] });
    fireEvent.click(trigger);
    const search = await screen.findByRole("combobox", { name: roles[0] + " 검색" });
    fireEvent.change(search, { target: { value: providers[0].name } });
    const oldOption = { name: new RegExp(providers[0].name) };
    expect(await screen.findByRole("option", oldOption)).toBeVisible();

    const defaultGet = get.getMockImplementation()!;
    const refresh = jest.fn().mockRejectedValueOnce({
      response: { status: 403, data: { code: "ACCESS_DENIED" } },
    });
    get.mockImplementation((url, config) => url === "/employees" ? refresh(config) : defaultGet(url, config));
    await act(async () => { await queries.invalidateQueries({ queryKey: employeeQueryKeys.lists() }); });
    expect(refresh).toHaveBeenCalledWith({
      headers: { [REGISTRATION_BRANCH_HEADER]: firstBranch, [REGISTRATION_USER_HEADER]: originalUserId },
    });
    await waitFor(() => expect(screen.queryByRole("option", oldOption)).not.toBeInTheDocument());
    expect(search).toBeVisible();

    const recoveredProvider = { ...providers[0], id: 31, name: "김봄 신규" };
    refresh.mockResolvedValue({ data: [recoveredProvider] });
    await act(async () => { await queries.invalidateQueries({ queryKey: employeeQueryKeys.lists() }); });
    fireEvent.click(await screen.findByRole("option", { name: /김봄 신규/ }));
    expect(trigger).toHaveTextContent(recoveredProvider.name);
  });

  it.each(["empty", "cached"])("waits for a %s auth query before mounting cookieless provider search", async (initialAuth) => {
    clearBranchSelection();
    if (initialAuth === "empty") queries.removeQueries({ queryKey: AUTH_USER_QUERY_KEY });
    queries.setQueryData(employeeQueryKeys.lists(), [{ ...providers[0], name: "다른 지점 제공인력" }]);
    const defaultGet = get.getMockImplementation()!;
    let resolveAuth!: (user: AuthUser) => void;
    get.mockImplementation((url, config) => url === "/auth/me"
      ? new Promise((resolve) => { resolveAuth = (user) => resolve({ data: user }); })
      : defaultGet(url, config));
    const authRequest = queries.fetchQuery({ queryKey: AUTH_USER_QUERY_KEY, queryFn: fetchAuthUser });

    render(<QueryClientProvider client={queries}><FormFixture initialStep={2} /></QueryClientProvider>);
    await act(async () => {});
    expect(document.cookie).not.toMatch(/selected_(branch|organization)_id/);
    expect(get).toHaveBeenCalledWith("/auth/me");
    expect(get.mock.calls.map(([url]) => url)).not.toContain("/employees");
    expect(screen.queryByRole("combobox", { name: roles[0] })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: roles[0] })).toBeDisabled();

    await act(async () => {
      resolveAuth({ id: originalUserId, name: "QA", branchId: firstBranch, branchRole: "manager" });
      await authRequest;
    });
    await selectProvider(0, providers[0]);
    const headers = { [REGISTRATION_BRANCH_HEADER]: firstBranch, [REGISTRATION_USER_HEADER]: originalUserId };
    const employeeRequests = get.mock.calls.filter(([url]) => url === "/employees");
    expect(employeeRequests).not.toHaveLength(0);
    for (const request of employeeRequests) {
      expect(request).toEqual(["/employees", { headers }]);
    }
  });

  it.each<Surface>(["panel", "dialog"])("saves a voucher consultation without a type in the %s", async (surface) => {
    await open({ surface });
    if (surface === "panel") {
      await screen.findByText("등록 가능한 번호입니다.");
      next();
    }
    fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
    expect(screen.getByLabelText("바우처 유형")).toHaveValue("");
    if (surface === "panel") {
      next();
      expect(screen.getByRole("combobox", { name: roles[0] })).toBeVisible();
      next();
    }

    await waitFor(() => expect(screen.getByRole("button", { name: "생성" })).toBeEnabled());
    click("생성");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith("/clients", expect.objectContaining({
      voucherClient: true, type: null, primaryEmployeeId: null, secondaryEmployeeId: null,
    }));
    const body = post.mock.calls[0][1];
    for (const key of ["fetalType", "babyCount", "providers", "babyAssignments"]) {
      expect(body).not.toHaveProperty(key);
    }
  });

  it.each<Surface>(["panel", "dialog"])("explains why the %s cannot save when branches differ at open", async (surface) => {
    selectBranch(secondBranch);
    await open({ surface });
    if (surface === "panel") next();
    fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
    select("바우처 유형", "A가1형");
    if (surface === "panel") {
      next();
      next();
    }
    const submit = screen.getByRole("button", { name: "생성" });
    expect(submit).toBeDisabled();
    expect(screen.getByText("지점을 선택한 후 양식을 다시 열어 주세요.")).toHaveAttribute("role", "status");
    fireEvent.click(submit);
    expect(post).not.toHaveBeenCalled();
  });

  it.each(authSessionChanges)("requires reopening when $change during $selection selection", async ({ branchId, userId, selection }) => {
    if (selection === "automatic") clearBranchSelection();
    const { submit } = await openSingletonRegistrationAtSave();
    expect(submit).toBeEnabled();

    await act(async () => alignAuth(branchId, userId));
    expect(submit).toBeDisabled();
    const reopenMessage = "선택한 지점이 바뀌었어요. 현재 지점에서 저장하려면 이 창을 닫고 다시 열어 주세요.";
    expect(screen.getByText(reopenMessage)).toHaveAttribute("role", "status");

    await act(async () => alignAuth(firstBranch));
    expect(submit).toBeDisabled();
    expect(screen.getByText(reopenMessage)).toBeVisible();
    fireEvent.click(submit);
    expect(post).not.toHaveBeenCalled();
  });

  it.each(authSessionChanges)("refuses a pending $selection registration when $change before the form observes it", async ({ branchId, userId, selection }) => {
    if (selection === "automatic") clearBranchSelection();
    const calendar = defaultCalendar().calendar;
    let finishRefresh!: (result: RefreshForSaveResult) => void;
    const refreshForSave = jest.fn(() => new Promise<RefreshForSaveResult>((resolve) => { finishRefresh = resolve; }));
    calendarHook.mockReturnValue({ ...defaultCalendar(), refreshForSave });
    const { submit } = await openSingletonRegistrationAtSave();
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(refreshForSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      // Keep the new authority in the cache while the form still has its previous render.
      const notify = jest.spyOn(queries.getQueryCache(), "notify").mockImplementationOnce(() => {});
      try {
        alignAuth(branchId, userId);
      } finally {
        notify.mockRestore();
      }
      finishRefresh({ ok: true, changed: false, calendar });
    });

    expect(post).not.toHaveBeenCalled();
  });

  it("discards a pending automatic registration when an explicit branch choice takes over", async () => {
    const calendar = defaultCalendar().calendar;
    let finishRefresh!: (result: RefreshForSaveResult) => void;
    const refreshForSave = jest.fn(() => new Promise<RefreshForSaveResult>((resolve) => { finishRefresh = resolve; }));
    calendarHook.mockReturnValue({ ...defaultCalendar(), refreshForSave });
    clearBranchSelection();
    const { submit } = await openSingletonRegistrationAtSave();
    fireEvent.click(submit);
    expect(refreshForSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      selectBranch(firstBranch);
      finishRefresh({ ok: true, changed: false, calendar });
    });
    expect(submit).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });

  it.each(["different branch", "missing branch", "invalidated auth", "different customer"] as const)(
    "discards a save waiting on the calendar after %s", async (change) => {
      let finishRefresh!: (result: RefreshForSaveResult) => void;
      const refreshForSave = jest.fn(() => new Promise<RefreshForSaveResult>((resolve) => { finishRefresh = resolve; }));
      const calendar = defaultCalendar().calendar;
      calendarHook.mockReturnValue({ ...defaultCalendar(), refreshForSave });
      // Exercise normalization of an encoded selected branch against the auth ID.
      selectBranch(encodeURIComponent(` ${firstBranch} `));
      const { view, submit } = await openSingletonRegistrationAtSave();
      expect(submit).toBeEnabled();
      fireEvent.click(submit);
      expect(refreshForSave).toHaveBeenCalledTimes(1);

      await act(async () => {
        if (change === "different branch") selectScopedBranch(secondBranch);
        if (change === "missing branch") selectBranch("");
        if (change === "invalidated auth") await queries.invalidateQueries({ queryKey: AUTH_USER_QUERY_KEY });
        if (change === "different customer") {
          view.rerender(<QueryClientProvider client={queries}><FormFixture client={savedTwins} /></QueryClientProvider>);
        }
      });
      await act(async () => finishRefresh({ ok: true, changed: false, calendar }));
      expect(post).not.toHaveBeenCalled();
      expect(patch).not.toHaveBeenCalled();
      if (change === "different branch" || change === "missing branch") {
        await act(async () => selectScopedBranch(firstBranch));
        expect(submit).toBeDisabled();
      }
    },
  );

  async function openShrinkConfirmation() {
    await open({
      client: { ...savedTwins, babyAssignments: [{ ...baby1, providerSlot: 0 }, { ...baby2, providerSlot: 1 }] },
      initialStep: 1,
    });
    select("바우처 유형", "A가1형");
    await within(fetusSelect()).findByRole("option", { name: "단태아" });
    next();
    next();
    click("저장");
    return screen.findByRole("dialog", { name: "아기 수 변경 확인" });
  }

  it("shows the current affected baby ranks and their saved staff before reducing a household", async () => {
    const modal = await openShrinkConfirmation();
    const removed = within(modal).getAllByRole("listitem");
    expect(removed).toHaveLength(1);
    expect(removed[0]).toHaveTextContent("둘째");
    expect(removed[0]).toHaveTextContent("박여름");
    expect(modal).not.toHaveTextContent(/첫째|셋째|김봄/);
    expect(patch).not.toHaveBeenCalled();
  });

  it("canceling the retirement confirmation sends no update", async () => {
    const modal = await openShrinkConfirmation();
    fireEvent.click(within(modal).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog", { name: "아기 수 변경 확인" })).not.toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
    click("저장");
    expect(await screen.findByRole("dialog", { name: "아기 수 변경 확인" })).toBeVisible();
    expect(patch).not.toHaveBeenCalled();
  });
});
