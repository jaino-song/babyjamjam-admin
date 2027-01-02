import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Client } from "@/lib/client/types";

import {
  findOpenSelectOption,
  mockApiPost,
  mockUseAllClients,
  mockUseSystemTemplate,
  mockUseBranchTemplates,
  mockUseVoucherPriceInfos,
  mockClients,
  mockRoute,
  renderPage,
  typist,
  validSmsResponse,
  NewMessagePage,
} from "./page-test-support";

// Call inside the matching describe so the hooks retain their original scope.
export function earlierClientFixtures() {
  const clientA: Client = {
    ...mockClients[0]!,
    id: 7,
    name: "박서연",
    phone: "01077778888",
    address: "인천 연수구 송도대로 1",
    birthday: "950101",
    dueDate: "2026-05-01",
    startDate: "2026-06-10",
    endDate: "2026-06-24",
    primaryEmployee: { id: 1, name: "김도우" } as Client["primaryEmployee"],
  };

  // Picked after A: a phone number and a name, and nothing else on the record.
  const clientB: Client = {
    ...clientA,
    id: 8,
    name: "이수빈",
    phone: "01099998888",
    address: null,
    birthday: null,
    dueDate: null,
    startDate: null,
    endDate: null,
    type: null,
    duration: null,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    areaId: null,
    primaryEmployee: null,
  };

  const clientC: Client = { ...clientB, id: 9, name: "최다온", phone: "01033334444", address: "부천시 중동" };

  const A_VALUES = [
    "박서연", "010-7777-8888", "송도대로", "950101", "2026. 05. 01.", "2026. 06. 10.", "2026. 06. 24.",
    "2,196,000", "1,734,000", "462,000", "김도우", "A통합", "농협은행", "351-1268-7728-43", "receipt-7",
  ];

  const SHEET = [
    "name", "phone", "address", "birthday", "dueDate", "startDate", "endDate", "type", "duration",
    "fullPrice", "grant", "actualPrice", "primaryEmployee", "memo",
  ];

  const SHEET_CONTENT = SHEET.map((key) => `${key}={{${key}}}`).join("\n");

  const sheetText = (values: Record<string, string>) =>
    SHEET.map((key) => `${key}=${values[key] ?? `{{${key}}}`}`).join("\n");

  const A_SHEET = {
    name: "박서연",
    phone: "010-7777-8888",
    address: "인천 연수구 송도대로 1",
    birthday: "950101",
    dueDate: "2026. 05. 01.",
    startDate: "2026. 06. 10.",
    endDate: "2026. 06. 24.",
    type: "A통합-2형",
    duration: "10",
    fullPrice: "2,196,000",
    grant: "1,734,000",
    actualPrice: "462,000",
    primaryEmployee: "김도우",
  };

  const B_SHEET = { name: "이수빈", phone: "010-9999-8888" };

  // A template whose variables may all stay empty except the name, so a text with gaps can be sent.
  function mockSheetTemplate() {
    const base = mockUseSystemTemplate.getMockImplementation()!;
    mockUseSystemTemplate.mockImplementation((key: string) => key === "SERVICE_INFO"
      ? {
        data: {
          id: "system-service-info", templateKey: "SERVICE_INFO", name: "서비스 안내", description: "",
          content: SHEET_CONTENT,
          requiredVariables: SHEET.map((variable) => ({
            key: variable, label: `변수 ${variable}`, type: "string", required: variable === "name",
          })),
          customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
        },
      }
      : base(key));
  }

  beforeEach(() => {
    mockUseAllClients.mockReturnValue({ data: [clientA, clientB, clientC], isLoading: false });
  });

  const body = () => screen.getByLabelText("메시지 본문") as HTMLTextAreaElement;

  const chip = (name: string) => screen.queryByRole("button", { name: `${name} 수신자 제거` });

  const removeChip = (name: string) => fireEvent.click(chip(name)!);

  const field = (key: string) => document.querySelector<HTMLInputElement>(
    `input[data-template-variable-key="${key}"]`,
  )!;

  async function selectTemplate(name: string) {
    const trigger = screen.getByRole("combobox", { name: /템플릿 선택/ });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await findOpenSelectOption(name));
  }

  async function pick(name: string) {
    const nameInput = screen.getByLabelText(/산모님 성함/);
    fireEvent.focus(nameInput);
    fireEvent.change(nameInput, { target: { value: name } });
    const row = await waitFor(() => {
      const match = screen
        .getAllByText(name)
        .find((element) => !element.closest('[data-component$="recipient_row_chips"]'));
      expect(match).toBeDefined();
      return match!;
    });
    fireEvent.click(row);
    fireEvent.blur(nameInput);
  }

  const sentRequests = () => mockApiPost.mock.calls
    .filter(([url]) => url === "/message-deliveries/sms")
    .map(([, payload]) => payload as Record<string, unknown>);

  async function send(count: number) {
    mockApiPost.mockImplementation((_url: string, payload: { receiver: string; idempotencyKey: string }) =>
      Promise.resolve(validSmsResponse(payload.receiver)));
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await waitFor(() => expect(sentRequests()).toHaveLength(count));
    await act(async () => {});
    return sentRequests();
  }

  function expectNothingOfA(text: string) {
    for (const value of A_VALUES) expect(text).not.toContain(value);
  }

  async function openSheetWithA() {
    mockSheetTemplate();
    renderPage();
    await selectTemplate("서비스 안내");
    fireEvent.change(field("memo"), { target: { value: "직접 입력한 메모" } });
    await pick("박서연");
    await waitFor(() => expect(body().value).toBe(sheetText({ ...A_SHEET, memo: "직접 입력한 메모" })));
  }

  const nameBox = () => screen.getByLabelText(/산모님 성함/) as HTMLInputElement;

  const typeName = (value: string) => fireEvent.change(nameBox(), { target: { value } });

  const mockBranchTemplate = (content: string) =>
    mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content }]);

  async function openNameOnlyWithA() {
    mockBranchTemplate("{{name}} 산모님 안내");
    renderPage();
    await selectTemplate("지점 안내");
    await pick("박서연");
    await waitFor(() => expect(body().value).toBe("박서연 산모님 안내"));
  }

  return {
    clientA,
    clientB,
    clientC,
    sheetText,
    A_SHEET,
    B_SHEET,
    mockSheetTemplate,
    body,
    chip,
    removeChip,
    field,
    selectTemplate,
    pick,
    sentRequests,
    send,
    expectNothingOfA,
    openSheetWithA,
    nameBox,
    typeName,
    mockBranchTemplate,
    openNameOnlyWithA,
  };
}

