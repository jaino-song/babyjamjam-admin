import { createProblemDetails } from "@babyjamjam/shared";
import type { ClientEndDateChangePreview } from "@babyjamjam/shared/types/service-record";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { render } from "@/test-utils/render-client-form";

import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { api } from "@/lib/api/client";
import { AUTH_USER_QUERY_KEY } from "@/lib/auth/query-keys";
import type { Client } from "@/lib/client/types";
import { createKrBusinessDayCalendar, KR_BUILTIN_HOLIDAYS } from "@/lib/date/business-days";

import { CLIENT_FORM_STEPPER_STEPS, ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();

type MockLookup = {
  data?: ReadonlyArray<Record<string, string | number>>;
  isLoading: boolean;
  isError?: boolean;
};

const row = (id: number, fullPrice: string, grant: string, actualPrice: string) => (
  { id, type: "A가1형", duration: "10", fullPrice, grant, actualPrice }
);
const rows2025 = [row(1, "1,400,000", "980,000", "420,000")];
const rows2026 = [row(2, "1,500,000", "1,050,000", "450,000")];
const rows2027 = [row(3, "1,600,000", "1,100,000", "500,000")];
const uploaded2026 = [row(2, "1,510,000", "1,060,000", "450,000")];
const uploaded2027 = [row(3, "1,610,000", "1,110,000", "500,000")];
const rowsByLookup: Record<string, MockLookup["data"]> = {
  2025: rows2025,
  2026: rows2026,
  2027: rows2027,
  // The lookup without a year returns every year's rows of the type.
  all: [...rows2025, ...rows2026, ...rows2027],
};

// Keys are "2026" or "all" for every type, or "<type>:2026" for one type only.
let mockLookups: Record<string, MockLookup> = {};
let mockVoucherYears: number[] | undefined;

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useAvailableClientAreas: () => ({ data: [], isLoading: false }),
  useAreaTemplates: () => ({ data: [], isLoading: false }),
  useOutOfPocketPriceInfos: () => ({ data: [], isError: false, isLoading: false }),
  useVoucherPriceInfos: (type: string, year?: number) => {
    if (!type) return { data: [], isLoading: false };
    const key = String(year ?? "all");
    return mockLookups[`${type}:${key}`] ?? mockLookups[key] ?? { data: rowsByLookup[key] ?? [], isLoading: false };
  },
  useVoucherYears: () => ({ data: mockVoucherYears, isLoading: mockVoucherYears === undefined }),
}));
jest.mock("@/stores/client-dialog-store", () => {
  const state = { prefillName: "", clearPrefillName: jest.fn() };
  return {
    useClientDialogStore: (selector: (value: typeof state) => unknown) => selector(state),
  };
});
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("../EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => <div data-testid="employee-autocomplete" />,
}));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), patch: jest.fn(), post: jest.fn() } }));

const mockApiGet = jest.mocked(api.get);
const mockApiPost = jest.mocked(api.post);
const mockCalendar = jest.mocked(useBusinessDayCalendar);
const defaultCalendar = mockCalendar.getMockImplementation()!;

const PRICE_CHANGED = "요금 정보가 바뀌었어요. 금액을 확인한 뒤 다시 저장해 주세요.";
const CALENDAR_CHANGED = "공휴일 정보가 바뀌어 날짜를 다시 계산했어요. 확인 후 다시 저장해 주세요.";
const LOAD_FAILED = "요금 정보를 불러오지 못했어요";
const PRICE_LABELS = ["총 서비스 금액", "정부지원금", "본인부담금"];
const PRICE_FIELDS = ["fullPrice", "grant", "actualPrice"];
const storedPrices = ["1,500,000", "1,050,000", "450,000"];

const unpricedClient: Client = {
  id: 77,
  name: "홍길동",
  createdAt: "2026-10-01",
  birthday: "1990-01-01",
  dueDate: "2026-10-20",
  birthDate: null,
  address: "인천시 남동구",
  phone: "01012345678",
  primaryEmployee: null,
  secondaryEmployee: null,
  type: "A가1형",
  duration: 10,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: "2026-12-14",
  endDate: "2026-12-28",
  careCenter: false,
  voucherClient: true,
  breastPump: false,
  serviceStatus: "pre_booking",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
};
const pricedClient: Client = { ...unpricedClient, fullPrice: "1500000", grant: "1050000", actualPrice: "450000" };

