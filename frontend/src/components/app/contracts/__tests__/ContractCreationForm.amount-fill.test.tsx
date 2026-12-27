/**
 * A picked client with a voucher type and duration but no stored amounts gets the
 * three amounts of the price table row, as soon as that lookup answers. Anything
 * staff do first wins over a late answer.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";

import type { Client } from "@/lib/client/types";
import { useFormStore } from "@/stores/form-store";
import { ContractCreationForm } from "../ContractCreationForm";

const mockGet = jest.fn();
const mockUpdateClientMutateAsync = jest.fn();
const mockEnqueueMutateAsync = jest.fn();
let mockLoadedClients: Client[] = [];

jest.mock("@/lib/api/client", () => ({ api: { get: (...args: unknown[]) => mockGet(...args) } }));
jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: jest.requireActual("@/hooks/useVoucherData").useVoucherPriceInfos,
  useVoucherYears: () => ({ data: [2026, 2027], isLoading: false }),
  useAreaTemplates: () => ({
    data: [{ id: "area-template-1", areaId: "인천", templateId: "template-1", templateName: "인천 산모 계약서" }],
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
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
jest.mock("@/services/api", () => ({
  eformsignApi: {
    enqueueDocumentCreation: (...args: unknown[]) => mockEnqueueMutateAsync(...args),
    dispatchHeadless: jest.fn(),
    generateDocument: jest.fn(),
    createDocRecord: jest.fn().mockResolvedValue({}),
    adoptDocument: jest.fn().mockResolvedValue({}),
  },
}));
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: (...args: unknown[]) => mockUpdateClientMutateAsync(...args), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useAllClients: () => ({ data: mockLoadedClients, isLoading: false }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [{ id: 7, name: "최가나", phone: "010-0000-5787", workArea: [] }], isLoading: false }),
  useCreateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CONTACT_STEP = 0;
const VOUCHER_STEP = 2;
const CONTRACT_INFO_STEP = 3;
const LOAD_FAILED = "요금 정보를 불러오지 못했어요";

// Amounts differ by year and duration so every assertion names one row.
const ROWS: Record<number, Array<{ duration: string; fullPrice: string; grant: string; actualPrice: string }>> = {
  2026: [
    { duration: "10", fullPrice: "1360000", grant: "1066000", actualPrice: "294000" },
    { duration: "15", fullPrice: "2040000", grant: "1599000", actualPrice: "441000" },
  ],
  2027: [
    { duration: "10", fullPrice: "1420000", grant: "1110000", actualPrice: "310000" },
    { duration: "15", fullPrice: "2130000", grant: "1665000", actualPrice: "465000" },
    // Listed for 2027 only.
    { duration: "20", fullPrice: "2840000", grant: "2220000", actualPrice: "620000" },
  ],
};
const NONE = ["", "", ""];
const ROW_2026_10 = ["1360000", "1066000", "294000"];
const ROW_2026_15 = ["2040000", "1599000", "441000"];
const ROW_2027_10 = ["1420000", "1110000", "310000"];
const ROW_2027_20 = ["2840000", "2220000", "620000"];

interface PriceRequest { params: { type: string; year: number } }
function answerFor({ params }: PriceRequest) {
  return { data: (ROWS[params.year] ?? []).map((row, index) => ({ id: index + 1, type: params.type, year: params.year, ...row })) };
}

/** Holds the next price lookup until the test answers it. */
function holdNextLookup() {
  let request!: PriceRequest;
  let resolve!: (value: unknown) => void;
  mockGet.mockImplementationOnce((_url: string, config: PriceRequest) => {
    request = config;
    return new Promise((next) => { resolve = next; });
  });
  return { answer: () => act(async () => { resolve(answerFor(request)); }) };
}

const NO_AMOUNTS: Client = {
  id: 601,
  name: "김민지",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: "인천시 남동구",
  phone: "010-1111-2222",
  primaryEmployee: { id: 7, name: "최가나", phone: "010-0000-5787" },
  secondaryEmployee: null,
  type: "B가2형",
  duration: 10,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: "2026-12-28",
  endDate: null,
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
const STORED_AMOUNTS: Client = {
  ...NO_AMOUNTS, id: 602, name: "이서연", phone: "010-3333-4444", fullPrice: "900000", grant: "700000", actualPrice: "200000",
};

let queryClient: QueryClient;

function buildUi(props: { initialClient?: Client; activeStep?: number } = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <ContractCreationForm
        initialClient={props.initialClient}
        activeStep={props.activeStep ?? VOUCHER_STEP}
        onActiveStepChange={jest.fn()}
      />
    </QueryClientProvider>
  );
}

