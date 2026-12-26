import { createProblemDetails } from "@babyjamjam/shared";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render } from "@/test-utils/render-client-form";

import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";

import { CLIENT_FORM_STEPPER_STEPS, ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockVoucherPriceLookup = jest.fn();
let mockVoucherQuery2027: { data?: ReadonlyArray<Record<string, string | number | null>>; isLoading: boolean; isPaused?: boolean; isError?: boolean } | undefined;
let mockVoucherQuery2026: typeof mockVoucherQuery2027;
let mockVoucherQuery2025: typeof mockVoucherQuery2027;
const listedVoucherYears = [2026, 2027];
let mockVoucherYears: number[] | undefined = listedVoucherYears;

const mockOutOfPocketPriceInfos = [
  { id: 1, duration: 5, fullPrice: "815000" },
  { id: 2, duration: 10, fullPrice: "1620000" },
  { id: 3, duration: 15, fullPrice: "2425000" },
];

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
}));

const mockVoucherPriceInfosByYear: Record<number, Array<Record<string, string | number>>> = {
  2026: [{ id: 1, type: "A가1형", duration: "10", fullPrice: "1,500,000", grant: "1,050,000", actualPrice: "450,000" }],
  2027: [{ id: 2, type: "A가1형", duration: "10", fullPrice: "1,600,000", grant: "1,100,000", actualPrice: "500,000" }],
};

jest.mock("@/hooks/useVoucherData", () => ({
  useAvailableClientAreas: () => ({ data: [], isLoading: false }),
  useAreaTemplates: () => ({ data: [], isLoading: false }),
  useOutOfPocketPriceInfos: () => ({ data: mockOutOfPocketPriceInfos, isError: false, isLoading: false }),
  useVoucherPriceInfos: (type: string, year?: number) => {
    mockVoucherPriceLookup(type, year);
    const lookUp = (lookupYear: number) => {
      const override = { 2025: mockVoucherQuery2025, 2026: mockVoucherQuery2026, 2027: mockVoucherQuery2027 }[lookupYear];
      return override ?? { data: mockVoucherPriceInfosByYear[lookupYear] ?? [], isLoading: false };
    };
    if (!type) return { data: [], isLoading: false };
    if (year !== undefined) return lookUp(year);
    // Without a year the backend returns every year's rows for the type.
    const queries = [2025, 2026, 2027].map((lookupYear) => ({ lookupYear, ...lookUp(lookupYear) }));
    const isLoading = queries.some((query) => query.isLoading);
    const isPaused = queries.some((query) => query.isPaused);
    const isError = queries.some((query) => query.isError);
    return {
      data: isLoading || isPaused || isError ? undefined : queries.flatMap(
        ({ lookupYear, data }) => (data ?? []).map((row) => ({ ...row, year: lookupYear })),
      ),
      isLoading,
      isPaused,
      isError,
    };
  },
  useVoucherYears: () => ({ data: mockVoucherYears, isLoading: mockVoucherYears === undefined }),
}));

jest.mock("@/stores/client-dialog-store", () => {
  const state = { prefillName: "", clearPrefillName: jest.fn() };

  return {
    useClientDialogStore: (selector: (value: typeof state) => unknown) => selector(state),
  };
});

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("../EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => <div data-testid="employee-autocomplete" />,
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: () => null,
}));

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
  },
}));

const mockApiGet = api.get as jest.MockedFunction<typeof api.get>;

// 2026-11-02 (Mon) .. 2026-11-13 (Fri) is exactly 10 business days.
const savedClient: Client = {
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
  type: null,
  duration: 10,
  fullPrice: "1700000",
  grant: "0",
  actualPrice: "1700000",
  startDate: "2026-11-02",
  endDate: "2026-11-13",
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: "pre_booking",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
};

const savedVoucherClient: Client = {
  ...savedClient,
  type: "A가1형",
  fullPrice: "1500000",
  grant: "1050000",
  actualPrice: "450000",
  voucherClient: true,
};

const openForm = async (client: Client) => {
  render(<ClientFormDialog open client={client} onClose={jest.fn()} />);
  await act(async () => {
    await Promise.resolve();
  });
  await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(client.name));
  await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
};

const selectById = (id: string) => document.getElementById(id) as HTMLSelectElement;