const createPrefill = {
  name: "홍길동",
  birthday: "1990-01-01",
  dueDate: "2026-10-20",
  address: "인천시 남동구",
  phone: "01012345678",
  voucherClient: true,
  type: "A가1형",
  duration: 10,
  startDate: "2026-12-14",
};

const onClose = jest.fn();
const createButton = () => screen.getByRole("button", { name: "생성" });
const saveButton = () => screen.getByRole("button", { name: "저장" });
const startDateInput = () => screen.getByLabelText("시작일");
const byId = (id: string) => document.getElementById(id) as HTMLSelectElement;
const priceInputs = () => PRICE_LABELS.map((label) => screen.getByLabelText(label));
const queryDialog = (name: string) => screen.queryByRole("dialog", { name });

function expectPrices(values: string[]) {
  priceInputs().forEach((input, index) => expect(input).toHaveValue(values[index]));
}

function expectLoadFailedAtStartDate() {
  expect(startDateInput()).toHaveAccessibleDescription(LOAD_FAILED);
  expect(startDateInput()).not.toHaveAttribute("aria-invalid", "true");
}

function expectNoLoadFailed() {
  expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
}

function delayedCalendar(changed = false) {
  const calendar = defaultCalendar();
  let finish!: () => void;
  const refreshForSave = jest.fn(calendar.refreshForSave).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ ok: true, calendar: calendar.calendar, changed });
  }));
  const install = () => mockCalendar.mockReturnValue({ ...calendar, refreshForSave });
  const finishWith = (next: () => void) => { finish = next; };
  return { install, refreshForSave, finishWith, finish: () => act(async () => { finish(); }) };
}

async function moveStartDate(startDate: string, endDate: string) {
  fireEvent.change(startDateInput(), { target: { value: startDate } });
  await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue(endDate));
}

let formQueryClient: QueryClient | undefined;
function QueryClientProbe() {
  const queryClient = useQueryClient();
  useEffect(() => { formQueryClient = queryClient; }, [queryClient]);
  return null;
}

// The signed-in user is being read again: still the same user, but not settled.
function refetchAuth() {
  void formQueryClient!.fetchQuery({ queryKey: AUTH_USER_QUERY_KEY, queryFn: () => new Promise(() => {}) });
}

async function openEdit(client: Client) {
  const form = (record: Client = client, open = true) => (
    <>
      <ClientFormDialog open={open} client={record} onClose={onClose} />
      <QueryClientProbe />
    </>
  );
  const view = render(form());
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(client.name));
  await waitFor(() => expect(saveButton()).toBeEnabled());
  return { ...view, form, refresh: () => view.rerender(form()) };
}

async function openCreate(prefill: Record<string, unknown> = createPrefill) {
  const form = (open = true) => <ClientFormDialog open={open} prefill={prefill} onClose={onClose} />;
  const view = render(form());
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue("홍길동"));
  await waitFor(() => expect(createButton()).toBeEnabled());
  if (prefill.type) fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "SINGLETON" } });
  return { ...view, form, refresh: () => view.rerender(form()) };
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00+09:00") });
  mockLookups = {};
  mockVoucherYears = [2026, 2027];
  onClose.mockClear();
  mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
  mockApiPost.mockReset();
  mockCreateClient.mockReset().mockResolvedValue(pricedClient);
  mockUpdateClient.mockReset().mockResolvedValue(pricedClient);
  HTMLElement.prototype.scrollTo = jest.fn();
});

afterEach(() => {
  mockCalendar.mockImplementation(defaultCalendar);
  jest.useRealTimers();
});

