import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { useClientWizardStore } from "@/stores/client-wizard-store";

import type { Client } from "@/lib/client/types";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockRefetchClient = jest.fn();
const mockRefetchYears = jest.fn();
const mockEmptyPrices: never[] = [];
let mockSearchParams = new URLSearchParams();
// The saved records the server has answered with so far, by id; an id missing here is still in flight.
let mockClientsById: Record<number, Client> = {};
let mockClientFailed = false;
let mockYears: number[] | undefined;
let mockYearsFailed = false;
let mockYearsFetching = false;

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined }),
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: (id: number) => ({
    data: mockClientsById[id],
    isError: mockClientFailed && mockClientsById[id] === undefined,
    isFetching: false,
    refetch: mockRefetchClient,
  }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false, refetch: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPrices: () => ({ data: mockEmptyPrices, isLoading: false, isFetching: false }),
  useOutOfPocketPriceInfos: () => ({ data: mockEmptyPrices, isLoading: false, isError: false }),
  useVoucherPriceInfos: () => ({ data: mockEmptyPrices, isLoading: false, isError: false }),
  useVoucherYears: () => ({
    data: mockYears,
    isError: mockYearsFailed && mockYears === undefined,
    isFetching: mockYearsFetching,
    refetch: mockRefetchYears,
  }),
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

jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));

jest.mock("@/lib/api/client", () => ({
  api: { get: jest.fn().mockResolvedValue({ data: { exists: false } }) },
}));

jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn() },
}));

jest.mock("@/lib/eformsign/client-prefill", () => ({
  buildClientEditPrefillFromEformsignDocument: () => ({}),
}));

function makeClient(overrides: Partial<Client> = {}): Client {
  return {
    id: 7,
    name: "김가온",
    birthday: "1990-01-01",
    dueDate: "2026-10-20",
    birthDate: null,
    address: "인천시 남동구",
    phone: "010-1234-5678",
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
    voucherClient: true,
    breastPump: false,
    serviceStatus: "pre_booking",
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    ...overrides,
  } as unknown as Client;
}

const CLIENT_A = makeClient();
const CLIENT_B = makeClient({ id: 8, name: "박나래", voucherClient: false });

const BASE = "mobile_clients-new_screen_root_page_wizard_form-scroll_";
const STEP0_FIELDS = [
  { id: "name", label: "이름", required: true },
  { id: "phone", label: "연락처", required: true },
  { id: "birthday", label: "생년월일", required: true },
  { id: "dueDate", label: "출산 예정일", required: false },
  { id: "birthDate", label: "출산일", required: false },
  { id: "address", label: "주소", required: true },
] as const;

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const goToStep = (step: number) => act(() => useClientWizardStore.getState().setCurrentStep(step));
const nextButton = () => screen.getByRole("button", { name: "다음" });
const pendingSkeletons = (root: ParentNode = document) => root.querySelectorAll('[data-slot="pending-value-skeleton"]');
const cardTitle = () => document.querySelector(`[data-component="${BASE}voucher-card_card-title"]`) as HTMLElement;

let view: ReturnType<typeof render>;
async function openEdit(clientId: number) {
  mockSearchParams = new URLSearchParams(`clientId=${clientId}`);
  await act(async () => {
    view = render(<NewClientPage />);
  });
}
// A new element each time: React skips re-rendering the very same element.
const rerenderPage = () => act(async () => { view.rerender(<NewClientPage />); });

beforeEach(() => {
  jest.clearAllMocks();
  mockClientsById = {};
  mockClientFailed = false;
  mockYears = [2026, 2027];
  mockYearsFailed = false;
  mockYearsFetching = false;
  mockSearchParams = new URLSearchParams();
  mockUpdateClient.mockResolvedValue({ id: 7 });
  act(() => useClientWizardStore.getState().reset());
});