export function priceYearFixtures(
  { body, clientA, selectTemplate, send, sentRequests }: ReturnType<typeof earlierClientFixtures>,
) {
  let view: ReturnType<typeof renderPage>;
  const priceYear = {
    loadedYears: [] as number[],
    get view() { return view; },
    set view(next) { view = next; },
  };

  // Years are relative to today: the default year of the screen is the calendar year.
  const NOW = new Date().getFullYear();

  const NEXT = NOW + 1;

  const LAST = NOW - 1;

  const TABLE: Record<number, Record<string, [string, string, string]>> = {
    [LAST]: { "10": ["2100000", "1600000", "500000"], "15": ["3100000", "2600000", "500000"] },
    [NOW]: { "10": ["2196000", "1734000", "462000"], "15": ["2848000", "2114000", "734000"] },
    [NEXT]: { "10": ["2300000", "1800000", "500000"], "15": ["3000000", "2200000", "800000"] },
  };

  const AMOUNTS: Record<number, string> = {
    [LAST]: "2,100,000/1,600,000/500,000",
    [NOW]: "2,196,000/1,734,000/462,000",
    [NEXT]: "2,300,000/1,800,000/500,000",
  };

  const STORED = "2,000,000/1,500,000/500,000";

  const NONE = "{{fullPrice}}/{{grant}}/{{actualPrice}}";

  const CONTENT = "{{name}}|{{fullPrice}}/{{grant}}/{{actualPrice}}";

  // Dates arrive from the client list as full timestamps.
  const priced = (over: Partial<Client>): Client => ({
    ...clientA,
    startDate: `${NEXT}-03-02T00:00:00.000Z`,
    endDate: `${NEXT}-03-13T00:00:00.000Z`,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    ...over,
  });

  const noneStored = priced({ id: 21, name: "한봄", phone: "01021210000" });

  const oneStored = priced({
    id: 22, name: "정여름", phone: "01022220000", fullPrice: "9,999,000",
    startDate: `${NOW}-03-02T00:00:00.000Z`, endDate: `${NOW}-03-13T00:00:00.000Z`,
  });

  const allStored = priced({
    id: 23, name: "윤가을", phone: "01023230000",
    fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
  });

  const noRow = priced({ id: 24, name: "서겨울", phone: "01024240000", duration: 20, grant: "1,000" });

  const endOnly = priced({ id: 25, name: "문하늘", phone: "01025250000", startDate: null });

  const overNewYear = priced({
    id: 26, name: "강나루", phone: "01026260000",
    startDate: `${NOW}-12-28T00:00:00.000Z`, endDate: `${NEXT}-01-08T00:00:00.000Z`,
  });

  beforeEach(() => {
    priceYear.loadedYears = [LAST, NOW, NEXT];
    mockUseAllClients.mockReturnValue({
      data: [noneStored, oneStored, allStored, noRow, endOnly, overNewYear],
      isLoading: false,
    });
    mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => ({
      data: type && priceYear.loadedYears.includes(year)
        ? Object.entries(TABLE[year] ?? {}).map(([duration, [fullPrice, grant, actualPrice]]) => (
          { id: Number(duration), type, duration, fullPrice, grant, actualPrice, year }
        ))
        : [],
      isLoading: false,
    }));
    const base = mockUseSystemTemplate.getMockImplementation()!;
    mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
      ? {
        data: {
          id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
          content: CONTENT,
          requiredVariables: ["name", "type", "duration", "fullPrice", "grant", "actualPrice"].map((variable) => (
            { key: variable, label: variable, type: "string", required: true }
          )),
          customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
        },
      }
      : base(key));
  });

  const yearSelect = () => screen.getByRole("combobox", { name: "바우처 연도 *" });

  const expectYear = (year: number) => expect(yearSelect()).toHaveTextContent(`${year}년`);

  const choose = async (label: RegExp | string, option: string) => {
    fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "ArrowDown" });
    fireEvent.click(await findOpenSelectOption(option));
  };

  const chooseYear = (year: number) => choose("바우처 연도 *", `${year}년`);

  const chooseVoucher = async () => {
    await choose("바우처 유형 *", "A통합-2형");
    await choose("서비스 기간 *", "10일");
  };

  async function openPrice() {
    priceYear.view = renderPage();
    await selectTemplate("금액 및 계좌번호");
  }

  const answerArrives = () => priceYear.view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <NewMessagePage />
    </QueryClientProvider>,
  );

  async function expectSent(name: string, amounts: string) {
    expect(body().value).toBe(`${name}|${amounts}`);
    const [request] = await send(1);
    expect(request!.message).toBe(`${name}|${amounts}`);
  }

  async function expectRefused(text: string) {
    expect(body().value).toBe(text);
    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
    await act(async () => {});
    expect(sentRequests()).toHaveLength(0);
  }

  return {
    NOW,
    NEXT,
    LAST,
    AMOUNTS,
    STORED,
    NONE,
    priced,
    noneStored,
    oneStored,
    allStored,
    endOnly,
    overNewYear,
    expectYear,
    choose,
    chooseYear,
    chooseVoucher,
    openPrice,
    answerArrives,
    expectSent,
    expectRefused,
    priceYear,
  };
}

