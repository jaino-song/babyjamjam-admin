import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "@/test-utils/render-client-form";

import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";

import { CLIENT_FORM_STEPPER_STEPS, ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();

type MockLookup = {
  data?: ReadonlyArray<Record<string, string | number>>;
  isLoading: boolean;
  isError?: boolean;
  isPaused?: boolean;
};

const mockVoucherRows = [
  { id: 1, type: "A가1형", duration: "10", fullPrice: "1,500,000", grant: "1,050,000", actualPrice: "450,000" },
];
const outOfPocketRows = [{ id: 1, duration: 10, fullPrice: "1620000" }];
let mockVoucherLookup: MockLookup | null = null;
// The lookup without a year, which returns every year's rows of the type.
let mockAllYearsLookup: MockLookup | null = null;
let mockOutOfPocketLookup: MockLookup;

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
  useOutOfPocketPriceInfos: () => mockOutOfPocketLookup,
  useVoucherPriceInfos: (type: string, year?: number) => {
    if (!type) return { data: [], isLoading: false };
    if (year === undefined && mockAllYearsLookup) return mockAllYearsLookup;
    return mockVoucherLookup ?? { data: mockVoucherRows, isLoading: false };
  },
  useVoucherYears: () => ({ data: [2026, 2027], isLoading: false }),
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

const PRICE_FIELDS = ["fullPrice", "grant", "actualPrice"] as const;
const PRICE_LABELS = ["총 서비스 금액", "정부지원금", "본인부담금"];

// A stored voucher client with a type, no duration and amounts that match no table row.
const voucherClient: Client = {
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
  duration: null,
  fullPrice: "1234000",
  grant: "734000",
  actualPrice: "500000",
  startDate: null,
  endDate: null,
  careCenter: false,
  voucherClient: true,
  breastPump: false,
  serviceStatus: "pre_booking",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
};
const storedAmounts = ["1,234,000", "734,000", "500,000"];
const selfPayClient: Client = {
  ...voucherClient, voucherClient: false, type: null, duration: 10,
  fullPrice: "900000", grant: "0", actualPrice: "900000",
};

// What the contract page hands over when the contract has amounts but no readable duration.
const contractPrefill = {
  name: "홍길동",
  birthday: "1990-01-01",
  dueDate: "2026-10-20",
  address: "인천시 남동구",
  phone: "01012345678",
  voucherClient: true,
  type: "A가1형",
  duration: null,
  fullPrice: "1234000",
  grant: "734000",
  actualPrice: "500000",
};

const onClose = jest.fn();
const lastStep = CLIENT_FORM_STEPPER_STEPS.length - 1;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00+09:00") });
  mockVoucherLookup = null;
  mockAllYearsLookup = null;
  mockOutOfPocketLookup = { data: outOfPocketRows, isLoading: false, isError: false };
  jest.mocked(api.get).mockReset().mockResolvedValue({ data: { exists: false } });
  mockCreateClient.mockReset().mockResolvedValue(voucherClient);
  mockUpdateClient.mockReset().mockResolvedValue(voucherClient);
  HTMLElement.prototype.scrollTo = jest.fn();
});

afterEach(() => {
  jest.useRealTimers();
});