// Once staff change a price driver, the price table re-prices the form. Landing back on the
// opening driver values does not make that a no-op: the prices shown must be what gets saved.
describe("ClientFormDialog price baseline is frozen after the first price edit or driver change", () => {
  beforeEach(() => {
    mockVoucherQuery2027 = undefined;
    mockVoucherPriceLookup.mockClear();
    HTMLElement.prototype.scrollTo = jest.fn();
    mockApiGet.mockReset();
    mockApiGet.mockResolvedValue({ data: { exists: false } });
    mockUpdateClient.mockReset();
    mockUpdateClient.mockResolvedValue(savedClient);
  });

  it("uses the start year for a spanning client and saves an unrelated edit without prices", async () => {
    jest.useFakeTimers({ now: new Date("2027-01-10T12:00:00Z") });
    try {
      await openForm({ ...savedVoucherClient, startDate: "2026-12-23", endDate: "2027-01-05" });
      expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2026);
      expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,500,000");
      expect(screen.getByLabelText("정부지원금")).toHaveValue("1,050,000");
      expect(screen.getByLabelText("본인부담금")).toHaveValue("450,000");

      fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 서구" } });
      fireEvent.click(screen.getByRole("button", { name: "저장" }));
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({
        id: savedVoucherClient.id,
        dto: { address: "인천시 서구" },
      }));
    } finally {
      jest.useRealTimers();
    }
  });

  it("honors a stored issuance year and then a staff choice on a spanning client", async () => {
    jest.useFakeTimers({ now: new Date("2027-01-10T12:00:00Z") });
    try {
      await openForm({
        ...savedVoucherClient,
        startDate: "2026-12-23",
        endDate: "2027-01-05",
        voucherIssuanceYear: 2027,
      });
      expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2027);
      fireEvent.change(selectById("clients-form-voucher-year"), { target: { value: "2026" } });
      expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2026);
    } finally {
      jest.useRealTimers();
    }
  });

  it("requests the stored start year for a client with a session cut", async () => {
    jest.useFakeTimers({ now: new Date("2027-01-10T12:00:00Z") });
    try {
      await openForm({
        ...savedVoucherClient,
        originalDuration: 15,
        startDate: "2026-12-23",
        endDate: "2027-01-07",
      });
      expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2026);
    } finally {
      jest.useRealTimers();
    }
  });

  it("sends the table price after the duration goes 10 -> 5 -> 10 on a client with a saved price", async () => {
    await openForm(savedClient);
    expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,700,000");

    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "5" } });
    await waitFor(() => expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("815,000"));
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "10" } });
    await waitFor(() => expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,620,000"));
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-11-13"));
    fireEvent.click(screen.getByRole("button", { name: "저장" }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: savedClient.id,
      dto: { fullPrice: "1620000", actualPrice: "1620000" },
    });
  });

  it("sends the new year's prices after the voucher year is changed and the duration reselected", async () => {
    await openForm(savedVoucherClient);
    expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,500,000");

    fireEvent.change(selectById("clients-form-voucher-year"), { target: { value: "2027" } });
    await waitFor(() => expect(screen.getByLabelText("서비스 기간")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "10" } });
    await waitFor(() => expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,600,000"));
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-11-13"));
    fireEvent.click(screen.getByRole("button", { name: "저장" }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: savedClient.id,
      dto: { fullPrice: "1600000", grant: "1100000", actualPrice: "500000" },
    });
  });
});