describe("ClientFormDialog says why a save was dropped when the prices changed", () => {
  it("shows the message after a year change during the calendar check, and clears it on the retry", async () => {
    const calendar = delayedCalendar();
    calendar.install();
    await openCreate();

    fireEvent.click(createButton());
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);
    await moveStartDate("2027-01-04", "2027-01-15");
    await calendar.finish();

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
    expect(createButton()).toBeEnabled();
    fireEvent.click(createButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(PRICE_CHANGED)).not.toBeInTheDocument();
  });

  it("closes the service-period confirmation and shows the message when the rows change after it", async () => {
    const calendar = delayedCalendar();
    // The first press opens the confirmation; the refresh that waits is the confirmed one.
    calendar.refreshForSave.mockReset()
      .mockImplementationOnce(defaultCalendar().refreshForSave)
      .mockImplementationOnce(() => new Promise((resolve) => {
        calendar.finishWith(() => resolve({ ok: true, calendar: defaultCalendar().calendar, changed: false }));
      }));
    calendar.install();
    const view = await openCreate({ ...createPrefill, endDate: "2026-12-18" });

    fireEvent.click(createButton());
    const confirmation = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "확인" }));
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(2);
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    await calendar.finish();

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(queryDialog("서비스 기간 확인")).not.toBeInTheDocument();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it("shows the message on an edit whose re-priced rows change during the calendar check", async () => {
    const calendar = delayedCalendar();
    calendar.install();
    const view = await openEdit(pricedClient);
    await moveStartDate("2027-01-04", "2027-01-15");
    fireEvent.click(saveButton());
    mockLookups = { 2027: { data: uploaded2027, isLoading: false } };
    view.refresh();
    await calendar.finish();

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0].dto).toMatchObject({ fullPrice: "1610000" });
    expect(screen.queryByText(PRICE_CHANGED)).not.toBeInTheDocument();
  });

  it("shows the message on an edit when the list of price years arrives during the calendar check", async () => {
    mockVoucherYears = undefined;
    const calendar = delayedCalendar();
    calendar.install();
    const view = await openEdit({ ...pricedClient, startDate: "2025-12-08", endDate: "2025-12-19" });
    await moveStartDate("2027-01-04", "2027-01-15");
    fireEvent.click(saveButton());
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);
    mockVoucherYears = [2026, 2027];
    view.refresh();
    await calendar.finish();

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(PRICE_CHANGED)).not.toBeInTheDocument();
  });

  it("shows the message when staff type an amount during the calendar check", async () => {
    const calendar = delayedCalendar();
    calendar.install();
    await openCreate();
    fireEvent.click(createButton());
    fireEvent.change(priceInputs()[0], { target: { value: "1700000" } });
    await calendar.finish();

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it.each(["closed and opened again", "switched to another client"])("shows no message for a save abandoned because the form was %s", async (kind) => {
    const calendar = delayedCalendar();
    calendar.install();
    const view = await openEdit(pricedClient);
    await moveStartDate("2027-01-04", "2027-01-15");
    fireEvent.click(saveButton());
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);

    if (kind === "closed and opened again") {
      view.rerender(view.form(pricedClient, false));
      view.rerender(view.form(pricedClient));
    } else {
      view.rerender(view.form({ ...unpricedClient, id: 78, name: "이산모" }));
    }
    await act(async () => { await Promise.resolve(); });
    await calendar.finish();

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.queryByText(PRICE_CHANGED)).not.toBeInTheDocument();
  });

  it("keeps the calendar message when only the calendar changed", async () => {
    const calendar = delayedCalendar(true);
    calendar.install();
    await openCreate();
    fireEvent.click(createButton());
    await calendar.finish();

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(screen.getByText(CALENDAR_CHANGED)).toBeInTheDocument();
    expect(screen.queryByText(PRICE_CHANGED)).not.toBeInTheDocument();
  });

  it("shows the price message when both the calendar and the prices changed", async () => {
    const calendar = delayedCalendar(true);
    calendar.install();
    const view = await openCreate();
    fireEvent.click(createButton());
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    await calendar.finish();

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
    expect(screen.queryByText(CALENDAR_CHANGED)).not.toBeInTheDocument();
  });

  it.each(["changed", "failed to load"])("shows the price message when the calendar %s on a save whose type was chosen during the check", async (outcome) => {
    const calendar = delayedCalendar(true);
    if (outcome === "failed to load") {
      calendar.refreshForSave.mockReset().mockImplementationOnce(() => new Promise((resolve) => {
        calendar.finishWith(() => resolve({ ok: false }));
      }));
    }
    calendar.install();
    await openCreate({ ...createPrefill, type: undefined, duration: undefined });
    fireEvent.click(createButton());
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "A가1형" } });
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "10" } });
    await calendar.finish();

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
    expect(screen.queryByText(CALENDAR_CHANGED)).not.toBeInTheDocument();
  });

  it("sends nothing from the start-date confirmation and shows the message after the rows change", async () => {
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-price-rows" }),
          startDateLock: { serviceStarted: true, recordedSessionCount: 1 },
        },
      },
    });
    const view = await openEdit(unpricedClient);
    await waitFor(() => expectPrices(storedPrices));
    await moveStartDate("2027-01-04", "2027-01-15");
    fireEvent.click(saveButton());
    const confirmation = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
    mockLookups = { 2027: { data: uploaded2027, isLoading: false } };
    view.refresh();
    fireEvent.click(within(confirmation).getByRole("button", { name: "모두 옮기기" }));

    await waitFor(() => expect(confirmation).not.toBeInTheDocument());
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it("shows the message rather than the record warning when the first-allocation recheck fails after the rows changed", async () => {
    const twins: Client = {
      ...unpricedClient, serviceStatus: "active", bookingConfirmedAt: "2026-12-10", allocationVersion: "v1",
      fetalConfirmation: "UNCONFIRMED", babies: [], babyAssignments: [], historicalMaxOrdinal: 0,
      primaryEmployee: { id: 11, name: "김봄" } as Client["primaryEmployee"],
    };
    const twinRows = [{ ...rows2026[0], type: "B가2형" }];
    mockLookups = { "B가2형:2026": { data: twinRows, isLoading: false } };
    const overviewUrl = `/admin/service-records/client/${twins.id}`;
    const emptyOverview = { data: { cases: [], assignments: [], record: null } };
    let overviewReads = 0;
    let failRecheck!: () => void;
    mockApiGet.mockImplementation((url) => {
      if (url === "/employees") return Promise.resolve({ data: [] });
      if (url !== overviewUrl) return Promise.resolve({ data: { exists: false } });
      overviewReads += 1;
      if (overviewReads === 1) return Promise.resolve(emptyOverview);
      return new Promise((_resolve, reject) => { failRecheck = () => reject(new Error("record down")); });
    });
    const view = await openEdit(twins);
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "B가2형" } });
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "10" } });
    await waitFor(() => expectPrices(storedPrices));
    fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "TWINS" } });
    await waitFor(() => expect(overviewReads).toBe(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    fireEvent.click(saveButton());
    await waitFor(() => expect(overviewReads).toBe(2));
    mockLookups = { "B가2형:2026": { data: [{ ...uploaded2026[0], type: "B가2형" }], isLoading: false } };
    view.refresh();
    await act(async () => { failRecheck(); });

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(await screen.findByText(PRICE_CHANGED)).toBeInTheDocument();
    expect(screen.queryByText("기존 제공기록지나 배정이 바뀌었어요. 연결할 아기를 다시 확인해 주세요.")).not.toBeInTheDocument();
  });

  const slide: ClientEndDateChangePreview = {
    kind: "SLIDE",
    decisionKey: "slide-1",
    period: {
      before: { startDate: "2026-12-14", endDate: "2026-12-28" },
      after: { startDate: "2026-12-15", endDate: "2026-12-29" },
    },
    sessionCount: 10,
    refusal: null,
    preview: null,
  };

  async function saveEndDateOnly() {
    const view = await openEdit(unpricedClient);
    await waitFor(() => expectPrices(storedPrices));
    fireEvent.change(screen.getByLabelText("종료일"), { target: { value: "2026-12-29" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockApiPost).toHaveBeenCalledTimes(1));
    return view;
  }

  it("sends nothing from the end-date change confirmation and shows the message after the rows change", async () => {
    mockApiPost.mockResolvedValue({ data: slide });
    const view = await saveEndDateOnly();
    const confirmation = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    fireEvent.click(within(confirmation).getByRole("button", { name: "수정" }));

    await waitFor(() => expect(confirmation).not.toBeInTheDocument());
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it.each(["answers", "fails"])("shows the message when the rows change during an end-date preview that %s", async (outcome) => {
    let settle!: () => void;
    mockApiPost.mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle = () => (outcome === "answers" ? resolve({ data: slide }) : reject(new Error("preview down")));
    }));
    const view = await saveEndDateOnly();
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    await act(async () => { settle(); });

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(queryDialog("서비스 기간 변경")).not.toBeInTheDocument();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it("shows the message rather than the request error when only the price year changed during a failed preview", async () => {
    // Both years list the same amounts, so the list of price years moves the key and nothing on screen.
    mockLookups = { 2027: { data: rows2026, isLoading: false } };
    mockVoucherYears = undefined;
    let settle!: () => void;
    mockApiPost.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      settle = () => reject(new Error("preview down"));
    }));
    const view = await saveEndDateOnly();
    mockVoucherYears = [2027];
    view.refresh();
    expectPrices(storedPrices);
    await act(async () => { settle(); });

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it.each(["answers", "fails"])("shows the message when the rows change during a read before the update that %s", async (outcome) => {
    const bookedClient = { ...unpricedClient, bookingConfirmedAt: "2026-12-10", allocationVersion: "v1" };
    const overviewUrl = `/admin/service-records/client/${bookedClient.id}`;
    let settle!: () => void;
    mockApiGet.mockImplementation((url) => url === overviewUrl
      ? new Promise((resolve, reject) => {
        settle = () => (outcome === "answers" ? resolve({ data: { record: null } }) : reject(new Error("read down")));
      })
      : Promise.resolve({ data: { exists: false } }));
    const view = await openEdit(bookedClient);
    fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "SINGLETON" } });
    await moveStartDate("2026-12-15", "2026-12-29");
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(overviewUrl));
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    await act(async () => { settle(); });

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });
});

