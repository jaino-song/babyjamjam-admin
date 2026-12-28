/**
 * The message tabs share the recipient fields. A client picked, typed over or
 * cleared on a link tab must not leave another person's number or details for
 * the next message a template tab sends.
 */
import { randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import type { Client } from "@/lib/client/types";
import type { MessageTemplate } from "@/lib/template/types";
import { eformsignApi, messageDeliveryApi } from "@/services/api";
import { useMessageFormStore } from "@/stores/message-form-store";

import { CustomTemplateForm } from "../custom-template-form";
import type { TemplateMessageFormLayout } from "../form-components/TemplateMessageFormLayout";
import { ServiceRecordLinkMessageForm } from "../ServiceRecordLinkMessageForm";
import { TemplateSendForm } from "../TemplateSendForm";

let mockClients: Client[] = [];

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => ({ data: mockClients, isLoading: false }),
}));
jest.mock("@/components/app/clients/ClientFormDialog", () => ({ ClientFormDialog: () => null }));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({ onChange, manualValue }: { onChange: (id: number, employee: unknown) => void; manualValue?: string }) => (
    <button type="button" onClick={() => onChange(30, { id: 30, name: "홍제공", phone: "010-7777-3333" })}>
      {manualValue || "관리사 선택"}
    </button>
  ),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplate: () => ({
    data: { content: "{{employeeName}} {{clientName}} {{name}} {{serviceRecordUrl}} {{receiptUrl}}" },
    isError: false,
    isFetching: false,
    isLoading: false,
  }),
}));
jest.mock("@/services/api", () => ({
  messageDeliveryApi: { sendSms: jest.fn(), checkSmsDuplicate: jest.fn() },
  settingsApi: { getMessageAutomationPolicies: jest.fn(async () => ({ data: {} })) },
  eformsignApi: { prepareReceiptLink: jest.fn(), sendReceiptLink: jest.fn() },
}));
jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: { getClientOverview: jest.fn(), prepareLink: jest.fn(), sendLink: jest.fn() },
}));

const CLIENT_A: Client = {
  id: 601, name: "김민지", birthday: "1991-01-11", dueDate: null, birthDate: null, address: "인천시 남동구",
  phone: "010-1111-2222", primaryEmployee: null, secondaryEmployee: null,
  type: "B가2형", duration: 10, fullPrice: "1000000", grant: "700000", actualPrice: "300000",
  startDate: "2027-03-02", endDate: "2027-03-15", careCenter: false, voucherClient: true, breastPump: false,
  serviceStatus: null, bookingConfirmedAt: null, eDocId: null, areaId: "남동", hasSigned: false, documentStatus: null,
};
const CLIENT_B: Client = {
  ...CLIENT_A, id: 603, name: "정하늘", birthday: "1993-03-13", address: "인천시 연수구", phone: "010-5555-6666",
  type: "A가1형", duration: 15, fullPrice: "900000", grant: "600000", actualPrice: "250000",
  startDate: "2027-05-03", endDate: "2027-05-21", areaId: "연수",
};
const CLIENT_WITHOUT_PHONE: Client = { ...CLIENT_B, id: 605, name: "한소리", phone: null };
const CLIENT_C: Client = {
  ...CLIENT_A, id: 607, name: "최다온", birthday: "1995-05-15", address: "인천시 부평구", phone: "010-3333-4444",
  type: "C가1형", duration: 20, fullPrice: "800000", grant: "500000", actualPrice: "200000",
  startDate: "2027-07-05", endDate: "2027-07-30", areaId: "부평",
};
const TYPED_PHONE = "010-9999-8888";

// Every client field a template can print.
const PRINTED = [
  "name", "address", "birthday", "startDate", "endDate", "fullPrice", "grant", "actualPrice", "voucherType", "voucherDuration", "area",
];
const template: MessageTemplate = {
  id: "t1", name: "안내", content: PRINTED.map((key) => `{{${key}}}`).join("|"),
  variables: [...PRINTED, "phone"].map((key) => ({ key, label: key, type: "text", required: false })),
} as MessageTemplate;
const messageFor = (client: Client, name = client.name) => [
  name, client.address, client.birthday, client.startDate, client.endDate, client.fullPrice, client.grant,
  client.actualPrice, client.type, String(client.duration), client.areaId,
].join("|");
// The details template for a recipient with no details: a value that is empty keeps its placeholder.
const messageWithoutDetails = (name: string) => [name, ...PRINTED.slice(1).map((key) => `{{${key}}}`)].join("|");
// A template tab that prints only the name, so it can be sent with no client details.
const nameOnlyTemplate: MessageTemplate = {
  id: "t2", name: "인사", content: "{{name}}님, 안녕하세요.",
  variables: ["name", "phone"].map((key) => ({ key, label: key, type: "text", required: false })),
} as MessageTemplate;
const greetingTo = (name: string) => `${name}님, 안녕하세요.`;
// What the details template would print besides the name.
const printedDetails = () => {
  const state = useMessageFormStore.getState();
  return [
    state.address, state.birthday, state.startDate, state.endDate, state.fullPrice, state.grant,
    state.actualPrice, state.voucherType, state.voucherDuration, state.area,
  ].join("");
};