function renderForm(clients: Client[]) {
  mockLoadedClients = clients;
  return render(buildUi({ activeStep: CONTACT_STEP }));
}

// Picks on the first step, then shows the voucher step like the wizard does.
function pick(view: ReturnType<typeof render>, clientId: number | null) {
  view.rerender(buildUi({ activeStep: CONTACT_STEP }));
  fireEvent.click(screen.getByRole("button", { name: clientId === null ? "고객 선택 해제" : `고객 선택 ${clientId}` }));
  view.rerender(buildUi());
}

const amounts = () => {
  const { fullPrice, grant, actualPrice } = useFormStore.getState();
  return [fullPrice, grant, actualPrice];
};
const amountInputs = () =>
  Array.from(document.querySelectorAll<HTMLInputElement>('[data-component="desktop_contracts_creation_price-fields"] input'));
const shownAmounts = () => amountInputs().map((input) => input.value);
const nextButton = () => screen.getByTestId("contract-creation-next");
const typeAmount = (index: number, value: string) => fireEvent.change(amountInputs()[index], { target: { value } });
const typeStartDate = (view: ReturnType<typeof render>, value: string) => {
  view.rerender(buildUi({ activeStep: CONTRACT_INFO_STEP }));
  fireEvent.change(screen.getByLabelText("계약 시작일"), { target: { value } });
  view.rerender(buildUi());
};
// Lets a lookup that was already answered reach the form.
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const awaitFill = (expected: string[]) => waitFor(() => expect(amounts()).toEqual(expected));
const awaitTable = (year: number) => waitFor(() => (
  expect(queryClient.getQueryData(["voucher-price-infos", "B가2형", year])).toBeDefined()
));

// Moves the start date to 2027 and holds that table, so the amounts wait to be re-priced.
async function moveToNextYear(view: ReturnType<typeof render>) {
  await awaitTable(2026);
  await settle();
  const lookup = holdNextLookup();
  typeStartDate(view, "2027-01-04");
  await waitFor(() => expect(useFormStore.getState().voucherYear).toBe(2027));
  return lookup;
}

// Stands for the dialog that holds the form and empties the store when it closes.
function ResettingHost({ children }: { children: ReactNode }) {
  useEffect(() => () => useFormStore.getState().resetAll(), []);
  return <>{children}</>;
}