describe.each(["dialog", "panel"] as const)("ClientFormDialog shows the amounts a save sends on the %s", (surface) => {
  const byId = (name: string) => document.getElementById(
    surface === "panel" ? `clients-form-panel-${name}` : `clients-form-${name}`,
  ) as HTMLSelectElement;

  async function open(props: { client?: Client; prefill?: Record<string, unknown> }) {
    const form = (activeStep: number) => surface === "panel"
      ? <ClientFormPanel open {...props} activeStep={activeStep} onClose={onClose}
          renderLayout={({ content, footer }) => <>{content}{footer}</>} />
      : <ClientFormDialog open {...props} onClose={onClose} />;
    // Opened on the first step, so that the record is known to be in the form before the amounts are read.
    const view = render(form(0));
    const showStep = (step: number) => view.rerender(form(step));
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue("홍길동"));
    showStep(1);
    return { showStep };
  }

  function expectAmounts(values: string[]) {
    values.forEach((value, index) => expect(screen.getByLabelText(PRICE_LABELS[index])).toHaveValue(value));
  }

  function expectAmountsLocked(count = PRICE_LABELS.length) {
    PRICE_LABELS.slice(0, count).forEach((label) => expect(screen.getByLabelText(label)).toBeDisabled());
  }

  async function changeAddressAndSave(showStep: (step: number) => void) {
    showStep(0);
    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 연수구" } });
    showStep(lastStep);
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    return mockUpdateClient.mock.calls[0][0].dto;
  }

  async function create(showStep: (step: number) => void) {
    showStep(lastStep);
    await waitFor(() => expect(screen.getByRole("button", { name: "생성" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "생성" }));
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
    return mockCreateClient.mock.calls[0][0];
  }

  function expectStoredAmountsUnchanged(dto: Record<string, unknown>) {
    for (const field of PRICE_FIELDS) expect(dto).not.toHaveProperty(field);
  }

  it("shows a stored client's amounts without a duration and keeps them on a save", async () => {
    const view = await open({ client: voucherClient });

    await waitFor(() => expectAmounts(storedAmounts));
    expectAmountsLocked();
    const dto = await changeAddressAndSave(view.showStep);
    expect(dto).toMatchObject({ address: "인천시 연수구" });
    expectStoredAmountsUnchanged(dto);
  });

  it("shows a contract's amounts without a duration and registers them", async () => {
    const view = await open({ prefill: contractPrefill });

    await waitFor(() => expectAmounts(storedAmounts));
    expectAmountsLocked();
    fireEvent.change(screen.getByLabelText("태아 유형"), { target: { value: "SINGLETON" } });
    expect(await create(view.showStep)).toMatchObject({
      duration: null, fullPrice: "1234000", grant: "734000", actualPrice: "500000",
    });
  });

  it("shows a contract's amounts that have a duration but no type, and registers them", async () => {
    // No single price row matched the contract, so the candidate has its duration and amounts without a type.
    const view = await open({ prefill: { ...contractPrefill, type: "", duration: 10 } });

    await waitFor(() => expectAmounts(storedAmounts));
    expectAmountsLocked();
    expect(await create(view.showStep)).toMatchObject({
      type: null, duration: 10, fullPrice: "1234000", grant: "734000", actualPrice: "500000",
    });
  });

  it.each([
    ["type", "voucher-type", "A통합1형"],
    ["price year", "voucher-year", "2027"],
  ])("shows the kept amounts after a %s change and keeps them on a save", async (_driver, control, value) => {
    const view = await open({ client: { ...voucherClient, duration: 10 } });
    await waitFor(() => expectAmounts(storedAmounts));

    fireEvent.change(byId(control), { target: { value } });

    expect(screen.getByLabelText("서비스 기간")).toHaveValue("");
    expectAmounts(storedAmounts);
    expectAmountsLocked();
    const dto = await changeAddressAndSave(view.showStep);
    expect(dto).toMatchObject({ address: "인천시 연수구" });
    expectStoredAmountsUnchanged(dto);
  });

  describe("self-pay client whose out-of-pocket lookup failed", () => {
    beforeEach(() => {
      mockOutOfPocketLookup = { isLoading: false, isError: true };
    });

    it("shows the held full price and keeps it on a save", async () => {
      const view = await open({ client: selfPayClient });

      await waitFor(() => expectAmounts(["900,000"]));
      expectAmountsLocked(1);
      expectStoredAmountsUnchanged(await changeAddressAndSave(view.showStep));
    });

    it("shows the held full price and registers it", async () => {
      const view = await open({
        prefill: { ...contractPrefill, voucherClient: false, type: "", duration: 10, fullPrice: "900000" },
      });

      await waitFor(() => expectAmounts(["900,000"]));
      expectAmountsLocked(1);
      expect(await create(view.showStep)).toMatchObject({
        duration: 10, fullPrice: "900000", actualPrice: "900000", grant: "0",
      });
    });
  });

  describe("while a price lookup is pending", () => {
    it("keeps the amounts blank while a moved start date waits for every year's rows", async () => {
      mockAllYearsLookup = { isLoading: true };
      mockOutOfPocketLookup = { isLoading: false, isError: true };
      const view = await open({
        client: { ...voucherClient, duration: 10, startDate: "2026-12-14", endDate: "2026-12-28" },
      });
      expectAmounts(storedAmounts);

      view.showStep(lastStep);
      fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2027-01-04" } });
      // The save waits for the same lookup.
      await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeDisabled());
      view.showStep(1);

      expectAmounts(["", "", ""]);
      expectAmountsLocked();
    });

    const pendingLookups: Array<[string, MockLookup]> = [
      ["loading", { isLoading: true }],
      ["paused", { isLoading: false, isPaused: true }],
    ];

    it.each(pendingLookups)("keeps a voucher client's amounts blank while %s with no duration", async (_status, lookup) => {
      mockVoucherLookup = lookup;
      await open({ client: voucherClient });

      expect(byId("voucher-type")).toHaveValue("A가1형");
      expectAmounts(["", "", ""]);
      expectAmountsLocked();
    });

    it.each(pendingLookups)("keeps a self-pay client's full price blank while %s with no duration", async (_status, lookup) => {
      mockOutOfPocketLookup = lookup;
      await open({ client: { ...selfPayClient, duration: null } });

      expectAmountsLocked(1);
      expectAmounts([""]);
    });

    it("shows a cut client's stored amounts while the voucher lookup is loading", async () => {
      // A cut client's amounts are not looked up again, so there is nothing to wait for.
      mockVoucherLookup = { isLoading: true };
      await open({ client: { ...voucherClient, duration: 10, originalDuration: 15 } });

      expectAmounts(storedAmounts);
      expectAmountsLocked();
    });

    it("shows a self-pay client's held full price when only a refetch over loaded rows is paused", async () => {
      mockOutOfPocketLookup = { data: outOfPocketRows, isLoading: false, isPaused: true };
      await open({ client: { ...selfPayClient, duration: null } });

      expectAmounts(["900,000"]);
      expectAmountsLocked(1);
    });

    it("keeps a self-pay client's full price blank while loading with a duration", async () => {
      mockOutOfPocketLookup = { isLoading: true };
      await open({ client: selfPayClient });

      expectAmountsLocked(1);
      expectAmounts([""]);
    });
  });
});
