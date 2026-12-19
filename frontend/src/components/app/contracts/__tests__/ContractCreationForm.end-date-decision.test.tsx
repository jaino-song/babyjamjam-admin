import { createProblemDetails } from "@babyjamjam/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { useFormStore } from "@/stores/form-store";
import { ContractCreationForm } from "../ContractCreationForm";

const mockCreateClientMutateAsync = jest.fn();
const mockUpdateClientMutateAsync = jest.fn();
const mockEnqueueMutateAsync = jest.fn();

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: { phone: "010-1234-5678" } }),
}));

jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({
    isLoaded: true,
    isLoading: false,
    error: null,
    openDocument: jest.fn(),
  }),
}));

jest.mock("@/services/api", () => ({
  eformsignApi: {
    enqueueDocumentCreation: (...args: unknown[]) => mockEnqueueMutateAsync(...args),
  },
}));

jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: (...args: unknown[]) => mockCreateClientMutateAsync(...args), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: (...args: unknown[]) => mockUpdateClientMutateAsync(...args), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useAllClients: () => ({ data: [], isLoading: false }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({
    data: [{ id: 7, name: "최가나", phone: "010-0000-5787", workArea: [] }],
    isLoading: false,
  }),
  useCreateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));

jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: () => ({
    data: [{ duration: "15", fullPrice: 1000000, grant: 800000, actualPrice: 200000 }],
    isLoading: false,
  }),
  useVoucherYears: () => ({ data: [2026], isLoading: false }),
  useAreaTemplates: () => ({
    data: [{ id: "area-template-1", areaId: "인천", templateId: "template-1", templateName: "인천 산모 계약서" }],
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));

jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CONTRACT_INFO_STEP_INDEX = 3;
const BASE_CLIENT: Client = {
  id: 501,
  name: "김민지",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: "인천시 남동구",
  phone: "010-1111-2222",
  primaryEmployee: { id: 7, name: "최가나", phone: "010-0000-5787" },
  secondaryEmployee: null,
  type: "일반",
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
  areaId: "인천",
  hasSigned: false,
  documentStatus: null,
};

function renderExistingClient(client: Client) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ContractCreationForm
        initialClient={client}
        activeStep={CONTRACT_INFO_STEP_INDEX}
        onActiveStepChange={jest.fn()}
      />
    </QueryClientProvider>,
  );
  // The wizard requires a payment date; the initial-client path clears it.
  act(() => {
    useFormStore.getState().setPaymentDate("2026-09-07");
  });
}

describe("ContractCreationForm — service end-date decision", () => {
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
    useFormStore.getState().resetAll();
  });

  it("directs staff to 고객 수정 and does not enqueue the contract when the client update requires a decision", async () => {
    const newEndDate = "2026-09-30";
    mockUpdateClientMutateAsync.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 409,
        data: createProblemDetails({ code: "CLIENT_END_DATE_CHANGE_DECISION_REQUIRED", requestId: "req-c2" }),
      },
    });
    renderExistingClient(BASE_CLIENT);
    act(() => {
      useFormStore.getState().setEndDate(newEndDate);
    });

    fireEvent.click(screen.getByTestId("contract-creation-submit"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "고객 정보도 수정" }));

    expect(await screen.findByText(
      "종료일을 바꾸면 서비스 기간이나 회차가 함께 바뀌어요. 고객 수정에서 변경 내용을 확인한 뒤 저장해 주세요.",
    )).toBeInTheDocument();
    expect(screen.queryByText("계약서 생성 중 오류가 발생했어요.")).not.toBeInTheDocument();
    expect(mockUpdateClientMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockUpdateClientMutateAsync).toHaveBeenCalledWith({
      id: BASE_CLIENT.id,
      dto: expect.objectContaining({ endDate: newEndDate }),
    });
    expect(mockEnqueueMutateAsync).not.toHaveBeenCalled();
    expect(mockCreateClientMutateAsync).not.toHaveBeenCalled();
  });
});