describe("ClientFormDialog says at the start date field that prices could not be loaded", () => {
  const lastStep = CLIENT_FORM_STEPPER_STEPS.length - 1;
  const failedLookup = (data?: MockLookup["data"]): MockLookup => ({ data, isLoading: false, isError: true });

  async function expectDatesSavedWithoutPrices() {
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    const { dto } = mockUpdateClient.mock.calls[0][0];
    expect(dto).toMatchObject({ startDate: "2027-01-04" });
    for (const field of PRICE_FIELDS) expect(dto).not.toHaveProperty(field);
  }

  it.each([
    ["no rows", undefined],
    ["older rows", rowsByLookup.all],
  ] as const)("shows it for a start-year change when the lookup of all years failed with %s", async (_rows, data) => {
    mockLookups = { all: failedLookup(data) };
    await openEdit(pricedClient);
    expectNoLoadFailed();
    await moveStartDate("2027-01-04", "2027-01-15");

    expectLoadFailedAtStartDate();
    expectPrices(storedPrices);
    await expectDatesSavedWithoutPrices();
  });

  it.each([
    ["no rows", undefined],
    ["older rows", rows2027],
  ] as const)("shows it for a start-year change when the new year's lookup failed with %s", async (_rows, data) => {
    mockLookups = { 2027: failedLookup(data) };
    await openEdit(pricedClient);
    await moveStartDate("2027-01-04", "2027-01-15");

    expectLoadFailedAtStartDate();
    expectPrices(storedPrices);
    await expectDatesSavedWithoutPrices();
  });

  it("shows the date's own validation message before it", async () => {
    mockLookups = { 2026: failedLookup() };
    await openCreate();
    expectLoadFailedAtStartDate();
    fireEvent.change(startDateInput(), { target: { value: "2026-02-30" } });

    expectNoLoadFailed();
    expect(startDateInput()).toHaveAttribute("aria-invalid", "true");
  });

  describe.each(["dialog", "panel"] as const)("on the %s", (surface) => {
    async function open(props: { prefill?: Record<string, unknown>; client?: Client }) {
      const form = (activeStep: number) => surface === "panel"
        ? <ClientFormPanel open {...props} activeStep={activeStep} onClose={onClose}
            renderLayout={({ content, footer }) => <>{content}{footer}</>} />
        : <ClientFormDialog open {...props} onClose={onClose} />;
      const view = render(form(1));
      await act(async () => { await Promise.resolve(); });
      await waitFor(() => expect(byId(surface === "panel" ? "clients-form-panel-voucher-type" : "clients-form-voucher-type")).toHaveValue("A가1형"));
      return { showStep: (step: number) => view.rerender(form(step)) };
    }

    it.each([["a duration", 10], ["no duration", undefined]] as const)("shows it for a failed lookup with %s chosen", async (_label, duration) => {
      mockLookups = { 2026: failedLookup() };
      const view = await open({ prefill: { ...createPrefill, duration } });
      expectPrices(["", "", ""]);
      view.showStep(lastStep);

      await waitFor(() => expect(startDateInput()).toHaveValue("2026-12-14"));
      expectLoadFailedAtStartDate();
    });

    it("shows nothing for stored amounts with their own type and year", async () => {
      mockLookups = { 2026: failedLookup() };
      const view = await open({ client: pricedClient });
      await waitFor(() => expectPrices(storedPrices));
      view.showStep(lastStep);

      expectNoLoadFailed();
    });

    it("shows it for stored amounts once staff change to a type whose lookup failed", async () => {
      mockLookups = { "A통합1형:2026": failedLookup() };
      const view = await open({ client: pricedClient });
      await waitFor(() => expectPrices(storedPrices));
      expectNoLoadFailed();
      const typeId = surface === "panel" ? "clients-form-panel-voucher-type" : "clients-form-voucher-type";
      fireEvent.change(byId(typeId), { target: { value: "A통합1형" } });
      view.showStep(lastStep);

      expectLoadFailedAtStartDate();
    });
  });

  it("shows it for stored amounts once staff change to a price year whose lookup failed", async () => {
    mockLookups = { 2027: failedLookup() };
    await openEdit(pricedClient);
    expectNoLoadFailed();
    fireEvent.change(byId("clients-form-voucher-year"), { target: { value: "2027" } });

    expectLoadFailedAtStartDate();
  });

  it("still saves a type change whose lookup failed", async () => {
    mockLookups = { "A통합1형:2026": failedLookup() };
    await openEdit(pricedClient);
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "A통합1형" } });
    expectLoadFailedAtStartDate();
    fireEvent.click(saveButton());

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0].dto).toMatchObject({ type: "A통합1형" });
  });

  it("drops it once staff type an amount by hand", async () => {
    mockLookups = { 2026: failedLookup() };
    await openCreate();
    expectLoadFailedAtStartDate();
    fireEvent.change(priceInputs()[0], { target: { value: "1700000" } });

    expectNoLoadFailed();
  });

  it.each([
    ["a client with a session cut", { ...pricedClient, originalDuration: 15, fullPrice: null, grant: null, actualPrice: null }],
    ["a self-pay client", { ...unpricedClient, voucherClient: false }],
  ] as const)("shows nothing for %s", async (_label, client) => {
    mockLookups = { 2026: failedLookup(), 2027: failedLookup() };
    await openEdit(client);

    expectNoLoadFailed();
  });

  it("shows nothing for a failed refresh over loaded rows without a start-year change", async () => {
    mockLookups = { 2026: failedLookup(rows2026), all: failedLookup(rowsByLookup.all) };
    await openEdit(unpricedClient);
    await waitFor(() => expectPrices(storedPrices));
    expectNoLoadFailed();
    await moveStartDate("2026-12-15", "2026-12-29");
    expectNoLoadFailed();
  });

  it("shows nothing while every lookup succeeds, with and without a start-year change", async () => {
    await openEdit(pricedClient);
    expectNoLoadFailed();
    await moveStartDate("2027-01-04", "2027-01-15");

    expectPrices(["1,600,000", "1,100,000", "500,000"]);
    expectNoLoadFailed();
  });
});