export function voucherAmountFixtures(
  priced: ReturnType<typeof priceYearFixtures>["priced"],
  field: ReturnType<typeof earlierClientFixtures>["field"],
) {
  const T10 = "2,300,000/1,800,000/500,000";

  const T15 = "3,000,000/2,200,000/800,000";

  const ALL = "{{fullPrice}}/{{grant}}/{{actualPrice}}";

  // Stored amounts that no table row holds, so a stale copy cannot pass for a table price.
  const stored10 = priced({
    id: 31, name: "오하늘", phone: "01031310000", duration: 10,
    fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
  });

  const open15 = priced({ id: 32, name: "조아라", phone: "01032320000", duration: 15 });

  const second10 = priced({
    id: 33, name: "배보라", phone: "01033330000", duration: 10,
    fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
  });

  beforeEach(() => {
    mockUseAllClients.mockReturnValue({ data: [stored10, open15, second10], isLoading: false });
    const base = mockUseSystemTemplate.getMockImplementation()!;
    mockUseSystemTemplate.mockImplementation((key: string) => {
      const template = base(key);
      return key === "PRICE_INFO"
        ? {
          data: {
            ...template.data,
            content: `{{name}}|{{weeks}}주|{{duration}}|${ALL}`,
            requiredVariables: ["name", "type", "duration", "weeks", "fullPrice", "grant", "actualPrice"]
              .map((variable) => ({ key: variable, label: variable, type: "string", required: true })),
          },
        }
        : template;
    });
  });

  const typeInto = (key: string, value: string) => fireEvent.change(field(key), { target: { value } });

  return {
    T10,
    T15,
    ALL,
    stored10,
    open15,
    second10,
    typeInto,
  };
}