describe("ClientFormDialog voucher price year changes", () => {
  const mockCalendar = jest.mocked(useBusinessDayCalendar);
  const defaultCalendar = mockCalendar.getMockImplementation()!;
  const pending = { isLoading: true };
  const failed = { isLoading: false, isError: true };
  const prices2027 = mockVoucherPriceInfosByYear[2027];
  const noStoredPrices = {
    ...savedVoucherClient, startDate: "2026-12-14", endDate: null, fullPrice: null, grant: null, actualPrice: null,
  };
  const createPrefill = {
    name: savedClient.name,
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
  const priceInputs = () => [
    screen.getByLabelText("총 서비스 금액"),
    screen.getByLabelText("정부지원금"),
    screen.getByLabelText("본인부담금"),
  ];

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00Z") });
    mockVoucherQuery2027 = undefined;
    mockVoucherPriceLookup.mockClear();
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockCreateClient.mockReset().mockResolvedValue(savedVoucherClient);
    mockUpdateClient.mockReset().mockResolvedValue(savedVoucherClient);
    HTMLElement.prototype.scrollTo = jest.fn();
  });

  afterEach(() => {
    mockCalendar.mockImplementation(defaultCalendar);
    jest.useRealTimers();
  });

  function expectPriceValues(values: string[]) {
    priceInputs().forEach((input, index) => expect(input).toHaveValue(values[index]));
  }

  it.each(["after closing", "without closing"])("fills cached prices for a second client %s and only saves the address", async (transition) => {
    const firstClient = { ...noStoredPrices, startDate: savedVoucherClient.startDate, endDate: savedVoucherClient.endDate };
    const secondClient = { ...firstClient, id: 78, name: "이산모", phone: "01012345679" };
    const prices = ["1,500,000", "1,050,000", "450,000"];
    const view = render(<ClientFormDialog open client={firstClient} onClose={onClose} />);
    await waitFor(() => expectPriceValues(prices));

    if (transition === "after closing") {
      view.rerender(<ClientFormDialog open={false} onClose={onClose} />);
    }
    view.rerender(<ClientFormDialog open client={secondClient} onClose={onClose} />);
    await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(secondClient.name));
    await waitFor(() => expectPriceValues(prices));

    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 서구" } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({
      id: secondClient.id,
      dto: { address: "인천시 서구" },
    }));
  });

  async function moveStartDateTo2027() {
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2027-01-04" } });
    expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2027);
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2027-01-15"));
  }

  function selectSingleton() {
    fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "SINGLETON" } });
  }

  async function openCreateDialog() {
    const ui = <ClientFormDialog open prefill={createPrefill} onClose={onClose} />;
    const view = render(ui);
    await waitFor(() => expectPriceValues(["1,500,000", "1,050,000", "450,000"]));
    await waitFor(() => expect(createButton()).toBeEnabled());
    selectSingleton();
    return { ...view, refresh: () => view.rerender(<ClientFormDialog open prefill={createPrefill} onClose={onClose} />) };
  }

  it.each(["dialog", "panel"])("waits for 2027 prices and creates with those amounts in the %s", async (surface) => {
    mockVoucherQuery2027 = surface === "panel" ? { isLoading: false, isPaused: true } : pending;
    const lastStep = CLIENT_FORM_STEPPER_STEPS.length - 1;
    const panel = (activeStep: number) => (
      <ClientFormPanel prefill={createPrefill} onClose={onClose} activeStep={activeStep}
        renderLayout={({ content, footer }) => <>{content}{footer}</>} />
    );
    const view = surface === "panel" ? render(panel(1)) : await openCreateDialog();
    if (surface === "panel") {
      await waitFor(() => expectPriceValues(["1,500,000", "1,050,000", "450,000"]));
      selectSingleton();
      view.rerender(panel(lastStep));
      await waitFor(() => expect(createButton()).toBeEnabled());
    }

    await moveStartDateTo2027();
    expect(createButton()).toBeDisabled();
    fireEvent.click(createButton());
    expect(mockCreateClient).not.toHaveBeenCalled();

    mockVoucherQuery2027 = { data: prices2027, isLoading: false };
    view.rerender(surface === "panel" ? panel(lastStep) : <ClientFormDialog open prefill={createPrefill} onClose={onClose} />);
    expect(createButton()).toBeEnabled();
    fireEvent.click(createButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      startDate: "2027-01-04", fullPrice: "1600000", grant: "1100000", actualPrice: "500000",
    })));
  });

  it.each(["dialog", "panel"])("locks all three price inputs during a paused 2027 lookup in the %s", async (surface) => {
    const lastStep = CLIENT_FORM_STEPPER_STEPS.length - 1;
    const form = (activeStep: number) => surface === "panel"
      ? <ClientFormPanel open prefill={createPrefill} onClose={onClose} activeStep={activeStep}
          renderLayout={({ content, footer }) => <>{content}{footer}</>} />
      : <ClientFormDialog open prefill={createPrefill} onClose={onClose} />;
    const view = render(form(1));
    await waitFor(() => expectPriceValues(["1,500,000", "1,050,000", "450,000"]));
    selectSingleton();
    view.rerender(form(lastStep));
    await waitFor(() => expect(createButton()).toBeEnabled());

    mockVoucherQuery2027 = { isLoading: false, isPaused: true };
    await moveStartDateTo2027();
    expect(createButton()).toBeDisabled();
    fireEvent.click(createButton());
    expect(mockCreateClient).not.toHaveBeenCalled();

    view.rerender(form(1));
    expectPriceValues(["", "", ""]);
    priceInputs().forEach((input) => expect(input).toBeDisabled());

    mockVoucherQuery2027 = { data: prices2027, isLoading: false };
    view.rerender(form(1));
    await waitFor(() => expectPriceValues(["1,600,000", "1,100,000", "500,000"]));
    priceInputs().forEach((input) => expect(input).toBeEnabled());
    view.rerender(form(lastStep));
    expect(createButton()).toBeEnabled();
  });

  it("refuses creation if the voucher year changes during the calendar refresh and saves current prices on retry", async () => {
    const calendar = defaultCalendar();
    let finishRefresh!: () => void;
    const refreshForSave = jest.fn(calendar.refreshForSave).mockReturnValueOnce(new Promise((resolve) => {
      finishRefresh = () => resolve({ ok: true, calendar: calendar.calendar, changed: false });
    }));
    mockCalendar.mockReturnValue({ ...calendar, refreshForSave });
    onClose.mockClear();
    await openCreateDialog();

    fireEvent.click(createButton());
    expect(refreshForSave).toHaveBeenCalledTimes(1);
    await moveStartDateTo2027();
    expectPriceValues(["1,600,000", "1,100,000", "500,000"]);
    await act(async () => { finishRefresh(); });

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(createButton()).toBeEnabled();
    fireEvent.click(createButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
    expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      startDate: "2027-01-04", fullPrice: "1600000", grant: "1100000", actualPrice: "500000",
    }));
  });

  it("clears the 2026 amounts after a failed lookup and still requires a confirmed voucher type", async () => {
    const view = await openCreateDialog();
    mockVoucherQuery2027 = pending;
    await moveStartDateTo2027();
    mockVoucherQuery2027 = failed;
    view.refresh();

    await waitFor(() => expectPriceValues(["", "", ""]));
    expect(createButton()).toBeEnabled();
    fireEvent.click(createButton());
    expect(await screen.findByText("해당 연도에 등록된 바우처 유형을 선택해 주세요.")).toBeInTheDocument();
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it("creates without prices when the 2027 rows confirm the type but lack the selected duration", async () => {
    const view = await openCreateDialog();
    mockVoucherQuery2027 = pending;
    await moveStartDateTo2027();
    mockVoucherQuery2027 = { data: [{ ...prices2027[0], duration: "5" }], isLoading: false };
    view.refresh();

    await waitFor(() => expectPriceValues(["", "", ""]));
    expect(createButton()).toBeEnabled();
    fireEvent.click(createButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      fullPrice: null, grant: null, actualPrice: null,
    })));
  });

  it("keeps manually edited amounts through pending and failed lookups and creates once the type is confirmed", async () => {
    const view = await openCreateDialog();
    ["1700000", "1150000", "550000"].forEach((value, index) => {
      fireEvent.change(priceInputs()[index], { target: { value } });
    });

    mockVoucherQuery2027 = pending;
    await moveStartDateTo2027();
    expect(createButton()).toBeEnabled();
    mockVoucherQuery2027 = failed;
    view.refresh();
    await waitFor(() => expectPriceValues(["1,700,000", "1,150,000", "550,000"]));
    fireEvent.click(createButton());
    expect(await screen.findByText("해당 연도에 등록된 바우처 유형을 선택해 주세요.")).toBeInTheDocument();
    expect(mockCreateClient).not.toHaveBeenCalled();

    mockVoucherQuery2027 = { data: prices2027, isLoading: false };
    view.refresh();
    expectPriceValues(["1,700,000", "1,150,000", "550,000"]);
    fireEvent.click(createButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      fullPrice: "1700000", grant: "1150000", actualPrice: "550000",
    })));
  });

  it("saves an unrelated edit with no prices while the opening lookup is pending", async () => {
    mockVoucherQuery2027 = pending;
    await openForm({ ...noStoredPrices, startDate: "2027-01-04" });
    expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2027);
    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 서구" } });
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({
      id: savedVoucherClient.id, dto: { address: "인천시 서구" },
    }));
  });

  it("saves a co-payment received date edit while the opening price lookup is pending", async () => {
    mockVoucherQuery2027 = pending;
    await openForm({ ...noStoredPrices, startDate: "2027-01-04" });
    expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2027);

    fireEvent.change(screen.getByLabelText("본인부담금 수령일"), { target: { value: "2027-01-05" } });
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({
      id: savedVoucherClient.id, dto: { copaymentReceivedDate: "2027-01-05" },
    }));
  });

  it("saves only the co-payment received date after the desktop price table fills the amounts", async () => {
    await openForm({ ...noStoredPrices, startDate: savedVoucherClient.startDate, endDate: savedVoucherClient.endDate });
    await waitFor(() => expectPriceValues(["1,500,000", "1,050,000", "450,000"]));

    fireEvent.change(screen.getByLabelText("본인부담금 수령일"), { target: { value: "2026-11-10" } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({
      id: savedVoucherClient.id, dto: { copaymentReceivedDate: "2026-11-10" },
    }));
  });

  it("saves only the address when the opening lookup resolves during the calendar refresh", async () => {
    mockVoucherQuery2027 = pending;
    const calendar = defaultCalendar();
    let finishRefresh!: () => void;
    const refreshForSave = jest.fn(calendar.refreshForSave).mockReturnValueOnce(new Promise((resolve) => {
      finishRefresh = () => resolve({ ok: true, calendar: calendar.calendar, changed: false });
    }));
    mockCalendar.mockReturnValue({ ...calendar, refreshForSave });
    const client = { ...noStoredPrices, startDate: "2027-01-04", endDate: "2027-01-15" };
    const form = () => <ClientFormDialog open client={client} onClose={onClose} />;
    const view = render(form());
    await waitFor(() => expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2027));
    expectPriceValues(["", "", ""]);

    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 서구" } });
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    expect(refreshForSave).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockVoucherQuery2027 = { data: prices2027, isLoading: false };
    view.rerender(form());
    await waitFor(() => expectPriceValues(["1,600,000", "1,100,000", "500,000"]));
    await act(async () => { finishRefresh(); });

    expect(mockUpdateClient.mock.calls).toEqual([[{
      id: client.id, dto: { address: "인천시 서구" },
    }]]);
  });

  it("waits after a pricing edit, then saves without the 2026 prices after the lookup fails", async () => {
    const view = render(<ClientFormDialog open client={noStoredPrices} onClose={onClose} />);
    await waitFor(() => expectPriceValues(["1,500,000", "1,050,000", "450,000"]));

    mockVoucherQuery2027 = pending;
    await moveStartDateTo2027();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockVoucherQuery2027 = failed;
    view.rerender(<ClientFormDialog open client={noStoredPrices} onClose={onClose} />);
    await waitFor(() => expectPriceValues(["", "", ""]));
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0]).toMatchObject({
      id: savedVoucherClient.id, dto: { startDate: "2027-01-04" },
    });
    for (const field of ["fullPrice", "grant", "actualPrice"]) {
      expect(mockUpdateClient.mock.calls[0][0].dto).not.toHaveProperty(field);
    }
  });

  it("keeps stored prices and sends only the unrelated edit after a failed lookup", async () => {
    mockVoucherQuery2027 = failed;
    await openForm({ ...savedVoucherClient, startDate: "2027-01-04", endDate: "2027-01-15" });
    expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2027);
    expectPriceValues(["1,500,000", "1,050,000", "450,000"]);
    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 서구" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({
      id: savedVoucherClient.id, dto: { address: "인천시 서구" },
    }));
    expectPriceValues(["1,500,000", "1,050,000", "450,000"]);
  });

  it("refuses an update if the voucher year changes during the client overview read", async () => {
    const bookedClient = { ...noStoredPrices, bookingConfirmedAt: "2026-12-10", allocationVersion: "v1" };
    const overviewUrl = `/admin/service-records/client/${bookedClient.id}`;
    let finishOverview!: () => void;
    mockApiGet.mockImplementation((url) => url === overviewUrl
      ? new Promise((resolve) => { finishOverview = () => resolve({ data: { record: null } }); })
      : Promise.resolve({ data: { exists: false } }));
    await openForm(bookedClient);
    selectSingleton();
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-12-15" } });
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-12-29"));
    expectPriceValues(["1,500,000", "1,050,000", "450,000"]);

    fireEvent.click(saveButton());
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(overviewUrl));
    expect(mockUpdateClient).not.toHaveBeenCalled();
    await moveStartDateTo2027();
    expectPriceValues(["1,600,000", "1,100,000", "500,000"]);
    await act(async () => { finishOverview(); });

    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("waits during a start-date confirmation and discards its saved payload if the price lookup fails", async () => {
    mockVoucherQuery2027 = { data: prices2027, isLoading: false };
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-price-retry" }),
          startDateLock: { serviceStarted: true, recordedSessionCount: 1 },
        },
      },
    });
    const ui = () => <ClientFormDialog open client={noStoredPrices} onClose={onClose} />;
    const view = render(ui());
    await waitFor(() => expectPriceValues(["1,500,000", "1,050,000", "450,000"]));
    await moveStartDateTo2027();
    fireEvent.click(saveButton());

    const confirmation = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
    const moveRecords = () => within(confirmation).getByRole("button", { name: "모두 옮기기" });
    expect(mockUpdateClient).toHaveBeenCalledWith(expect.objectContaining({
      dto: expect.objectContaining({ fullPrice: "1600000", grant: "1100000", actualPrice: "500000" }),
    }));
    mockVoucherQuery2027 = pending;
    view.rerender(ui());
    expect(moveRecords()).toBeDisabled();

    mockVoucherQuery2027 = failed;
    view.rerender(ui());
    fireEvent.click(moveRecords());
    await waitFor(() => expect(confirmation).not.toBeInTheDocument());
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });
});

