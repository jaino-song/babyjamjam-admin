/**
 * A client id stays with the name it was issued for, also when that client is not in the loaded
 * list. Real page + real ContractCreationForm + real ClientAutocomplete.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { createKrBusinessDayCalendar } from "@/lib/date/business-days";
import { useFormStore } from "@/stores/form-store";

import ContractsPage from "./page";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/contracts",
}));

const mockToast = jest.fn();
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));

const mockCalendar = createKrBusinessDayCalendar(["2026-10-05"], { version: "kr-test-stale", supportedYears: [2026, 2027] });
const mockRefreshForSave = jest.fn();
jest.mock("@/hooks/useBusinessDayCalendar", () => {
  const retry = jest.fn();
  return {
    useBusinessDayCalendar: () => ({
      calendar: mockCalendar,
      ready: true,
      error: null,
      retry,
      refreshForSave: () => mockRefreshForSave(),
      version: mockCalendar.version,
    }),
  };
});
jest.mock("@/hooks/useEformsignAuth", () => ({
  useEformsignAuth: () => ({ isAuthenticated: false, isLoading: false, error: null }),
}));
jest.mock("@/hooks/useEformsignDocsLiveStream", () => ({
  useEformsignDocsLiveStream: () => undefined,
}));
jest.mock("@/hooks/useInfiniteContracts", () => ({
  useInfiniteContracts: () => ({
    documents: [],
    isLoading: false,
    isFetching: false,
    hasNextPage: false,
    fetchNextPage: jest.fn(),
    error: null,
  }),
}));
const mockEnqueue = jest.fn();
jest.mock("@/hooks/useEformsignDocumentJobs", () => ({
  useEnqueueEformsignDocumentFinalization: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useEnqueueEformsignDocumentCreation: () => ({ mutateAsync: (...args: unknown[]) => mockEnqueue(...args), isPending: false }),
}));
jest.mock("@/hooks/useEformsignDocuments", () => ({
  useContractClientCandidate: () => ({ data: undefined, isSuccess: false, isError: false }),
  useDeleteEformsignDocument: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPriceInfos: () => ({ data: [] }),
}));
jest.mock("@/features/system-templates/branch-context", () => ({
  isBranchContextAligned: () => true,
  useActiveBranchId: () => "branch-1",
}));
jest.mock("@/features/service-records/hooks/use-service-records", () => ({
  useClientServiceRecords: () => ({ data: undefined }),
}));
jest.mock("@/services/api", () => ({
  eformsignApi: {
    getLinkConfirmations: jest.fn().mockResolvedValue([]),
    getDocumentClientNames: jest.fn().mockResolvedValue([]),
    getDocumentStatusCounts: jest.fn().mockResolvedValue({ documents: [] }),
    getDocumentJobs: jest.fn(),
    claimDocumentJobRecovery: jest.fn(),
    resolveDocumentJob: jest.fn(),
    getDocument: jest.fn(),
  },
  withEformsignReauth: jest.fn(),
}));
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: { phone: "010-1234-5678" } }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockDeleteClient = jest.fn();
let mockClients: Client[] = [];
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: (...args: unknown[]) => mockCreateClient(...args), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: (...args: unknown[]) => mockUpdateClient(...args), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: (...args: unknown[]) => mockDeleteClient(...args), isPending: false }),
  useAllClients: () => ({ data: mockClients, isLoading: false }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  ...jest.requireActual("@/hooks/useEmployees"),
  useEmployees: () => ({ data: [{ id: 7, name: "최가나", phone: "010-0000-5787", workArea: [] }], isLoading: false }),
  useCreateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: () => ({
    data: [
      { duration: "10", fullPrice: 700000, grant: 500000, actualPrice: 200000 },
      { duration: "15", fullPrice: 1000000, grant: 800000, actualPrice: 200000 },
    ],
    isLoading: false,
  }),
  useVoucherYears: () => ({ data: [2026], isLoading: false }),
  useAreaTemplates: () => ({
    data: [{ id: "at-1", areaId: "Namdonggu", templateId: "t-1", templateName: "남동구 산모 계약서" }],
    isLoading: false,
  }),
}));
jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CLIENT_A: Client = {
  id: 501,
  name: "김민지",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: "인천시 남동구",
  phone: "010-1111-2222",
  primaryEmployee: { id: 7, name: "최가나", phone: "010-0000-5787" },
  secondaryEmployee: null,
  type: "A가1형",
  duration: 15,
  fullPrice: "1000000",
  grant: "800000",
  actualPrice: "200000",
  startDate: "2026-09-07",
  endDate: "2026-09-29",
  careCenter: false,
  voucherClient: true,
  breastPump: false,
  serviceStatus: null,
  bookingConfirmedAt: null,
  eDocId: null,
  areaId: "Namdonggu",
  hasSigned: false,
  documentStatus: null,
};
/** The client the first submission registers, as a refetched list would show it. */
const REGISTERED: Client = { ...CLIENT_A, id: 999, name: "정다라", phone: "010-5555-6666" };