describe("mobile client edit while the saved record is pending", () => {
  it("keeps the step's labels, required marks and input frames, locks them, and fills the values in place", async () => {
    await openEdit(7);

    expect(screen.getByRole("heading", { name: "기본 정보" })).toBeVisible();
    expect(screen.queryByRole("status", { name: "불러오는 중" })).not.toBeInTheDocument();
    const pendingInputs = STEP0_FIELDS.map(({ id }) => input(id));
    for (const { id, label, required } of STEP0_FIELDS) {
      const row = input(id).closest('[data-slot="form-row"]') as HTMLElement;
      expect(within(row).getByText(label)).toBeVisible();
      expect(row.querySelector('[class*="requiredMark"]') !== null).toBe(required);
      expect(input(id)).toBeDisabled();
      expect(input(id)).toHaveAttribute("aria-busy", "true");
      expect(input(id)).toHaveValue("");
      expect(input(id)).not.toHaveAttribute("placeholder");
      expect(pendingSkeletons(row)).toHaveLength(1);
    }

    // Nothing can be advanced or saved until the record is there.
    expect(nextButton()).toBeDisabled();
    fireEvent.click(nextButton());
    expect(useClientWizardStore.getState().currentStep).toBe(0);
    expect(screen.getByRole("button", { name: "이전" })).toBeDisabled();
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockClientsById = { 7: CLIENT_A };
    await rerenderPage();

    await waitFor(() => expect(input("name")).toHaveValue("김가온"));
    STEP0_FIELDS.forEach(({ id }, index) => expect(input(id)).toBe(pendingInputs[index]));
    expect(pendingSkeletons()).toHaveLength(0);
    expect(input("name")).toBeEnabled();
    expect(input("name")).not.toHaveAttribute("aria-busy");
    expect(input("address")).toHaveValue("인천시 남동구");
    expect(nextButton()).toBeEnabled();
    fireEvent.click(nextButton());
    expect(useClientWizardStore.getState().currentStep).toBe(1);
  });

  it("never shows another client's values for the one being opened", async () => {
    mockClientsById = { 7: CLIENT_A };
    await openEdit(7);
    await waitFor(() => expect(input("name")).toHaveValue("김가온"));

    // Opening client 8 whose record has not arrived: client 7's values are gone, not reused.
    mockSearchParams = new URLSearchParams("clientId=8");
    await rerenderPage();
    expect(input("name")).toHaveValue("");
    expect(input("name")).toBeDisabled();
    expect(pendingSkeletons()).toHaveLength(STEP0_FIELDS.length);
    expect(screen.queryByDisplayValue("김가온")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("인천시 남동구")).not.toBeInTheDocument();

    mockClientsById = { 7: CLIENT_A, 8: CLIENT_B };
    await rerenderPage();
    await waitFor(() => expect(input("name")).toHaveValue("박나래"));
    expect(screen.queryByDisplayValue("김가온")).not.toBeInTheDocument();
  });

  it("ends in an explicit failure with a retry that refetches, and saves nothing", async () => {
    mockClientFailed = true;
    await openEdit(7);

    const alert = await screen.findByRole("alert");
    expect(alert).toBeVisible();
    expect(pendingSkeletons()).toHaveLength(0);
    expect(nextButton()).toBeDisabled();
    fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
    expect(mockRefetchClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("does not save before the record arrives, then saves once with it", async () => {
    await openEdit(7);
    await goToStep(2);

    const save = screen.getByRole("button", { name: "저장" });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockClientsById = { 7: CLIENT_A };
    await rerenderPage();
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe("김가온"));
    await goToStep(2);
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0]).toMatchObject({ id: 7 });
  });
});

