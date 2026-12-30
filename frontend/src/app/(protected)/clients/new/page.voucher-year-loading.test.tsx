import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { api } from "@/lib/api/client";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
const mockCreateClient = jest.fn();
jest.mock("@/hooks/useClients", () => ({ useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }) }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({ EmployeeAutocomplete: () => null }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/stores/client-dialog-store", () => {
  const state = { prefillName: "", clearPrefillName: jest.fn() };
  return { useClientDialogStore: (selector: (value: typeof state) => unknown) => selector(state) };
});
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));

const mockApiGet = jest.mocked(api.get);
let queryClient: QueryClient;
let resolveYears: (years: number[]) => void;
let rejectYears: (error: Error) => void;
let holdPrices2026: Promise<void> | null;
let releasePrices2026: () => void;

const yearCalls = () => mockApiGet.mock.calls.filter(([url]) => url === "/voucher-price-infos/years").length;
const yearSelect = () => screen.getByLabelText("바우처 연도") as HTMLSelectElement;
const optionValues = () => Array.from(yearSelect().options).map((option) => option.value);

async function openServiceStep(savedYear: number | null) {
  act(() => {
    const store = useClientWizardStore.getState();
    store.setField("voucherClient", true);
    store.setField("type", "A가1형");
    store.setField("startDate", "2027-02-01");
    store.setVoucherYear(savedYear);
  });
  render(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "테스트 고객" } });
  fireEvent.change(screen.getByLabelText(/연락처/), { target: { value: "01000000000" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "다음" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  await screen.findByLabelText("바우처 연도");
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  act(() => useClientWizardStore.getState().reset());
  mockApiGet.mockReset();
  mockCreateClient.mockReset();
  mockCreateClient.mockResolvedValue({ id: 1 });
  holdPrices2026 = null;
  mockApiGet.mockImplementation((url, config) => {
    if (url === "/voucher-price-infos/years") {
      return new Promise((resolve, reject) => {
        resolveYears = (years) => resolve({ data: years } as never);
        rejectYears = reject;
      }) as never;
    }
    if (url === "/voucher-price-infos/type") {
      const year = (config as { params?: { year?: number } } | undefined)?.params?.year;
      const [fullPrice, grant, actualPrice] = year === 2027 ? ["1200000", "800000", "400000"] : ["1000000", "700000", "300000"];
      const response = { data: [{ id: 1, type: "A가1형", duration: "10", fullPrice, grant, actualPrice }] };
      return (year === 2026 && holdPrices2026 ? holdPrices2026.then(() => response) : Promise.resolve(response)) as never;
    }
    if (url === "/out-of-pocket-price-infos") return Promise.resolve({ data: [] }) as never;
    return Promise.resolve({ data: { exists: false } }) as never;
  });
});
afterEach(() => { cleanup(); queryClient.clear(); });

describe("NewClientPage voucher year before the years list arrives", () => {
  it("masks a derived year in one persistent frame and fills the same select with [2026, 2027]", async () => {
    await openServiceStep(null);
    const select = yearSelect();
    const label = screen.getByText("바우처 연도");
    const frame = select.closest('[data-component$="_value-frame"]') as HTMLElement;

    expect(select).toBeDisabled();
    expect(optionValues()).toEqual([]);
    expect(frame.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(screen.queryByText("2027년")).not.toBeInTheDocument();

    fireEvent.click(select);
    expect(useClientWizardStore.getState().voucherYear).toBeNull();

    await act(async () => resolveYears([2026, 2027]));
    await waitFor(() => expect(select).toBeEnabled());

    expect(yearSelect()).toBe(select);
    expect(screen.getByText("바우처 연도")).toBe(label);
    expect(select.closest('[data-component$="_value-frame"]')).toBe(frame);
    expect(frame.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(select).toBeEnabled();
    expect(optionValues()).toEqual(["2026", "2027"]);
    expect(select.value).toBe("2027");

    fireEvent.change(select, { target: { value: "2026" } });
    expect(useClientWizardStore.getState().voucherYear).toBe(2026);
  });

  it("keeps a saved 2026 selection visible while the list is pending and after it resolves", async () => {
    await openServiceStep(2026);
    const select = yearSelect();

    expect(select).toBeDisabled();
    expect(optionValues()).toEqual(["2026"]);
    expect(select.value).toBe("2026");
    expect(select.closest('[data-component$="_value-frame"]')!.querySelector('[data-slot="skeleton"]')).toBeNull();

    await act(async () => resolveYears([2026, 2027]));
    await waitFor(() => expect(select).toBeEnabled());

    expect(yearSelect()).toBe(select);
    expect(optionValues()).toEqual(["2026", "2027"]);
    expect(select.value).toBe("2026");
    expect(useClientWizardStore.getState().voucherYear).toBe(2026);
  });

  it("ends in a recoverable failure that keeps the saved year and retries the lookup once", async () => {
    await openServiceStep(2026);
    expect(yearCalls()).toBe(1);

    await act(async () => rejectYears(new Error("network")));

    expect(await screen.findByRole("alert")).toHaveTextContent("바우처 연도를 불러오지 못했습니다");
    expect(yearSelect()).toBeDisabled();
    expect(optionValues()).toEqual(["2026"]);
    expect(useClientWizardStore.getState().voucherYear).toBe(2026);

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(yearCalls()).toBe(2));
    await act(async () => resolveYears([2026, 2027]));

    await waitFor(() => expect(yearSelect()).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(optionValues()).toEqual(["2026", "2027"]);
    expect(yearSelect().value).toBe("2026");
  });

  describe("registration with a derived year", () => {
    const registerButton = () => screen.getByRole("button", { name: "등록" });
    const openContractStep = () => fireEvent.click(screen.getByRole("button", { name: "다음" }));
    const withDuration = () => act(() => useClientWizardStore.getState().setField("duration", 10));

    it("cannot register while the years list is pending and registers the resolved year's price", async () => {
      withDuration();
      await openServiceStep(null);
      await waitFor(() => expect(mockApiGet.mock.calls.some(([url]) => url === "/voucher-price-infos/type")).toBe(true));
      await act(async () => {});

      openContractStep();
      expect(registerButton()).toBeDisabled();
      fireEvent.click(registerButton());
      expect(mockCreateClient).not.toHaveBeenCalled();

      await act(async () => resolveYears([2026]));
      await waitFor(() => expect(registerButton()).toBeEnabled());
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({ fullPrice: "1000000" });
    });

    it("cannot register after the years list failed and recovers on retry", async () => {
      withDuration();
      await openServiceStep(null);
      await act(async () => rejectYears(new Error("network")));
      await screen.findByRole("alert");
      openContractStep();

      expect(registerButton()).toBeDisabled();
      fireEvent.click(registerButton());
      expect(mockCreateClient).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "이전" }));
      fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
      await waitFor(() => expect(yearCalls()).toBe(2));
      await act(async () => resolveYears([2026, 2027]));
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1200000"));
      openContractStep();
      await waitFor(() => expect(registerButton()).toBeEnabled());
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1200000"));
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({ fullPrice: "1200000" });
    });

    const editTotalOnly = () => fireEvent.change(document.getElementById("clients-new-full-price")!, { target: { value: "1,300,000" } });

    const holdTheConfirmedYearsPrice = () => {
      holdPrices2026 = new Promise<void>((resolve) => { releasePrices2026 = resolve; });
    };
    const expectEditedTotalWithConfirmedYearAmounts = () => {
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({
        fullPrice: "1300000",
        grant: "700000",
        actualPrice: "300000",
      });
    };

    it.each([
      ["pending", async () => {}, async () => {}],
      ["failed", async () => { await act(async () => rejectYears(new Error("network"))); await screen.findByRole("alert"); }, async () => {
        fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
        await waitFor(() => expect(yearCalls()).toBe(2));
      }],
    ])("keeps the edited total and registers the confirmed year's other amounts when the years list is %s", async (_name, settle, recover) => {
      withDuration();
      await openServiceStep(null);
      await waitFor(() => expect(mockApiGet.mock.calls.some(([url]) => url === "/voucher-price-infos/type")).toBe(true));
      await settle();
      editTotalOnly();
      expect(useClientWizardStore.getState().pricesManuallyEdited).toBe(true);
      // Untouched amounts are provisional prices of the derived year, not manual drafts.
      expect(useClientWizardStore.getState().fullPrice).toBe("1300000");
      expect(useClientWizardStore.getState().grant).toBe("");
      expect(useClientWizardStore.getState().actualPrice).toBe("");
      openContractStep();

      expect(registerButton()).toBeDisabled();
      fireEvent.click(registerButton());
      expect(mockCreateClient).not.toHaveBeenCalled();

      holdTheConfirmedYearsPrice();
      fireEvent.click(screen.getByRole("button", { name: "이전" }));
      await recover();
      await act(async () => resolveYears([2026]));
      openContractStep();
      expect(registerButton()).toBeDisabled();
      fireEvent.click(registerButton());
      expect(mockCreateClient).not.toHaveBeenCalled();

      await act(async () => releasePrices2026());
      await waitFor(() => expect(registerButton()).toBeEnabled());
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expectEditedTotalWithConfirmedYearAmounts();
    });

    it("keeps the typed total and still waits for the confirmed year after the page is remounted", async () => {
      withDuration();
      await openServiceStep(null);
      await waitFor(() => expect(mockApiGet.mock.calls.some(([url]) => url === "/voucher-price-infos/type")).toBe(true));
      editTotalOnly();
      openContractStep();
      cleanup();
      render(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);

      expect(registerButton()).toBeDisabled();
      holdTheConfirmedYearsPrice();
      await act(async () => resolveYears([2026]));
      expect(registerButton()).toBeDisabled();

      await act(async () => releasePrices2026());
      await waitFor(() => expect(registerButton()).toBeEnabled());
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expectEditedTotalWithConfirmedYearAmounts();
    });

    const editPrice = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } });
    const reselectDuration = () => {
      const durationSelect = document.getElementById("clients-new-duration") as HTMLSelectElement;
      fireEvent.change(durationSelect, { target: { value: "" } });
      fireEvent.change(durationSelect, { target: { value: "10" } });
    };

    it("drops every manual amount when the duration is reselected, so the confirmed year's prices register", async () => {
      withDuration();
      await openServiceStep(null);
      await waitFor(() => expect(mockApiGet.mock.calls.some(([url]) => url === "/voucher-price-infos/type")).toBe(true));
      await act(async () => {});
      editPrice("clients-new-full-price", "1,111,111");
      editPrice("clients-new-grant", "555,555");
      editPrice("clients-new-actual-price", "333,333");
      reselectDuration();
      expect(useClientWizardStore.getState().pricesManuallyEdited).toBe(false);
      expect(useClientWizardStore.getState().manualPriceFields).toEqual([]);

      holdTheConfirmedYearsPrice();
      await act(async () => resolveYears([2026]));
      openContractStep();
      expect(registerButton()).toBeDisabled();
      await act(async () => releasePrices2026());
      await waitFor(() => expect(registerButton()).toBeEnabled());
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({ fullPrice: "1000000", grant: "700000", actualPrice: "300000" });
    });

    it("fills the grant from the price table when only another amount is edited after a duration reselect", async () => {
      withDuration();
      await openServiceStep(2026);
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
      editPrice("clients-new-grant", "500,000");
      reselectDuration();
      await waitFor(() => expect(useClientWizardStore.getState().grant).toBe("700000"));
      editPrice("clients-new-full-price", "1,300,000");
      openContractStep();

      await waitFor(() => expect(registerButton()).toBeEnabled());
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({ fullPrice: "1300000", grant: "700000", actualPrice: "300000" });
    });

    it("keeps a cleared grant cleared after the page is remounted and registers it empty", async () => {
      withDuration();
      await openServiceStep(2026);
      await waitFor(() => expect(useClientWizardStore.getState().grant).toBe("700000"));
      editPrice("clients-new-grant", "");
      expect(useClientWizardStore.getState().manualPriceFields).toEqual(["grant"]);
      openContractStep();
      cleanup();
      render(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);

      await waitFor(() => expect(registerButton()).toBeEnabled());
      expect(useClientWizardStore.getState().grant).toBe("");
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({ grant: null, fullPrice: "1000000", actualPrice: "300000" });
    });

    it("keeps an explicit zero grant and fills the other amounts from the selected year", async () => {
      withDuration();
      await openServiceStep(2026);
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
      fireEvent.change(document.getElementById("clients-new-grant")!, { target: { value: "0" } });
      openContractStep();

      await waitFor(() => expect(registerButton()).toBeEnabled());
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({ fullPrice: "1000000", grant: "0", actualPrice: "300000" });
    });

    it("lets a saved explicit year register before the list arrives", async () => {
      withDuration();
      await openServiceStep(2026);
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
      openContractStep();

      expect(registerButton()).toBeEnabled();
      fireEvent.click(registerButton());

      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      expect(mockCreateClient.mock.calls[0][0]).toMatchObject({ fullPrice: "1000000" });
    });
  });
});