const GENERIC_FAILURE = "계약서 생성 중 오류가 발생했어요.";

const headerSendButton = () =>
  document.querySelector<HTMLButtonElement>('[data-component$="_list-panel_header_send-contract"]')!;
const draft = () => useFormStore.getState();

/** Fills every field of the draft but the name. */
function fillDraft() {
  act(() => {
    draft().setPhone("010-5555-6666");
    draft().setArea("Namdonggu");
    draft().setEmployeeSelection(7, "최가나", "010-0000-5787");
    draft().setVoucherType("A가1형");
    draft().setVoucherDuration("15");
    draft().setFullPrice("1000000");
    draft().setGrant("800000");
    draft().setActualPrice("200000");
    draft().setStartDate("2026-09-07");
    draft().setPaymentDate("2026-09-07");
  });
}

async function pressSubmit() {
  while (!screen.queryByTestId("contract-creation-submit")) {
    const next = screen.getByTestId("contract-creation-next");
    await waitFor(() => expect(next).toBeEnabled());
    await act(async () => {
      fireEvent.click(next);
    });
  }
  await act(async () => {
    fireEvent.click(screen.getByTestId("contract-creation-submit"));
  });
}

describe("ContractsPage: another name typed over a client the form registered", () => {
  beforeAll(() => {
    class ResizeObserverMock {
      observe = jest.fn();
      unobserve = jest.fn();
      disconnect = jest.fn();
    }
    global.ResizeObserver = ResizeObserverMock;
    Element.prototype.scrollIntoView = jest.fn();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockEnqueue.mockReset().mockResolvedValue({ jobId: "job-1", status: "queued", existing: false });
    mockCreateClient.mockReset().mockResolvedValueOnce({ id: 999 }).mockResolvedValue({ id: 1000 });
    mockUpdateClient.mockReset().mockResolvedValue({});
    mockDeleteClient.mockReset().mockResolvedValue({});
    mockRefreshForSave.mockReset().mockResolvedValue({ ok: true, calendar: mockCalendar, changed: false });
    useFormStore.getState().resetAll();
  });

  it.each([
    { list: "does not have that client", clients: [CLIENT_A] },
    { list: "has that client", clients: [CLIENT_A, REGISTERED] },
  ])("registers a new customer and never updates the old one when the list $list", async ({ clients }) => {
    mockClients = clients;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ContractsPage />
      </QueryClientProvider>,
    );

    fireEvent.click(headerSendButton());
    act(() => draft().setName("정다라"));
    fillDraft();
    mockEnqueue.mockRejectedValueOnce(Object.assign(new Error("HTTP 503"), { isAxiosError: true, response: { status: 503, data: {} } }));
    await pressSubmit();
    expect(await screen.findByText(GENERIC_FAILURE)).toBeInTheDocument();
    expect(draft().clientId).toBe(999);

    fireEvent.click(headerSendButton());
    fireEvent.click(screen.getByRole("combobox", { name: "산모님 성함" }));
    const nameInput = screen.getByRole("combobox", { name: "산모님 성함 검색" });
    fireEvent.change(nameInput, { target: { value: "박하늘" } });
    expect(draft()).toMatchObject({ clientId: null, name: "박하늘" });
    fireEvent.keyDown(nameInput, { key: "Escape" });

    fillDraft();
    await pressSubmit();
    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
    expect(mockCreateClient).toHaveBeenCalledTimes(2);
    expect(mockCreateClient).toHaveBeenLastCalledWith(expect.objectContaining({ name: "박하늘" }));
    expect(mockEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ clientId: 1000 }));
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });
});