describe("ClientFormDialog repricing stored voucher amounts after a start-year change", () => {
  const client = {
    ...savedVoucherClient,
    startDate: "2026-12-14",
    endDate: "2026-12-28",
  };
  const storedPrices = ["1,500,000", "1,050,000", "450,000"];
  const newPrices = ["1,600,000", "1,100,000", "500,000"];
  const clientStartingIn2027 = {
    ...client,
    startDate: "2027-01-04",
    endDate: "2027-01-15",
    fullPrice: "1600000",
    grant: "1100000",
    actualPrice: "500000",
  };
  const repricedDto = {
    startDate: "2027-01-04", fullPrice: "1600000", grant: "1100000", actualPrice: "500000",
  };
  const mockCalendar = jest.mocked(useBusinessDayCalendar);
  const defaultCalendar = mockCalendar.getMockImplementation()!;
  const onClose = jest.fn();
  const saveButton = () => screen.getByRole("button", { name: "저장" });
  const priceInputs = () => ["총 서비스 금액", "정부지원금", "본인부담금"].map((label) => screen.getByLabelText(label));
  const expectPrices = (prices: string[]) => {
    priceInputs().forEach((input, index) => expect(input).toHaveValue(prices[index]));
  };
  const form = (snapshot: Client = client) => <ClientFormDialog open client={snapshot} onClose={onClose} />;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date("2026-12-23T12:00:00+09:00") });
    mockVoucherQuery2026 = undefined;
    mockVoucherQuery2027 = undefined;
    mockVoucherPriceLookup.mockClear();
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockUpdateClient.mockReset().mockResolvedValue(client);
    HTMLElement.prototype.scrollTo = jest.fn();
  });

  afterEach(() => {
    mockVoucherQuery2026 = undefined;
    mockVoucherQuery2027 = undefined;
    mockVoucherYears = listedVoucherYears;
    mockCalendar.mockImplementation(defaultCalendar);
    jest.useRealTimers();
  });

  async function moveStart(startDate = "2027-01-04", endDate = "2027-01-15") {
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: startDate } });
    expect(screen.getByLabelText("시작일")).toHaveValue(startDate);
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue(endDate));
  }

  async function clickSave() {
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    return mockUpdateClient.mock.calls[0][0].dto;
  }

  function expectNoPrices(dto: unknown) {
    for (const field of ["fullPrice", "grant", "actualPrice"]) expect(dto).not.toHaveProperty(field);
  }

  it.each([
    ["plain", client],
    ["comma-formatted", { ...client, fullPrice: "1,500,000", grant: "1,050,000", actualPrice: "450,000" }],
  ] as const)("shows and saves all three new amounts for %s stored prices", async (_format, snapshot) => {
    await openForm(snapshot);
    await moveStart();
    expectPrices(newPrices);
    expect(await clickSave()).toMatchObject(repricedDto);
  });

  it("keeps all stored amounts when even one amount differs from the opening table", async () => {
    await openForm({ ...client, grant: "1060000" });
    await moveStart();
    expectPrices(["1,500,000", "1,060,000", "450,000"]);
    const dto = await clickSave();
    expect(dto).toMatchObject({ startDate: repricedDto.startDate });
    expectNoPrices(dto);
  });

  it.each([
    ["fullPrice", "1510000", ["1,510,000", "1,050,000", "450,000"]],
    ["actualPrice", "460000", ["1,500,000", "1,050,000", "460,000"]],
  ] as const)("keeps all stored amounts when only %s differs from the opening table", async (field, amount, prices) => {
    await openForm({ ...client, [field]: amount });
    await moveStart();
    expectPrices([...prices]);
    const dto = await clickSave();
    expect(dto).toMatchObject({ startDate: repricedDto.startDate });
    expectNoPrices(dto);
  });

  it("sends the unchanged grant together with the other two new amounts", async () => {
    mockVoucherQuery2027 = {
      isLoading: false, data: [{ ...mockVoucherPriceInfosByYear[2027][0], grant: "1,050,000" }],
    };
    await openForm(client);
    await moveStart();
    expectPrices(["1,600,000", "1,050,000", "500,000"]);
    expect(await clickSave()).toMatchObject({ ...repricedDto, grant: "1050000" });
  });

  it("reprices the next client in the same dialog after a manual price edit", async () => {
    const view = render(form(savedVoucherClient));
    await waitFor(() => expectPrices(storedPrices));
    fireEvent.change(priceInputs()[0], { target: { value: "1510000" } });
    expectPrices(["1,510,000", "1,050,000", "450,000"]);

    const nextClient = { ...client, id: 78, name: "김고객" };
    view.rerender(form(nextClient));
    await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(nextClient.name));
    await moveStart();
    expectPrices(newPrices);
    expect(await clickSave()).toMatchObject(repricedDto);
    expect(mockUpdateClient.mock.calls[0][0].id).toBe(nextClient.id);
  });

  it("saves the selected duration and its prices after date-driven repricing", async () => {
    mockVoucherQuery2027 = {
      isLoading: false,
      data: [
        ...mockVoucherPriceInfosByYear[2027],
        { id: 3, type: "A가1형", duration: "5", fullPrice: "800,000", grant: "550,000", actualPrice: "250,000" },
      ],
    };
    await openForm(client);
    await moveStart();
    expectPrices(newPrices);
    fireEvent.change(screen.getByLabelText("서비스 기간"), { target: { value: "5" } });
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2027-01-08"));
    expectPrices(["800,000", "550,000", "250,000"]);
    expect(await clickSave()).toMatchObject({
      startDate: "2027-01-04", endDate: "2027-01-08", duration: 5,
      fullPrice: "800000", grant: "550000", actualPrice: "250000",
    });
  });

  it("keeps stored amounts editable and sends no prices when the start date is cleared", async () => {
    await openForm(clientStartingIn2027);
    await moveStart("", "");
    expectPrices(newPrices);
    priceInputs().forEach((input) => expect(input).toBeEnabled());
    const dto = await clickSave();
    expect(dto).toMatchObject({ startDate: null, endDate: null });
    expectNoPrices(dto);
  });

  it("keeps stored amounts when the start date moves to a year without a price table", async () => {
    await openForm(clientStartingIn2027);
    await moveStart("2028-01-03", "");
    expectPrices(newPrices);
    priceInputs().forEach((input) => expect(input).toBeEnabled());
    expect(saveButton()).toBeDisabled();
  });

  it("reprices when a start date in another year is entered after clearing it", async () => {
    await openForm(clientStartingIn2027);
    await moveStart("", "");
    await moveStart(client.startDate, client.endDate);
    expectPrices(storedPrices);
    expect(await clickSave()).toMatchObject({
      startDate: client.startDate, fullPrice: "1500000", grant: "1050000", actualPrice: "450000",
    });
  });

  it("keeps a manual amount together with the other opening amounts after the start year changes", async () => {
    await openForm(client);
    fireEvent.change(priceInputs()[0], { target: { value: "1510000" } });
    await moveStart();
    expectPrices(["1,510,000", "1,050,000", "450,000"]);
    const dto = await clickSave();
    expect(dto).toMatchObject({ startDate: repricedDto.startDate, fullPrice: "1510000" });
    expect(dto).not.toHaveProperty("grant");
    expect(dto).not.toHaveProperty("actualPrice");
  });

  it("keeps the visible new-year amounts when one is manually edited and the date is moved back", async () => {
    await openForm(client);
    await moveStart();
    expectPrices(newPrices);
    fireEvent.change(priceInputs()[0], { target: { value: "1610000" } });
    await moveStart(client.startDate, client.endDate);
    expectPrices(["1,610,000", "1,100,000", "500,000"]);
    expect(await clickSave()).toEqual({ fullPrice: "1610000", grant: "1100000", actualPrice: "500000" });
  });

  it("restores the stored amounts after the date returns to the opening year", async () => {
    await openForm(client);
    await moveStart();
    expectPrices(newPrices);
    await moveStart(client.startDate, client.endDate);
    expectPrices(storedPrices);
    expect(await clickSave()).toEqual({});
  });

  it.each([
    ["opening", { isLoading: true }, undefined],
    ["destination", undefined, { isLoading: true }],
    ["paused destination", undefined, { isLoading: false, isPaused: true }],
  ] as const)("blanks and locks all amounts and waits during a pending %s lookup", async (_lookup, opening, destination) => {
    mockVoucherQuery2026 = opening;
    mockVoucherQuery2027 = destination;
    const view = render(form());
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(client.name));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await moveStart();
    expectPrices(["", "", ""]);
    priceInputs().forEach((input) => expect(input).toBeDisabled());
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockVoucherQuery2026 = undefined;
    mockVoucherQuery2027 = undefined;
    view.rerender(form());
    expectPrices(newPrices);
    expect(await clickSave()).toMatchObject(repricedDto);
  });

  it.each([
    ["destination lookup fails", undefined, { isLoading: false, isError: true }],
    ["destination has no matching duration", undefined, {
      isLoading: false, data: [{ ...mockVoucherPriceInfosByYear[2027][0], duration: "5" }],
    }],
    ["destination has an incomplete row", undefined, {
      isLoading: false, data: [{ ...mockVoucherPriceInfosByYear[2027][0], grant: null }],
    }],
    ["opening lookup fails", { isLoading: false, isError: true }, undefined],
    ["opening has no matching duration", { isLoading: false, data: [] }, undefined],
  ] as const)("restores the stored amounts and saves only dates when the %s", async (_result, opening, destination) => {
    const view = render(form());
    await waitFor(() => expectPrices(storedPrices));
    mockVoucherQuery2027 = { isLoading: true };
    await moveStart();
    expect(saveButton()).toBeDisabled();

    mockVoucherQuery2026 = opening;
    mockVoucherQuery2027 = destination;
    view.rerender(form());
    expectPrices(storedPrices);
    priceInputs().forEach((input) => expect(input).toBeEnabled());
    const dto = await clickSave();
    expect(dto).toMatchObject({ startDate: repricedDto.startDate });
    expectNoPrices(dto);
  });

  it("retries a server-confirmed start-date change with the same three new amounts", async () => {
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-voucher-reprice" }),
          startDateLock: { serviceStarted: true, recordedSessionCount: 1 },
        },
      },
    });
    await openForm(client);
    await moveStart();
    expect(await clickSave()).toMatchObject(repricedDto);
    const confirmation = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "모두 옮기기" }));
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
    expect(mockUpdateClient.mock.calls[1][0].dto).toMatchObject({ ...repricedDto, startDateChangeMode: "MOVE" });
  });

  it.each([
    ["contract", { documentStatus: "completed" }],
    ["record document", { serviceRecordCompleted: true }],
  ] as const)("keeps the new amounts after the %s confirmation", async (_kind, document) => {
    await openForm({ ...client, ...document });
    await moveStart();
    fireEvent.click(saveButton());
    const confirmation = await screen.findByRole("dialog", { name: "확인이 필요해요" });
    expect(mockUpdateClient).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "수정" }));
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient.mock.calls[0][0].dto).toMatchObject(repricedDto);
  });

  it.each(["opening", "destination"])("discards a save from the %s year when the calendar check outlives that lookup year", async (from) => {
    const calendar = defaultCalendar();
    let finishRefresh!: () => void;
    const refreshForSave = jest.fn(calendar.refreshForSave).mockReturnValueOnce(new Promise((resolve) => {
      finishRefresh = () => resolve({ ok: true, calendar: calendar.calendar, changed: false });
    }));
    mockCalendar.mockReturnValue({ ...calendar, refreshForSave });
    await openForm(client);
    if (from === "destination") await moveStart();
    fireEvent.click(saveButton());
    expect(refreshForSave).toHaveBeenCalledTimes(1);
    if (from === "destination") await moveStart(client.startDate, client.endDate);
    else await moveStart();
    await act(async () => { finishRefresh(); });
    expect(mockUpdateClient).not.toHaveBeenCalled();
    if (from === "destination") expectNoPrices(await clickSave());
    else expect(await clickSave()).toMatchObject(repricedDto);
  });

  it.each([
    ["cut", { ...client, originalDuration: 15 }],
    ["self-pay", { ...client, voucherClient: false }],
  ] as const)("preserves the base behavior for a %s client", async (_kind, snapshot) => {
    await openForm(snapshot);
    await moveStart();
    if (snapshot.voucherClient) {
      expectPrices(storedPrices);
      priceInputs().forEach((input) => expect(input).toBeDisabled());
    } else {
      expect(screen.getByLabelText("총 서비스 금액")).toHaveValue(storedPrices[0]);
    }
    expectNoPrices(await clickSave());
  });

  it("preserves the existing price lookup and save behavior for a client without stored amounts", async () => {
    const snapshot = { ...client, fullPrice: null, grant: null, actualPrice: null };
    const view = render(form(snapshot));
    await waitFor(() => expectPrices(storedPrices));
    mockVoucherPriceLookup.mockClear();
    mockVoucherQuery2027 = { isLoading: true };
    await moveStart();
    expect(mockVoucherPriceLookup).not.toHaveBeenCalledWith("A가1형", 2026);
    expect(saveButton()).toBeDisabled();
    mockVoucherQuery2027 = undefined;
    view.rerender(form(snapshot));
    expectPrices(newPrices);
    expect(await clickSave()).toMatchObject(repricedDto);
  });

  it("changes a start date within the opening year without sending prices", async () => {
    await openForm(client);
    await moveStart("2026-12-15", "2026-12-29");
    expectPrices(storedPrices);
    const dto = await clickSave();
    expect(dto).toMatchObject({ startDate: "2026-12-15" });
    expectNoPrices(dto);
  });

  it("saves an unrelated edit without sending the stored table amounts", async () => {
    await openForm(client);
    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 서구" } });
    expect(await clickSave()).toEqual({ address: "인천시 서구" });
  });

  it("saves only the address when the year list arrives without the client's start year", async () => {
    mockVoucherYears = undefined;
    const calendar = defaultCalendar();
    let finishRefresh!: () => void;
    const refreshForSave = jest.fn(calendar.refreshForSave).mockReturnValueOnce(new Promise((resolve) => {
      finishRefresh = () => resolve({ ok: true, calendar: calendar.calendar, changed: false });
    }));
    mockCalendar.mockReturnValue({ ...calendar, refreshForSave });
    const snapshot = { ...client, startDate: "2025-12-08", endDate: "2025-12-19" };
    const view = render(form(snapshot));
    await waitFor(() => expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2025));
    expectPrices(storedPrices);
    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 서구" } });
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    expect(refreshForSave).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockVoucherYears = listedVoucherYears;
    view.rerender(form(snapshot));
    expect(mockVoucherPriceLookup).toHaveBeenLastCalledWith("A가1형", 2026);
    await act(async () => { finishRefresh(); });
    expect(mockUpdateClient.mock.calls).toEqual([[{
      id: snapshot.id, dto: { address: "인천시 서구" },
    }]]);
  });

  describe("with price tables for 2025, 2026 and 2027", () => {
    const prices2025 = ["1,400,000", "980,000", "420,000"];
    const rows2025 = [
      { id: 4, type: "A가1형", duration: "10", fullPrice: "1,400,000", grant: "980,000", actualPrice: "420,000" },
    ];
    const loaded2025 = { data: rows2025, isLoading: false };
    // Started in 2025, but filled from the 2026 table by the old end-date-year rule.
    const startedIn2025 = { ...client, startDate: "2025-12-20", endDate: "2026-01-06" };
    // Started in 2026, but filled from the 2027 table by the old end-date-year rule.
    const startedIn2026 = {
      ...clientStartingIn2027, startDate: "2026-12-24", endDate: "2027-01-08",
    };

    beforeEach(() => {
      mockVoucherYears = [2025, 2026, 2027];
      mockVoucherQuery2025 = loaded2025;
    });

    afterEach(() => {
      mockVoucherQuery2025 = undefined;
    });

    it("shows and saves the new year's amounts when the stored amounts are the next year's table amounts", async () => {
      await openForm(startedIn2025);
      expectPrices(storedPrices);
      await moveStart();
      expectPrices(newPrices);
      expect(await clickSave()).toMatchObject({ ...repricedDto, endDate: "2027-01-15" });
    });

    it("keeps all stored amounts when they match no listed year's table row", async () => {
      await openForm({ ...startedIn2025, grant: "1060000" });
      await moveStart();
      expectPrices(["1,500,000", "1,060,000", "450,000"]);
      const dto = await clickSave();
      expect(dto).toMatchObject({ startDate: repricedDto.startDate });
      expectNoPrices(dto);
    });

    it("keeps another year's table amounts for a start date change within the same year", async () => {
      await openForm(startedIn2025);
      await moveStart("2025-12-27", "2026-01-12");
      expectPrices(storedPrices);
      const dto = await clickSave();
      expect(dto).toMatchObject({ startDate: "2025-12-27" });
      expectNoPrices(dto);
      // No re-pricing is in play, so the all-years rows are never asked for.
      expect(mockVoucherPriceLookup).not.toHaveBeenCalledWith("A가1형", undefined);
    });

    it("restores another year's table amounts when the date returns to the opening year", async () => {
      await openForm(startedIn2025);
      await moveStart();
      expectPrices(newPrices);
      await moveStart(startedIn2025.startDate, startedIn2025.endDate);
      expectPrices(storedPrices);
      expect(await clickSave()).toEqual({});
    });

    it("sends no prices when the start date moves within the year of next-year table amounts", async () => {
      await openForm(startedIn2026);
      await moveStart("2026-12-21", "2027-01-05");
      expectPrices(newPrices);
      const dto = await clickSave();
      expect(dto).toMatchObject({ startDate: "2026-12-21" });
      expectNoPrices(dto);
    });

    it("shows and sends the next year's row when the start date reaches the year of the stored amounts", async () => {
      await openForm(startedIn2026);
      await moveStart("2026-12-21", "2027-01-05");
      expectPrices(newPrices);
      await moveStart();
      expectPrices(newPrices);
      expect(await clickSave()).toMatchObject(repricedDto);
    });

    it("compares the stored amounts with a comma-formatted table of another year", async () => {
      await openForm({ ...client, fullPrice: "1400000", grant: "980000", actualPrice: "420000" });
      expectPrices(prices2025);
      await moveStart();
      expectPrices(newPrices);
      expect(await clickSave()).toMatchObject(repricedDto);
    });

    it("keeps stored amounts that equal only another duration's table row", async () => {
      mockVoucherQuery2026 = {
        isLoading: false,
        data: [
          ...mockVoucherPriceInfosByYear[2026],
          { id: 5, type: "A가1형", duration: "15", fullPrice: "2200000", grant: "1500000", actualPrice: "700000" },
        ],
      };
      await openForm({ ...client, fullPrice: "2200000", grant: "1500000", actualPrice: "700000" });
      await moveStart();
      expectPrices(["2,200,000", "1,500,000", "700,000"]);
      const dto = await clickSave();
      expect(dto).toMatchObject({ startDate: repricedDto.startDate });
      expectNoPrices(dto);
    });

    it.each([
      ["loading", { isLoading: true }],
      ["paused", { isLoading: false, isPaused: true }],
    ] as const)("locks the amounts and waits while the comparison rows are %s", async (_state, pending) => {
      const view = render(form(startedIn2025));
      await waitFor(() => expectPrices(storedPrices));
      mockVoucherQuery2025 = pending;
      await moveStart();
      expectPrices(["", "", ""]);
      priceInputs().forEach((input) => expect(input).toBeDisabled());
      expect(saveButton()).toBeDisabled();
      fireEvent.click(saveButton());
      expect(mockUpdateClient).not.toHaveBeenCalled();

      mockVoucherQuery2025 = loaded2025;
      view.rerender(form(startedIn2025));
      expectPrices(newPrices);
      expect(await clickSave()).toMatchObject({ ...repricedDto, endDate: "2027-01-15" });
    });

    it.each([
      ["empty", null, null],
      ["in a year without a price table", "2024-12-16", "2024-12-30"],
    ] as const)("shows and sends the new year's row when the stored start date is %s", async (_state, startDate, endDate) => {
      jest.setSystemTime(new Date("2027-01-05T12:00:00+09:00"));
      await openForm({ ...client, startDate, endDate });
      expectPrices(storedPrices);
      await moveStart("2027-01-11", "2027-01-22");
      expectPrices(newPrices);
      expect(await clickSave()).toMatchObject({
        ...repricedDto, startDate: "2027-01-11", endDate: "2027-01-22",
      });
    });

    it("sends no prices when the stored amounts are already the new year's own and there was no start date", async () => {
      jest.setSystemTime(new Date("2027-01-05T12:00:00+09:00"));
      await openForm({ ...client, startDate: null, endDate: null });
      await moveStart("2026-12-28", "2027-01-11");
      expectPrices(storedPrices);
      const dto = await clickSave();
      expect(dto).toMatchObject({ startDate: "2026-12-28" });
      expectNoPrices(dto);
    });
  });
});