describe("mobile client edit's options and service dates while the saved record is pending", () => {
  const CHIP_IDS = ["careCenter", "breastPump", "allowSaturdayService", "allowSundayService", "allowHolidayService"];
  const DATE_IDS = ["startDate", "endDate", "copaymentReceivedDate"];

  it("locks the option chips and the date inputs in place, then unlocks them with the record's values", async () => {
    await openEdit(7);
    await goToStep(1);
    const chips = CHIP_IDS.map((id) => document.getElementById(id) as HTMLButtonElement);
    const before = JSON.stringify(useClientWizardStore.getState());
    for (const chip of chips) {
      expect(chip).toBeDisabled();
      expect(chip).not.toHaveClass(/selected/);
      fireEvent.click(chip);
    }
    expect(screen.getByText("추가 옵션")).toBeVisible();
    expect(JSON.stringify(useClientWizardStore.getState())).toBe(before);

    await goToStep(2);
    const dates = DATE_IDS.map((id) => input(id));
    expect(screen.getByText("시작일")).toBeVisible();
    for (const date of dates) {
      expect(date).toBeDisabled();
      expect(date).toHaveAttribute("aria-busy", "true");
      expect(date).toHaveValue("");
      expect(date).not.toHaveAttribute("placeholder");
      expect(pendingSkeletons(date.closest('[data-slot="pending-control"]') as HTMLElement)).toHaveLength(1);
    }
    expect(useClientWizardStore.getState().startDate).toBe("");
    expect(useClientWizardStore.getState().endDate).toBe("");

    mockClientsById = { 7: CLIENT_A };
    await rerenderPage();
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe("김가온"));
    await goToStep(2);
    DATE_IDS.forEach((id, index) => expect(input(id)).toBe(dates[index]));
    expect(input("startDate")).toBeEnabled();
    expect(input("startDate")).toHaveValue("2026-11-02");
    expect(input("endDate")).toHaveValue("2026-11-13");
    expect(pendingSkeletons()).toHaveLength(0);
    await goToStep(1);
    for (const id of CHIP_IDS) expect(document.getElementById(id)).toBeEnabled();
  });
});

describe("mobile client edit's customer type while it is unknown", () => {
  it("shows neither 바우처 nor 자부담 until the record says which, then the voucher client's title", async () => {
    await openEdit(7);
    await goToStep(1);

    expect(screen.getByText("고객 유형")).toBeVisible();
    const title = cardTitle();
    expect(title.querySelector('[data-slot="pending-title-skeleton"]')).not.toBeNull();
    expect(screen.queryByText("자부담")).not.toBeInTheDocument();
    expect(screen.queryByText("바우처")).not.toBeInTheDocument();
    const toggle = document.querySelector('[data-slot="pending-control"][data-pending="selection"]') as HTMLElement;
    expect(toggle).not.toBeNull();
    expect(toggle).toHaveAttribute("inert");
    expect(within(toggle).getAllByRole("tab", { hidden: true }).every((tab) => (tab as HTMLButtonElement).disabled)).toBe(true);
    // The voucher rows hold their place as locked, value-less frames until the record says which type it is.
    expect(screen.getByText("바우처 연도")).toBeVisible();
    expect(screen.getByText("바우처 유형")).toBeVisible();

    mockClientsById = { 7: CLIENT_A };
    await rerenderPage();
    await waitFor(() => expect(cardTitle()).toHaveTextContent("바우처"));
    expect(cardTitle()).toBe(title);
    expect(cardTitle().querySelector('[data-slot="pending-title-skeleton"]')).toBeNull();
    expect(toggle).not.toHaveAttribute("inert");
    expect(screen.getByRole("tab", { name: "바우처 고객", selected: true })).toBeEnabled();
    expect(screen.getByText("바우처 연도")).toBeVisible();
  });

  it("shows 자부담 only once the record is a private-pay client", async () => {
    await openEdit(8);
    await goToStep(1);
    expect(screen.queryByText("자부담")).not.toBeInTheDocument();

    mockClientsById = { 8: CLIENT_B };
    await rerenderPage();
    await waitFor(() => expect(cardTitle()).toHaveTextContent("자부담"));
    expect(screen.getByRole("tab", { name: "자부담 고객", selected: true })).toBeEnabled();
    // The reserved rows are hidden from assistive technology, not removed.
    expect(screen.queryByRole("combobox", { name: "바우처 연도" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "바우처 유형" })).not.toBeInTheDocument();
  });
});

