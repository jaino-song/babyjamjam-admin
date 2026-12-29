import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ChangeEvent } from "react";

import type { Client } from "@/lib/client/types";
import { useFormStore } from "@/stores/form-store";

const mockPush = jest.fn();
const mockRefetchPrices = jest.fn();
const mockDispatchHeadless = jest.fn();
const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();

type PriceRow = { duration: number; fullPrice: string; grant: string; actualPrice: string };
type Lookup = { status: "pending" | "success" | "error"; data?: PriceRow[] };
// One entry per voucher type: the test decides when, and how, each type's lookup answers.
const lookups = new Map<string, Lookup>();
const lookupData = new Map<string, PriceRow[]>();

const NEXT_YEAR = 2027;
const TYPE_A = "A가1형";
const TYPE_B = "A가2형";
const ROW_A: PriceRow = { duration: 5, fullPrice: "1000000", grant: "600000", actualPrice: "400000" };
const ROW_B: PriceRow = { duration: 5, fullPrice: "2000000", grant: "1200000", actualPrice: "800000" };

const EMPLOYEE = { id: 11, name: "테스트 제공인력", phone: "01099998888", workArea: [] };
const CLIENT = {
  id: 7,
  name: "테스트 고객",
  phone: "01055556666",
  birthday: "1958-03-03",
  address: "인천시 남동구",
  areaId: "Namdonggu",
  primaryEmployee: { id: EMPLOYEE.id, name: EMPLOYEE.name },
  secondaryEmployee: null,
  type: TYPE_A,
  duration: 5,
  fullPrice: "",
  grant: "",
  actualPrice: "",
  startDate: "2026-09-10",
  endDate: "2026-09-16",
  dueDate: null,
  birthDate: null,
  eDocId: null,
} as unknown as Client;
// The stored client the page reads; a test swaps in one with registered amounts.
let mockActiveClient: Client = CLIENT;

jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

jest.mock("@/hooks", () => ({
  useVoucherYears: () => ({ data: [2026, 2027] }),
  useVoucherPriceInfos: (type: string, year?: number) => {
    const lookup = lookups.get(year === NEXT_YEAR ? `${type}@${NEXT_YEAR}` : type) ?? { status: "pending" as const };
    return {
      data: lookup.status === "success" ? lookup.data : undefined,
      // A lookup with no type never runs, exactly like the disabled query.
      isLoading: Boolean(type) && lookup.status === "pending",
      isPending: lookup.status === "pending",
      isError: Boolean(type) && lookup.status === "error",
      isFetching: false,
      refetch: mockRefetchPrices,
    };
  },
  useAreaTemplates: () => ({ data: [{ areaId: "Namdonggu", templateName: "남동구 계약서" }] }),
  useAllVoucherPrices: () => ({ data: [] }),
}));

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => ({ data: [mockActiveClient], isError: false, error: null, refetch: jest.fn(), isFetching: false }),
  useCreateClient: () => ({ mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ mutateAsync: mockUpdateClient }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [EMPLOYEE] }),
}));

jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({ isLoaded: true, openDocument: jest.fn() }),
}));

jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));

jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));

jest.mock("@/hooks/useEformsignDocuments", () => ({
  eformsignQueryKeys: { documents: () => ["eformsign-documents"] },
}));

jest.mock("@/services/api", () => ({
  eformsignApi: {
    dispatchHeadless: mockDispatchHeadless,
    generateDocument: jest.fn(),
    createDocRecord: jest.fn(),
    adoptDocument: jest.fn(),
  },
}));

jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: (props: Record<string, unknown>) => {
    const React = jest.requireActual("react") as typeof import("react");
    const onInputValueChange = props.onInputValueChange as ((value: string) => void) | undefined;
    return React.createElement("input", {
      id: props.inputId,
      value: props.inputValue ?? "",
      onChange: (event: ChangeEvent<HTMLInputElement>) => onInputValueChange?.(event.target.value),
    });
  },
}));

jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => null,
}));

jest.mock("@/components/app/eformsign/HeadlessProgressModal", () => ({
  HeadlessProgressModal: () => null,
}));

jest.mock("@/lib/api/authenticated-fetch", () => {
  const actual = jest.requireActual<typeof import("@/lib/api/authenticated-fetch")>("@/lib/api/authenticated-fetch");
  return {
    ...actual,
    openAuthenticatedEventSource: jest.fn((url: string | URL) => Promise.resolve(new globalThis.EventSource(url))),
  };
});

