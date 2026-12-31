/**
 * Every valid recipient goes on the send list by itself. Whatever staff type, pick or
 * clear afterwards, one message must never hold the values of two people.
 */
import { randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";

import { createProblemDetails } from "@babyjamjam/shared";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen as testingScreen, waitFor } from "@testing-library/react";
import { useState } from "react";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import type { Client } from "@/lib/client/types";
import { MAX_BODY_LENGTH } from "@/lib/message/byte-length";
import type { MessageTemplate } from "@/lib/template/types";
import { eformsignApi, messageDeliveryApi } from "@/services/api";
import { useMessageFormStore } from "@/stores/message-form-store";

import { ContractReminderMessageForm } from "../ContractReminderMessageForm";
import { CustomTemplateForm } from "../custom-template-form";
import type { TemplateMessageFormLayout } from "../form-components/TemplateMessageFormLayout";
import { GreetingMessageForm } from "../GreetingMessageForm";
import { PriceInfoMessageForm } from "../PriceInfoMessageForm";
import { ReminderMessageForm } from "../ReminderMessageForm";
import { ServiceInfoMessageForm } from "../service-info-message-form";
import { ServiceRecordLinkMessageForm } from "../ServiceRecordLinkMessageForm";
import { SurveyMessageForm } from "../SurveyMessageForm";
import { TemplateSendForm } from "../TemplateSendForm";
import { ThanksMessageForm } from "../ThanksMessageForm";

// Role queries read the same computed styles while checking accessible names and visibility.
// Share those reads within one synchronous query so every interaction starts with fresh styles.
function withCachedComputedStyles<T>(query: () => T): T {
  const getComputedStyle = window.getComputedStyle;
  const styles = new WeakMap<Element, CSSStyleDeclaration>();
  window.getComputedStyle = (element, pseudoElement) => {
    if (pseudoElement != null) return getComputedStyle.call(window, element, pseudoElement);
    let style = styles.get(element);
    if (!style) {
      style = getComputedStyle.call(window, element);
      styles.set(element, style);
    }
    return style;
  };
  try {
    return query();
  } finally {
    window.getComputedStyle = getComputedStyle;
  }
}

const screen = {
  ...testingScreen,
  getByRole: <T extends HTMLElement = HTMLElement>(...args: Parameters<typeof testingScreen.getByRole>) =>
    withCachedComputedStyles(() => testingScreen.getByRole<T>(...args)),
  getAllByRole: (...args: Parameters<typeof testingScreen.getAllByRole>) =>
    withCachedComputedStyles(() => testingScreen.getAllByRole(...args)),
};

let mockClients: Client[] = [];
let mockPriceTableArrived = true;
// Unless a case brings its own table, every year and type answers with the same rows.
let mockPriceRows: ((type: string, year: number) => unknown[] | undefined) | null = null;
let mockVoucherYears: number[] | undefined;

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => ({ data: mockClients, isLoading: false }),
}));
jest.mock("@/hooks", () => {
  // Every area a client or a typed person can have needs its bank account row.
  const banks = ["QaDev", "연수", "부평"].map((area) => ({ area, bankName: "시험은행", accNum: "000-0000" }));
  const areas = [{ id: "QaDev", name: "QaDev", koreanName: "시험구" }];
  const none: unknown[] = [];
  // A real table has a row for every period, with amounts other than a client's own.
  const prices = [
    { id: 1, duration: "5", fullPrice: "700000", grant: "400000", actualPrice: "300000" },
    { id: 2, duration: "15", fullPrice: "1500000", grant: "900000", actualPrice: "600000" },
    { id: 3, duration: "20", fullPrice: "2000000", grant: "1200000", actualPrice: "800000" },
  ];
  return {
    useBankAccountInfos: () => ({ data: banks }),
    useAvailableClientAreas: () => ({ data: areas }),
    useVoucherPriceInfos: (type: string, year: number) => ({
      // A query with no type is off, and one that has not arrived or has failed has no data.
      data: !type ? undefined : mockPriceTableArrived ? (mockPriceRows ? mockPriceRows(type, year) : prices) : none,
      isLoading: false,
    }),
    useVoucherYears: () => ({ data: mockVoucherYears }),
  };
});
jest.mock("@/components/app/clients/ClientFormDialog", () => ({ ClientFormDialog: () => null }));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => null,
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/features/system-templates/hooks", () => {
  const contents: Record<string, string> = {
    GREETING: "안녕하세요.",
    REMINDER: "{{name}} 리마인드",
    CONTRACT_REMINDER: "{{name}} 계약서",
    SURVEY: "{{name}} 설문",
    THANKS: "{{name}} 예약",
    SERVICE_INFO: "{{name}} 안내",
    PRICE_INFO: "{{name}}|{{type}}|{{duration}}|{{fullPrice}}|{{grant}}|{{actualPrice}}",
  };
  const answers = new Map<string, unknown>();
  return {
    useSystemTemplate: (key: string) => {
      if (!answers.has(key)) {
        answers.set(key, {
          data: { content: contents[key] ?? "{{name}} {{receiptUrl}}" },
          isError: false,
          isFetching: false,
          isLoading: false,
        });
      }
      return answers.get(key);
    },
  };
});
jest.mock("@/services/api", () => ({
  messageDeliveryApi: { sendSms: jest.fn(), checkSmsDuplicate: jest.fn() },
  settingsApi: { getMessageAutomationPolicies: jest.fn(async () => ({ data: {} })) },
  eformsignApi: { prepareReceiptLink: jest.fn(), sendReceiptLink: jest.fn() },
}));
jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: { getClientOverview: jest.fn(), prepareLink: jest.fn(), sendLink: jest.fn() },
}));

const CLIENT_B: Client = {
  id: 603, name: "정하늘", birthday: "1993-03-13", dueDate: null, birthDate: null, address: "인천시 연수구",
  phone: "010-5555-6666", primaryEmployee: null, secondaryEmployee: null,
  type: "A가1형", duration: 15, fullPrice: "900000", grant: "600000", actualPrice: "250000",
  startDate: "2027-05-03", endDate: "2027-05-21", careCenter: false, voucherClient: true, breastPump: false,
  serviceStatus: null, bookingConfirmedAt: null, eDocId: null, areaId: "연수", hasSigned: false, documentStatus: null,
};
const CLIENT_C: Client = {
  ...CLIENT_B, id: 607, name: "최다온", birthday: "1995-05-15", address: "인천시 부평구", phone: "010-3333-4444",
  type: "C가1형", duration: 20, fullPrice: "800000", grant: "500000", actualPrice: "200000",
  startDate: "2027-07-05", endDate: "2027-07-30", areaId: "부평",
};
// Registered without hyphens: the number field rewrites it as soon as it shows.
const CLIENT_D: Client = { ...CLIENT_C, id: 609, name: "오세라", phone: "01022223333" };
const CLIENT_WITHOUT_PHONE: Client = { ...CLIENT_C, id: 605, name: "한소리", phone: null };

const T1 = "010-9999-8888";
const T2 = "010-4444-2222";

const PRINTED = [
  "address", "birthday", "startDate", "endDate", "fullPrice", "grant", "actualPrice", "voucherType", "voucherDuration", "area",
];
const variables = (keys: string[]) => keys.map((key) => ({ key, label: key, type: "text", required: false }));
// A template with a name field.
const namedTemplate = {
  id: "t1", name: "안내", content: ["name", ...PRINTED].map((key) => `{{${key}}}`).join("|"),
  variables: variables(["name", ...PRINTED, "phone"]),
} as MessageTemplate;
// A template without one: the number is searched.
const unnamedTemplate = {
  id: "t2", name: "정보", content: PRINTED.map((key) => `{{${key}}}`).join("|"),
  variables: variables([...PRINTED, "phone"]),
} as MessageTemplate;

const detailsOf = (client: Client) => [
  client.address, client.birthday, client.startDate, client.endDate, client.fullPrice, client.grant,
  client.actualPrice, client.type, String(client.duration), client.areaId,
];
// A text with an unfilled value is not sent, so staff put a dash in every field left blank.
const DASHES = PRINTED.map(() => "-");
const won = (amount: string | null | undefined) => Number(amount).toLocaleString("ko-KR");
const priceMessage = (name: string, type: string, duration: string, amounts: string[]) =>
  [name, type, duration, ...amounts.map(won)].join("|");

// A template without any personal value: the number is searched.
const noticeTemplate = { id: "t3", name: "공지", content: "공지드립니다.", variables: variables(["phone"]) } as MessageTemplate;

const phoneTemplate = { id: "t4", name: "연락", content: "{{name}}|{{phone}}", variables: variables(["name", "phone"]) } as MessageTemplate;

// A template with a number box that the browser holds to a range, and the same box with fewer limits.
const counting = (limits: { min?: number; max?: number }) => ({
  id: "t5", name: "횟수", content: "{{name}} {{count}}회",
  variables: [...variables(["name", "phone"]), { key: "count", label: "count", type: "number", required: false, ...limits }],
}) as MessageTemplate;
const countTemplate = counting({ min: 1, max: 10 });
const unlimitedTemplate = counting({});
const cappedTemplate = counting({ max: 10 });

// Templates that print no name and no number: one on a number tab, one with a name field.
const printedTemplate = { id: "t6", name: "주소", content: "{{address}} {{birthday}}", variables: variables(["address", "birthday", "phone"]) } as MessageTemplate;
const silentTemplate = { id: "t7", name: "주소 안내", content: "{{address}} 안내", variables: variables(["name", "address", "phone"]) } as MessageTemplate;

const SYSTEM_FORMS = {
  reminder: ReminderMessageForm,
  "contract-reminder": ContractReminderMessageForm,
  survey: SurveyMessageForm,
  thanks: ThanksMessageForm,
  "service-info": ServiceInfoMessageForm,
};
type SystemTab = keyof typeof SYSTEM_FORMS;

const TABLE_15 = { fullPrice: "1500000", grant: "900000", actualPrice: "600000" };

type Tab = "named" | "unnamed" | "greeting" | "price" | "notice" | "phoned" | "counted" | "unlimited" | "capped" | "printed" | "silent" | SystemTab | "service-feedback-link" | "receipt-link";

// What one message to a registered client, or to a typed person, must be on each tab.
function toClient(tab: Tab, client: Client, clientId: number | undefined = client.id) {
  const receiver = client.phone!.replace(/^(\d{3})(\d{4})(\d{4})$/, "$1-$2-$3");
  if (tab === "named") return { receiver, recipientName: client.name, clientId, message: [client.name, ...detailsOf(client)].join("|") };
  if (tab === "unnamed") return { receiver, recipientName: undefined, clientId, message: detailsOf(client).join("|") };
  if (tab === "greeting") return { receiver, recipientName: undefined, clientId, message: "안녕하세요." };
  return {
    receiver, recipientName: client.name, clientId,
    message: priceMessage(client.name, client.type!, String(client.duration), [client.fullPrice!, client.grant!, client.actualPrice!]),
  };
}
function toTyped(tab: Tab, receiver: string, name: string) {
  if (tab === "named") return { receiver, recipientName: name, clientId: undefined, message: [name, ...DASHES].join("|") };
  if (tab === "unnamed") return { receiver, recipientName: undefined, clientId: undefined, message: DASHES.join("|") };
  if (tab === "greeting") return { receiver, recipientName: undefined, clientId: undefined, message: "안녕하세요." };
  return {
    receiver, recipientName: name, clientId: undefined,
    message: priceMessage(name, useMessageFormStore.getState().voucherType, "5", ["700000", "400000", "300000"]),
  };
}

// One message tab as the messages page mounts it: each tab gets its own send form.
function MessageTab({ tab }: { tab: Tab }) {
  const [message, setMessage] = useState("");
  const renderLayout: TemplateMessageFormLayout = ({
    fields, messageCard, deliveryMode, requiresRecipientName, serviceRecordLinkPreparation, receiptLinkPreparation, templateReady,
  }) => (
    <>
      <TemplateSendForm
        templateId={tab === "greeting" ? "builtin:greeting" : tab === "price" ? "builtin:price-info" : tab}
        templateName="안내"
        message={message}
        branchId="branch-a"
        templateReady={templateReady}
        requiresRecipientName={requiresRecipientName}
        deliveryMode={deliveryMode}
        serviceRecordLinkPreparation={serviceRecordLinkPreparation}
        receiptLinkPreparation={receiptLinkPreparation}
      >
        {fields}
      </TemplateSendForm>
      {tab === "unnamed" || tab === "greeting" ? null : messageCard}
    </>
  );
  const props = { renderLayout, onPreviewMessageChange: setMessage };
  if (tab === "named") return <CustomTemplateForm template={namedTemplate} {...props} />;
  if (tab === "unnamed") return <CustomTemplateForm template={unnamedTemplate} {...props} />;
  if (tab === "greeting") return <GreetingMessageForm {...props} />;
  if (tab === "price") return <PriceInfoMessageForm {...props} />;
  if (tab === "notice") return <CustomTemplateForm template={noticeTemplate} {...props} />;
  if (tab === "phoned") return <CustomTemplateForm template={phoneTemplate} {...props} />;
  if (tab === "counted") return <CustomTemplateForm template={countTemplate} {...props} />;
  if (tab === "unlimited") return <CustomTemplateForm template={unlimitedTemplate} {...props} />;
  if (tab === "capped") return <CustomTemplateForm template={cappedTemplate} {...props} />;
  if (tab === "printed") return <CustomTemplateForm template={printedTemplate} {...props} />;
  if (tab === "silent") return <CustomTemplateForm template={silentTemplate} {...props} />;
  if (tab !== "service-feedback-link" && tab !== "receipt-link") {
    const SystemForm = SYSTEM_FORMS[tab];
    return <SystemForm {...props} />;
  }
  return <ServiceRecordLinkMessageForm mode={tab} {...props} />;
}