const failedRead: MockLookup = { data: undefined, isLoading: false, isError: true };
const startDateLockError = (serviceStarted: boolean) => ({
  response: {
    status: 409,
    data: {
      ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-price-rows" }),
      startDateLock: { serviceStarted, recordedSessionCount: 0 },
    },
  },
});
const RECORD_CHANGED = "기존 제공기록지나 배정이 바뀌었어요. 연결할 아기를 다시 확인해 주세요.";
const rows2026ForTwins = [{ ...rows2026[0], type: "B가2형" }];

// A booked client whose first baby record is allocated on save once staff choose twins.
const twinsClient: Client = {
  ...unpricedClient, serviceStatus: "active", bookingConfirmedAt: "2026-12-10", allocationVersion: "v1",
  fetalConfirmation: "UNCONFIRMED", babies: [], babyAssignments: [], historicalMaxOrdinal: 0,
  primaryEmployee: { id: 11, name: "김봄" } as Client["primaryEmployee"],
};

/** `record` answers every read of the service record after the first one the form makes. */
function mockRecordReads(record: (read: number) => Promise<unknown>) {
  const url = `/admin/service-records/client/${twinsClient.id}`;
  const reads = { count: 0 };
  mockApiGet.mockImplementation((requested) => {
    if (requested === "/employees") return Promise.resolve({ data: [] });
    if (requested !== url) return Promise.resolve({ data: { exists: false } });
    reads.count += 1;
    return record(reads.count) as ReturnType<typeof api.get>;
  });
  return reads;
}
const emptyRecord = () => Promise.resolve({ data: { cases: [], assignments: [], record: null } });