function installEventSourceStub() {
  class EventSourceStub {
    addEventListener = jest.fn();
    close = jest.fn();
  }
  Object.defineProperty(globalThis, "EventSource", { configurable: true, writable: true, value: EventSourceStub });
}

const SCREEN = "mobile_contracts-new_screen_root_page_root_form-scroll_";
const field = (dataComponent: string) => document.querySelector<HTMLElement>(`[data-component="${dataComponent}"]`) as HTMLElement;
const typeSelect = () => field(`${SCREEN}selection-card_type-select`) as HTMLSelectElement;
const yearSelect = () => field(`${SCREEN}selection-card_year-select`) as HTMLSelectElement;
const durationSelect = () => field(`${SCREEN}selection-card_duration-select`) as HTMLSelectElement;
const amountInput = (name: "full-price" | "grant" | "actual-price") => field(`${SCREEN}price-card_${name}-input`) as HTMLInputElement;
const priceCard = () => field(`${SCREEN}price-card`);
const skeletons = () => priceCard().querySelectorAll('[data-slot="price-value-skeleton"]');
const badge = () => priceCard().querySelector<HTMLElement>('[data-slot="auto-badge"]');
const nextButton = () => screen.getByRole("button", { name: "다음" });
// The step guards 다음 itself: with an amount missing the click is refused and the period step never opens.
const expectCannotAdvance = () => {
  fireEvent.click(nextButton());
  expect(screen.queryByText("서비스 기간")).not.toBeInTheDocument();
  expect(mockDispatchHeadless).not.toHaveBeenCalled();
  expect(mockCreateClient).not.toHaveBeenCalled();
  expect(mockUpdateClient).not.toHaveBeenCalled();
};

function answer(type: string, lookup: Lookup) {
  lookups.set(type, lookup);
}

async function renderOnPriceStep() {
  useFormStore.getState().prefillFromContract({
    clientId: CLIENT.id,
    name: CLIENT.name,
    phone: CLIENT.phone ?? "",
    birthday: CLIENT.birthday ?? "",
    address: CLIENT.address ?? "",
    employeeId: EMPLOYEE.id,
    employeeName: EMPLOYEE.name,
    employeePhone: EMPLOYEE.phone,
    startDate: "2026-09-10",
    endDate: "2026-09-16",
    voucherType: TYPE_A,
    voucherDuration: "5",
  });
  useFormStore.getState().setArea("Namdonggu");
  const { default: ContractCreationPage } = await import("./page");
  const view = render(<ContractCreationPage />);
  fireEvent.click(nextButton());
  fireEvent.click(nextButton());
  return { rerenderPage: () => act(() => view.rerender(<ContractCreationPage />)) };
}

beforeEach(() => {
  jest.clearAllMocks();
  lookups.clear();
  lookupData.clear();
  mockActiveClient = CLIENT;
  installEventSourceStub();
  useFormStore.getState().resetAll();
  mockDispatchHeadless.mockResolvedValue({ ok: true, documentId: "doc-1", durationMs: 1 });
});