let queryClient: QueryClient;
let view: ReturnType<typeof render> | null = null;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

async function openTab(tab: Tab) {
  view?.unmount();
  view = render(<QueryClientProvider client={queryClient}><MessageTab key={tab} tab={tab} /></QueryClientProvider>);
  await settle();
}

const searchesNumber = (tab: Tab) => tab === "unnamed" || tab === "greeting" || tab === "notice" || tab === "printed";
const hasNameField = (tab: Tab) => tab === "named" || tab === "price";
const pickerLabel = (tab: Tab) => (searchesNumber(tab) ? "휴대 전화번호" : "산모님 성함");
let currentTab: Tab = "named";
async function show(tab: Tab) {
  currentTab = tab;
  await openTab(tab);
}

const searchBox = () => screen.getByRole("combobox", { name: `${pickerLabel(currentTab)} 검색` });
async function openSearch() {
  fireEvent.click(screen.getByRole("combobox", { name: pickerLabel(currentTab) }));
  await settle();
}
async function typeInSearch(value: string) {
  fireEvent.change(searchBox(), { target: { value } });
  await settle();
}
async function closeSearch() {
  fireEvent.keyDown(searchBox(), { key: "Escape" });
  await settle();
}
// A client's own row in the list: by number, since two clients can share a name.
const optionOf = (client: Client) => screen.getByRole("option", {
  name: new RegExp(client.phone ? client.phone.replace(/-/g, "").split("").join("-?") : client.name),
});
// Staff type a search one stroke at a time and choose from the list.
async function pick(client: Client) {
  await openSearch();
  const query = pickerLabel(currentTab) === "산모님 성함" ? client.name : client.phone!;
  for (const length of [1, Math.ceil(query.length / 2), query.length]) await typeInSearch(query.slice(0, length));
  fireEvent.click(optionOf(client));
  await settle();
}
// The search opens on the current name, so another client of that name is listed beside her
// and can be chosen without typing anything.
async function pickNamesake(client: Client) {
  await openSearch();
  fireEvent.click(optionOf(client));
  await settle();
}
async function typeName(value: string) {
  await openSearch();
  await typeInSearch(value);
  await closeSearch();
}
async function typePhone(value: string) {
  if (pickerLabel(currentTab) === "휴대 전화번호") {
    await openSearch();
    await typeInSearch(value);
    await closeSearch();
    return;
  }
  fireEvent.change(screen.getByRole("textbox", { name: /^휴대 전화번호/ }), { target: { value } });
  await settle();
}

async function choose(placeholder: string, option: RegExp | number) {
  const trigger = screen.getAllByRole("combobox").find((element) => element.textContent === placeholder);
  if (!trigger) throw new Error(`no ${placeholder} select`);
  fireEvent.click(trigger);
  fireEvent.click(typeof option === "number"
    ? screen.getAllByRole("option")[option]
    : screen.getByRole("option", { name: option }));
  await settle();
}
// Only the blank fields, so a value left over from another person would still show.
async function fillBlanks() {
  for (const field of PRINTED) {
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${field}`) });
    if (!input.value) {
      fireEvent.change(input, { target: { value: "-" } });
      await settle();
    }
  }
}
// The price tab needs a voucher, and a custom template its values, before anyone can be listed.
async function chooseVoucher() {
  if (currentTab === "named" || currentTab === "unnamed") return fillBlanks();
  if (currentTab !== "price") return;
  await choose("바우처 유형", 0);
  await choose("서비스 기간", /^5일$/);
  await choose("지역", /시험구/);
}

const bodyField = () => document.querySelector<HTMLTextAreaElement>('[data-component="desktop_messages_sections_generated-msg-detail-content_body_field"]')!;
// Staff change the text of the message by hand.
async function editBody(value: string) {
  fireEvent.change(bodyField(), { target: { value } });
  await settle();
}

// The price table's answer comes in; anything that draws the form again lets it see it.
async function priceTableArrives() {
  mockPriceTableArrived = true;
  await act(async () => { useMessageFormStore.getState().setBirthday("1990-01-01"); });
  await settle();
}

const sendButton = () => screen.getByRole("button", { name: /즉시 발송/ });
const listed = () => Array.from(
  document.querySelectorAll('[data-component="desktop_messages_sections_template-send-form-recipient"]'),
  (pill) => pill.textContent,
);
// A custom template's fields are required, so the browser holds a press on the button while
// they are empty. Submitting the form shows what is on the list.
async function send() {
  await waitFor(() => expect(sendButton()).toBeEnabled());
  await act(async () => { fireEvent.submit(sendButton().closest("form")!); });
  await settle();
}
const sentPayloads = () => jest.mocked(messageDeliveryApi.sendSms).mock.calls.map(([payload]) => {
  const { receiver, recipientName, clientId, message } = payload;
  return { receiver, recipientName, clientId, message };
});

const originalTextDecoder = globalThis.TextDecoder;
beforeAll(() => {
  globalThis.TextDecoder = TextDecoder as typeof globalThis.TextDecoder;
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.hasPointerCapture = jest.fn(() => false);
  Element.prototype.setPointerCapture = jest.fn();
  Element.prototype.releasePointerCapture = jest.fn();
  Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID });
});
afterAll(() => {
  globalThis.TextDecoder = originalTextDecoder;
  Reflect.deleteProperty(globalThis.crypto, "randomUUID");
});

beforeEach(() => {
  jest.clearAllMocks();
  document.cookie = "selected_branch_id=branch-a; path=/";
  mockClients = [CLIENT_B, CLIENT_C, CLIENT_D, CLIENT_WITHOUT_PHONE];
  mockPriceTableArrived = true;
  mockPriceRows = null;
  mockVoucherYears = undefined;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  useMessageFormStore.getState().resetAll();
  jest.mocked(messageDeliveryApi.checkSmsDuplicate).mockResolvedValue({
    checkedAt: "2026-11-06T12:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "a".repeat(64),
  });
  jest.mocked(messageDeliveryApi.sendSms).mockResolvedValue({
    provider: "aligo_sms", triggerType: "immediate",
    request: { receiver: "", msgType: "SMS", testMode: false },
    result: { resultCode: 1, message: "success", successCount: 1, errorCount: 0 },
  });
  jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue({ data: { assignments: [] } } as never);
  jest.mocked(eformsignApi.prepareReceiptLink).mockImplementation(async (clientId) => {
    const client = mockClients.find(({ id }) => id === clientId)!;
    return {
      clientId, clientName: client.name, recipientPhone: (client.phone ?? "").replace(/-/g, ""),
      documentId: `doc-${clientId}`, receiptUrl: `https://mobile.test/receipt/${clientId}`, expiresAt: "2027-07-20T00:00:00.000Z",
    };
  });
  jest.mocked(eformsignApi.sendReceiptLink).mockResolvedValue({} as never);
});
afterEach(() => {
  view?.unmount();
  view = null;
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

describe.each(["named", "price"] as const)("on a tab with a name field (%s)", (tab) => {
  beforeEach(() => show(tab));

  it("keeps B's message when C is searched and picked after B", async () => {
    await pick(CLIENT_B);
    await pick(CLIENT_C);
    await send();

    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B), toClient(tab, CLIENT_C)]);
  });

  it("keeps B's message when another name is typed after B", async () => {
    await pick(CLIENT_B);
    await typeName("새사람");

    expect(useMessageFormStore.getState()).toMatchObject({
      clientId: null, name: "새사람", phone: "", address: "", birthday: "", voucherType: "", fullPrice: "", area: "",
    });
    await send();
    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B)]);
  });

  it("gives a number typed after B nothing of B", async () => {
    await pick(CLIENT_B);
    await typePhone(T2);

    expect(useMessageFormStore.getState()).toMatchObject({
      clientId: null, name: "", address: "", birthday: "", voucherType: "", fullPrice: "", area: "",
    });
    expect(useMessageFormStore.getState().phone).toBe(T2);
    await typeName("새사람");
    await chooseVoucher();
    await send();

    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B), toTyped(tab, T2, "새사람")]);
  });

  it("lists C alone when C is searched after a number was typed", async () => {
    await chooseVoucher();
    await typePhone(T1);
    await pick(CLIENT_C);
    await send();

    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_C)]);
  });

  it("keeps a typed person's own message when C is searched and picked", async () => {
    await chooseVoucher();
    await typePhone(T1);
    await typeName("홍길동");
    const typed = toTyped(tab, T1, "홍길동");
    await pick(CLIENT_C);
    await send();

    expect(sentPayloads()).toEqual([typed, toClient(tab, CLIENT_C)]);
  });

  it("does not change the list while the search is open", async () => {
    await chooseVoucher();
    await typePhone(T1);
    await typeName("홍길동");
    await openSearch();
    await typeInSearch("최");

    expect(listed()).toEqual([`홍길동 · ${T1}`]);
  });

  it("sends only B when send is pressed with a search over B still open", async () => {
    await pick(CLIENT_B);
    await openSearch();
    await typeInSearch("최");
    // A press outside the search closes it before the click lands.
    fireEvent.pointerDown(sendButton());
    await settle();
    expect(screen.queryByRole("combobox", { name: "산모님 성함 검색" })).not.toBeInTheDocument();
    await send();

    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B)]);
  });

  it("takes the letters as the typed person's name when the search is closed without a pick", async () => {
    await chooseVoucher();
    await typePhone(T1);
    await typeName("홍길동");
    await typeName("홍길순");
    await send();

    expect(sentPayloads()).toEqual([toTyped(tab, T1, "홍길순")]);
  });

  it("keeps two typed people apart, number first", async () => {
    await chooseVoucher();
    await typePhone(T1);
    await typeName("첫사람");
    const first = toTyped(tab, T1, "첫사람");
    await typePhone(T2);
    await typeName("둘째사람");
    await send();

    expect(sentPayloads()).toEqual([first, toTyped(tab, T2, "둘째사람")]);
  });

  it("gives nothing of a sent client to the next person typed", async () => {
    await pick(CLIENT_B);
    await send();
    jest.mocked(messageDeliveryApi.sendSms).mockClear();
    await typePhone(T1);
    await typeName("새사람");
    await chooseVoucher();
    await send();

    expect(sentPayloads()).toEqual([toTyped(tab, T1, "새사람")]);
  });

  it("gives nothing of B to the next person after B is taken off the list", async () => {
    await pick(CLIENT_B);
    fireEvent.click(screen.getByRole("button", { name: "수신자 제거" }));
    await settle();
    await typePhone(T1);
    await typeName("새사람");
    await chooseVoucher();
    await send();

    expect(sentPayloads()).toEqual([toTyped(tab, T1, "새사람")]);
  });

  it("gives nothing of B to the next person after B is cleared", async () => {
    await pick(CLIENT_B);
    fireEvent.click(screen.getByRole("button", { name: "고객 선택 해제" }));
    await settle();
    await typePhone(T1);
    await typeName("새사람");
    await chooseVoucher();
    await send();

    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B), toTyped(tab, T1, "새사람")]);
  });

  it("keeps a picked client's id when the number field rewrites the number", async () => {
    await pick(CLIENT_D);
    await send();

    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_D)]);
  });

  it("keeps the pick when the search is confirmed without a change", async () => {
    await pick(CLIENT_B);
    await openSearch();
    fireEvent.keyDown(searchBox(), { key: "Enter" });
    await settle();

    expect(useMessageFormStore.getState()).toMatchObject({ name: CLIENT_B.name, address: CLIENT_B.address });
  });
});