describe("mobile client edit's voucher rows while the saved record is pending", () => {
  const rowOf = (id: string) => document.getElementById(id)?.closest('[data-slot="form-row"]') as HTMLElement;
  const durationRow = () => document.getElementById("duration")?.closest('[data-slot="form-row"]') as HTMLElement;
  const rowsBefore = (row: HTMLElement) => {
    const rows = Array.from(row.parentElement?.children ?? []);
    return rows.slice(0, rows.indexOf(row)).map((sibling) => sibling.getAttribute("data-component"));
  };

  it("keeps the year and type rows ahead of the duration field, locked and valueless, then fills them in place", async () => {
    await openEdit(7);
    await goToStep(1);

    const yearRow = rowOf("voucherYear");
    const typeRow = rowOf("type");
    const year = document.getElementById("voucherYear") as HTMLSelectElement;
    const type = document.getElementById("type") as HTMLSelectElement;
    const duration = durationRow();
    const orderBefore = rowsBefore(duration);
    expect(within(yearRow).getByText("바우처 연도")).toBeVisible();
    expect(within(typeRow).getByText("바우처 유형")).toBeVisible();
    for (const select of [year, type]) {
      expect(select).toBeDisabled();
      expect(select.value).toBe("");
      expect(select.options).toHaveLength(0);
      expect(pendingSkeletons(select.closest('[data-slot="pending-control"]') as HTMLElement)).toHaveLength(1);
    }
    const before = JSON.stringify(useClientWizardStore.getState());
    fireEvent.change(type, { target: { value: "B가2형" } });
    expect(JSON.stringify(useClientWizardStore.getState())).toBe(before);

    mockClientsById = { 7: makeClient({ type: "B가2형" as Client["type"] }) };
    await rerenderPage();
    await waitFor(() => expect(cardTitle()).toHaveTextContent("바우처"));
    expect(document.getElementById("voucherYear")).toBe(year);
    expect(document.getElementById("type")).toBe(type);
    expect(rowOf("voucherYear")).toBe(yearRow);
    expect(rowOf("type")).toBe(typeRow);
    expect(durationRow()).toBe(duration);
    expect(rowsBefore(duration)).toEqual(orderBefore);
    expect(year).toBeEnabled();
    expect(type).toBeEnabled();
    expect(type).toHaveValue("B가2형");
    expect(pendingSkeletons()).toHaveLength(0);
  });

  it("keeps the rows locked on a failed load, then holds their place as hidden inert frames for a private-pay client", async () => {
    mockClientFailed = true;
    await openEdit(8);
    await goToStep(1);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByText("바우처 연도")).toBeVisible();
    expect(document.getElementById("voucherYear")).toBeDisabled();
    expect((document.getElementById("voucherYear") as HTMLSelectElement).options).toHaveLength(0);
    const yearRow = rowOf("voucherYear");
    const typeRow = rowOf("type");
    const duration = durationRow();
    const orderBefore = rowsBefore(duration);

    mockClientFailed = false;
    mockClientsById = { 8: CLIENT_B };
    await rerenderPage();
    await waitFor(() => expect(cardTitle()).toHaveTextContent("자부담"));
    expect(rowOf("voucherYear")).toBe(yearRow);
    expect(rowOf("type")).toBe(typeRow);
    expect(durationRow()).toBe(duration);
    expect(rowsBefore(duration)).toEqual(orderBefore);
    for (const row of [yearRow, typeRow]) {
      expect(row).toHaveAttribute("data-reserved", "true");
      expect(row).toHaveAttribute("aria-hidden", "true");
      expect(row).toHaveAttribute("inert");
    }
    expect(screen.queryByRole("combobox", { name: "바우처 연도" })).not.toBeInTheDocument();
  });

  it("keeps a private-pay edit's rows in place from first paint through hydration and shows no year retry", async () => {
    mockYears = undefined;
    mockYearsFailed = true;
    mockClientsById = {};
    await openEdit(8);
    await goToStep(1);
    const yearRow = rowOf("voucherYear");
    const typeRow = rowOf("type");
    const duration = durationRow();
    const orderBefore = rowsBefore(duration);
    expect(orderBefore).toContain(yearRow.getAttribute("data-component"));
    expect(orderBefore).toContain(typeRow.getAttribute("data-component"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    mockClientsById = { 8: CLIENT_B };
    await rerenderPage();
    await waitFor(() => expect(cardTitle()).toHaveTextContent("자부담"));
    expect(rowOf("voucherYear")).toBe(yearRow);
    expect(rowOf("type")).toBe(typeRow);
    expect(durationRow()).toBe(duration);
    expect(rowsBefore(duration)).toEqual(orderBefore);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the year retry on the select's own frame so hydrating a voucher client moves nothing", async () => {
    mockYears = undefined;
    mockYearsFailed = true;
    mockClientsById = {};
    await openEdit(7);
    await goToStep(1);
    const yearRow = rowOf("voucherYear");
    const typeRow = rowOf("type");
    const duration = durationRow();
    const orderBefore = rowsBefore(duration);
    const childrenBefore = Array.from(yearRow.children).map((child) => child.getAttribute("data-component"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    mockClientsById = { 7: CLIENT_A };
    await rerenderPage();
    const alert = await screen.findByRole("alert");
    expect(rowOf("voucherYear")).toBe(yearRow);
    expect(rowOf("type")).toBe(typeRow);
    expect(durationRow()).toBe(duration);
    expect(rowsBefore(duration)).toEqual(orderBefore);
    // The retry is inside the select's frame (overlaid), not a new block in the row's flow.
    expect(Array.from(yearRow.children).map((child) => child.getAttribute("data-component"))).toEqual(childrenBefore);
    const frame = document.getElementById("voucherYear")?.closest('[data-slot="pending-control"]') as HTMLElement;
    expect(frame).toContainElement(alert);
    expect(alert.getAttribute("data-component")).toMatch(/voucher-year-field_pending_load-failure_error$/);
    // The saved year keeps its own slot beside the notice (it is never underneath it) and is not announced twice.
    const strip = alert.parentElement as HTMLElement;
    expect(strip.getAttribute("data-slot")).toBe("voucher-year-load-failure");
    const confirmed = strip.querySelector('[data-slot="voucher-year-confirmed"]') as HTMLElement;
    expect(confirmed).toHaveTextContent("2026년");
    expect(confirmed).toHaveAttribute("aria-hidden", "true");
    expect(confirmed.nextElementSibling).toBe(alert);
    expect(confirmed.getAttribute("data-component")).toMatch(/voucher-year-field_pending_load-failure_year$/);
    fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
    expect(mockRefetchYears).toHaveBeenCalledTimes(1);
  });

  it("keeps every step-0 data-component lowercase and puts each control under its pending owner", async () => {
    await openEdit(7);
    const form = document.querySelector('[data-component$="_wizard_form-scroll"]') as HTMLElement;
    form.querySelectorAll("[data-component]").forEach((node) => {
      expect(node.getAttribute("data-component")).not.toMatch(/[A-Z]/);
    });
    for (const [id, segment] of [
      ["name", "name"], ["phone", "phone"], ["birthday", "birthday"], ["dueDate", "due-date"],
      ["birthDate", "birth-date"], ["address", "address"],
    ] as const) {
      const control = document.getElementById(id) as HTMLElement;
      const owner = control.closest('[data-slot="pending-control"]') as HTMLElement;
      expect(owner.getAttribute("data-component")).toMatch(new RegExp(`_${segment}-field_${segment}-pending$`));
      expect(control.getAttribute("data-component")).toBe(`${owner.getAttribute("data-component")}_${segment}-input`);
    }
  });

  it("puts the customer-type toggle and its parts under the toggle's pending owner", async () => {
    await openEdit(7);
    await goToStep(1);
    const owner = document.querySelector('[data-component$="customer-type-field_toggle-pending"]') as HTMLElement;
    const path = owner.getAttribute("data-component") as string;
    expect(owner.querySelector(`[data-component="${path}_toggle"]`)).not.toBeNull();
    owner.querySelectorAll("[data-component]").forEach((node) => {
      expect(node.getAttribute("data-component")).toMatch(new RegExp(`^${path}_toggle`));
    });
  });

  it("puts the voucher type select under its pending owner's data-component path", async () => {
    await openEdit(7);
    await goToStep(1);
    const owner = document.getElementById("type")?.closest('[data-slot="pending-control"]') as HTMLElement;
    const ownerPath = owner.getAttribute("data-component") as string;
    expect(ownerPath).toMatch(/voucher-type-field_pending$/);
    const typeWrap = document.getElementById("type")?.closest('[data-component$="_select-wrap"]') as HTMLElement;
    expect(typeWrap.getAttribute("data-component")).toBe(`${ownerPath}_select-wrap`);
  });
});

describe("mobile client form's voucher year before the year list arrives", () => {
  const yearSelect = () => document.getElementById("voucherYear") as HTMLSelectElement;

  it("keeps the saved year visible and unopenable, then offers the list in the same select", async () => {
    mockYears = undefined;
    mockClientsById = { 7: CLIENT_A };
    await openEdit(7);
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe("김가온"));
    await goToStep(1);

    const select = yearSelect();
    expect(screen.getByText("바우처 연도")).toBeVisible();
    expect(select).toBeDisabled();
    expect(select).toHaveValue("2026");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["2026년"]);
    expect(pendingSkeletons(select.closest('[data-slot="pending-control"]') as HTMLElement)).toHaveLength(0);

    mockYears = [2026, 2027];
    await rerenderPage();
    expect(yearSelect()).toBe(select);
    expect(select).toBeEnabled();
    expect(select).toHaveValue("2026");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["2026년", "2027년"]);
  });

  it("masks a year that is only a guess and never opens an empty list", async () => {
    mockYears = undefined;
    act(() => useClientWizardStore.setState({ voucherClient: true, currentStep: 1 }));
    await act(async () => { view = render(<NewClientPage />); });
    await goToStep(1);
    act(() => useClientWizardStore.setState({ voucherClient: true }));

    const select = yearSelect();
    expect(screen.getByText("바우처 연도")).toBeVisible();
    expect(select).toBeDisabled();
    expect(select.options).toHaveLength(0);
    const frame = select.closest('[data-slot="pending-control"]') as HTMLElement;
    expect(pendingSkeletons(frame)).toHaveLength(1);

    mockYears = [2026, 2027];
    await rerenderPage();
    expect(yearSelect()).toBe(select);
    expect(select).toBeEnabled();
    expect(select.options).toHaveLength(2);
    expect(pendingSkeletons(frame)).toHaveLength(0);
  });

  it("ends in an explicit failure with a retry, keeping the saved year and the select shut", async () => {
    mockYears = undefined;
    mockYearsFailed = true;
    mockClientsById = { 7: CLIENT_A };
    await openEdit(7);
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe("김가온"));
    await goToStep(1);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("바우처 연도를 불러오지 못했어요");
    expect(yearSelect()).toBeDisabled();
    expect(yearSelect()).toHaveValue("2026");
    // The saved year is the select's own value, and the notice is a sibling positioned beside it, never around it.
    expect(within(yearSelect()).getByRole("option", { name: "2026년" })).toBeInTheDocument();
    expect(alert).not.toContainElement(yearSelect());
    expect(yearSelect()).not.toContainElement(alert);
    fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
    expect(mockRefetchYears).toHaveBeenCalledTimes(1);
  });

  it("disables the retry while it runs, never double-requests, and drops the notice on success keeping the saved year", async () => {
    mockYears = undefined;
    mockYearsFailed = true;
    mockClientsById = { 7: CLIENT_A };
    await openEdit(7);
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe("김가온"));
    await goToStep(1);

    let alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
    expect(mockRefetchYears).toHaveBeenCalledTimes(1);

    // The real query clears its error while a retry without cached data fetches.
    mockYearsFailed = false;
    mockYearsFetching = true;
    await rerenderPage();
    expect(screen.getByRole("alert")).toBe(alert);
    alert = screen.getByRole("alert");
    const running = within(alert).getByRole("button");
    expect(running).toBeDisabled();
    fireEvent.click(running);
    expect(mockRefetchYears).toHaveBeenCalledTimes(1);
    expect(yearSelect()).toHaveValue("2026");

    mockYearsFetching = false;
    mockYears = [2026, 2027];
    await rerenderPage();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(yearSelect()).toBeEnabled();
    expect(yearSelect()).toHaveValue("2026");
  });

  it("says there is nothing to choose when the list arrives empty", async () => {
    mockYears = [];
    act(() => useClientWizardStore.setState({ voucherClient: true }));
    await act(async () => { view = render(<NewClientPage />); });
    await goToStep(1);
    act(() => useClientWizardStore.setState({ voucherClient: true }));

    expect(yearSelect()).toBeDisabled();
    expect(within(yearSelect()).getByRole("option", { name: "선택 가능한 연도가 없어요" })).toBeInTheDocument();
    expect(document.querySelector('[data-slot="pending-value-skeleton"]')).toBeNull();
  });
});