/** The calendar answers the first save at once and holds the second one. */
function calendarThatHoldsTheSecondSave() {
  const calendar = delayedCalendar();
  const held = defaultCalendar();
  let finish!: () => void;
  calendar.refreshForSave.mockReset()
    .mockImplementationOnce(held.refreshForSave)
    .mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ok: true, calendar: held.calendar, changed: false });
    }));
  return { ...calendar, finish: () => act(async () => { finish(); }) };
}

describe("ClientFormDialog stops of a dropped save that show the price message", () => {
  it.each([
    ["shows the message", "changed", true],
    ["stays silent", "did not change", false],
  ] as const)("%s when auth is refetching at a start-date retry and the rows %s", async (_result, _rows, rowsChanged) => {
    let refuse!: () => void;
    mockUpdateClient.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      // Nothing to ask: no session is recorded and the service has not started.
      refuse = () => reject(startDateLockError(false));
    }));
    const view = await openEdit(unpricedClient);
    await waitFor(() => expectPrices(storedPrices));
    await moveStartDate("2027-01-04", "2027-01-15");
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    if (rowsChanged) {
      mockLookups = { 2027: { data: uploaded2027, isLoading: false } };
      view.refresh();
    }
    await act(async () => { refetchAuth(); refuse(); });

    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByText(PRICE_CHANGED)).toHaveLength(rowsChanged ? 1 : 0);
  });

  it("shows the message when the rows changed and the first-allocation recheck of a start-date retry fails", async () => {
    mockLookups = { "B가2형:2026": { data: rows2026ForTwins, isLoading: false } };
    let recordDown = false;
    mockRecordReads(() => recordDown ? Promise.reject(new Error("record down")) : emptyRecord());
    let refuse!: () => void;
    mockUpdateClient.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      refuse = () => { recordDown = true; reject(startDateLockError(false)); };
    }));
    const view = await openEdit(twinsClient);
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "B가2형" } });
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "10" } });
    await waitFor(() => expectPrices(storedPrices));
    fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "TWINS" } });
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    mockLookups = { "B가2형:2026": { data: [{ ...uploaded2026[0], type: "B가2형" }], isLoading: false } };
    view.refresh();
    await act(async () => { refuse(); });

    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(PRICE_CHANGED)).toBeInTheDocument();
    expect(screen.queryByText(RECORD_CHANGED)).not.toBeInTheDocument();
  });

  it("shows the message when a type chosen during the calendar check also changed the first allocation", async () => {
    mockLookups = {
      "B가2형:2026": { data: rows2026ForTwins, isLoading: false },
      "B통합2형:2026": { data: [{ ...rows2026[0]!, type: "B통합2형" }], isLoading: false },
    };
    mockRecordReads(emptyRecord);
    const calendar = delayedCalendar();
    calendar.install();
    // Opened on a twin type, so no price driver is touched and the save starts without a price key.
    await openEdit({ ...twinsClient, type: "B가2형" });
    fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "TWINS" } });
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    fireEvent.click(saveButton());
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "B통합2형" } });
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "10" } });
    expect(byId("clients-form-voucher-type")).toHaveValue("B통합2형");
    await calendar.finish();

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it("shows the message when the fresh calendar cannot calculate the end date of a save whose type was chosen during the check", async () => {
    const calendar = delayedCalendar();
    // The fresh calendar no longer covers the year of the start date.
    const uncovered = createKrBusinessDayCalendar(KR_BUILTIN_HOLIDAYS, { version: "no-2026", supportedYears: [2024, 2025] });
    calendar.refreshForSave.mockReset().mockImplementationOnce(() => new Promise((resolve) => {
      calendar.finishWith(() => resolve({ ok: true, calendar: uncovered, changed: true }));
    }));
    calendar.install();
    await openCreate({ ...createPrefill, type: undefined });
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-12-28"));
    fireEvent.click(createButton());
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "A가1형" } });
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "10" } });
    await calendar.finish();

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it("shows the message when auth is refetching as the read before the update returns", async () => {
    const bookedClient = { ...unpricedClient, bookingConfirmedAt: "2026-12-10", allocationVersion: "v1" };
    let answer!: () => void;
    mockApiGet.mockImplementation((url) => url === `/admin/service-records/client/${bookedClient.id}`
      ? new Promise((resolve) => { answer = () => resolve({ data: { record: null } }); })
      : Promise.resolve({ data: { exists: false } }));
    const view = await openEdit(bookedClient);
    fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "SINGLETON" } });
    await moveStartDate("2026-12-15", "2026-12-29");
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(`/admin/service-records/client/${bookedClient.id}`));
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    await act(async () => { refetchAuth(); answer(); });

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  async function saveAndConfirmWhileRowsChange(client: Client, question: string) {
    const calendar = calendarThatHoldsTheSecondSave();
    calendar.install();
    const view = await openEdit(client);
    await waitFor(() => expectPrices(storedPrices));
    await moveStartDate("2026-12-15", "2026-12-29");
    fireEvent.click(saveButton());
    const confirmation = (await screen.findByText(question)).closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(confirmation).getByRole("button", { name: "수정" }));
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(2);
    expect(confirmation).toBeInTheDocument();
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    await calendar.finish();
    return confirmation;
  }

  it.each([
    ["contract-information", { ...unpricedClient, documentStatus: "completed" },
      "계약서 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?"],
    ["record-document", { ...unpricedClient, serviceRecordCompleted: true },
      "제공기록지 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?"],
  ] as const)("closes the %s confirmation and shows the message when the rows change after it", async (_label, client, question) => {
    const confirmation = await saveAndConfirmWhileRowsChange(client, question);

    await waitFor(() => expect(confirmation).not.toBeInTheDocument());
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });

  it("closes the end-date change confirmation when another save is dropped behind it", async () => {
    mockApiPost.mockResolvedValue({ data: {
      kind: "SLIDE", decisionKey: "slide-1", sessionCount: 10, refusal: null, preview: null,
      period: {
        before: { startDate: "2026-12-14", endDate: "2026-12-28" },
        after: { startDate: "2026-12-15", endDate: "2026-12-29" },
      },
    } });
    const calendar = calendarThatHoldsTheSecondSave();
    calendar.install();
    const view = await openEdit(unpricedClient);
    await waitFor(() => expectPrices(storedPrices));
    fireEvent.change(screen.getByLabelText("종료일"), { target: { value: "2026-12-29" } });
    fireEvent.click(saveButton());
    const confirmation = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
    // The modal covers the form, so only a programmatic press reaches the save button behind it.
    fireEvent.click(screen.getByRole("button", { name: "저장", hidden: true }));
    expect(calendar.refreshForSave).toHaveBeenCalledTimes(2);
    mockLookups = { 2026: { data: uploaded2026, isLoading: false } };
    view.refresh();
    await calendar.finish();

    await waitFor(() => expect(confirmation).not.toBeInTheDocument());
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(screen.getByText(PRICE_CHANGED)).toBeInTheDocument();
  });
});