type Tab = "template" | "name-only" | "service-feedback-link" | "receipt-link";

// One message tab as the messages page mounts it: each tab gets its own send form.
function MessageTab({ tab }: { tab: Tab }) {
  const [message, setMessage] = useState("");
  const renderLayout: TemplateMessageFormLayout = ({
    fields, deliveryMode, requiresRecipientName, serviceRecordLinkPreparation, receiptLinkPreparation, templateReady,
  }) => (
    <TemplateSendForm
      templateId={tab}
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
  );
  if (tab === "template" || tab === "name-only") {
    return (
      <CustomTemplateForm
        template={tab === "template" ? template : nameOnlyTemplate}
        renderLayout={renderLayout}
        onPreviewMessageChange={setMessage}
      />
    );
  }
  return <ServiceRecordLinkMessageForm mode={tab} renderLayout={renderLayout} onPreviewMessageChange={setMessage} />;
}

let queryClient: QueryClient;
let view: ReturnType<typeof render> | null = null;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

async function openTab(tab: Tab) {
  view?.unmount();
  view = render(<QueryClientProvider client={queryClient}><MessageTab key={tab} tab={tab} /></QueryClientProvider>);
  await settle();
}

const picker = () => screen.getByRole("combobox", { name: "산모님 성함" });
const phoneField = () => screen.getByRole("textbox", { name: /^휴대 전화번호/ });
const sendButton = () => screen.getByRole("button", { name: /즉시 발송/ });

function typeName(value: string) {
  fireEvent.click(picker());
  fireEvent.change(screen.getByRole("combobox", { name: "산모님 성함 검색" }), { target: { value } });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "산모님 성함 검색" }), { key: "Escape" });
}

// Searches by name and chooses the client from the list, as staff do.
async function pick(client: Client) {
  fireEvent.click(picker());
  fireEvent.change(screen.getByRole("combobox", { name: "산모님 성함 검색" }), { target: { value: client.name } });
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(client.name) }));
  await settle();
}

const CLEAR_LABEL = /고객 선택 해제|고객 이름 입력 지우기/;
const clearPick = () => fireEvent.click(screen.getByRole("button", { name: CLEAR_LABEL }));
const typePhone = (value: string) => fireEvent.change(phoneField(), { target: { value } });

async function send() {
  await waitFor(() => expect(sendButton()).toBeEnabled());
  await act(async () => { fireEvent.click(sendButton()); });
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
  Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID });
});
afterAll(() => {
  globalThis.TextDecoder = originalTextDecoder;
  Reflect.deleteProperty(globalThis.crypto, "randomUUID");
});

