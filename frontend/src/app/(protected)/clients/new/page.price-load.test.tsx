import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "@/test-utils/render-client-form";

import { api } from "@/lib/api/client";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockUseVoucherPriceInfos = jest.fn();
const mockUseOutOfPocketPriceInfos = jest.fn();
const mockCreateClient = jest.fn();
let mockVoucherYears: number[] = [];

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useOutOfPocketPriceInfos: () => mockUseOutOfPocketPriceInfos(),
  useVoucherPriceInfos: (...args: unknown[]) => mockUseVoucherPriceInfos(...args),
  useVoucherYears: () => ({ data: mockVoucherYears, isLoading: false }),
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

jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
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

type Result = Record<string, unknown>;

const VOUCHER_ROW = { id: 1, type: "A가1", duration: "10", fullPrice: "1000000", grant: "700000", actualPrice: "300000" };
const VOUCHER_ROW_2027 = { ...VOUCHER_ROW, id: 2, fullPrice: "1200000", grant: "800000", actualPrice: "400000" };
const OOP_ROW = { id: 1, duration: 10, fullPrice: "900000" };

function query(overrides: Result = {}): Result {
  return {
    data: undefined,
    isLoading: false,
    isPending: false,
    isError: false,
    isFetching: false,
    isPaused: false,
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
    ...overrides,
  };
}

const loaded = (data: unknown, extra: Result = {}) => query({ data, ...extra });
const paused = () => query({ isPending: true, isPaused: true, status: "pending", fetchStatus: "paused" });
const failed = (extra: Result = {}) => query({ isError: true, status: "error", ...extra });
const failedWithData = (data: unknown, extra: Result = {}) => query({ data, isError: true, status: "error", ...extra });
// enabled: false (no type selected): pending, idle, no data.
const disabled = () => query({ isPending: true, status: "pending", fetchStatus: "idle" });

const ERROR_ALERT = '[data-component="desktop_clients-new_service_step_price-load-error"]';
const PRICE_TITLE = "요금 정보를 불러오지 못했습니다";
const STALE_TITLE = "최신 정보를 불러오지 못했습니다";
const VOUCHER_MESSAGE = "바우처 요금을 불러오지 못했어요";
const OOP_MESSAGE = "자부담 요금을 불러오지 못했어요";

