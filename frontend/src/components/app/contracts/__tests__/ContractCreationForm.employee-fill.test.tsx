/**
 * A client picked before the caregiver list has loaded gets the stored
 * caregivers when the list arrives, unless staff touched a caregiver field or
 * the draft moved on first.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { useFormStore } from "@/stores/form-store";
import { ContractCreationForm } from "../ContractCreationForm";

interface ListedEmployee { id: number; name: string; phone: string; workArea: string[] }
// undefined until the list has loaded.
let mockEmployees: ListedEmployee[] | undefined;
let mockLoadedClients: Client[] = [];

jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: () => ({ data: [], isLoading: false, isPending: false, isError: false }),
  useVoucherYears: () => ({ data: [2026], isLoading: false }),
  useAreaTemplates: () => ({ data: [], isLoading: false, isError: false, isFetching: false, refetch: jest.fn() }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/useEmployees", () => ({ useEmployees: () => ({ data: mockEmployees, isLoading: !mockEmployees }) }));
jest.mock("@/components/app/contracts/ContractEmployeeSelector", () => ({
  ContractEmployeeSelector: ({ label, onChange }: {
    label: string;
    onChange: (id: number | null, employee: unknown) => void;
  }) => (
    <div>
      <button type="button" onClick={() => onChange(9, { id: 9, name: "박다라", phone: "010-0000-0009" })}>
        {`고르기 ${label}`}
      </button>
      <button type="button" onClick={() => onChange(null, null)}>{`비우기 ${label}`}</button>
    </div>
  ),
}));
jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: ({ onChange }: { onChange: (id: number | null, client: unknown) => void }) => (
    <div>
      {mockLoadedClients.map((client) => (
        <button key={client.id} type="button" onClick={() => onChange(client.id, client)}>
          {`고객 선택 ${client.id}`}
        </button>
      ))}
      <button type="button" onClick={() => onChange(null, null)}>고객 선택 해제</button>
    </div>
  ),
}));
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: { phone: "010-1234-5678" } }) }));
jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({ isLoaded: true, isLoading: false, error: null, openDocument: jest.fn() }),
}));
jest.mock("@/services/api", () => ({ eformsignApi: {} }));
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useAllClients: () => ({ data: mockLoadedClients, isLoading: false }),
}));
jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CONTACT_STEP = 0;
const EMPLOYEE_STEP = 1;

const PRIMARY = { id: 7, name: "최가나", phone: "010-0000-0007", workArea: [] };
const SECONDARY = { id: 8, name: "정마바", phone: "010-0000-0008", workArea: [] };
const LIST: ListedEmployee[] = [PRIMARY, SECONDARY, { id: 9, name: "박다라", phone: "010-0000-0009", workArea: [] }];

const BOTH: Client = {
  id: 601, name: "김민지", birthday: null, dueDate: null, birthDate: null, address: "인천시 남동구",
  phone: "010-1111-2222", primaryEmployee: PRIMARY, secondaryEmployee: SECONDARY,
  type: "B가2형", duration: 10, fullPrice: "1360000", grant: "1066000", actualPrice: "294000",
  startDate: "2026-11-02", endDate: "2026-11-13", careCenter: false, voucherClient: true, breastPump: false,
  serviceStatus: null, bookingConfirmedAt: null, eDocId: null, areaId: "인천", hasSigned: false, documentStatus: null,
};
const PRIMARY_ONLY: Client = { ...BOTH, secondaryEmployee: null };
const OTHER_WITHOUT: Client = {
  ...BOTH, id: 602, name: "이서연", phone: "010-3333-4444", primaryEmployee: null, secondaryEmployee: null,
};
const OTHER_WITH: Client = { ...OTHER_WITHOUT, id: 603, name: "한지우", primaryEmployee: SECONDARY };

const NOTHING = { employeeId: null, employeeName: "", employeePhone: "", employee2Id: null, employee2Name: "" };
const FILLED_PRIMARY = { employeeId: 7, employeeName: "최가나", employeePhone: "010-0000-0007" };
const FILLED_SECONDARY = {
  showEmployee2: true, employee2Id: 8, employee2Name: "정마바", employee2Phone: "010-0000-0008",
};

const draft = () => useFormStore.getState();

const queryClient = new QueryClient();

function buildUi(props: { initialClient?: Client; activeStep?: number } = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <ContractCreationForm
        initialClient={props.initialClient}
        activeStep={props.activeStep ?? EMPLOYEE_STEP}
        onActiveStepChange={jest.fn()}
      />
    </QueryClientProvider>
  );
}

type View = ReturnType<typeof render>;

function renderForm(clients: Client[]) {
  mockLoadedClients = clients;
  return render(buildUi({ activeStep: CONTACT_STEP }));
}

// Picks on the first step, then shows the caregiver step like the wizard does.
function pick(view: View, clientId: number | null) {
  view.rerender(buildUi({ activeStep: CONTACT_STEP }));
  fireEvent.click(screen.getByRole("button", { name: clientId === null ? "고객 선택 해제" : `고객 선택 ${clientId}` }));
  view.rerender(buildUi());
}

function listArrives(view: View, props: { initialClient?: Client } = {}) {
  mockEmployees = LIST;
  view.rerender(buildUi(props));
}

const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const choosePrimary = () => press(/^고르기 (?!.*2)/);
const emptyPrimary = () => press(/^비우기 (?!.*2)/);
const chooseSecondary = () => press(/^고르기 .*2/);
const toggleSecondary = () => fireEvent.click(screen.getByRole("checkbox"));

describe("ContractCreationForm — caregivers of a client picked before the list loaded", () => {
  beforeEach(() => {
    mockEmployees = undefined;
    mockLoadedClients = [];
    useFormStore.getState().resetAll();
  });

  it.each([
    ["the primary caregiver", PRIMARY_ONLY, { ...FILLED_PRIMARY, showEmployee2: false, employee2Id: null }],
    ["both caregivers", BOTH, { ...FILLED_PRIMARY, ...FILLED_SECONDARY }],
  ])("fills %s when the list arrives", (_case, client, expected) => {
    const view = renderForm([client]);
    pick(view, 601);
    expect(draft()).toMatchObject(NOTHING);

    listArrives(view);

    expect(draft()).toMatchObject(expected);
  });

  it("leaves a caregiver who is not listed empty", () => {
    const view = renderForm([{ ...BOTH, primaryEmployee: { id: 77, name: "없음", phone: "" } }]);
    pick(view, 601);

    listArrives(view);

    expect(draft()).toMatchObject({ employeeId: null, employeeName: "", ...FILLED_SECONDARY });
  });

  it("fills at once when the list is already there", () => {
    mockEmployees = LIST;
    const view = renderForm([BOTH]);

    pick(view, 601);

    expect(draft()).toMatchObject({ ...FILLED_PRIMARY, ...FILLED_SECONDARY });
  });

  it("fills only once", () => {
    const view = renderForm([BOTH]);
    pick(view, 601);
    listArrives(view);
    // Another writer of the draft empties the field, not the form's own handlers.
    act(() => draft().resetEmployeeFields());

    // A refetch hands the form a new list.
    mockEmployees = [...LIST];
    view.rerender(buildUi());

    expect(draft()).toMatchObject({ employeeId: null, employeeName: "" });
  });

  it.each([
    ["chose a caregiver", choosePrimary, { employeeId: 9, employee2Id: null }],
    ["emptied the caregiver field", emptyPrimary, { employeeId: null, employee2Id: null }],
    ["switched the second caregiver on", toggleSecondary, { employeeId: null, showEmployee2: true, employee2Id: null }],
    ["switched the second caregiver on and off", () => { toggleSecondary(); toggleSecondary(); },
      { employeeId: null, showEmployee2: false, employee2Id: null }],
    ["chose a second caregiver", () => { toggleSecondary(); chooseSecondary(); }, { employeeId: null, employee2Id: 9 }],
  ])("fills nothing after staff %s", (_case, touch, expected) => {
    const view = renderForm([BOTH]);
    pick(view, 601);
    touch();

    listArrives(view);

    expect(draft()).toMatchObject(expected);
  });

  it.each([
    ["another client without caregivers is picked", 602, NOTHING],
    ["another client with a caregiver is picked", 603, { employeeId: 8, employeeName: "정마바", employee2Id: null }],
    ["the client is cleared", null, NOTHING],
  ])("writes nothing of the first client after %s", (_case, next, expected) => {
    const view = renderForm([BOTH, OTHER_WITHOUT, OTHER_WITH]);
    pick(view, 601);
    pick(view, next);

    listArrives(view);

    expect(draft()).toMatchObject(expected);
  });

  it("writes nothing into a draft started after the first one was discarded", () => {
    const view = renderForm([BOTH]);
    pick(view, 601);
    act(() => draft().discardDraft());

    listArrives(view);

    expect(draft()).toMatchObject(NOTHING);
  });

  it("does not wait any more once the form was left", () => {
    const view = renderForm([BOTH]);
    pick(view, 601);
    view.unmount();
    mockEmployees = LIST;

    render(buildUi());

    expect(draft()).toMatchObject(NOTHING);
  });

  describe("for the client the form is opened for", () => {
    function open(client: Client) {
      mockLoadedClients = [client];
      return render(buildUi({ initialClient: client }));
    }

    it("fills both caregivers when the list arrives", () => {
      const view = open(BOTH);

      listArrives(view, { initialClient: BOTH });

      expect(draft()).toMatchObject({ ...FILLED_PRIMARY, ...FILLED_SECONDARY });
    });

    it("keeps a second caregiver switched on before the list arrived", () => {
      const view = open(BOTH);
      toggleSecondary();

      listArrives(view, { initialClient: BOTH });

      expect(draft()).toMatchObject({ employeeId: null, showEmployee2: true, employee2Id: null });
    });

    it("writes nothing into a draft started after the first one was discarded", () => {
      const view = open(BOTH);
      act(() => draft().discardDraft());

      listArrives(view, { initialClient: BOTH });

      expect(draft()).toMatchObject(NOTHING);
    });
  });
});