export function pricePeriodFixtures(
  { body, chip, field, mockBranchTemplate, pick, selectTemplate, send }: ReturnType<typeof earlierClientFixtures>,
  { choose, priced, priceYear }: ReturnType<typeof priceYearFixtures>,
  { ALL, open15, second10, typeInto }: ReturnType<typeof voucherAmountFixtures>,
) {
  const BRANCH = `{{name}}|{{type}}|{{duration}}|${ALL}`;
  const link = (id: number) => { mockRoute.searchParams = new URLSearchParams({ clientId: String(id) }); };
  const withList = (...clients: Client[]) => mockUseAllClients.mockReturnValue({ data: clients, isLoading: false });
  const onlyTotal = priced({
    id: 35, name: "유다솜", phone: "01035350000", duration: 10, fullPrice: "2,000,000",
  });
  const retypePeriod = async (user: ReturnType<typeof typist>, days: string) => {
    await user.clear(field("duration"));
    await user.type(field("duration"), days);
    await user.tab();
  };
  const expectQuote = (name: string, days: number, amounts: string) =>
    waitFor(() => expect(body().value).toBe(`${name}|${days / 5}주|${days}|${amounts}`));
  const choosePeriod = (days: number) => choose("서비스 기간 *", `${days}일`);
  const sentOnce = async () => (await send(1))[0]!.message;

  const typeQuote = (full: string, grant: string, actual: string) => {
    typeInto("fullPrice", full);
    typeInto("grant", grant);
    typeInto("actualPrice", actual);
  };
  const openOnBranch = async (how: "a pick" | "a link that loaded with the page") => {
    mockBranchTemplate(BRANCH);
    if (how === "a pick") {
      withList(onlyTotal, open15, second10);
      priceYear.view = renderPage();
      await selectTemplate("지점 안내");
      await pick(onlyTotal.name);
    } else {
      link(onlyTotal.id);
      withList(onlyTotal, open15, second10);
      priceYear.view = renderPage();
      await selectTemplate("지점 안내");
      await waitFor(() => expect(chip(onlyTotal.name)).toBeInTheDocument());
    }
  };

  // A 15-day quote staff held before the price message took the table is not a quote of
  // it, but an amount edited after is theirs, whichever way the period comes back.
  const holdQuoteAt15BeforePrice = async (how: Parameters<typeof openOnBranch>[0]) => {
    await openOnBranch(how);
    const user = typist();
    await retypePeriod(user, "15");
    typeQuote("3,100,000", "2,300,000", "800,000");
    await retypePeriod(user, "10");
    return user;
  };

  return {
    BRANCH,
    link,
    withList,
    onlyTotal,
    retypePeriod,
    expectQuote,
    choosePeriod,
    sentOnce,
    typeQuote,
    openOnBranch,
    holdQuoteAt15BeforePrice,
  };
}