async function goToServiceStep(options: { voucherClient: boolean; type?: string; duration?: number }) {
  act(() => {
    const store = useClientWizardStore.getState();
    store.setField("voucherClient", options.voucherClient);
    store.setField("type", options.type ?? "");
    store.setField("duration", options.duration ?? null);
  });
  const view = render(<NewClientPage />);
  await act(async () => {
    await Promise.resolve();
  });
  fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "홍길동" } });
  fireEvent.change(screen.getByLabelText(/연락처/), { target: { value: "01012345678" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "다음" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  await screen.findByLabelText("서비스 기간");
  return view;
}

const durationSelect = () => screen.getByLabelText("서비스 기간") as HTMLSelectElement;
const fullPriceInput = () => screen.getByLabelText("총 서비스 금액") as HTMLInputElement;
const registerButton = () => screen.getByRole("button", { name: "등록" });
const spinner = () =>
  document.querySelector('[data-component$="duration-field_duration-select-wrap_duration-loading"]');

describe("NewClientPage price inputs when the price load is unknown", () => {
  beforeEach(() => {
    mockVoucherYears = [];
    mockApiGet.mockReset();
    mockApiGet.mockResolvedValue({ data: { exists: false } });
    mockUseVoucherPriceInfos.mockReset();
    mockUseOutOfPocketPriceInfos.mockReset();
    mockUseVoucherPriceInfos.mockReturnValue(loaded([]));
    mockUseOutOfPocketPriceInfos.mockReturnValue(loaded([]));
    act(() => {
      useClientWizardStore.getState().reset();
    });
  });

  describe("voucher client", () => {
    it("requests the service start year's prices for dates spanning New Year", () => {
      jest.useFakeTimers({ now: new Date("2027-01-10T12:00:00Z") });
      try {
        mockVoucherYears = [2027, 2026, 2025];
        const store = useClientWizardStore.getState();
        store.setField("voucherClient", true);
        store.setField("type", "A가1");
        store.setField("startDate", "2026-12-14");
        store.setField("endDate", "2027-01-05");
        render(<NewClientPage />);
        expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1", 2026);
      } finally {
        jest.useRealTimers();
      }
    });

    it("locks the duration select and full price, says why and offers one retry when the voucher prices failed", async () => {
      const refetch = jest.fn();
      mockUseVoucherPriceInfos.mockReturnValue(failed({ refetch }));
      await goToServiceStep({ voucherClient: true, type: "A가1" });

      const message = screen.getByText(VOUCHER_MESSAGE);
      expect(durationSelect()).toBeDisabled();
      expect(durationSelect()).toHaveAttribute("aria-describedby", message.id);
      expect(fullPriceInput()).toBeDisabled();
      // Only the two controls the out-of-pocket failure locks; grant and actual price stay editable.
      expect(screen.getByLabelText("정부지원금")).not.toBeDisabled();
      expect(screen.getByLabelText("본인부담금")).not.toBeDisabled();
      expect(spinner()).toBeNull();

      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(document.querySelector(ERROR_ALERT)).toHaveTextContent(PRICE_TITLE);
      fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(mockUseOutOfPocketPriceInfos.mock.results[0].value.refetch).not.toHaveBeenCalled();
    });

    it("locks the full price through the failed voucher load even when a duration is still set", async () => {
      mockUseVoucherPriceInfos.mockReturnValue(failed());
      await goToServiceStep({ voucherClient: true, type: "A가1", duration: 10 });

      expect(fullPriceInput()).toBeDisabled();
      expect(fullPriceInput()).toHaveValue("");
    });

    it("treats a paused voucher price load like loading: locked with the spinner, no message, no alert", async () => {
      mockUseVoucherPriceInfos.mockReturnValue(paused());
      await goToServiceStep({ voucherClient: true, type: "A가1" });

      expect(durationSelect()).toBeDisabled();
      expect(fullPriceInput()).toBeDisabled();
      expect(spinner()).not.toBeNull();
      expect(screen.queryByText(VOUCHER_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("keeps the disabled no-type state as it was: select disabled, no message, no spinner, no alert", async () => {
      mockUseVoucherPriceInfos.mockReturnValue(disabled());
      await goToServiceStep({ voucherClient: true });

      expect(durationSelect()).toBeDisabled();
      expect(spinner()).toBeNull();
      expect(screen.queryByText(VOUCHER_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("leaves the inputs unlocked and shows no message or alert when the prices loaded", async () => {
      mockUseVoucherPriceInfos.mockReturnValue(loaded([VOUCHER_ROW]));
      await goToServiceStep({ voucherClient: true, type: "A가1" });

      expect(durationSelect()).not.toBeDisabled();
      expect(within10Days(durationSelect())).toBe(true);
      expect(screen.queryByText(VOUCHER_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("keeps cached prices usable and shows one inline notice when a refetch failed", async () => {
      const refetch = jest.fn();
      mockUseVoucherPriceInfos.mockReturnValue(failedWithData([VOUCHER_ROW], { refetch }));
      await goToServiceStep({ voucherClient: true, type: "A가1" });

      expect(durationSelect()).not.toBeDisabled();
      expect(within10Days(durationSelect())).toBe(true);
      expect(screen.queryByText(VOUCHER_MESSAGE)).not.toBeInTheDocument();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(document.querySelector(ERROR_ALERT)).toHaveTextContent(STALE_TITLE);

      fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
      expect(refetch).toHaveBeenCalledTimes(1);
    });

    it("never blocks 다음, whatever the price state", async () => {
      mockUseVoucherPriceInfos.mockReturnValue(failed());
      await goToServiceStep({ voucherClient: true, type: "A가1" });

      expect(screen.getByRole("button", { name: "다음" })).toBeEnabled();
      fireEvent.click(screen.getByRole("button", { name: "다음" }));
      expect((await screen.findByLabelText("계약 상태")).tagName).toBe("SELECT");
    });
  });

  describe("self-pay client", () => {
    it("keeps the existing message and adds the one inline alert whose retry refetches the out-of-pocket prices", async () => {
      const refetch = jest.fn();
      mockUseOutOfPocketPriceInfos.mockReturnValue(failed({ refetch }));
      await goToServiceStep({ voucherClient: false });

      expect(screen.getByText(OOP_MESSAGE)).toBeInTheDocument();
      expect(durationSelect()).toBeDisabled();
      expect(fullPriceInput()).toBeDisabled();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(document.querySelector(ERROR_ALERT)).toHaveTextContent(PRICE_TITLE);

      fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(mockUseVoucherPriceInfos.mock.results[0].value.refetch).not.toHaveBeenCalled();
    });

    it("ignores a failed voucher price query while the self-pay type is selected", async () => {
      mockUseVoucherPriceInfos.mockReturnValue(failed());
      mockUseOutOfPocketPriceInfos.mockReturnValue(loaded([OOP_ROW]));
      await goToServiceStep({ voucherClient: false, type: "A가1" });

      expect(durationSelect()).not.toBeDisabled();
      expect(screen.queryByText(VOUCHER_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("treats a paused out-of-pocket load like loading: locked with the spinner, no message, no alert", async () => {
      mockUseOutOfPocketPriceInfos.mockReturnValue(paused());
      await goToServiceStep({ voucherClient: false });

      expect(durationSelect()).toBeDisabled();
      expect(spinner()).not.toBeNull();
      expect(screen.queryByText(OOP_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("keeps cached out-of-pocket prices usable and shows one inline notice when a refetch failed", async () => {
      const refetch = jest.fn();
      mockUseOutOfPocketPriceInfos.mockReturnValue(failedWithData([OOP_ROW], { refetch }));
      await goToServiceStep({ voucherClient: false });

      expect(durationSelect()).not.toBeDisabled();
      expect(screen.queryByText(OOP_MESSAGE)).not.toBeInTheDocument();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(document.querySelector(ERROR_ALERT)).toHaveTextContent(STALE_TITLE);

      fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
      expect(refetch).toHaveBeenCalledTimes(1);
    });

    it("shows no alert when the out-of-pocket prices loaded", async () => {
      mockUseOutOfPocketPriceInfos.mockReturnValue(loaded([OOP_ROW]));
      await goToServiceStep({ voucherClient: false });

      expect(durationSelect()).not.toBeDisabled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
});

function within10Days(select: HTMLSelectElement): boolean {
  return Array.from(select.options).some((option) => option.textContent === "10일");
}

describe("NewClientPage voucher price year changes", () => {
  let nextYearQuery: Result;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00Z") });
    mockVoucherYears = [2027, 2026];
    nextYearQuery = query({ isLoading: true, status: "pending", fetchStatus: "fetching" });
    mockUseVoucherPriceInfos.mockImplementation((_type, year) =>
      year === 2027 ? nextYearQuery : loaded([VOUCHER_ROW]),
    );
    mockUseOutOfPocketPriceInfos.mockReturnValue(loaded([]));
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockCreateClient.mockReset().mockResolvedValue({ id: 1 });
    useClientWizardStore.getState().reset();
    useClientWizardStore.getState().setField("startDate", "2026-12-14");
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function openWith2026Prices() {
    const view = await goToServiceStep({ voucherClient: true, type: VOUCHER_ROW.type, duration: 10 });
    expect(fullPriceInput()).toHaveValue("1,000,000");
    expect(screen.getByLabelText("정부지원금")).toHaveValue("700,000");
    expect(screen.getByLabelText("본인부담금")).toHaveValue("300,000");
    return view;
  }

  function moveStartDateTo2027() {
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2027-01-04" } });
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith(VOUCHER_ROW.type, 2027);
  }

  it.each(["loading", "paused"])("waits for the %s lookup before registering with 2027 amounts", async (status) => {
    if (status === "paused") nextYearQuery = paused();
    const view = await openWith2026Prices();
    moveStartDateTo2027();
    expect(registerButton()).toBeDisabled();
    fireEvent.click(registerButton());
    expect(mockCreateClient).not.toHaveBeenCalled();

    nextYearQuery = loaded([VOUCHER_ROW_2027]);
    view.rerender(<NewClientPage />);
    expect(registerButton()).toBeEnabled();
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      startDate: "2027-01-04",
      fullPrice: "1200000",
      grant: "800000",
      actualPrice: "400000",
    })));
  });

  it.each(["failed", "missing duration"])("clears the old amounts and registers without prices when the lookup is %s", async (outcome) => {
    const view = await openWith2026Prices();
    moveStartDateTo2027();
    nextYearQuery = outcome === "failed"
      ? failed()
      : loaded([{ ...VOUCHER_ROW_2027, duration: "5" }]);
    view.rerender(<NewClientPage />);
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    expect(fullPriceInput()).toHaveValue("");
    expect(screen.getByLabelText("정부지원금")).toHaveValue("");
    expect(screen.getByLabelText("본인부담금")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(registerButton()).toBeEnabled();
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      fullPrice: null, grant: null, actualPrice: null,
    })));
  });

  it("registers with hand-edited amounts while the 2027 lookup is pending", async () => {
    await openWith2026Prices();
    fireEvent.change(fullPriceInput(), { target: { value: "1500000" } });
    fireEvent.change(screen.getByLabelText("정부지원금"), { target: { value: "950000" } });
    fireEvent.change(screen.getByLabelText("본인부담금"), { target: { value: "550000" } });
    moveStartDateTo2027();
    expect(registerButton()).toBeEnabled();
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      fullPrice: "1500000", grant: "950000", actualPrice: "550000",
    })));
  });

  it("locks and hides the voucher grant and copay until the new year's prices load", async () => {
    const view = await openWith2026Prices();
    moveStartDateTo2027();
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    const grant = screen.getByLabelText("정부지원금");
    const copay = screen.getByLabelText("본인부담금");
    expect(grant).toBeDisabled();
    expect(copay).toBeDisabled();
    expect(grant).toHaveValue("");
    expect(copay).toHaveValue("");

    nextYearQuery = loaded([VOUCHER_ROW_2027]);
    view.rerender(<NewClientPage />);
    expect(grant).toBeEnabled();
    expect(copay).toBeEnabled();
    expect(grant).toHaveValue("800,000");
    expect(copay).toHaveValue("400,000");
  });

  it("allows a manual grant after the new year's lookup fails without sending the old full price", async () => {
    const view = await openWith2026Prices();
    moveStartDateTo2027();
    nextYearQuery = failed();
    view.rerender(<NewClientPage />);
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    const grant = screen.getByLabelText("정부지원금");
    const copay = screen.getByLabelText("본인부담금");
    expect(grant).toBeEnabled();
    expect(copay).toBeEnabled();
    expect(grant).toHaveValue("");
    expect(copay).toHaveValue("");

    fireEvent.change(grant, { target: { value: "850000" } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      startDate: "2027-01-04", fullPrice: null, grant: "850000", actualPrice: null,
    })));
  });

  describe("notice at the start date field of the last step", () => {
    const LOAD_FAILED = "요금 정보를 불러오지 못했어요";

    it("says the prices could not be loaded without pressing 등록, and still registers", async () => {
      const view = await openWith2026Prices();
      moveStartDateTo2027();
      expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
      nextYearQuery = failed();
      view.rerender(<NewClientPage />);

      const startDate = screen.getByLabelText("시작일");
      expect(startDate).toHaveAccessibleDescription(LOAD_FAILED);
      expect(startDate).toHaveAttribute("aria-invalid", "false");
      expect(registerButton()).toBeEnabled();
      fireEvent.click(registerButton());
      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
        startDate: "2027-01-04", fullPrice: null, grant: null, actualPrice: null,
      })));
    });

    it("gives way to the date's own validation message", async () => {
      const view = await openWith2026Prices();
      moveStartDateTo2027();
      // Every year fails, so an unreadable date cannot fall back to a year that loaded.
      mockUseVoucherPriceInfos.mockImplementation(() => failed());
      view.rerender(<NewClientPage />);
      expect(screen.getByText(LOAD_FAILED)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2027-02-30" } });

      expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
      expect(screen.getByLabelText("시작일")).toHaveAttribute("aria-invalid", "true");
      // Nothing still points at the notice that is no longer on screen.
      const describedBy = screen.getByLabelText("시작일").getAttribute("aria-describedby") ?? "";
      for (const id of describedBy.split(" ").filter(Boolean)) {
        expect(document.getElementById(id)).not.toBeNull();
      }
    });

    it("is not shown for amounts typed by hand", async () => {
      await openWith2026Prices();
      fireEvent.change(fullPriceInput(), { target: { value: "1500000" } });
      nextYearQuery = failed();
      moveStartDateTo2027();

      expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
    });

    it("is shown after a typed amount is dropped by emptying the duration", async () => {
      const view = await openWith2026Prices();
      fireEvent.change(fullPriceInput(), { target: { value: "1500000" } });
      fireEvent.change(durationSelect(), { target: { value: "" } });
      moveStartDateTo2027();
      nextYearQuery = failed();
      view.rerender(<NewClientPage />);

      expect(screen.getByLabelText("시작일")).toHaveAccessibleDescription(LOAD_FAILED);
    });

    it("is not shown when a refresh failed over loaded rows", async () => {
      const view = await openWith2026Prices();
      moveStartDateTo2027();
      nextYearQuery = failedWithData([VOUCHER_ROW_2027]);
      view.rerender(<NewClientPage />);

      expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
    });
  });

  const heldAmounts = { fullPrice: "1500000", grant: "950000", actualPrice: "550000" };

  function typeHeldAmounts() {
    fireEvent.change(fullPriceInput(), { target: { value: heldAmounts.fullPrice } });
    fireEvent.change(screen.getByLabelText("정부지원금"), { target: { value: heldAmounts.grant } });
    fireEvent.change(screen.getByLabelText("본인부담금"), { target: { value: heldAmounts.actualPrice } });
  }

  function expectHeldAmountsShown() {
    expect(fullPriceInput()).toHaveValue("1,500,000");
    expect(screen.getByLabelText("정부지원금")).toHaveValue("950,000");
    expect(screen.getByLabelText("본인부담금")).toHaveValue("550,000");
  }

  it("shows the typed amounts it will register when the new year's lookup fails", async () => {
    const view = await openWith2026Prices();
    typeHeldAmounts();
    moveStartDateTo2027();
    nextYearQuery = failed();
    view.rerender(<NewClientPage />);
    fireEvent.click(screen.getByRole("button", { name: "이전" }));

    expectHeldAmountsShown();
    expect(fullPriceInput()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining(heldAmounts)));
  });

  it.each(["type", "price year"])("shows the typed amounts it will register after a %s change drops the duration", async (driver) => {
    await openWith2026Prices();
    typeHeldAmounts();
    if (driver === "type") {
      fireEvent.change(screen.getByLabelText("바우처 유형"), { target: { value: "A통합1형" } });
      expect(useClientWizardStore.getState().type).toBe("A통합1형");
    } else {
      nextYearQuery = loaded([VOUCHER_ROW_2027]);
      fireEvent.change(screen.getByLabelText("바우처 연도"), { target: { value: "2027" } });
    }

    expect(durationSelect()).toHaveValue("");
    expectHeldAmountsShown();
    expect(fullPriceInput()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      duration: null, ...heldAmounts,
    })));
  });

  it.each(["loading", "paused"])("keeps the full price blank while the lookup behind typed amounts is %s", async (status) => {
    if (status === "paused") nextYearQuery = paused();
    await openWith2026Prices();
    typeHeldAmounts();
    moveStartDateTo2027();
    fireEvent.click(screen.getByRole("button", { name: "이전" }));

    expect(fullPriceInput()).toHaveValue("");
    expect(screen.getByLabelText("정부지원금")).toHaveValue("950,000");
    expect(screen.getByLabelText("본인부담금")).toHaveValue("550,000");
  });

  it("registers without stale prices after leaving while pending and returning after a failure", async () => {
    const view = await openWith2026Prices();
    moveStartDateTo2027();
    view.unmount();
    nextYearQuery = failed();
    render(<NewClientPage />);

    expect(registerButton()).toBeEnabled();
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      startDate: "2027-01-04", fullPrice: null, grant: null, actualPrice: null,
    })));
  });
});

describe("NewClientPage emptying the duration", () => {
  const rowOf = (duration: string, fullPrice: string, grant: string, actualPrice: string, year: number) => (
    { id: year + Number(duration), type: "A가1", duration, fullPrice, grant, actualPrice }
  );
  const rowsByYear: Record<number, unknown[]> = {
    2026: [rowOf("10", "1000000", "700000", "300000", 2026), rowOf("15", "1500000", "1050000", "450000", 2026)],
    2027: [rowOf("10", "1200000", "800000", "400000", 2027), rowOf("15", "1800000", "1200000", "600000", 2027)],
  };
  const labels = ["총 서비스 금액", "정부지원금", "본인부담금"];
  const noAmounts = { duration: null, fullPrice: null, grant: null, actualPrice: null };

  beforeEach(() => {
    mockVoucherYears = [2027, 2026];
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockCreateClient.mockReset().mockResolvedValue({ id: 1 });
    mockUseVoucherPriceInfos.mockReset().mockImplementation((_type, year: number) => loaded(rowsByYear[year]));
    mockUseOutOfPocketPriceInfos.mockReset().mockReturnValue(loaded([OOP_ROW]));
    act(() => {
      useClientWizardStore.getState().reset();
    });
  });

  const chooseDuration = (value: string) => fireEvent.change(durationSelect(), { target: { value } });

  function expectAmounts(values: string[]) {
    labels.forEach((label, index) => expect(screen.getByLabelText(label)).toHaveValue(values[index]));
  }

  async function register() {
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
    return mockCreateClient.mock.calls[0][0];
  }

  async function openFilledFor2027() {
    await goToServiceStep({ voucherClient: true, type: "A가1" });
    fireEvent.change(screen.getByLabelText("바우처 연도"), { target: { value: "2027" } });
    chooseDuration("10");
    expectAmounts(["1,200,000", "800,000", "400,000"]);
  }

  it("empties the three filled amounts and registers without them", async () => {
    await openFilledFor2027();
    chooseDuration("");

    expectAmounts(["", "", ""]);
    expect(await register()).toMatchObject(noAmounts);
  });

  it.each(labels)("empties all three amounts after %s was typed by hand", async (label) => {
    await openFilledFor2027();
    fireEvent.change(screen.getByLabelText(label), { target: { value: "999000" } });
    chooseDuration("");

    expectAmounts(["", "", ""]);
    expect(await register()).toMatchObject(noAmounts);
  });

  it("fills the chosen duration's amounts of the current price year again", async () => {
    await openFilledFor2027();
    chooseDuration("");
    expectAmounts(["", "", ""]);
    chooseDuration("15");

    expectAmounts(["1,800,000", "1,200,000", "600,000"]);
    expect(await register()).toMatchObject({
      duration: 15, fullPrice: "1800000", grant: "1200000", actualPrice: "600000",
    });
  });

  it("empties a self-pay client's full price and registers without it", async () => {
    await goToServiceStep({ voucherClient: false });
    chooseDuration("10");
    expect(fullPriceInput()).toHaveValue("900,000");
    chooseDuration("");

    expect(fullPriceInput()).toHaveValue("");
    expect(await register()).toMatchObject({ duration: null, fullPrice: null, actualPrice: null, grant: "0" });
  });

  it("stays empty and registers nothing when the start date then moves to a year whose lookup fails", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00Z") });
    try {
      mockUseVoucherPriceInfos.mockImplementation((_type, year: number) => (
        year === 2027 ? failed() : loaded(rowsByYear[year])
      ));
      await goToServiceStep({ voucherClient: true, type: "A가1" });
      chooseDuration("10");
      fireEvent.change(fullPriceInput(), { target: { value: "1500000" } });
      chooseDuration("");
      fireEvent.click(screen.getByRole("button", { name: "다음" }));
      fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2027-01-04" } });
      expect(screen.getByLabelText("시작일")).toHaveAccessibleDescription("요금 정보를 불러오지 못했어요");
      fireEvent.click(screen.getByRole("button", { name: "이전" }));

      expectAmounts(["", "", ""]);
      expect(fullPriceInput()).toBeDisabled();
      expect(screen.getByLabelText("정부지원금")).toBeEnabled();
      expect(screen.getByLabelText("본인부담금")).toBeEnabled();
      expect(await register()).toMatchObject({ startDate: "2027-01-04", ...noAmounts });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("NewClientPage a held self-pay full price", () => {
  beforeEach(() => {
    mockVoucherYears = [];
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockCreateClient.mockReset().mockResolvedValue({ id: 1 });
    mockUseVoucherPriceInfos.mockReset().mockReturnValue(disabled());
    mockUseOutOfPocketPriceInfos.mockReset();
    act(() => {
      useClientWizardStore.getState().reset();
      useClientWizardStore.getState().setField("fullPrice", "950000");
    });
  });

  it("is shown when the out-of-pocket lookup failed, and is what gets registered", async () => {
    mockUseOutOfPocketPriceInfos.mockReturnValue(failed());
    await goToServiceStep({ voucherClient: false, duration: 10 });

    expect(fullPriceInput()).toHaveValue("950,000");
    expect(fullPriceInput()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      duration: 10, fullPrice: "950000", actualPrice: "950000", grant: "0",
    })));
  });

  it.each([
    ["loading", "a duration", 10],
    ["paused", "a duration", 10],
    ["loading", "no duration", undefined],
    ["paused", "no duration", undefined],
  ] as const)("stays blank while the lookup is %s with %s", async (status, _label, duration) => {
    mockUseOutOfPocketPriceInfos.mockReturnValue(
      status === "paused" ? paused() : query({ isLoading: true, isPending: true, status: "pending" }),
    );
    await goToServiceStep({ voucherClient: false, duration });

    expect(fullPriceInput()).toHaveValue("");
    expect(fullPriceInput()).toBeDisabled();
  });
});