describe("ClientFormDialog conditions of the start date notice", () => {
  it("shows it on an edit of a client without stored amounts", async () => {
    mockLookups = { 2026: failedRead };
    await openEdit(unpricedClient);

    expectPrices(["", "", ""]);
    expectLoadFailedAtStartDate();
  });

  it("shows nothing for hand-changed stored amounts when the new year's lookup failed", async () => {
    mockLookups = { 2027: failedRead };
    await openEdit({ ...unpricedClient, fullPrice: "1234000", grant: "900000", actualPrice: "334000" });
    await moveStartDate("2027-01-04", "2027-01-15");

    expectPrices(["1,234,000", "900,000", "334,000"]);
    expectNoLoadFailed();
  });

  it("shows it for partly stored amounts once the amounts were cleared", async () => {
    mockLookups = { 2026: failedRead };
    await openEdit({ ...unpricedClient, fullPrice: "1500000" });
    expectNoLoadFailed();
    fireEvent.click(screen.getByRole("tab", { name: "자부담 고객" }));
    fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "A가1형" } });

    expectPrices(["", "", ""]);
    expectLoadFailedAtStartDate();
  });

  async function typeAnAmountOverAFailedLookup() {
    mockLookups = { 2026: failedRead };
    const view = await openCreate();
    fireEvent.change(priceInputs()[0], { target: { value: "1700000" } });
    expectNoLoadFailed();
    return view;
  }

  it("shows it again after the form is opened again", async () => {
    const view = await typeAnAmountOverAFailedLookup();
    view.rerender(view.form(false));
    await act(async () => { await Promise.resolve(); });
    view.rerender(view.form(true));
    await waitFor(() => expectPrices(["", "", ""]));

    await waitFor(() => expectLoadFailedAtStartDate());
  });

  it("shows it again after self-pay is switched on and off", async () => {
    await typeAnAmountOverAFailedLookup();
    fireEvent.click(screen.getByRole("tab", { name: "자부담 고객" }));
    fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
    fireEvent.change(byId("clients-form-voucher-type"), { target: { value: "A가1형" } });

    expectLoadFailedAtStartDate();
  });

  const twoDurations: MockLookup = { data: [rows2026[0]!, { ...rows2026[0]!, id: 9, duration: "15" }], isLoading: false };

  it.each([
    ["shows it again after a duration is chosen", "15", true],
    ["keeps it hidden when the duration is only cleared", "", false],
  ] as const)("%s", async (_label, duration, shown) => {
    mockLookups = { 2026: twoDurations };
    const view = await openCreate();
    fireEvent.change(priceInputs()[0], { target: { value: "1700000" } });
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: duration } });
    mockLookups = { 2026: failedRead };
    view.refresh();

    expect(screen.queryAllByText(LOAD_FAILED)).toHaveLength(shown ? 1 : 0);
  });
});