it("changes only the current person's message when a shared field is edited", async () => {
  await show("named");
  await pick(CLIENT_B);
  await pick(CLIENT_C);
  fireEvent.change(screen.getByDisplayValue(CLIENT_C.address!), { target: { value: "인천시 서구" } });
  await settle();
  await send();

  expect(sentPayloads()).toEqual([
    toClient("named", CLIENT_B),
    toClient("named", { ...CLIENT_C, address: "인천시 서구" }),
  ]);
});

describe.each(["named", "price", "reminder", "contract-reminder", "survey", "thanks", "service-info"] as const)(
  "a text changed by hand (%s)",
  (tab) => {
    beforeEach(() => show(tab));

    it("stays with B and never reaches C", async () => {
      await pick(CLIENT_B);
      const own = bodyField().value;
      await editBody(`${own} 추가 안내`);
      await pick(CLIENT_C);
      expect(bodyField().value).not.toContain("추가 안내");
      const forC = bodyField().value;
      await send();

      expect(sentPayloads().map(({ receiver, message }) => ({ receiver, message }))).toEqual([
        { receiver: CLIENT_B.phone, message: `${own} 추가 안내` },
        { receiver: CLIENT_C.phone, message: forC },
      ]);
    });
  },
);

describe("a text changed by hand", () => {
  it("comes back with B, also after C's text was changed too", async () => {
    await show("named");
    await pick(CLIENT_B);
    await editBody("B에게 쓴 글");
    await pick(CLIENT_C);
    await editBody("C에게 쓴 글");
    await pick(CLIENT_B);
    expect(bodyField()).toHaveValue("B에게 쓴 글");
    await send();

    expect(sentPayloads()).toEqual([
      { ...toClient("named", CLIENT_B), message: "B에게 쓴 글" },
      { ...toClient("named", CLIENT_C), message: "C에게 쓴 글" },
    ]);
  });

  it("is dropped when a value of the text changes", async () => {
    await show("named");
    await pick(CLIENT_B);
    await editBody("B에게 쓴 글");
    fireEvent.change(screen.getByDisplayValue(CLIENT_B.address!), { target: { value: "인천시 서구" } });
    await settle();
    await send();

    expect(sentPayloads()).toEqual([toClient("named", { ...CLIENT_B, address: "인천시 서구" })]);
  });

  it.each(["send", "removal"] as const)("stays off the next person after a %s empties the fields", async (how) => {
    await show("named");
    await pick(CLIENT_B);
    await editBody("B에게 쓴 글");
    if (how === "send") await send();
    else fireEvent.click(screen.getByRole("button", { name: "수신자 제거" }));
    await settle();
    expect(bodyField()).not.toHaveValue("B에게 쓴 글");
    jest.mocked(messageDeliveryApi.sendSms).mockClear();
    await pick(CLIENT_C);
    await send();

    expect(sentPayloads()).toEqual([toClient("named", CLIENT_C)]);
  });

  it("is replaced by the new text when a late price table fills a missing amount", async () => {
    const partial: Client = { ...CLIENT_B, id: 613, name: "문가람", phone: "010-7777-1111", grant: null };
    mockClients = [...mockClients, partial];
    mockPriceTableArrived = false;
    await show("price");
    await pick(partial);
    await editBody("먼저 쓴 글");
    await priceTableArrives();
    await send();

    expect(sentPayloads()).toEqual([toClient("price", { ...partial, ...TABLE_15 })]);
  });

  it("stays when a late price table finds all three amounts stored", async () => {
    mockPriceTableArrived = false;
    await show("price");
    await pick(CLIENT_B);
    await editBody("먼저 쓴 글");
    await priceTableArrives();
    await send();

    expect(sentPayloads()).toEqual([{ ...toClient("price", CLIENT_B), message: "먼저 쓴 글" }]);
  });

  it("stays for every recipient when the text has no personal value", async () => {
    await show("notice");
    await pick(CLIENT_B);
    await editBody("휴무 안내");
    await pick(CLIENT_C);
    await send();

    expect(sentPayloads().map(({ receiver, message }) => ({ receiver, message }))).toEqual([
      { receiver: CLIENT_B.phone, message: "휴무 안내" },
      { receiver: CLIENT_C.phone, message: "휴무 안내" },
    ]);
  });

  it("does not put B's text on C's listed message when C's own text was emptied", async () => {
    await show("named");
    await pick(CLIENT_C);
    await editBody("");
    await pick(CLIENT_B);
    await pick(CLIENT_C);
    expect(bodyField()).toHaveValue("");
    await send();

    expect(listed()).toEqual([pill(CLIENT_B.name, CLIENT_B.phone!)]);
    nothingSent();
  });
});

describe("a listed message is the listed person's own", () => {
  it("does not list C when C's text is too long to send", async () => {
    const tooLong: Client = { ...CLIENT_C, id: 611, name: "문가람", phone: "010-7777-1111", address: "가".repeat(2000) };
    mockClients = [...mockClients, tooLong];
    await show("named");
    await pick(CLIENT_B);
    await pick(tooLong);

    expect(listed()).toEqual([`${CLIENT_B.name} · ${CLIENT_B.phone}`]);
    await send();
    nothingSent();
    expect(screen.getByText(`본문은 최대 ${MAX_BODY_LENGTH}자까지 입력할 수 있어요`)).toBeInTheDocument();
  });

  it("does not list C on the price tab when C's area cannot be chosen", async () => {
    const elsewhere: Client = { ...CLIENT_C, id: 612, name: "문가람", phone: "010-7777-1111", areaId: "없는구" };
    mockClients = [...mockClients, elsewhere];
    await show("price");
    await chooseVoucher();
    await typePhone(T1);
    await typeName("홍길동");
    const typed = toTyped("price", T1, "홍길동");
    await pick(elsewhere);

    expect(listed()).toEqual([`홍길동 · ${T1}`]);
    await choose("지역", /시험구/);
    await send();
    expect(sentPayloads()).toEqual([typed, toClient("price", elsewhere)]);
  });

  // The box must be empty for staff to choose; a box still showing the earlier value takes no choice.
  it.each([
    ["서비스 기간", { duration: null }, /^5일$/, { duration: 5, fullPrice: "700000", grant: "400000", actualPrice: "300000" }],
    ["지역", { areaId: null }, /시험구/, {}],
  ] as const)("shows no earlier %s for a client without one, and takes the choice", async (field, missing, option, chosen) => {
    const incomplete: Client = { ...CLIENT_C, id: 616, name: "문가람", phone: "010-7777-1111", ...missing };
    mockClients = [...mockClients, incomplete];
    await show("price");
    await chooseVoucher();
    await typePhone(T1);
    await typeName("홍길동");
    await pick(incomplete);
    expect(listed()).toEqual([`홍길동 · ${T1}`]);
    await choose(field, option);

    expect(listed()).toEqual([`홍길동 · ${T1}`, `문가람 · ${incomplete.phone}`]);
    await send();
    expect(sentPayloads()[1]).toEqual(toClient("price", { ...incomplete, duration: CLIENT_C.duration, areaId: CLIENT_C.areaId, ...chosen }));
  });

  it("keeps a client's own amounts when the type and period stay the same", async () => {
    const sameVoucher: Client = { ...CLIENT_B, id: 615, name: "유나래", phone: "010-2222-1111", fullPrice: "800000" };
    mockClients = [...mockClients, sameVoucher];
    await show("price");
    await pick(CLIENT_B);
    await pick(sameVoucher);
    await send();

    expect(sentPayloads()).toEqual([toClient("price", CLIENT_B), toClient("price", sameVoucher)]);
  });
});

// B's type and period, so picking one after the other changes neither.
const LIKE_B: Client = { ...CLIENT_B, id: 617, name: "유나래", phone: "010-2222-1111", fullPrice: "800000", grant: "510000" };

describe("the amounts of a picked client on the price tab", () => {
  beforeEach(async () => {
    mockClients = [...mockClients, LIKE_B];
    await show("price");
  });

  it.each([
    ["one amount", { grant: null }],
    ["two amounts", { fullPrice: null, actualPrice: null }],
  ] as const)("are all the table's with %s missing", async (_, missing) => {
    const partial: Client = { ...LIKE_B, id: 618, name: "문가람", phone: "010-7777-1111", ...missing };
    mockClients = [...mockClients, partial];
    await show("price");
    await pick(CLIENT_B);
    await pick(partial);
    expect(bodyField()).toHaveValue(toClient("price", { ...partial, ...TABLE_15 }).message);
    await send();

    expect(sentPayloads()).toEqual([toClient("price", CLIENT_B), toClient("price", { ...partial, ...TABLE_15 })]);
  });

  it("are all the table's when a namesake with a missing amount is chosen straight from the list", async () => {
    const partial: Client = { ...LIKE_B, id: 618, name: CLIENT_B.name, phone: "010-7777-1111", grant: null };
    mockClients = [...mockClients, partial];
    await show("price");
    await pick(CLIENT_B);
    await pickNamesake(partial);
    await send();

    expect(sentPayloads()).toEqual([toClient("price", CLIENT_B), toClient("price", { ...partial, ...TABLE_15 })]);
  });

  it("are her own when one of them is zero", async () => {
    const free: Client = { ...LIKE_B, id: 619, name: "문가람", phone: "010-7777-1111", grant: "0" };
    mockClients = [...mockClients, free];
    await show("price");
    await pick(free);
    await send();

    expect(sentPayloads()).toEqual([toClient("price", free)]);
  });

  // The price boxes in the order they show: type, period, area, year.
  const change = async (box: number, option: RegExp | number) => {
    fireEvent.click(screen.getAllByRole("combobox")[box]!);
    fireEvent.click(typeof option === "number"
      ? screen.getAllByRole("option")[option]!
      : screen.getByRole("option", { name: option }));
    await settle();
  };

  it.each([
    ["period", async () => change(2, /^5일$/), "5", { fullPrice: "700000", grant: "400000", actualPrice: "300000" }],
    ["type", async () => { await change(1, 1); await change(2, /^15일$/); }, "15", null],
    ["year", async () => { await change(4, 2); await change(2, /^15일$/); }, "15", null],
  ] as const)("give way to the table's when staff change the %s", async (_, act_, duration, amounts) => {
    await pick(CLIENT_B);
    await act_();
    const expected = {
      ...toClient("price", CLIENT_B),
      message: priceMessage(
        CLIENT_B.name, useMessageFormStore.getState().voucherType, duration,
        Object.values(amounts ?? TABLE_15),
      ),
    };
    expect(bodyField()).toHaveValue(expected.message);
    await send();

    expect(sentPayloads()).toEqual([expected]);
  });

  it("are her own again when she is picked after another choice", async () => {
    await pick(CLIENT_B);
    await change(2, /^5일$/);
    await pick(LIKE_B);
    await pick(CLIENT_B);
    expect(bodyField()).toHaveValue(toClient("price", CLIENT_B).message);
    await send();

    expect(sentPayloads()).toEqual([toClient("price", CLIENT_B), toClient("price", LIKE_B)]);
  });
});

describe("a link-tab client on a template tab", () => {
  const chosen = () => {
    const { voucherType, voucherDuration, area } = useMessageFormStore.getState();
    return { voucherType, voucherDuration, area };
  };

  describe.each(["service-feedback-link", "receipt-link"] as const)("picked on the %s tab and not sent", (linkTab) => {
    beforeEach(async () => {
      await show(linkTab);
      await pick(CLIENT_B);
    });

    it.each(["name", "number"] as const)("leaves the price choices when a new %s is typed first", async (first) => {
      await show("price");
      await chooseVoucher();
      const choices = chosen();
      if (first === "name") await typeName("새사람");
      await typePhone(T2);
      if (first === "number") await typeName("새사람");

      expect(chosen()).toEqual(choices);
      expect(useMessageFormStore.getState().clientId).toBeNull();
      await send();
      expect(sentPayloads()).toEqual([toTyped("price", T2, "새사람")]);
    });

    it("leaves a value staff typed for the template", async () => {
      await show("named");
      fireEvent.change(screen.getByRole("textbox", { name: /^address/ }), { target: { value: "인천시 서구" } });
      await settle();
      await typeName("새사람");

      expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, address: "인천시 서구" });
    });

    it("gives a template that prints the number none of hers", async () => {
      await show("phoned");

      expect(bodyField()).toHaveValue(`${CLIENT_B.name}|{{phone}}`);
      expect(document.body.textContent).not.toContain(CLIENT_B.phone);
      await typePhone(T2);
      await typeName("새사람");
      await send();
      expect(sentPayloads()).toEqual([{ receiver: T2, recipientName: "새사람", clientId: undefined, message: `새사람|${T2}` }]);
    });
  });

  it("is forgotten once she is cleared there", async () => {
    await show("service-feedback-link");
    await pick(CLIENT_B);
    fireEvent.click(screen.getByRole("button", { name: "고객 선택 해제" }));
    await settle();
    await show("named");
    await typeName("새사람");
    await typePhone(T2);

    expect(useMessageFormStore.getState().name).toBe("새사람");
  });

  it("leaves a name typed there after her to the template tab", async () => {
    await show("service-feedback-link");
    await pick(CLIENT_B);
    await typeName("새사람");
    await show("named");
    await typePhone(T2);

    expect(useMessageFormStore.getState().name).toBe("새사람");
  });

  it("is not who a later template-tab pick is", async () => {
    const namesake: Client = { ...CLIENT_C, id: 621, name: CLIENT_B.name, phone: "010-7777-1111" };
    mockClients = [...mockClients, namesake];
    await show("service-feedback-link");
    await pick(CLIENT_B);
    await show("named");
    await pickNamesake(namesake);
    await typePhone(T2);

    expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, name: "", address: "", voucherType: "" });
  });

  it("is not a template-tab pick whose receipt link answers another number", async () => {
    jest.mocked(eformsignApi.prepareReceiptLink).mockImplementationOnce(async (clientId) => ({
      clientId, clientName: CLIENT_B.name, recipientPhone: "01077778888",
      documentId: "doc-603", receiptUrl: "https://mobile.test/receipt/603", expiresAt: "2027-07-20T00:00:00.000Z",
    }));
    await show("named");
    await pick(CLIENT_B);
    await show("receipt-link");
    expect(screen.getByRole("textbox", { name: /산모님 전화번호/ })).toHaveValue("010-7777-8888");
    await show("named");
    await typePhone(T2);

    expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, name: "", address: "", voucherType: "" });
  });
});