describe("ContractCreationForm — a picked client with no stored amounts", () => {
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
    mockGet.mockReset().mockImplementation((_url: string, config: PriceRequest) => Promise.resolve(answerFor(config)));
    mockUpdateClientMutateAsync.mockReset().mockResolvedValue({});
    mockEnqueueMutateAsync.mockReset().mockResolvedValue({});
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    useFormStore.getState().resetAll();
  });

  it("shows the table amounts at once when the lookup is already answered", async () => {
    queryClient.setQueryData(["voucher-price-infos", "B가2형", 2026], answerFor({ params: { type: "B가2형", year: 2026 } }).data);
    const view = renderForm([NO_AMOUNTS]);

    pick(view, 601);

    await awaitFill(ROW_2026_10);
    expect(shownAmounts()).toEqual(["1,360,000", "1,066,000", "294,000"]);
    expect(nextButton()).toBeEnabled();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("fills the amounts when the lookup answers later", async () => {
    const lookup = holdNextLookup();
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    expect(amounts()).toEqual(NONE);
    expect(nextButton()).toBeDisabled();

    await lookup.answer();

    await awaitFill(ROW_2026_10);
    expect(shownAmounts()).toEqual(["1,360,000", "1,066,000", "294,000"]);
    expect(nextButton()).toBeEnabled();
  });

  it("fills the amounts of a client the form is opened for", async () => {
    mockLoadedClients = [NO_AMOUNTS];
    render(buildUi({ initialClient: NO_AMOUNTS }));

    await awaitFill(ROW_2026_10);
  });

  it("treats blank stored amounts as none", async () => {
    const view = renderForm([{ ...NO_AMOUNTS, fullPrice: "", grant: "  ", actualPrice: undefined as unknown as null }]);

    pick(view, 601);

    await awaitFill(ROW_2026_10);
  });

  it.each([
    ["starting in 2027", { startDate: "2027-03-02" }, ROW_2027_10],
    ["with a stored issuance year", { voucherIssuanceYear: 2027 }, ROW_2027_10],
  ])("takes the row of the year the form shows for a client %s", async (_case, change, expected) => {
    const view = renderForm([{ ...NO_AMOUNTS, ...change }]);

    pick(view, 601);

    await awaitFill(expected);
    expect(useFormStore.getState().voucherYear).toBe(2027);
  });

  it.each([
    ["one amount", { fullPrice: "999000" }, ["999000", "", ""]],
    ["a zero", { grant: "0" }, ["", "0", ""]],
  ])("fills nothing when the client has %s stored", async (_case, change, expected) => {
    const view = renderForm([{ ...NO_AMOUNTS, ...change }]);

    pick(view, 601);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await settle();

    expect(amounts()).toEqual(expected);
  });

  it("prices the filled amounts again when the start date moves to another year", async () => {
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    await awaitFill(ROW_2026_10);

    typeStartDate(view, "2027-01-04");

    await awaitFill(ROW_2027_10);
  });

  it("prices the filled amounts again when the client's record gets another issuance year", async () => {
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    await awaitFill(ROW_2026_10);

    mockLoadedClients = [{ ...NO_AMOUNTS, voucherIssuanceYear: 2027 }];
    view.rerender(buildUi());

    await awaitFill(ROW_2027_10);
  });

  it("keeps all three filled amounts after a hand change of one", async () => {
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    await awaitFill(ROW_2026_10);
    typeAmount(1, "1000000");

    typeStartDate(view, "2027-01-04");
    await waitFor(() => expect(useFormStore.getState().voucherYear).toBe(2027));
    await settle();

    expect(amounts()).toEqual(["1360000", "1000000", "294000"]);
  });

  it("does not overwrite an amount staff typed before the lookup answered", async () => {
    const lookup = holdNextLookup();
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    typeAmount(0, "500000");

    await lookup.answer();
    await settle();

    expect(amounts()).toEqual(["500000", "", ""]);
  });

  it("writes nothing of a client staff left for one with stored amounts", async () => {
    const lookup = holdNextLookup();
    const view = renderForm([NO_AMOUNTS, STORED_AMOUNTS]);
    pick(view, 601);
    pick(view, 602);

    await lookup.answer();
    await settle();

    expect(amounts()).toEqual(["900000", "700000", "200000"]);
  });

  it.each([
    ["another type", { type: "A가1형", duration: 15 }],
    ["the same type and another duration", { duration: 15 }],
  ])("fills only the row of the client picked next, without amounts, of %s", async (_case, change) => {
    const lookup = holdNextLookup();
    const view = renderForm([NO_AMOUNTS, { ...NO_AMOUNTS, id: 603, name: "박지우", ...change }]);
    pick(view, 601);
    pick(view, 603);

    await lookup.answer();

    await awaitFill(ROW_2026_15);
    await settle();
    expect(amounts()).toEqual(ROW_2026_15);
  });

  it("writes nothing after staff cleared the client", async () => {
    const lookup = holdNextLookup();
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    pick(view, null);

    await lookup.answer();
    await settle();

    expect(amounts()).toEqual(NONE);
  });

  it.each([
    ["type", () => useFormStore.getState().setVoucherType("A가1형")],
    ["duration", () => useFormStore.getState().setVoucherDuration("15")],
    ["client", () => useFormStore.getState().setClientId(null)],
  ])("fills nothing after the draft's %s is changed before the lookup answered", async (_case, change) => {
    const lookup = holdNextLookup();
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    act(() => change());

    await lookup.answer();
    await settle();

    expect(amounts()).toEqual(NONE);
  });

  it("fills the row of the new year when the start date moves before the lookup answered", async () => {
    const lookup = holdNextLookup();
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    typeStartDate(view, "2027-01-04");

    await lookup.answer();

    await awaitFill(ROW_2027_10);
    await settle();
    expect(amounts()).toEqual(ROW_2027_10);
  });

  it("shows the load failure, leaves the amounts editable, and fills them when a retry succeeds", async () => {
    mockGet.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    const view = renderForm([NO_AMOUNTS]);
    pick(view, 601);
    await screen.findByText(LOAD_FAILED, { exact: false });
    expect(amounts()).toEqual(NONE);
    amountInputs().forEach((input) => expect(input).toBeEnabled());

    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["voucher-price-infos"] });
    });

    await awaitFill(ROW_2026_10);
  });

  it("leaves the amounts empty and editable when the table has no row for the duration", async () => {
    const view = renderForm([{ ...NO_AMOUNTS, duration: 7 }]);
    pick(view, 601);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await settle();

    expect(amounts()).toEqual(NONE);
    amountInputs().forEach((input) => expect(input).toBeEnabled());
    typeAmount(0, "700000");
    expect(amounts()).toEqual(["700000", "", ""]);
  });

  it("fills the row of a later year when the table of the first year has none for the duration", async () => {
    const view = renderForm([{ ...NO_AMOUNTS, duration: 20 }]);
    pick(view, 601);
    await awaitTable(2026);
    await settle();
    expect(amounts()).toEqual(NONE);

    typeStartDate(view, "2027-01-04");

    await awaitFill(ROW_2027_20);
  });

  describe("when the form is left while the amounts wait to be re-priced", () => {
    it.each([
      ["no stored amounts", {}],
      ["the table amounts stored", { fullPrice: "1360000", grant: "1066000", actualPrice: "294000" }],
    ])("fills the new year's row after reopening for a client with %s", async (_case, stored) => {
      const view = renderForm([{ ...NO_AMOUNTS, ...stored }]);
      pick(view, 601);
      await awaitFill(ROW_2026_10);
      const lookup = await moveToNextYear(view);
      expect(amountInputs()[0]).toBeDisabled();
      view.unmount();
      await lookup.answer();

      render(buildUi());

      await awaitFill(ROW_2027_10);
    });

    it("keeps the amounts staff changed by hand", async () => {
      const view = renderForm([NO_AMOUNTS]);
      pick(view, 601);
      await awaitFill(ROW_2026_10);
      typeAmount(1, "1000000");
      const lookup = await moveToNextYear(view);
      view.unmount();
      await lookup.answer();

      render(buildUi());
      await settle();

      expect(amounts()).toEqual(["1360000", "1000000", "294000"]);
    });

    it.each([
      ["the cancel button", undefined, (view: ReturnType<typeof render>) => {
        view.rerender(buildUi({ activeStep: CONTACT_STEP }));
        fireEvent.click(screen.getByRole("button", { name: "취소" }));
      }],
      ["the dialog around it closing", ResettingHost, () => {}],
      ["a discard from the page", undefined, () => act(() => useFormStore.getState().discardDraft())],
    ])("leaves nothing waiting in the next draft after %s", async (_case, wrapper, discard) => {
      mockLoadedClients = [NO_AMOUNTS];
      const view = render(buildUi({ activeStep: CONTACT_STEP }), { wrapper });
      pick(view, 601);
      await awaitFill(ROW_2026_10);
      const lookup = await moveToNextYear(view);
      discard(view);
      view.unmount();

      render(buildUi());
      await lookup.answer();
      await settle();

      expect(amounts()).toEqual(NONE);
      expect(useFormStore.getState().amountFillPending).toBe(false);
    });
  });

  describe("when the new year's table cannot give the row", () => {
    async function moveToAFailingYear(answer: () => Promise<unknown>) {
      const view = renderForm([NO_AMOUNTS]);
      pick(view, 601);
      await awaitFill(ROW_2026_10);
      mockGet.mockImplementationOnce(answer);
      typeStartDate(view, "2027-01-04");
      await waitFor(() => expect(useFormStore.getState().voucherYear).toBe(2027));
      await waitFor(() => expect(amounts()).toEqual(NONE));
      await settle();
      return view;
    }
    const failed = () => Promise.reject(new Error("offline"));
    const withoutTheRow = () => Promise.resolve({ data: [{ id: 9, type: "B가2형", year: 2027, ...ROWS[2027][1] }] });
    const retry = () => act(async () => { await queryClient.refetchQueries({ queryKey: ["voucher-price-infos"] }); });

    it.each([
      ["the load failed", failed],
      ["the answer had no row", withoutTheRow],
    ])("leaves the fields editable and fills them by a later answer after %s", async (_case, answer) => {
      await moveToAFailingYear(answer);
      amountInputs().forEach((input) => expect(input).toBeEnabled());

      await retry();

      await awaitFill(ROW_2027_10);
    });

    it("shows the load failure while it waits", async () => {
      await moveToAFailingYear(failed);

      expect(screen.getByText(LOAD_FAILED, { exact: false })).toBeInTheDocument();
    });

    it.each([
      ["typed an amount", () => typeAmount(0, "500000"), ["500000", "", ""]],
      ["typed and emptied an amount", () => { typeAmount(0, "500000"); typeAmount(0, ""); }, NONE],
    ])("does not touch the fields when staff %s before the later answer", async (_case, type, expected) => {
      await moveToAFailingYear(failed);
      type();

      await retry();
      await settle();

      expect(amounts()).toEqual(expected);
    });
  });

  describe("when the form is opened again", () => {
    it("fills a draft left before the lookup answered", async () => {
      holdNextLookup();
      const view = renderForm([NO_AMOUNTS]);
      pick(view, 601);
      view.unmount();
      // A new visit asks again: the abandoned request belongs to the old screen's cache.
      queryClient.clear();

      render(buildUi());

      await awaitFill(ROW_2026_10);
    });

    it("fills a draft whose lookup answered while the form was closed", async () => {
      const lookup = holdNextLookup();
      const view = renderForm([NO_AMOUNTS]);
      pick(view, 601);
      view.unmount();
      await lookup.answer();
      expect(amounts()).toEqual(NONE);

      render(buildUi());

      await awaitFill(ROW_2026_10);
    });

    it("takes the year the form shows when the client's issuance year changed while it was closed", async () => {
      const lookup = holdNextLookup();
      const view = renderForm([NO_AMOUNTS]);
      pick(view, 601);
      view.unmount();
      await lookup.answer();
      mockLoadedClients = [{ ...NO_AMOUNTS, voucherIssuanceYear: 2027 }];

      render(buildUi());

      await awaitFill(ROW_2027_10);
    });

    it.each([
      ["typed before the lookup answered", async (lookup: ReturnType<typeof holdNextLookup>) => {
        typeAmount(0, "500000");
        await lookup.answer();
      }, ["500000", "", ""]],
      ["typed and emptied again before the lookup answered", async (lookup: ReturnType<typeof holdNextLookup>) => {
        typeAmount(0, "500000");
        typeAmount(0, "");
        await lookup.answer();
      }, NONE],
      ["emptied after they were filled", async (lookup: ReturnType<typeof holdNextLookup>) => {
        await lookup.answer();
        await awaitFill(ROW_2026_10);
        typeAmount(0, "");
        typeAmount(1, "");
        typeAmount(2, "");
      }, NONE],
    ])("does not refill amounts staff %s", async (_case, act_, expected) => {
      const lookup = holdNextLookup();
      const view = renderForm([NO_AMOUNTS]);
      pick(view, 601);
      await act_(lookup);
      view.unmount();

      render(buildUi());
      await settle();

      expect(amounts()).toEqual(expected);
    });
  });

  it("sends the filled table amounts in the contract", async () => {
    const view = renderForm([NO_AMOUNTS]);
    act(() => useFormStore.getState().setArea("인천"));
    pick(view, 601);
    await awaitFill(ROW_2026_10);
    view.rerender(buildUi({ activeStep: CONTRACT_INFO_STEP }));

    fireEvent.click(screen.getByTestId("contract-creation-submit"));
    const dialog = await screen.findByRole("dialog");
    // The client has no stored amounts, so the difference question lists the filled ones.
    expect(dialog).toHaveTextContent("1,360,000원");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "계약서에만 반영" }));
    });

    await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockEnqueueMutateAsync.mock.calls[0][0]).toMatchObject({
      clientId: 601,
      contractData: { fullPrice: "1360000", grant: "1066000", actualPrice: "294000" },
    });
  });
});
