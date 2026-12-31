import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";

import { ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace: jest.fn() }), useSearchParams: () => new URLSearchParams() }));
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ isPending: false, mutateAsync: jest.fn() }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: jest.fn() }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("../EmployeeAutocomplete", () => ({ EmployeeAutocomplete: () => null }));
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

const baseClient: Client = {
  id: 1, name: "테스트 고객", createdAt: "2026-01-01", birthday: "900101", dueDate: null, birthDate: null,
  address: "테스트 주소", phone: "010-0000-0000", primaryEmployee: null, secondaryEmployee: null,
  type: "A가1형", duration: 10, fullPrice: "1000", grant: "600", actualPrice: "400", startDate: "2027-02-01",
  endDate: "2027-02-15T00:00:00.000Z", careCenter: false, voucherClient: true, breastPump: false,
  serviceStatus: "waiting", bookingConfirmedAt: null, eDocId: null, hasSigned: false, documentStatus: null,
  voucherIssuanceYear: 2026,
};

const yearCalls = () => mockApiGet.mock.calls.filter(([url]) => url === "/voucher-price-infos/years").length;
const yearSelect = () => screen.getByLabelText("바우처 연도") as HTMLSelectElement;
const optionValues = () => Array.from(yearSelect().options).filter((option) => option.value).map((option) => option.value);

function renderSurface(surface: "dialog" | "panel", client: Client | undefined) {
  const props = { open: true, onClose: jest.fn(), client };
  return render(<QueryClientProvider client={queryClient}>
    {surface === "dialog" ? <ClientFormDialog {...props} /> : <ClientFormPanel {...props} activeStep={1} />}
  </QueryClientProvider>);
}

beforeEach(() => {
  HTMLElement.prototype.scrollTo = jest.fn();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockApiGet.mockReset();
  mockApiGet.mockImplementation((url) => {
    if (url === "/voucher-price-infos/years") {
      return new Promise((resolve, reject) => {
        resolveYears = (years) => resolve({ data: years } as never);
        rejectYears = reject;
      }) as never;
    }
    if (url === "/voucher-price-infos/type") return Promise.resolve({ data: [] }) as never;
    if (url === "/out-of-pocket-price-infos") return Promise.resolve({ data: [] }) as never;
    if (url === "/area-templates/available-areas") return Promise.resolve({ data: [] }) as never;
    return Promise.resolve({ data: { exists: false } }) as never;
  });
});
afterEach(() => { cleanup(); queryClient.clear(); });

describe.each(["dialog", "panel"] as const)("ClientForm %s voucher year before the list arrives", (surface) => {
  it("keeps a saved 2026 year, locked, in the same select that later offers [2026, 2027]", async () => {
    renderSurface(surface, baseClient);
    await screen.findByLabelText("바우처 연도");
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
  });

  it("masks a year that is only derived for a new client and never offers an empty chooser", async () => {
    renderSurface(surface, undefined);
    fireEvent.click(await screen.findByRole("tab", { name: "바우처 고객" }));
    const select = await waitFor(() => yearSelect());
    const frame = select.closest('[data-component$="_value-frame"]') as HTMLElement;

    expect(select).toBeDisabled();
    expect(optionValues()).toEqual([]);
    expect(frame.querySelector('[data-slot="skeleton"]')).not.toBeNull();

    await act(async () => resolveYears([2026, 2027]));
    await waitFor(() => expect(select).toBeEnabled());

    expect(yearSelect()).toBe(select);
    expect(frame.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(optionValues()).toEqual(["2026", "2027"]);
  });

  it("shows a recoverable failure that keeps the saved year and retries the lookup", async () => {
    renderSurface(surface, baseClient);
    await screen.findByLabelText("바우처 연도");
    expect(yearCalls()).toBe(1);

    await act(async () => rejectYears(new Error("network")));

    expect(await screen.findByText("바우처 연도를 불러오지 못했습니다")).toBeInTheDocument();
    expect(yearSelect()).toBeDisabled();
    expect(optionValues()).toEqual(["2026"]);

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(yearCalls()).toBe(2));
    await act(async () => resolveYears([2026, 2027]));
    await waitFor(() => expect(yearSelect()).toBeEnabled());
    expect(screen.queryByText("바우처 연도를 불러오지 못했습니다")).not.toBeInTheDocument();
    expect(optionValues()).toEqual(["2026", "2027"]);
    expect(yearSelect().value).toBe("2026");
  });
});