// What a picked client without a stored number gets once staff type one.
const completed = (tab: "named" | "price" | "unnamed" | "greeting", receiver: string) => ({
  ...toClient(tab, { ...CLIENT_WITHOUT_PHONE, phone: receiver }),
  clientId: undefined,
});
// The number field is filled one digit at a time.
async function typePhoneByStroke(digits: string) {
  for (let length = 1; length <= digits.length; length += 1) await typePhone(digits.slice(0, length));
}

// The number tabs search by number, so a client without one is picked on a tab with a name field.
describe.each(["named", "price"] as const)("a picked client without a number (%s)", (tab) => {
  beforeEach(async () => {
    await show(tab);
    await pick(CLIENT_WITHOUT_PHONE);
  });

  it("is completed by the number typed", async () => {
    await typePhone(T1);
    await send();

    expect(sentPayloads()).toEqual([completed(tab, T1)]);
  });

  it("is kept while the number is typed digit by digit", async () => {
    await typePhoneByStroke(T1.replace(/-/g, ""));
    await send();

    expect(sentPayloads()).toEqual([completed(tab, T1)]);
  });

  it("is kept while a digit is corrected before the number is complete", async () => {
    const digits = T1.replace(/-/g, "");
    await typePhone(`${digits.slice(0, 9)}1`);
    await typePhone(digits.slice(0, 9));
    await typePhone(digits);
    await send();

    expect(sentPayloads()).toEqual([completed(tab, T1)]);
  });

  it("is left behind when another number follows the complete one", async () => {
    await typePhone(T1);
    await typePhone(T2);

    expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, name: "", address: "", fullPrice: "", area: "" });
    expect(useMessageFormStore.getState().phone).toBe(T2);
  });

  it("is left behind when another client is picked", async () => {
    await pick(CLIENT_B);
    await typePhone(T2);

    expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, name: "", address: "", fullPrice: "" });
  });
});

describe("a picked client without a number", () => {
  it("keeps her details past nine digits of a Seoul number", async () => {
    await show("named");
    await pick(CLIENT_WITHOUT_PHONE);
    await typePhoneByStroke("0212345678");

    expect(useMessageFormStore.getState()).toMatchObject({ name: CLIENT_WITHOUT_PHONE.name, address: CLIENT_WITHOUT_PHONE.address });
  });

  it.each(["unnamed", "greeting"] as const)("is still completed on the %s tab", async (tab) => {
    await show("named");
    await pick(CLIENT_WITHOUT_PHONE);
    await show(tab);
    await typePhone(T1);

    // Her name stays for the tabs that show it.
    expect(useMessageFormStore.getState().name).toBe(CLIENT_WITHOUT_PHONE.name);
    // The named tab lists nobody without a number, and each tab has its own list.
    await send();
    expect(sentPayloads()).toEqual([completed(tab, T1)]);
  });

  it("is completed by a number typed into the number search digit by digit", async () => {
    await show("named");
    await pick(CLIENT_WITHOUT_PHONE);
    await show("unnamed");
    const digits = T1.replace(/-/g, "");
    await openSearch();
    for (let length = 1; length <= digits.length; length += 1) await typeInSearch(digits.slice(0, length));
    await closeSearch();
    await send();

    expect(sentPayloads()).toEqual([completed("unnamed", T1)]);
  });

  it("is not the recipient of a number typed after a link-tab pick", async () => {
    await show("named");
    await pick(CLIENT_WITHOUT_PHONE);
    await show("service-feedback-link");
    await pick(CLIENT_WITHOUT_PHONE);
    await show("named");
    await typePhone(T1);

    expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, name: "" });
    expect(listed()).toEqual([]);
  });
});

describe.each(["unnamed", "greeting"] as const)("on a tab where the number is searched (%s)", (tab) => {
  beforeEach(() => show(tab));
  // The greeting has nothing to fill in.
  const filled = () => (tab === "unnamed" ? fillBlanks() : Promise.resolve());

  it("keeps B's message when C is searched and picked after B", async () => {
    await pick(CLIENT_B);
    await pick(CLIENT_C);
    await send();

    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B), toClient(tab, CLIENT_C)]);
  });

  it("gives a number typed after B nothing of B", async () => {
    await pick(CLIENT_B);
    await typePhone(T2);

    expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, name: "", address: "", fullPrice: "" });
    await filled();
    await send();
    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B), toTyped(tab, T2, "")]);
  });

  it("keeps a typed number's own message when C is searched and picked", async () => {
    await typePhone(T1);
    await filled();
    await pick(CLIENT_C);
    await send();

    expect(sentPayloads()).toEqual([toTyped(tab, T1, ""), toClient(tab, CLIENT_C)]);
  });

  it("does not list a number that is only searched for", async () => {
    await filled();
    await openSearch();
    await typeInSearch(T1);

    expect(listed()).toEqual([]);
    await closeSearch();
    expect(listed()).toEqual([T1]);
  });

  it("keeps two typed numbers", async () => {
    await typePhone(T1);
    await filled();
    await typePhone(T2);
    await send();

    expect(sentPayloads()).toEqual([toTyped(tab, T1, ""), toTyped(tab, T2, "")]);
  });
});

describe("after a tab change", () => {
  it.each(["named", "price"] as const)("keeps B's message when C is picked on the %s tab", async (tab) => {
    await show(tab === "named" ? "price" : "named");
    await pick(CLIENT_B);
    await show(tab);
    await pick(CLIENT_C);
    await send();

    // The id of a client carried over from another tab is not sent, as before.
    expect(sentPayloads()).toEqual([{ ...toClient(tab, CLIENT_B), clientId: undefined }, toClient(tab, CLIENT_C)]);
  });

  it("gives a number typed on the next tab nothing of B", async () => {
    await show("named");
    await pick(CLIENT_B);
    await show("unnamed");
    await typePhone(T2);
    await fillBlanks();
    await send();

    expect(sentPayloads()).toEqual([{ ...toClient("unnamed", CLIENT_B), clientId: undefined }, toTyped("unnamed", T2, "")]);
  });
});

describe("after B is picked on the receipt link tab", () => {
  beforeEach(async () => {
    await show("receipt-link");
    await pick(CLIENT_B);
  });

  it.each(["named", "price", "unnamed", "greeting"] as const)("does not list B on the %s tab", async (tab) => {
    await show(tab);

    expect(listed()).toEqual([]);
    expect(sendButton()).toBeDisabled();
    if (hasNameField(tab)) expect(screen.getByRole("textbox", { name: /^휴대 전화번호/ })).toHaveValue("");
    await pick(CLIENT_C);
    await send();
    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_C)]);
  });

  it("gives a number typed on a template tab nothing of B", async () => {
    await show("unnamed");
    await typePhone(T2);
    await fillBlanks();
    await send();

    expect(sentPayloads()).toEqual([toTyped("unnamed", T2, "")]);
  });

  it("does not bring B back when B's number is typed on a template tab", async () => {
    await show("named");
    await typePhone(CLIENT_B.phone!);

    expect(useMessageFormStore.getState()).toMatchObject({ clientId: null, name: "" });
    expect(listed()).toEqual([]);
  });

  it("still shows B's number there after a template tab", async () => {
    await show("named");
    await show("receipt-link");

    expect(screen.getByRole("textbox", { name: /산모님 전화번호/ })).toHaveValue(CLIENT_B.phone);
  });
});

describe("the receipt link tab", () => {
  const receiptPhone = () => screen.getByRole("textbox", { name: /산모님 전화번호/ });

  it("shows and sends to the number of a client picked on the service-record link tab", async () => {
    await show("service-feedback-link");
    await pick(CLIENT_B);
    await show("receipt-link");

    expect(receiptPhone()).toHaveValue(CLIENT_B.phone);
    await send();
    expect(eformsignApi.sendReceiptLink).toHaveBeenCalledWith("doc-603", { clientId: 603, recipientPhone: "01055556666" });
  });

  it("takes the number its preparation answers, and keeps that off a template tab", async () => {
    jest.mocked(eformsignApi.prepareReceiptLink).mockImplementationOnce(async (clientId) => ({
      clientId, clientName: CLIENT_B.name, recipientPhone: "01077778888",
      documentId: "doc-603", receiptUrl: "https://mobile.test/receipt/603", expiresAt: "2027-07-20T00:00:00.000Z",
    }));
    await show("receipt-link");
    await pick(CLIENT_B);

    expect(receiptPhone()).toHaveValue("010-7777-8888");
    await send();
    expect(eformsignApi.sendReceiptLink).toHaveBeenCalledWith("doc-603", { clientId: 603, recipientPhone: "01077778888" });
    await show("named");
    expect(listed()).toEqual([]);
  });

  it("leaves a number without hyphens picked on a template tab on the list there", async () => {
    await show("greeting");
    await pick(CLIENT_D);
    await show("receipt-link");
    await show("greeting");
    await send();

    expect(sentPayloads()).toEqual([{ ...toClient("greeting", CLIENT_D), clientId: undefined }]);
  });

  it("leaves a client picked on a template tab on the list there", async () => {
    await show("named");
    await pick(CLIENT_B);
    await show("receipt-link");
    expect(receiptPhone()).toHaveValue(CLIENT_B.phone);
    await show("named");
    await send();

    expect(sentPayloads()).toEqual([{ ...toClient("named", CLIENT_B), clientId: undefined }]);
  });
});

// Dated from today, so the cases read the same after the new year.
const THIS_YEAR = new Date().getFullYear();
const NEXT_YEAR = THIS_YEAR + 1;
const HER_OWN = ["900000", "600000", "250000"];
// The table's amounts tell the type, the year and the period apart.
const rate = (type: string, year: number, duration: string) => {
  const base = (type === "A가1형" ? 1 : 2) * 1_000_000 + (year - THIS_YEAR) * 100_000 + Number(duration) * 1000;
  return [String(base + 300), String(base + 200), String(base + 100)];
};
const tables = new Map<string, unknown[]>();
function yearTable(type: string, year: number) {
  const key = `${type}|${year}`;
  if (!tables.has(key)) {
    const published = ["A가1형", "B가1형"].includes(type) && Math.abs(year - THIS_YEAR) <= 1;
    tables.set(key, published ? ["5", "10", "15"].map((duration, index) => {
      const [fullPrice, grant, actualPrice] = rate(type, year, duration);
      return { id: index + 1, duration, fullPrice, grant, actualPrice };
    }) : []);
  }
  return tables.get(key)!;
}

const startingIn = (year: number, over: Partial<Client> = {}): Client => ({
  ...CLIENT_B, id: 701, name: "서리안", phone: "010-7000-0001",
  startDate: `${year}-05-03`, endDate: `${year}-05-21`, ...over,
});
const NOT_STORED = { fullPrice: null, grant: null, actualPrice: null };
const E = startingIn(THIS_YEAR, { id: 702, name: "강여울", phone: "010-7000-0002", ...NOT_STORED });
const F = startingIn(NEXT_YEAR, { id: 703, name: "윤보라", phone: "010-7000-0003", ...NOT_STORED });