describe("contract price step while the table price is pending", () => {
  it("keeps the labels, required marks, frames and 원, skeletons only the three figures, and fills them in place", async () => {
    const { rerenderPage } = await renderOnPriceStep();

    const fullPrice = amountInput("full-price");
    const grant = amountInput("grant");
    const actualPrice = amountInput("actual-price");
    const card = priceCard();
    const pendingBadge = badge();
    expect(within(card).getByText("총 서비스 금액")).toBeVisible();
    expect(within(card).getByText("정부지원금")).toBeVisible();
    expect(within(card).getByText("본인부담금")).toBeVisible();
    expect(card.querySelectorAll('[class*="requiredMark"]')).toHaveLength(3);
    expect(within(card).getAllByText("원")).toHaveLength(3);
    expect(skeletons()).toHaveLength(3);
    for (const input of [fullPrice, grant, actualPrice]) {
      expect(input).toBeDisabled();
      expect(input).toHaveAttribute("aria-busy", "true");
      expect(input).toHaveValue("");
      // The input's own frame stays as it will be once the figure arrives.
      expect(input.parentElement?.querySelectorAll('[data-slot="price-value-skeleton"]')).toHaveLength(1);
    }
    // The badge's place is held (hidden) so it cannot move the title when it appears.
    expect(pendingBadge).not.toBeNull();
    expect(pendingBadge).toHaveAttribute("aria-hidden", "true");
    expect(within(card).getByRole("status")).toHaveTextContent("요금을 불러오는 중");

    // Locked: typing is ignored and the step cannot advance.
    fireEvent.change(fullPrice, { target: { value: "999" } });
    expect(useFormStore.getState().fullPrice).toBe("");
    expect(useFormStore.getState().pricesManuallyEdited).toBe(false);
    expectCannotAdvance();

    answer(TYPE_A, { status: "success", data: [ROW_A] });
    await rerenderPage();

    expect(amountInput("full-price")).toBe(fullPrice);
    expect(amountInput("grant")).toBe(grant);
    expect(amountInput("actual-price")).toBe(actualPrice);
    expect(priceCard()).toBe(card);
    expect(skeletons()).toHaveLength(0);
    expect(fullPrice).toHaveValue("1,000,000");
    expect(grant).toHaveValue("600,000");
    expect(actualPrice).toHaveValue("400,000");
    expect(fullPrice).toBeEnabled();
    expect(fullPrice).not.toHaveAttribute("aria-busy");
    expect(badge()).toBe(pendingBadge);
    expect(badge()).not.toHaveAttribute("aria-hidden");
    expect(within(card).queryByRole("status")).not.toBeInTheDocument();
    expect(within(card).getAllByText("원")).toHaveLength(3);

    fireEvent.click(nextButton());
    expect(screen.getByText("서비스 기간")).toBeVisible();
  });

  it("does not reuse the previous type's amounts for the next type", async () => {
    answer(TYPE_A, { status: "success", data: [ROW_A] });
    const { rerenderPage } = await renderOnPriceStep();
    expect(amountInput("full-price")).toHaveValue("1,000,000");

    fireEvent.change(typeSelect(), { target: { value: TYPE_B } });
    expect(typeSelect()).toHaveValue(TYPE_B);
    expect(amountInput("full-price")).toHaveValue("");
    expect(amountInput("grant")).toHaveValue("");
    expect(amountInput("actual-price")).toHaveValue("");

    // The new type's table arrives and its duration is chosen: only the new type's figures show.
    answer(TYPE_B, { status: "success", data: [ROW_B] });
    await rerenderPage();
    fireEvent.change(durationSelect(), { target: { value: "5" } });
    expect(amountInput("full-price")).toHaveValue("2,000,000");
    expect(amountInput("grant")).toHaveValue("1,200,000");
    expect(amountInput("actual-price")).toHaveValue("800,000");
    expect(screen.queryByDisplayValue("1,000,000")).not.toBeInTheDocument();
  });

  it("keeps a figure the staff typed when the stale response for the earlier type finally arrives", async () => {
    const { rerenderPage } = await renderOnPriceStep();
    expect(skeletons()).toHaveLength(3);

    // The type changes while A's table is still in flight; B's is slow too.
    fireEvent.change(typeSelect(), { target: { value: TYPE_B } });
    expect(skeletons()).toHaveLength(0);
    fireEvent.change(amountInput("full-price"), { target: { value: "777000" } });
    expect(amountInput("full-price")).toHaveValue("777,000");
    expect(useFormStore.getState().pricesManuallyEdited).toBe(true);

    answer(TYPE_A, { status: "success", data: [ROW_A] });
    await rerenderPage();

    expect(amountInput("full-price")).toHaveValue("777,000");
    expect(amountInput("grant")).toHaveValue("");
    expect(amountInput("actual-price")).toHaveValue("");
    expect(badge()).toBeNull();
    expect(screen.queryByDisplayValue("1,000,000")).not.toBeInTheDocument();

    answer(TYPE_B, { status: "success", data: [ROW_B] });
    await rerenderPage();
    expect(amountInput("full-price")).toHaveValue("777,000");
    expect(useFormStore.getState().pricesManuallyEdited).toBe(true);
  });

  it("ends in an explicit failure with a retry and editable amounts, never a skeleton forever", async () => {
    const { rerenderPage } = await renderOnPriceStep();
    answer(TYPE_A, { status: "error" });
    await rerenderPage();

    expect(skeletons()).toHaveLength(0);
    const alert = within(priceCard()).getByRole("alert");
    expect(alert).toHaveTextContent("요금표를 불러오지 못했어요");
    expect(amountInput("full-price")).toBeEnabled();
    expect(badge()).toBeNull();
    expectCannotAdvance();

    fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
    expect(mockRefetchPrices).toHaveBeenCalledTimes(1);

    fireEvent.change(amountInput("full-price"), { target: { value: "300000" } });
    fireEvent.change(amountInput("grant"), { target: { value: "200000" } });
    fireEvent.change(amountInput("actual-price"), { target: { value: "100000" } });
    expect(nextButton()).toBeEnabled();
  });

  it("treats a table without the chosen duration as empty: editable blanks, no badge, no skeleton", async () => {
    const { rerenderPage } = await renderOnPriceStep();
    answer(TYPE_A, { status: "success", data: [{ ...ROW_A, duration: 10 }] });
    await rerenderPage();

    expect(skeletons()).toHaveLength(0);
    expect(within(priceCard()).queryByRole("alert")).not.toBeInTheDocument();
    expect(amountInput("full-price")).toBeEnabled();
    expect(amountInput("full-price")).toHaveValue("");
    expect(amountInput("full-price")).toHaveAttribute("placeholder", "0");
    expect(badge()).toBeNull();
    expectCannotAdvance();
  });

  it("does not advance on the retained amounts while a newly chosen year's table is pending", async () => {
    answer(TYPE_A, { status: "success", data: [ROW_A] });
    const { rerenderPage } = await renderOnPriceStep();
    expect(amountInput("full-price")).toHaveValue("1,000,000");
    expect(nextButton()).toBeEnabled();

    // The new year's table is still in flight: the figures are skeletons and the old ones are not the answer.
    fireEvent.change(yearSelect(), { target: { value: String(NEXT_YEAR) } });
    expect(skeletons()).toHaveLength(3);
    expect(amountInput("full-price")).toHaveValue("");
    expect(nextButton()).toBeDisabled();
    expectCannotAdvance();

    answer(`${TYPE_A}@${NEXT_YEAR}`, { status: "success", data: [ROW_B] });
    await rerenderPage();
    expect(skeletons()).toHaveLength(0);
    expect(amountInput("full-price")).toHaveValue("2,000,000");
    expect(nextButton()).toBeEnabled();
    fireEvent.click(nextButton());
    expect(screen.getByText("서비스 기간")).toBeVisible();
  });

  it("never shows the previous type's registered amounts as placeholders, and writes only the new type's figures", async () => {
    mockActiveClient = { ...CLIENT, fullPrice: "900000", grant: "540000", actualPrice: "360000" } as unknown as Client;
    answer(TYPE_A, { status: "success", data: [ROW_A] });
    const { rerenderPage } = await renderOnPriceStep();
    const inputs = () => [amountInput("full-price"), amountInput("grant"), amountInput("actual-price")];

    // Still the registered type and duration: the stored amounts are the placeholders.
    expect(inputs().map((input) => input.getAttribute("placeholder"))).toEqual(["900,000", "540,000", "360,000"]);

    // Another type: the stored amounts belong to the old type and must not show.
    fireEvent.change(typeSelect(), { target: { value: TYPE_B } });
    expect(inputs().map((input) => input.getAttribute("placeholder"))).toEqual(["0", "0", "0"]);
    expect(screen.queryByPlaceholderText("900,000")).not.toBeInTheDocument();

    // B's table is still in flight, so no duration can be chosen yet: nothing to advance on, nothing written.
    expect(durationSelect()).toHaveValue("");
    expectCannotAdvance();

    // Resolved: the duration is chosen, the new type's figures fill in and the stored amounts still do not show.
    answer(TYPE_B, { status: "success", data: [ROW_B] });
    await rerenderPage();
    fireEvent.change(durationSelect(), { target: { value: "5" } });
    expect(skeletons()).toHaveLength(0);
    expect(inputs().map((input) => input.getAttribute("placeholder"))).toEqual(["0", "0", "0"]);
    expect(inputs().map((input) => (input as HTMLInputElement).value)).toEqual(["2,000,000", "1,200,000", "800,000"]);
    expect(screen.queryByPlaceholderText("900,000")).not.toBeInTheDocument();

    // Finalization: the click advances, and the one write carries only the new type's figures.
    fireEvent.click(nextButton());
    expect(screen.getByText("서비스 기간")).toBeVisible();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "계약서 생성" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "계약서에만 반영" }));
    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      type: TYPE_B,
      days: "5",
      fullPrice: "2000000",
      grant: "1200000",
      actualPrice: "800000",
    }));
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });
});