beforeEach(() => {
  jest.clearAllMocks();
  document.cookie = "selected_branch_id=branch-a; path=/";
  mockClients = [CLIENT_A, CLIENT_B, CLIENT_C, CLIENT_WITHOUT_PHONE];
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
  jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue({
    data: {
      assignments: [{
        scheduleId: 11, startDate: "2027-05-03T00:00:00.000Z", replaced: false,
        employee: { id: 30, name: "홍제공", phone: "010-7777-3333" },
      }],
    },
  } as never);
  jest.mocked(serviceRecordsApi.prepareLink).mockResolvedValue({
    data: { serviceRecordUrl: "https://mobile.test/service-record/efl_1", preparedLinkToken: "efl_1", expiresAt: "2027-07-20T00:00:00.000Z" },
  } as never);
  jest.mocked(serviceRecordsApi.sendLink).mockResolvedValue({ data: { status: "sent" } } as never);
  jest.mocked(eformsignApi.prepareReceiptLink).mockImplementation(async (clientId) => receiptOf(clientId));
  jest.mocked(eformsignApi.sendReceiptLink).mockResolvedValue({} as never);
});
afterEach(() => {
  view?.unmount();
  view = null;
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

function receiptOf(clientId: number) {
  const client = mockClients.find(({ id }) => id === clientId)!;
  return {
    clientId, clientName: client.name, recipientPhone: (client.phone ?? "").replace(/-/g, ""),
    documentId: `doc-${clientId}`, receiptUrl: `https://mobile.test/receipt/${clientId}`, expiresAt: "2027-07-20T00:00:00.000Z",
  };
}

// A link tab picks who the link is about, not who a message goes to. Whatever the
// message fields held before it, a template tab must then behave as if they had been empty.
const NEW_PHONE = "010-4444-2222";
const EARLIER = [
  "nothing",
  "a client picked on a template tab",
  "a typed number",
  // The details of the picked client stay, with no client selected any more.
  "a number typed over a picked client",
] as const;
type Earlier = (typeof EARLIER)[number];

async function fillEarlier(earlier: Earlier) {
  if (earlier === "a client picked on a template tab") {
    await openTab("template");
    await pick(CLIENT_A);
  } else if (earlier === "a typed number") {
    await openTab("name-only");
    typeName("새고객");
    typePhone(TYPED_PHONE);
    await settle();
  } else if (earlier === "a number typed over a picked client") {
    await openTab("template");
    await pick(CLIENT_A);
    typePhone(TYPED_PHONE);
    await settle();
  }
}

const LINK_ACTIONS = {
  "B is picked": () => pick(CLIENT_B),
  "another name is typed": async () => typeName("다른산모"),
  "the client is cleared": async () => {
    // With nothing shown there is nothing to clear until a client is picked.
    if (!screen.queryByRole("button", { name: CLEAR_LABEL })) await pick(CLIENT_B);
    clearPick();
  },
};

const greeting = (receiver: string, recipientName: string) => (
  { receiver, recipientName, clientId: undefined, message: greetingTo(recipientName) }
);
const pickedC = { receiver: CLIENT_C.phone, recipientName: CLIENT_C.name, clientId: CLIENT_C.id, message: messageFor(CLIENT_C) };

const NEXT_STEPS = {
  "nothing else is done": { tab: "name-only", act: async () => undefined },
  "C is searched and picked": { tab: "template", act: () => pick(CLIENT_C) },
  "a new name is typed": { tab: "name-only", act: async () => typeName("새이름") },
  "a number is typed": { tab: "name-only", act: async () => typePhone(NEW_PHONE) },
} as const;

type Expected = Record<keyof typeof NEXT_STEPS, object[]>;
const NAME_WITHOUT_PHONE = (name: string): Expected => ({
  "nothing else is done": [],
  "C is searched and picked": [pickedC],
  "a new name is typed": [],
  "a number is typed": [greeting(NEW_PHONE, name)],
});
const EMPTY_FIELDS: Expected = {
  "nothing else is done": [],
  "C is searched and picked": [pickedC],
  "a new name is typed": [],
  "a number is typed": [],
};
// The receipt tab shows B's number and keeps it, so a template tab queues it. Typing over
// the name there relabels that number: the template tab's own behaviour, left as it was.
const RECEIPT_PICK: Expected = {
  "nothing else is done": [greeting(CLIENT_B.phone!, CLIENT_B.name)],
  "C is searched and picked": [
    { receiver: CLIENT_B.phone, recipientName: CLIENT_C.name, clientId: undefined, message: messageWithoutDetails(CLIENT_C.name) },
    pickedC,
  ],
  "a new name is typed": [greeting(CLIENT_B.phone!, "새이름")],
  "a number is typed": [greeting(CLIENT_B.phone!, CLIENT_B.name), greeting(NEW_PHONE, CLIENT_B.name)],
};

const LINK_ORDERS = [
  { linkTab: "service-feedback-link", action: "B is picked", expected: NAME_WITHOUT_PHONE(CLIENT_B.name) },
  { linkTab: "service-feedback-link", action: "another name is typed", expected: NAME_WITHOUT_PHONE("다른산모") },
  { linkTab: "service-feedback-link", action: "the client is cleared", expected: EMPTY_FIELDS },
  { linkTab: "receipt-link", action: "B is picked", expected: RECEIPT_PICK },
  { linkTab: "receipt-link", action: "the client is cleared", expected: EMPTY_FIELDS },
] as const;

describe.each(LINK_ORDERS)("after $action on the $linkTab tab", ({ linkTab, action, expected }) => {
  describe.each(Object.keys(NEXT_STEPS) as (keyof typeof NEXT_STEPS)[])("when %s on a template tab", (step) => {
    it.each(EARLIER)("sends the same, with %s before", async (earlier) => {
      await fillEarlier(earlier);
      await openTab(linkTab);
      await LINK_ACTIONS[action]();
      await openTab(NEXT_STEPS[step].tab);
      expect(printedDetails()).toBe("");

      await NEXT_STEPS[step].act();
      if (expected[step].length > 0) await send();
      else {
        await settle();
        expect(sendButton()).toBeDisabled();
      }

      expect(sentPayloads()).toEqual(expected[step]);
    });
  });
});

describe("what a link tab leaves in the message fields", () => {
  it("is no phone for a client without one, whatever was typed before", async () => {
    await fillEarlier("a typed number");
    await openTab("receipt-link");
    await pick(CLIENT_WITHOUT_PHONE);

    expect(useMessageFormStore.getState()).toMatchObject({ name: CLIENT_WITHOUT_PHONE.name, phone: "" });
  });

  it.each(["service-feedback-link", "receipt-link"] as const)("is nothing of a client after the %s link is sent", async (linkTab) => {
    await fillEarlier("a client picked on a template tab");
    await openTab(linkTab);
    if (linkTab === "service-feedback-link") fireEvent.click(screen.getByRole("button", { name: "관리사 선택" }));
    await pick(CLIENT_B);
    await send();
    await openTab("template");

    expect(phoneField()).toHaveValue("");
    expect(printedDetails()).toBe("");
    await openTab("name-only");
    typeName("새고객");
    typePhone(TYPED_PHONE);
    await send();
    expect(sentPayloads()).toEqual([greeting(TYPED_PHONE, "새고객")]);
  });
});

describe("another name typed on the service-record link tab", () => {
  it("leaves no number or details of the client picked earlier, and keeps the caregiver", async () => {
    await openTab("template");
    await pick(CLIENT_A);
    await openTab("service-feedback-link");
    fireEvent.click(screen.getByRole("button", { name: "관리사 선택" }));
    typeName("다");
    typeName("다른산모");
    expect(useMessageFormStore.getState()).toMatchObject({
      clientId: null, name: "다른산모", phone: "", employeeId: 30, employeeName: "홍제공", employeePhone: "010-7777-3333",
    });
    await openTab("template");

    expect(phoneField()).toHaveValue("");
    expect(printedDetails()).toBe("");
    await openTab("name-only");
    typePhone(TYPED_PHONE);
    await send();

    expect(sentPayloads()).toEqual([
      { receiver: TYPED_PHONE, recipientName: "다른산모", clientId: undefined, message: greetingTo("다른산모") },
    ]);
  });
});

describe("what stays as it was", () => {
  it("sends every recipient staff queued on one template tab", async () => {
    await openTab("name-only");
    typeName("새고객");
    typePhone(TYPED_PHONE);
    await settle();
    typePhone("010-2222-3333");
    typeName("다음고객");
    await settle();

    await send();

    expect(sentPayloads().map(({ receiver, recipientName }) => [receiver, recipientName])).toEqual([
      [TYPED_PHONE, "새고객"],
      ["010-2222-3333", "다음고객"],
    ]);
  });

  it("sends the caregiver's link to the caregiver", async () => {
    await openTab("service-feedback-link");
    fireEvent.click(screen.getByRole("button", { name: "관리사 선택" }));
    await pick(CLIENT_B);

    await send();

    expect(serviceRecordsApi.prepareLink).toHaveBeenLastCalledWith(11, { recipientPhone: "01077773333" });
    expect(serviceRecordsApi.sendLink).toHaveBeenCalledWith(11, { preparedLinkToken: "efl_1", recipientPhone: "01077773333" });
    expect(messageDeliveryApi.sendSms).not.toHaveBeenCalled();
  });

  it("sends the receipt link to the picked client", async () => {
    await openTab("receipt-link");
    await pick(CLIENT_B);

    await send();

    expect(eformsignApi.sendReceiptLink).toHaveBeenCalledWith("doc-603", { clientId: 603, recipientPhone: "01055556666" });
  });

  // The receipt link preparation answers with a name and a phone of its own.
  it.each(["the receipt tab", "a template tab"] as const)(
    "keeps a newer pick on %s when the receipt answer of an earlier client arrives late",
    async (newerPickTab) => {
      let answer = () => {};
      jest.mocked(eformsignApi.prepareReceiptLink).mockImplementationOnce((clientId) => new Promise((resolve) => {
        answer = () => resolve(receiptOf(clientId));
      }));
      await openTab("receipt-link");
      await pick(CLIENT_A);
      if (newerPickTab === "a template tab") await openTab("template");
      else clearPick();
      await pick(CLIENT_B);

      await act(async () => answer());
      await settle();

      expect(useMessageFormStore.getState()).toMatchObject({ clientId: 603, name: CLIENT_B.name });
      expect(useMessageFormStore.getState().phone.replace(/-/g, "")).toBe("01055556666");
    },
  );
});
