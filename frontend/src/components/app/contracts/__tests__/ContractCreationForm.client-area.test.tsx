/**
 * The area of a contract draft, which also chooses the contract template,
 * follows the client picked in the form. An area staff chose stays.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { useFormStore } from "@/stores/form-store";
import { ContractCreationForm } from "../ContractCreationForm";

let mockClients: Client[] = [];

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: { phone: "010-0000-0000" } }) }));
jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({ isLoaded: true, isLoading: false, error: null, openDocument: jest.fn() }),
}));
jest.mock("@/services/api", () => ({ eformsignApi: {} }));
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useAllClients: () => ({ data: mockClients, isLoading: false }),
}));
jest.mock("@/hooks/useEmployees", () => ({ useEmployees: () => ({ data: [], isLoading: false }) }));
jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: () => ({ data: [], isLoading: false }),
  useVoucherYears: () => ({ data: [2026], isLoading: false }),
  useAreaTemplates: () => ({
    data: ["Namdonggu", "Seogu"].map((areaId) => ({ id: areaId, areaId, templateId: areaId, templateName: null })),
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: ({ onChange, onManualValueChange, manualValue }: {
    onChange: (id: number | null, client: unknown) => void;
    onManualValueChange?: (value: string) => void;
    manualValue?: string;
  }) => (
    <div>
      {onManualValueChange ? (
        <input aria-label="산모님 성함" value={manualValue ?? ""} onChange={(event) => onManualValueChange(event.target.value)} />
      ) : null}
      {mockClients.map((client) => (
        <button key={client.id} type="button" onClick={() => onChange(client.id, client)}>
          {`고객 선택 ${client.id}`}
        </button>
      ))}
    </div>
  ),
}));
jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const NO_AREA: Client = {
  id: 301, name: "김민지", birthday: null, dueDate: null, birthDate: null, address: null,
  phone: "010-1111-2222", primaryEmployee: null, secondaryEmployee: null, type: null, duration: null,
  fullPrice: null, grant: null, actualPrice: null, startDate: null, endDate: null, careCenter: false,
  voucherClient: false, breastPump: false, serviceStatus: null, bookingConfirmedAt: null, eDocId: null,
  areaId: null, hasSigned: false, documentStatus: null,
};
const OTHER_NO_AREA: Client = { ...NO_AREA, id: 302, name: "이서연" };
const NAMDONG: Client = { ...NO_AREA, id: 303, name: "박지영", areaId: "Namdonggu" };
const SEOGU: Client = { ...NO_AREA, id: 304, name: "정하늘", areaId: "Seogu" };

const pick = (client: Client) => fireEvent.click(screen.getByRole("button", { name: `고객 선택 ${client.id}` }));
const area = () => useFormStore.getState().area;
const chooseArea = (areaId: string) => act(() => useFormStore.getState().setArea(areaId));

function renderForm() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ContractCreationForm activeStep={0} onActiveStepChange={jest.fn()} />
    </QueryClientProvider>,
  );
}

describe("ContractCreationForm — the area of the picked client", () => {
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
    mockClients = [NO_AREA, OTHER_NO_AREA, NAMDONG, SEOGU];
    useFormStore.getState().resetAll();
    renderForm();
  });

  it("writes the area of each picked client", () => {
    pick(NAMDONG);
    expect(area()).toBe("Namdonggu");

    pick(SEOGU);
    expect(area()).toBe("Seogu");
  });

  it("clears the area of an earlier client when the next one has none", () => {
    pick(NAMDONG);

    pick(NO_AREA);

    expect(area()).toBe("");
  });

  it("clears the area that came with a client when another name is typed", () => {
    pick(NAMDONG);

    fireEvent.change(screen.getByRole("textbox", { name: "산모님 성함" }), { target: { value: "새고객" } });

    expect(area()).toBe("");
  });

  it("keeps an area staff chose before any client through clients without one", () => {
    chooseArea("Seogu");

    pick(NO_AREA);
    pick(OTHER_NO_AREA);

    expect(area()).toBe("Seogu");
  });

  it("keeps an area staff chose over a client's when the next client has none", () => {
    pick(NAMDONG);
    chooseArea("Seogu");

    pick(NO_AREA);

    expect(area()).toBe("Seogu");
  });

  it("clears a client's area that follows one staff had chosen", () => {
    chooseArea("Namdonggu");
    pick(SEOGU);

    pick(NO_AREA);

    expect(area()).toBe("");
  });
});