const priceOf = (client: Client, amounts: string[], type = "A가1형", duration = "15") => ({
  receiver: client.phone!, recipientName: client.name, clientId: client.id,
  message: priceMessage(client.name, type, duration, amounts),
});
const customOf = (client: Client, values: Partial<Record<string, string>> = {}) => ({
  receiver: client.phone!, recipientName: client.name, clientId: client.id,
  message: [client.name, ...PRINTED.map((key, index) => values[key] ?? detailsOf(client)[index])].join("|"),
});
const amountValues = ([fullPrice, grant, actualPrice]: string[]) => ({ fullPrice, grant, actualPrice });

// The price boxes in the order they show: type, period, area, year.
const box = (index: number) => screen.getAllByRole("combobox")[index]!;
const shownYear = () => box(4).textContent;
async function choosePrice(index: 1 | 2 | 4, option: RegExp) {
  fireEvent.click(box(index));
  fireEvent.click(screen.getByRole("option", { name: option }));
  await settle();
}
const chooseYear = (year: number) => choosePrice(4, new RegExp(`^${year}년$`));
// A field of the custom template.
async function fill(field: string, value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${field}`) }), { target: { value } });
  await settle();
}
const storedAmounts = () => {
  const { fullPrice, grant, actualPrice } = useMessageFormStore.getState();
  return [fullPrice, grant, actualPrice];
};
// The years answer late; anything that draws the form again lets it see them.
async function yearsArrive(years: number[]) {
  mockVoucherYears = years;
  await act(async () => { useMessageFormStore.getState().setBirthday("1990-01-01"); });
  await settle();
}

describe("the price year of a picked client", () => {
  beforeEach(() => {
    mockPriceRows = yearTable;
  });

  it.each([
    [THIS_YEAR, "all", {}],
    [NEXT_YEAR, "all", {}],
    [THIS_YEAR, "one", { grant: null, actualPrice: null }],
    [NEXT_YEAR, "one", { grant: null, actualPrice: null }],
    [THIS_YEAR, "no", NOT_STORED],
    [NEXT_YEAR, "no", NOT_STORED],
  ] as const)("is her start year, %i with %s stored amount(s)", async (year, stored, missing) => {
    const client = startingIn(year, missing);
    mockClients = [client];
    const amounts = stored === "all" ? HER_OWN : rate("A가1형", year, "15");
    await show("price");
    await pick(client);

    expect(shownYear()).toBe(`${year}년`);
    expect(bodyField()).toHaveValue(priceOf(client, amounts).message);
    await send();
    expect(sentPayloads()).toEqual([priceOf(client, amounts)]);
  });

  it("is the one stored on her before her start date's", async () => {
    const client = startingIn(THIS_YEAR, { ...NOT_STORED, voucherIssuanceYear: NEXT_YEAR });
    mockClients = [client];
    await show("price");
    await pick(client);
    await send();

    expect(sentPayloads()).toEqual([priceOf(client, rate("A가1형", NEXT_YEAR, "15"))]);
  });

  it("gives the table of her year when staff choose another period", async () => {
    mockClients = [startingIn(NEXT_YEAR)];
    await show("price");
    await pick(mockClients[0]!);
    await choosePrice(2, /^10일$/);
    await send();

    expect(sentPayloads()).toEqual([priceOf(mockClients[0]!, rate("A가1형", NEXT_YEAR, "10"), "A가1형", "10")]);
  });

  it("leaves her amounts when it is years away from the one shown", async () => {
    const client = startingIn(THIS_YEAR, { voucherIssuanceYear: THIS_YEAR + 3 });
    mockClients = [client];
    await show("price");
    await pick(client);

    expect(shownYear()).toBe(`${THIS_YEAR + 3}년`);
    await send();
    expect(sentPayloads()).toEqual([priceOf(client, HER_OWN)]);
  });

  it("is corrected by the years that arrive after the pick, and a missing amount follows", async () => {
    const client = startingIn(THIS_YEAR + 2, NOT_STORED);
    mockClients = [client];
    await show("price");
    await pick(client);
    expect(shownYear()).toBe(`${THIS_YEAR + 2}년`);
    await yearsArrive([NEXT_YEAR]);

    expect(shownYear()).toBe(`${NEXT_YEAR}년`);
    await send();
    expect(sentPayloads()).toEqual([priceOf(client, rate("A가1형", NEXT_YEAR, "15"))]);
  });

  it("keeps her stored amounts when the years that arrive correct it", async () => {
    const client = startingIn(THIS_YEAR + 2);
    mockClients = [client];
    await show("price");
    await pick(client);
    await yearsArrive([NEXT_YEAR]);

    expect(shownYear()).toBe(`${NEXT_YEAR}년`);
    await send();
    expect(sentPayloads()).toEqual([priceOf(client, HER_OWN)]);
  });

  it("is her year over one staff chose before the pick", async () => {
    mockClients = [E];
    await show("price");
    await chooseYear(NEXT_YEAR);
    await pick(E);
    await send();

    expect(sentPayloads()).toEqual([priceOf(E, rate("A가1형", THIS_YEAR, "15"))]);
  });

  it("is the one staff choose after the pick, also when the years arrive later", async () => {
    mockClients = [F];
    await show("price");
    await pick(F);
    await chooseYear(THIS_YEAR);
    await choosePrice(2, /^15일$/);
    await yearsArrive([THIS_YEAR - 1, THIS_YEAR, NEXT_YEAR]);

    expect(shownYear()).toBe(`${THIS_YEAR}년`);
    await send();
    expect(sentPayloads()).toEqual([priceOf(F, rate("A가1형", THIS_YEAR, "15"))]);
  });

  it.each(["name", "number"] as const)("does not reach a person typed by %s after her, nor does one chosen for her", async (by) => {
    mockClients = [F];
    await show("price");
    await pick(F);
    await chooseYear(THIS_YEAR + 2);
    if (by === "name") await typeName("새사람");
    else await typePhone(T2);

    expect(shownYear()).toBe(`${THIS_YEAR}년`);
  });

  it("stays for the typed person when staff chose it with no client picked", async () => {
    mockClients = [F];
    await show("price");
    await chooseYear(NEXT_YEAR);
    await typePhone(T1);
    await typeName("홍길동");
    await typeName("새사람");
    await choosePrice(1, /^A가-1형$/);
    await choosePrice(2, /^15일$/);
    await choose("지역", /시험구/);

    expect(shownYear()).toBe(`${NEXT_YEAR}년`);
    expect(bodyField()).toHaveValue(priceMessage("새사람", "A가1형", "15", rate("A가1형", NEXT_YEAR, "15")));
  });

  it.each(["receipt-link", "service-feedback-link"] as const)("is not changed by a pick on the %s tab", async (tab) => {
    mockClients = [F];
    await show(tab);
    await pick(F);
    await show("price");
    expect(shownYear()).toBe(`${THIS_YEAR}년`);
    await chooseYear(NEXT_YEAR);
    await show(tab);
    await pick(F);
    await show("price");

    expect(shownYear()).toBe(`${NEXT_YEAR}년`);
  });

  it("is each recipient's own on one send list", async () => {
    mockClients = [E, F];
    await show("price");
    await pick(E);
    await pick(F);
    await send();

    expect(sentPayloads()).toEqual([
      priceOf(E, rate("A가1형", THIS_YEAR, "15")),
      priceOf(F, rate("A가1형", NEXT_YEAR, "15")),
    ]);
  });
});

describe("amounts after the voucher changes on a custom template tab", () => {
  const G = startingIn(THIS_YEAR);
  beforeEach(async () => {
    mockPriceRows = yearTable;
    mockClients = [G];
    await show("named");
    await pick(G);
  });

  it.each([
    ["type", [["voucherType", "B가1형"]], "B가1형", "15", THIS_YEAR],
    ["type spelled another way", [["voucherType", "B가-1형"]], "B가1형", "15", THIS_YEAR],
    ["period", [["voucherDuration", "10"]], "A가1형", "10", THIS_YEAR],
  ] as const)("are the new voucher's after the %s changes", async (_, edits, type, duration, year) => {
    for (const [field, value] of edits) await fill(field, value);
    const amounts = rate(type, year, duration);
    const typed = Object.fromEntries(edits);

    expect(bodyField()).toHaveValue(customOf(G, { ...amountValues(amounts), ...typed }).message);
    await send();
    expect(sentPayloads()).toEqual([customOf(G, { ...amountValues(amounts), ...typed })]);
  });

  it.each([
    ["type", "voucherType", "B가1형", "B가1형", "15", THIS_YEAR],
    ["period", "voucherDuration", "10", "A가1형", "10", THIS_YEAR],
  ] as const)("are the new voucher's on the price tab after the %s changes", async (_, field, value, type, duration, year) => {
    await fill(field, value);
    await show("price");

    expect(bodyField()).toHaveValue(priceMessage(G.name, type, duration, rate(type, year, duration)));
  });

  it.each([
    ["a period the table has no row for", "voucherDuration", "7"],
    ["a type nobody sells", "voucherType", "Z가9형"],
  ])("are emptied for %s", async (_, field, value) => {
    await fill(field, value);

    expect(storedAmounts()).toEqual(["", "", ""]);
  });

  it("are hers again when the voucher is typed back", async () => {
    await fill("voucherDuration", "1");
    await fill("voucherDuration", "");
    await fill("voucherDuration", "15");

    expect(storedAmounts()).toEqual(HER_OWN);
  });

  it("are filled when the new voucher's table arrives late", async () => {
    mockPriceTableArrived = false;
    await fill("voucherDuration", "10");
    expect(storedAmounts()).toEqual(["", "", ""]);
    await priceTableArrives();

    expect(storedAmounts()).toEqual(rate("A가1형", THIS_YEAR, "10"));
  });

  it("are hers again after the price tab filled a voucher whose table was late", async () => {
    mockPriceTableArrived = false;
    await fill("voucherDuration", "10");
    mockPriceTableArrived = true;
    await show("price");
    expect(storedAmounts()).toEqual(rate("A가1형", THIS_YEAR, "10"));
    await show("named");
    await fill("voucherDuration", "15");

    expect(storedAmounts()).toEqual(HER_OWN);
  });

  it("keep an amount staff edit, also on the price tab", async () => {
    await fill("grant", "123000");
    await show("price");

    expect(bodyField()).toHaveValue(priceMessage(G.name, "A가1형", "15", ["900000", "123000", "250000"]));
  });

  it("keep an amount staff edit after they changed the voucher", async () => {
    await fill("voucherDuration", "10");
    await fill("grant", "123000");
    const [fullPrice, , actualPrice] = rate("A가1형", THIS_YEAR, "10");
    await show("price");

    expect(bodyField()).toHaveValue(priceMessage(G.name, "A가1형", "10", [fullPrice!, "123000", actualPrice!]));
  });

  it("keep amounts staff type before the voucher", async () => {
    await typeName("새사람");
    for (const [field, amount] of [["fullPrice", "111"], ["grant", "222"], ["actualPrice", "333"]] as const) {
      await fill(field, amount);
    }
    await fill("voucherType", "A가1형");
    await fill("voucherDuration", "10");

    expect(storedAmounts()).toEqual(["111", "222", "333"]);
  });

  it("are the table's of the chosen period for a typed person too", async () => {
    await show("price");
    await typePhone(T2);
    await typeName("새사람");
    await choosePrice(1, /^A가-1형$/);
    await choosePrice(2, /^5일$/);
    await show("named");
    await fill("voucherDuration", "10");

    expect(storedAmounts()).toEqual(rate("A가1형", THIS_YEAR, "10"));
  });
});

describe("a stored voucher type spelled another way", () => {
  beforeEach(() => {
    mockPriceRows = yearTable;
  });

  it.each(["A가-1형", "A 가 1형", " A가-1형 "])("is the type %j on the price tab", async (type) => {
    const client = startingIn(NEXT_YEAR, { type });
    mockClients = [client];
    await show("price");
    await pick(client);
    await send();

    expect(sentPayloads()).toEqual([priceOf(client, HER_OWN)]);
  });

  it("is completed from that type's table", async () => {
    const client = startingIn(NEXT_YEAR, { type: "B가-1형", ...NOT_STORED });
    mockClients = [client];
    await show("price");
    await pick(client);
    await send();

    expect(sentPayloads()).toEqual([priceOf(client, rate("B가1형", NEXT_YEAR, "15"), "B가1형")]);
  });

  it("is matched when picked on a custom template tab", async () => {
    const client = startingIn(THIS_YEAR, { type: "A가-1형" });
    mockClients = [client];
    await show("named");
    await pick(client);
    await send();

    expect(sentPayloads()).toEqual([customOf(client, { voucherType: "A가1형" })]);
  });

  it("keeps her amounts when typed on a custom template tab before the price tab", async () => {
    const client = startingIn(THIS_YEAR);
    mockClients = [client];
    await show("named");
    await pick(client);
    await fill("voucherType", "A가-1형");
    await show("price");

    expect(bodyField()).toHaveValue(priceOf(client, HER_OWN).message);
  });

  it("is left as it is when the select does not know it, and the price tab empties it on a pick there", async () => {
    const client = startingIn(THIS_YEAR, { type: "Z가9형" });
    mockClients = [client];
    await show("named");
    await pick(client);
    expect(bodyField()).toHaveValue(customOf(client).message);
    await show("price");
    await pick(client);

    expect(useMessageFormStore.getState()).toMatchObject({ voucherType: "", voucherDuration: "", fullPrice: "" });
  });
});

const [TABLE_FULL, TABLE_GRANT, TABLE_ACTUAL] = rate("A가1형", THIS_YEAR, "15") as [string, string, string];
const tableClient = startingIn(THIS_YEAR, { fullPrice: TABLE_FULL, grant: TABLE_GRANT, actualPrice: TABLE_ACTUAL });
const ownClient = startingIn(THIS_YEAR);
const BLANK_REASON = "아직 채워지지 않은 값이 있어요. 빈 칸을 입력하거나 본문을 고쳐 주세요";
const AMOUNT_REASON = "바우처 금액이 비어 있어요. 유형·기간·연도를 확인하거나 본문을 고쳐 주세요";
const moveTo = (year: number) => fill("startDate", `${year}-05-03`);
// A press on the button itself: a grey button and the browser's own checks hold it as they do for staff.
async function pressSend() {
  await act(async () => { fireEvent.click(sendButton()); });
  await settle();
}
// Anything that draws the form again lets it see a table that came in.
async function redraw() {
  await act(async () => { useMessageFormStore.getState().setEmployee2Name("다시"); });
  await settle();
}

describe("amounts after the service dates move to another year", () => {
  const moved = { startDate: `${NEXT_YEAR}-05-03` };
  async function pickOnNamed(client: Client) {
    mockClients = [client];
    await show("named");
    await pick(client);
  }
  beforeEach(() => {
    mockPriceRows = yearTable;
  });

  it("are the new year's when all three were the old year's table amounts", async () => {
    await pickOnNamed(tableClient);
    await moveTo(NEXT_YEAR);
    await send();

    expect(sentPayloads()).toEqual([
      customOf(tableClient, { ...moved, ...amountValues(rate("A가1형", NEXT_YEAR, "15")) }),
    ]);
  });

  it("are the new year's when the stored table amounts have commas", async () => {
    const [fullPrice, grant, actualPrice] = [TABLE_FULL, TABLE_GRANT, TABLE_ACTUAL].map(won);
    await pickOnNamed(startingIn(THIS_YEAR, { fullPrice, grant, actualPrice }));
    await moveTo(NEXT_YEAR);

    expect(storedAmounts()).toEqual(rate("A가1형", NEXT_YEAR, "15"));
  });

  it("are the new year's on the price tab too", async () => {
    await pickOnNamed(tableClient);
    await moveTo(NEXT_YEAR);
    await show("price");

    expect(bodyField()).toHaveValue(priceMessage(tableClient.name, "A가1형", "15", rate("A가1형", NEXT_YEAR, "15")));
  });

  it("stay as they are when she has her own, on both tabs", async () => {
    await pickOnNamed(ownClient);
    await moveTo(NEXT_YEAR);
    expect(bodyField()).toHaveValue(customOf(ownClient, moved).message);
    await show("price");

    expect(bodyField()).toHaveValue(priceMessage(ownClient.name, "A가1형", "15", HER_OWN));
    await show("named");
    await send();
    expect(sentPayloads()).toEqual([{ ...customOf(ownClient, moved), clientId: undefined }]);
  });

  it("stay all three when staff changed one by hand", async () => {
    await pickOnNamed(tableClient);
    await fill("grant", "123000");
    await moveTo(NEXT_YEAR);

    expect(storedAmounts()).toEqual([TABLE_FULL, "123000", TABLE_ACTUAL]);
  });

  it("stay as they are when she has only some of them", async () => {
    await pickOnNamed(startingIn(THIS_YEAR, { grant: null }));
    await moveTo(NEXT_YEAR);
    await show("price");

    expect(storedAmounts()).toEqual(["900000", "", "250000"]);
    expect(listed()).toEqual([]);
  });

  it.each([["table", tableClient], ["own", ownClient]] as const)("are restored for her %s amounts when the date moves back", async (_, client) => {
    await pickOnNamed(client);
    await moveTo(NEXT_YEAR);
    await moveTo(THIS_YEAR);

    expect(storedAmounts()).toEqual([client.fullPrice, client.grant, client.actualPrice]);
  });

  it("stay as they are for a type the table does not know", async () => {
    await pickOnNamed(startingIn(THIS_YEAR, { type: "Z가9형" }));
    await moveTo(NEXT_YEAR);

    expect(storedAmounts()).toEqual(HER_OWN);
  });

  it("are emptied when the new year has no table", async () => {
    await pickOnNamed(tableClient);
    await moveTo(THIS_YEAR + 5);

    expect(storedAmounts()).toEqual(["", "", ""]);
  });

  it("follow a changed type to its table, also after the date moved", async () => {
    await pickOnNamed(ownClient);
    await moveTo(NEXT_YEAR);
    await fill("voucherType", "B가1형");

    expect(storedAmounts()).toEqual(rate("B가1형", NEXT_YEAR, "15"));
  });

  it("are the old year's table amounts to compare with, also when the old year had none of its own", async () => {
    // Her year has no table, so the amounts staff saw were this year's.
    const client = startingIn(THIS_YEAR + 5, { fullPrice: TABLE_FULL, grant: TABLE_GRANT, actualPrice: TABLE_ACTUAL });
    mockVoucherYears = [THIS_YEAR - 1, THIS_YEAR, NEXT_YEAR];
    await pickOnNamed(client);
    await moveTo(NEXT_YEAR);

    expect(storedAmounts()).toEqual(rate("A가1형", NEXT_YEAR, "15"));
  });

  it.each([
    ["old", THIS_YEAR, "table", tableClient, rate("A가1형", NEXT_YEAR, "15")],
    ["old", THIS_YEAR, "own", ownClient, HER_OWN],
    ["new", NEXT_YEAR, "table", tableClient, rate("A가1형", NEXT_YEAR, "15")],
  ] as const)("are neither listed nor sent until the %s year's table is in (%i, her %s amounts)", async (_, late, __, client, amounts) => {
    await pickOnNamed(client);
    await waitFor(() => expect(listed()).toHaveLength(1));
    let arrived = false;
    mockPriceRows = (type, year) => (year === late && !arrived ? undefined : yearTable(type, year));
    await moveTo(NEXT_YEAR);

    expect(storedAmounts()).toEqual(["", "", ""]);
    expect(listed()).toEqual([]);
    await pressSend();
    expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
    arrived = true;
    await redraw();

    expect(storedAmounts()).toEqual(amounts);
    await send();
    expect(sentPayloads()).toEqual([customOf(client, { ...moved, ...amountValues([...amounts]) })]);
  });

  it("can be typed when the old year's table does not load", async () => {
    await pickOnNamed(ownClient);
    mockPriceRows = (type, year) => (year === THIS_YEAR ? undefined : yearTable(type, year));
    await moveTo(NEXT_YEAR);
    await pressSend();
    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();

    for (const [field, amount] of [["fullPrice", "111"], ["grant", "222"], ["actualPrice", "333"]] as const) {
      await fill(field, amount);
    }
    await send();
    expect(sentPayloads()).toEqual([customOf(ownClient, { ...moved, ...amountValues(["111", "222", "333"]) })]);
  });
});

describe("a text with an unfilled value", () => {
  beforeEach(() => {
    mockPriceRows = yearTable;
  });

  it("is neither listed nor sent, and send says why", async () => {
    await show("named");
    await typePhone(T1);
    await typeName("홍길동");

    expect(listed()).toEqual([]);
    expect(sendButton()).toBeEnabled();
    await pressSend();
    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();
    expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
  });

  it("asks for the amounts to be checked on the price tab", async () => {
    const client = startingIn(THIS_YEAR + 5, NOT_STORED);
    mockClients = [client];
    await show("price");
    await pick(client);

    expect(listed()).toEqual([]);
    await pressSend();
    expect(screen.getByText(AMOUNT_REASON)).toBeInTheDocument();
    expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
  });

  it("asks for the blank on the price tab when the amounts are there", async () => {
    mockClients = [ownClient];
    await show("price");
    await pick(ownClient);
    await editBody("{{빈칸}} 안내");
    await pressSend();

    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();
    expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
  });

  it("takes its person off the list, and back on once it is complete", async () => {
    mockClients = [ownClient, E];
    await show("price");
    await pick(E);
    await pick(ownClient);
    await waitFor(() => expect(listed()).toHaveLength(2));
    await choosePrice(1, /^B가-1형$/);

    expect(listed()).toEqual([`${E.name} · ${E.phone}`]);
    await choosePrice(2, /^10일$/);
    await send();
    expect(sentPayloads()).toEqual([
      priceOf(E, rate("A가1형", THIS_YEAR, "15")),
      priceOf(ownClient, rate("B가1형", THIS_YEAR, "10"), "B가1형", "10"),
    ]);
  });

  it("takes its person off a custom template's list when her amounts are emptied", async () => {
    mockClients = [ownClient];
    await show("named");
    await pick(ownClient);
    await waitFor(() => expect(listed()).toHaveLength(1));
    await fill("voucherDuration", "7");

    expect(listed()).toEqual([]);
  });

  it("leaves a listed person alone when it is another person's on her number", async () => {
    await show("named");
    await pick(CLIENT_B);
    await typePhone(T2);
    await typePhone(CLIENT_B.phone!);
    await typeName("새사람");

    expect(listed()).toEqual([`${CLIENT_B.name} · ${CLIENT_B.phone}`]);
    await pressSend();
    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();
    expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
  });

  it("does not move a listed person while the form catches up with a pick", async () => {
    mockClients = [CLIENT_B, CLIENT_C];
    await show("named");
    await pick(CLIENT_B);
    await pick(CLIENT_C);
    await typePhone(T2);
    await typeName("새사람");
    await pick(CLIENT_B);

    expect(listed()).toEqual([CLIENT_B, CLIENT_C].map((client) => `${client.name} · ${client.phone}`));
  });

  it("is not sent for either of two clients picked before the years arrived", async () => {
    const early = startingIn(THIS_YEAR + 2, { id: 704, name: "표나린", phone: "010-7000-0004", ...NOT_STORED });
    const later = startingIn(THIS_YEAR + 2, { id: 705, name: "차소담", phone: "010-7000-0005", ...NOT_STORED });
    mockClients = [early, later];
    await show("price");
    await pick(early);
    await pick(later);
    expect(listed()).toEqual([]);
    await yearsArrive([NEXT_YEAR]);
    await send();

    expect(sentPayloads()).toEqual([priceOf(later, rate("A가1형", NEXT_YEAR, "15"))]);
  });
});

const pill = (name: string, phone: string) => `${name} · ${phone}`;
const nothingSent = () => {
  expect(messageDeliveryApi.checkSmsDuplicate).not.toHaveBeenCalled();
  expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
};
async function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
}
// A typed person with her values in, on the list.
async function listTyped(tab: Tab) {
  await show(tab);
  await typePhone(T1);
  if (!searchesNumber(tab)) await typeName("홍길동");
  await chooseVoucher();
  await waitFor(() => expect(listed()).toEqual([pill(searchesNumber(tab) ? "" : "홍길동", T1).replace(/^ · /, "")]));
}
const typedOn = (tab: Tab) => (tab === "reminder"
  ? { receiver: T1, recipientName: "홍길동", clientId: undefined, message: "홍길동 리마인드" }
  : toTyped(tab, T1, searchesNumber(tab) ? "" : "홍길동"));
const clientOn = (tab: Tab) => (tab === "reminder"
  ? { receiver: CLIENT_C.phone!, recipientName: CLIENT_C.name, clientId: CLIENT_C.id, message: `${CLIENT_C.name} 리마인드` }
  : toClient(tab, CLIENT_C));

describe("a listed typed person while staff search for the next one", () => {
  it.each(["named", "price", "reminder"] as const)("stays listed while her name is erased letter by letter (%s)", async (tab) => {
    await listTyped(tab);
    const typed = typedOn(tab);
    await openSearch();
    for (const value of ["홍길", "홍", "", "최", "최다", "최다온"]) await typeInSearch(value);
    fireEvent.click(optionOf(CLIENT_C));
    await settle();
    await pressSend();

    expect(sentPayloads()).toEqual([typed, clientOn(tab)]);
  });

  it.each(["named", "price", "reminder"] as const)("stays listed after her name is cleared (%s)", async (tab) => {
    await listTyped(tab);
    const typed = typedOn(tab);
    await press("고객 이름 입력 지우기");
    await pick(CLIENT_C);
    await pressSend();

    expect(sentPayloads()).toEqual([typed, clientOn(tab)]);
  });

  it("is sent when send is pressed with her name cleared and nobody else there", async () => {
    await listTyped("named");
    const typed = typedOn("named");
    await press("고객 이름 입력 지우기");
    expect(sendButton()).toBeEnabled();
    await pressSend();

    expect(sentPayloads()).toEqual([typed]);
  });

  it("stays listed while another number is typed into the number search", async () => {
    await listTyped("unnamed");
    const typed = typedOn("unnamed");
    const digits = T1.replace(/-/g, "");
    await openSearch();
    for (const value of [digits.slice(0, 10), digits.slice(0, 3), "", "010", "0103333", CLIENT_C.phone!]) {
      await typeInSearch(value);
    }
    fireEvent.click(optionOf(CLIENT_C));
    await settle();
    await pressSend();

    expect(sentPayloads()).toEqual([typed, clientOn("unnamed")]);
  });

  // Leaving the picked client empties the boxes while her number is back in the search.
  it("stays listed when her number is typed again after a client was picked", async () => {
    await listTyped("unnamed");
    const typed = typedOn("unnamed");
    await pick(CLIENT_B);
    await openSearch();
    await typeInSearch(T1.replace(/-/g, ""));
    await typeInSearch(CLIENT_C.phone!);
    fireEvent.click(optionOf(CLIENT_C));
    await settle();
    await pressSend();

    expect(sentPayloads()).toEqual([typed, toClient("unnamed", CLIENT_B), clientOn("unnamed")]);
  });

  it("stays listed once when her number is typed again in the number search", async () => {
    await listTyped("unnamed");
    const typed = typedOn("unnamed");
    await openSearch();
    await typeInSearch("");
    await typeInSearch(T1.replace(/-/g, ""));
    await closeSearch();
    await chooseVoucher();
    await pressSend();

    expect(sentPayloads()).toEqual([typed]);
  });
});

describe("send with a person on screen who is not listed and whose text is unfinished", () => {
  beforeEach(() => {
    mockPriceRows = yearTable;
  });

  it("sends nothing to anyone, says why, and sends both once the blanks are filled", async () => {
    await show("named");
    await pick(CLIENT_B);
    await typePhone(T2);
    await typeName("새사람");

    expect(sendButton()).toBeEnabled();
    await pressSend();
    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();
    nothingSent();
    expect(listed()).toEqual([pill(CLIENT_B.name, CLIENT_B.phone!)]);

    await fillBlanks();
    expect(screen.queryByText(BLANK_REASON)).not.toBeInTheDocument();
    await pressSend();
    expect(sentPayloads()).toEqual([toClient("named", CLIENT_B), toTyped("named", T2, "새사람")]);
  });

  it("says the amounts are empty for a client picked after a complete one", async () => {
    mockClients = [E, startingIn(THIS_YEAR + 5, NOT_STORED)];
    await show("price");
    await pick(E);
    await pick(mockClients[1]!);

    await pressSend();
    expect(screen.getByText(AMOUNT_REASON)).toBeInTheDocument();
    nothingSent();
  });

  it.each([
    ["named", "산모님 성함을 입력하거나 기존 고객을 선택해 주세요"],
    ["price", "바우처 유형을 선택해 주세요"],
  ] as const)("shows the first reason in the alert (%s)", async (tab, reason) => {
    await show(tab);
    await typePhone(T1);
    if (tab === "price") await typeName("홍길동");

    await pressSend();
    expect(screen.getByText(reason)).toBeInTheDocument();
    nothingSent();
  });

  it("marks the name box when nobody is listed yet", async () => {
    await show("named");
    await typePhone(T1);
    await pressSend();

    expect(screen.getByText("산모님 성함을 입력해 주세요")).toBeInTheDocument();
  });

  it("leaves the button grey while the number is not complete", async () => {
    await show("named");
    await typePhone("010-12");
    await typeName("홍길동");

    expect(sendButton()).toBeDisabled();
  });

  it("sends nothing when the text loses a value while the duplicate dialog is open", async () => {
    jest.mocked(messageDeliveryApi.checkSmsDuplicate).mockResolvedValue({
      checkedAt: "2026-11-06T12:00:00.000Z", matchIds: [501], latestSentAt: "2026-11-06T11:30:00.000Z", payloadHash: "a".repeat(64),
    });
    await show("named");
    await typePhone(T1);
    await typeName("홍길동");
    await fillBlanks();
    await pressSend();
    const confirm = screen.getByRole("button", { name: "전송" });

    await editBody("{{빈칸}} 안내");
    fireEvent.click(confirm);
    await settle();

    expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument();
  });
});

describe("a press with boxes left empty", () => {
  beforeEach(() => {
    mockPriceRows = yearTable;
  });

  it("goes to the list once the person held back is emptied", async () => {
    await show("named");
    await pick(CLIENT_B);
    await typePhone(T2);
    await typeName("새사람");
    await pressSend();
    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();

    await press("고객 이름 입력 지우기");
    await typePhone("");
    await pressSend();
    expect(sentPayloads()).toEqual([toClient("named", CLIENT_B)]);
  });

  it("goes to the list once a picked client without amounts is cleared on the price tab", async () => {
    const lacking = startingIn(THIS_YEAR + 5, NOT_STORED);
    mockClients = [E, lacking];
    await show("price");
    await pick(E);
    await pick(lacking);
    await pressSend();
    nothingSent();

    await press("고객 선택 해제");
    // The form emptied her, so neither her name box nor her number box is marked.
    expect(fieldsAtFault()).toBe(0);
    await pressSend();
    expect(sentPayloads()).toEqual([priceOf(E, rate("A가1형", THIS_YEAR, "15"))]);
  });

  it("goes to the list once the number is cleared on a number tab", async () => {
    await show("unnamed");
    await pick(CLIENT_B);
    await typePhone(T2);
    await press("고객 연락처 입력 지우기");
    await pressSend();

    expect(sentPayloads()).toEqual([toClient("unnamed", CLIENT_B)]);
  });

  it("goes again to the one who was refused, after the other was accepted", async () => {
    const problem = createProblemDetails({ code: "VALIDATION_FAILED", requestId: "req", status: 422, outcome: "NOT_APPLIED" });
    jest.mocked(messageDeliveryApi.sendSms).mockRejectedValueOnce({ isAxiosError: true, response: { status: 422, data: problem } });
    await show("named");
    await pick(CLIENT_B);
    await pick(CLIENT_C);
    await pressSend();
    await waitFor(() => expect(listed()).toEqual([pill(CLIENT_B.name, CLIENT_B.phone!)]));

    await pressSend();
    expect(sentPayloads()).toEqual([CLIENT_B, CLIENT_C, CLIENT_B].map((client) => toClient("named", client)));
  });

  it("does not pass over a person who has a name and no number yet", async () => {
    await show("named");
    await pick(CLIENT_B);
    await typeName("새사람");
    await pressSend();

    nothingSent();
  });

  it("does not pass over a person who has a number and no name yet", async () => {
    await show("named");
    await pick(CLIENT_B);
    await typePhone(T2);
    await editBody("안내");
    await pressSend();

    nothingSent();
  });

  it.each(["service-feedback-link", "receipt-link"] as const)("leaves the browser's check on for the %s tab", async (tab) => {
    await show(tab);

    expect(sendButton().closest("form")).not.toHaveAttribute("novalidate");
  });

  it("sends a person whose text staff completed by hand while boxes are empty", async () => {
    await show("named");
    await typePhone(T1);
    await typeName("홍길동");
    await editBody("홍길동님 안내");
    await pressSend();

    expect(sentPayloads()).toEqual([{ receiver: T1, recipientName: "홍길동", clientId: undefined, message: "홍길동님 안내" }]);
  });

  it.each(["0", "11", "2.5"])("still stops a number the box does not take (%s)", async (wrong) => {
    const count = async (value: string) => {
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value } });
      await settle();
    };
    await show("counted");
    await typePhone(T1);
    await typeName("홍길동");
    await count(wrong);
    expect(listed()).toEqual([]);
    // The browser's own note on the box is what staff get, not a line about a blank.
    const noted = jest.fn();
    screen.getByRole("spinbutton").addEventListener("invalid", noted);
    await pressSend();
    expect(noted).toHaveBeenCalled();
    expect(screen.queryByText(BLANK_REASON)).not.toBeInTheDocument();
    nothingSent();

    await count("3");
    await pressSend();
    expect(sentPayloads()).toEqual([{ receiver: T1, recipientName: "홍길동", clientId: undefined, message: "홍길동 3회" }]);
  });
});

const HAND = "홍길동님 안내";
const byHand = (receiver: string, message: string = HAND, recipientName?: string) => (
  { receiver, recipientName, clientId: undefined, message }
);
const fieldsAtFault = () => document.querySelectorAll('[aria-invalid="true"]').length;

describe("a text written by hand over a sentence with a value missing", () => {
  const SENTENCE = "{{address}} {{birthday}}";

  it("does not go on to the next number", async () => {
    await show("printed");
    await typePhone(T1);
    await editBody(HAND);
    await pressSend();
    await typePhone(T2);

    expect(bodyField().value).toBe(SENTENCE);
    await pressSend();
    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();
    expect(sentPayloads()).toEqual([byHand(T1)]);
  });

  it("stays hers when a client was picked in between, and comes back with her", async () => {
    await show("printed");
    await typePhone(T1);
    await editBody(HAND);
    await pick(CLIENT_B);
    await typePhone(T2);

    expect(bodyField().value).toBe(SENTENCE);
    await pressSend();
    expect(screen.getByText(BLANK_REASON)).toBeInTheDocument();
    nothingSent();
    await typePhone(T1);
    expect(bodyField().value).toBe(HAND);
  });

  it("is anyone's when it was written before anyone was on screen", async () => {
    await show("printed");
    await editBody(HAND);
    await typePhone(T1);
    await typePhone(T2);
    await pressSend();

    expect(sentPayloads()).toEqual([byHand(T1), byHand(T2)]);
  });

  it("is kept when a name comes on screen after it was written for anyone", async () => {
    await show("silent");
    await editBody(HAND);
    await typeName("홍길동");

    expect(bodyField().value).toBe(HAND);
  });

  it("goes on to the next number when the sentence has nothing missing", async () => {
    await show("printed");
    await fill("address", "-");
    await fill("birthday", "-");
    await editBody(HAND);
    await typePhone(T1);
    await typePhone(T2);
    await pressSend();

    expect(sentPayloads()).toEqual([byHand(T1), byHand(T2)]);
  });

  it("goes on to the next name when the sentence has nothing missing", async () => {
    await show("silent");
    await fill("address", "-");
    await typeName("홍길동");
    await editBody(HAND);
    await typeName("김영희");

    expect(bodyField().value).toBe(HAND);
  });

  it("stays with the name it was written for while the number is typed", async () => {
    await show("silent");
    await typeName("홍길동");
    await editBody(HAND);
    await typeName("김영희");
    expect(bodyField().value).toBe("{{address}} 안내");
    await typeName("홍길동");
    await typePhone(T1);
    await pressSend();

    expect(sentPayloads()).toEqual([byHand(T1, HAND, "홍길동")]);
  });

  it("ignores a name the number tab does not show", async () => {
    await show("named");
    await typeName("홍길동");
    await show("printed");
    await editBody(HAND);
    await typePhone(T1);

    expect(bodyField().value).toBe(HAND);
  });

  it("ignores the number a link tab holds, which this tab does not show", async () => {
    await show("receipt-link");
    await pick(CLIENT_B);
    await show("printed");
    await editBody(HAND);
    await typePhone(T1);

    expect(bodyField().value).toBe(HAND);
  });
});

describe("send with others listed and a person half entered", () => {
  const NAME_MISSING = "산모님 성함을 입력해 주세요";

  it.each(["unnamed", "greeting"] as const)("sends nothing while her number is partial, and both once it is whole (%s)", async (tab) => {
    await show(tab);
    await pick(CLIENT_B);
    await typePhone("01044");
    if (tab === "unnamed") await fillBlanks();
    await pressSend();

    nothingSent();
    expect(screen.getByRole("combobox", { name: "휴대 전화번호" })).toHaveAttribute("aria-invalid", "true");
    await typePhone(T2);
    expect(fieldsAtFault()).toBe(0);
    await pressSend();
    expect(sentPayloads()).toEqual([toClient(tab, CLIENT_B), toTyped(tab, T2, "")]);
  });

  const printedFor = (receiver: string, recipientName: string, message: string, clientId?: number) => (
    { receiver, recipientName, clientId, message }
  );
  const listedB = () => printedFor(CLIENT_B.phone!, CLIENT_B.name, `${CLIENT_B.address} 안내`, CLIENT_B.id);

  it("sends nothing while her name is missing from a finished text, and both once it is there", async () => {
    await show("silent");
    await pick(CLIENT_B);
    await typePhone(T2);
    await fill("address", "-");
    await pressSend();

    nothingSent();
    expect(screen.getByText(NAME_MISSING)).toBeInTheDocument();
    await typeName("새사람");
    expect(screen.queryByText(NAME_MISSING)).not.toBeInTheDocument();
    await pressSend();
    expect(sentPayloads()).toEqual([listedB(), printedFor(T2, "새사람", "- 안내")]);
  });

  it("says why also while her boxes are empty", async () => {
    await show("silent");
    await pick(CLIENT_B);
    await typePhone(T2);
    await editBody("안내");
    await pressSend();

    nothingSent();
    expect(screen.getByText(NAME_MISSING)).toBeInTheDocument();
  });

  it("drops the field messages once she is emptied, and sends the list", async () => {
    await show("named");
    await pick(CLIENT_B);
    await typePhone(T2);
    await fillBlanks();
    await pressSend();
    await typePhone("");

    expect(screen.queryByText(NAME_MISSING)).not.toBeInTheDocument();
    await pressSend();
    expect(sentPayloads()).toEqual([toClient("named", CLIENT_B)]);
  });

  it("is not set off by letters typed in the number search", async () => {
    await show("unnamed");
    await pick(CLIENT_B);
    await typePhone("홍길동");
    await pressSend();

    expect(sentPayloads()).toEqual([toClient("unnamed", CLIENT_B)]);
  });

  it("is not a listed person whose name was erased", async () => {
    await show("named");
    await pick(CLIENT_B);
    await typePhone(T1);
    await typeName("홍길동");
    await fillBlanks();
    await press("고객 이름 입력 지우기");
    await pressSend();

    expect(sentPayloads()).toEqual([toClient("named", CLIENT_B), toTyped("named", T1, "홍길동")]);
  });

  it("leaves a gap other than the name or number to the browser's check", async () => {
    mockPriceRows = yearTable;
    mockClients = [E];
    await show("price");
    await pick(E);
    await typePhone(T1);
    await typeName("홍길동");
    await editBody(HAND);
    await pressSend();

    nothingSent();
    expect(screen.queryByText("바우처 유형을 선택해 주세요")).not.toBeInTheDocument();
  });
});

describe("a number her box does not take", () => {
  const count = async (value: string) => {
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value } });
    await settle();
  };
  const counted = (client: Client, times: string) => (
    { receiver: client.phone!, recipientName: client.name, clientId: client.id, message: `${client.name} ${times}회` }
  );

  beforeEach(() => show("counted"));

  it("is not kept in a listed text after she is cleared", async () => {
    await pick(CLIENT_B);
    await count("11");
    expect(listed()).toEqual([]);
    await pressSend();
    await press("고객 선택 해제");
    await count("");
    await pressSend();

    nothingSent();
  });

  it("is not sent for the one it was typed for after another is picked", async () => {
    await typePhone(T1);
    await typeName("홍길동");
    await count("11");
    await pick(CLIENT_B);
    await count("3");
    await pressSend();

    expect(sentPayloads()).toEqual([counted(CLIENT_B, "3")]);
  });

  it("takes her off the list until it is corrected, and she returns to her place", async () => {
    await pick(CLIENT_B);
    await count("3");
    await pick(CLIENT_C);
    await pick(CLIENT_B);
    await count("11");

    expect(listed()).toEqual([pill(CLIENT_C.name, CLIENT_C.phone!)]);
    await count("5");
    await pressSend();
    expect(sentPayloads()).toEqual([counted(CLIENT_B, "5"), counted(CLIENT_C, "3")]);
  });

  // Staff enter the number and leave the box, which is when the browser's own check reads it as it stands.
  const enter = async (value: string) => {
    const box = screen.getByRole("spinbutton");
    await act(async () => { box.focus(); });
    await count(value);
    await act(async () => { box.blur(); });
    await settle();
  };
  const typed = (times: string) => (
    { receiver: T1, recipientName: "홍길동", clientId: undefined, message: `홍길동 ${times}회` }
  );

  it.each(["unlimited", "capped"] as const)("takes a decimal in a box without a minimum (%s)", async (tab) => {
    await show(tab);
    await typePhone(T1);
    await typeName("홍길동");
    await enter("2.5");

    expect(listed()).toEqual([pill("홍길동", T1)]);
    await pressSend();
    expect(sentPayloads()).toEqual([typed("2.5")]);
  });

  it.each([["counted", "2.5"], ["capped", "11"]] as const)("still refuses a number outside the limits (%s %s)", async (tab, times) => {
    await show(tab);
    await typePhone(T1);
    await typeName("홍길동");
    await enter(times);

    expect(listed()).toEqual([]);
    await pressSend();
    nothingSent();
  });

  it("does not touch a number typed in a text box", async () => {
    await show("named");
    await typePhone(T1);
    await typeName("홍길동");
    await fillBlanks();
    await fill("address", "2.5");

    await waitFor(() => expect(listed()).toHaveLength(1));
  });
});

describe("the place of a person taken off for an unfinished text", () => {
  const B = pill(CLIENT_B.name, CLIENT_B.phone!);
  const C = pill(CLIENT_C.name, CLIENT_C.phone!);
  const D = pill(CLIENT_D.name, "010-2222-3333");
  // Her values are emptied, which takes her off the list.
  async function takeOff(client: Client) {
    await pick(client);
    await fill("address", "");
    expect(listed()).not.toContain(pill(client.name, client.phone!));
  }
  beforeEach(async () => {
    await show("named");
    await pick(CLIENT_B);
    await pick(CLIENT_C);
  });

  it("is hers again once the text is complete", async () => {
    await takeOff(CLIENT_B);
    await pick(CLIENT_B);

    await waitFor(() => expect(listed()).toEqual([B, C]));
  });

  it("is kept when two are taken off and the first returns first", async () => {
    await pick(CLIENT_D);
    await takeOff(CLIENT_B);
    await takeOff(CLIENT_C);
    await pick(CLIENT_B);
    await waitFor(() => expect(listed()).toEqual([B, D]));
    await pick(CLIENT_C);

    await waitFor(() => expect(listed()).toEqual([B, C, D]));
  });

  it("is forgotten when staff remove her", async () => {
    await takeOff(CLIENT_B);
    await pick(CLIENT_B);
    await waitFor(() => expect(listed()).toEqual([B, C]));
    fireEvent.click(screen.getAllByRole("button", { name: "수신자 제거" })[0]!);
    await settle();
    await pick(CLIENT_B);

    await waitFor(() => expect(listed()).toEqual([C, B]));
  });

  it("is forgotten once the list has been sent", async () => {
    await takeOff(CLIENT_B);
    await pick(CLIENT_B);
    await waitFor(() => expect(listed()).toEqual([B, C]));
    await pressSend();
    await waitFor(() => expect(listed()).toEqual([]));
    await pick(CLIENT_C);
    await pick(CLIENT_B);

    await waitFor(() => expect(listed()).toEqual([C, B]));
  });
});

describe("a text that is empty or too long", () => {
  const EMPTY_REASON = "메시지 본문을 입력해 주세요";
  const LONG_REASON = `본문은 최대 ${MAX_BODY_LENGTH}자까지 입력할 수 있어요`;
  const LONG = "가".repeat(MAX_BODY_LENGTH);
  const B = pill(CLIENT_B.name, CLIENT_B.phone!);
  const C = pill(CLIENT_C.name, CLIENT_C.phone!);
  const printed = (client: Client, message = `${client.address} 안내`) => (
    { receiver: client.phone!, recipientName: client.name, clientId: client.id, message }
  );
  const typed = (message: string) => ({ receiver: T2, recipientName: "새사람", clientId: undefined, message });
  async function typeNewPerson() {
    await typePhone(T2);
    await typeName("새사람");
  }

  it.each(["silent", "named"] as const)("sends nothing and says why while a new person's text is empty (%s)", async (tab) => {
    await show(tab);
    await pick(CLIENT_B);
    await typeNewPerson();
    await editBody("");
    await pressSend();

    nothingSent();
    expect(screen.getByText(EMPTY_REASON)).toBeInTheDocument();
    await editBody("새 글");
    expect(screen.queryByText(EMPTY_REASON)).not.toBeInTheDocument();
    await pressSend();
    expect(sentPayloads()).toEqual([tab === "silent" ? printed(CLIENT_B) : toClient(tab, CLIENT_B), typed("새 글")]);
  });

  it("sends nothing and says why while a new person's text is too long", async () => {
    await show("silent");
    await pick(CLIENT_B);
    await typeNewPerson();
    await fill("address", LONG);
    await pressSend();

    nothingSent();
    expect(screen.getByText(LONG_REASON)).toBeInTheDocument();
    await fill("address", "-");
    await pressSend();
    expect(sentPayloads()).toEqual([printed(CLIENT_B), typed("- 안내")]);
  });

  // The emptied sentence "홍길동 리마인드" is shown again to a namesake, and no box of hers is empty.
  it("sends nobody else while a new person with no empty box has an empty text", async () => {
    await show("reminder");
    await pick(CLIENT_B);
    await typePhone(T1);
    await typeName("홍길동");
    await editBody("");
    await typePhone(T2);
    await pressSend();

    nothingSent();
    expect(screen.getByText(EMPTY_REASON)).toBeInTheDocument();
    expect(listed()).toEqual([B]);
  });

  it("takes a listed person off when her text is emptied, and gives back her place with the new one", async () => {
    await show("silent");
    await pick(CLIENT_B);
    await pick(CLIENT_C);
    await pick(CLIENT_B);
    await editBody("");

    expect(listed()).toEqual([C]);
    await pressSend();
    nothingSent();
    expect(screen.getByText(EMPTY_REASON)).toBeInTheDocument();
    await editBody("새 글");
    expect(listed()).toEqual([B, C]);
    await pressSend();
    expect(sentPayloads()).toEqual([printed(CLIENT_B, "새 글"), printed(CLIENT_C)]);
  });

  it("takes a listed person off when her text is made too long", async () => {
    await show("silent");
    await pick(CLIENT_B);
    await pick(CLIENT_C);
    await fill("address", LONG);

    expect(listed()).toEqual([B]);
    await pressSend();
    nothingSent();
    expect(screen.getByText(LONG_REASON)).toBeInTheDocument();
  });

  it("does not send a typed person's earlier text once it is emptied", async () => {
    await show("reminder");
    await pick(CLIENT_B);
    await typePhone(T1);
    await typeName("홍길동");
    await waitFor(() => expect(listed()).toEqual([B, pill("홍길동", T1)]));
    await editBody("");

    expect(listed()).toEqual([B]);
    await pressSend();
    nothingSent();
    expect(screen.getByText(EMPTY_REASON)).toBeInTheDocument();
  });

  it("says why with nobody listed, and sends nothing", async () => {
    await show("silent");
    await typeNewPerson();
    await editBody("");
    await pressSend();

    nothingSent();
    expect(screen.getByText(EMPTY_REASON)).toBeInTheDocument();
  });

  it("keeps the list while the template is loading", async () => {
    const form = (templateReady: boolean) => (
      <QueryClientProvider client={queryClient}>
        <TemplateSendForm
          templateId="builtin:greeting"
          templateName="안내"
          message={templateReady ? "안녕하세요." : ""}
          branchId="branch-a"
          templateReady={templateReady}
          requiresRecipientName={false}
        />
      </QueryClientProvider>
    );
    view = render(form(true));
    await act(async () => { useMessageFormStore.getState().setPhone(T1); });
    await settle();
    expect(listed()).toEqual([T1]);

    view.rerender(form(false));
    await settle();

    expect(listed()).toEqual([T1]);
    expect(sendButton()).toBeDisabled();
    view.rerender(form(true));
    await settle();
    await pressSend();
    expect(sentPayloads()).toEqual([{ receiver: T1, recipientName: undefined, clientId: undefined, message: "안녕하세요." }]);
  });

  it("holds nobody on arriving at another tab", async () => {
    await listTyped("reminder");
    await show("contract-reminder");

    expect(screen.queryByText(EMPTY_REASON)).not.toBeInTheDocument();
    await pressSend();
    expect(sentPayloads()).toEqual([{ receiver: T1, recipientName: "홍길동", clientId: undefined, message: "홍길동 계약서" }]);
  });
});
