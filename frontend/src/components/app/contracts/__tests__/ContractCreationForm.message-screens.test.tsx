/**
 * The contract draft and the message screens keep their fields apart. Nothing
 * done on a message screen changes a contract draft, and nothing of a contract
 * draft shows on a message screen.
 */
import { randomUUID } from "node:crypto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

import { CustomTemplateForm } from "@/components/app/messages/forms/custom-template-form";
import { PriceInfoMessageForm } from "@/components/app/messages/forms/PriceInfoMessageForm";
import { ServiceRecordLinkMessageForm } from "@/components/app/messages/forms/ServiceRecordLinkMessageForm";
import { TemplateSendForm } from "@/components/app/messages/forms/TemplateSendForm";
import { ThanksMessageForm } from "@/components/app/messages/forms/ThanksMessageForm";
import type { Client } from "@/lib/client/types";
import type { MessageTemplate } from "@/lib/template/types";
import { messageDeliveryApi } from "@/services/api";
import { useFormStore } from "@/stores/form-store";
import { useMessageFormStore } from "@/stores/message-form-store";
import { ContractCreationForm } from "../ContractCreationForm";

const mockGet = jest.fn();
const mockEnqueueMutateAsync = jest.fn();
let mockLoadedClients: Client[] = [];

jest.mock("@/lib/api/client", () => ({ api: { get: (...args: unknown[]) => mockGet(...args) } }));
jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: jest.requireActual("@/hooks/useVoucherData").useVoucherPriceInfos,
  useVoucherYears: () => ({ data: [2026, 2027], isLoading: false }),
  useBankAccountInfos: () => ({ data: [] }),
  useAvailableClientAreas: () => ({ data: [] }),
  useAreaTemplates: () => ({
    data: [{ id: "area-template-1", areaId: "인천", templateId: "template-1", templateName: "인천 산모 계약서" }],
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/features/system-templates/hooks", () => ({
  useSystemTemplate: () => ({ data: undefined, isError: false, isFetching: false, isLoading: false }),
}));
jest.mock("@/components/app/messages/forms/form-components/useServiceRecordPreparation", () => ({
  useServiceRecordPreparation: () => ({
    preparation: null, phone: "", locked: false, pending: false, hasError: false, eligible: [], clearSelection: jest.fn(),
  }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
// Shows what each screen holds: the typed value and the picked id of every field.
jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: ({ label, value, manualValue, onChange, onManualValueChange }: {
    label?: string;
    value?: number | null;
    manualValue?: string;
    onChange: (id: number | null, client: unknown) => void;
    onManualValueChange?: (value: string) => void;
  }) => (
    <div>
      {onManualValueChange ? (
        <input aria-label={`입력 ${label}`} value={manualValue ?? ""} onChange={(event) => onManualValueChange(event.target.value)} />
      ) : null}
      <output data-testid="picked-client">{value ?? ""}</output>
      {mockLoadedClients.map((client) => (
        <button key={client.id} type="button" onClick={() => onChange(client.id, client)}>
          {`고객 선택 ${client.id}`}
        </button>
      ))}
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
  messageDeliveryApi: { sendSms: jest.fn(), checkSmsDuplicate: jest.fn() },
  settingsApi: { getMessageAutomationPolicies: jest.fn(async () => ({ data: {} })) },
  eformsignApi: {
    enqueueDocumentCreation: (...args: unknown[]) => mockEnqueueMutateAsync(...args),
    prepareReceiptLink: jest.fn(() => new Promise(() => {})),
    dispatchHeadless: jest.fn(),
    generateDocument: jest.fn(),
    createDocRecord: jest.fn().mockResolvedValue({}),
    adoptDocument: jest.fn().mockResolvedValue({}),
  },
}));
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useAllClients: () => ({ data: mockLoadedClients, isLoading: false }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({
    data: [
      { id: 7, name: "최가나", phone: "010-0000-5787", workArea: [] },
      { id: 8, name: "박다라", phone: "010-0000-8765", workArea: [] },
    ],
    isLoading: false,
  }),
  useCreateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CONTACT_STEP = 0;
const CONTRACT_INFO_STEP = 3;

interface PriceRequest { params: { type: string; year: number } }
const answerFor = ({ params }: PriceRequest) => ({
  data: [{ id: 1, type: params.type, year: params.year, duration: "10", fullPrice: "1420000", grant: "1110000", actualPrice: "310000" }],
});

const CLIENT_A: Client = {
  id: 601, name: "김민지", birthday: null, dueDate: null, birthDate: null, address: "인천시 남동구",
  phone: "010-1111-2222", primaryEmployee: { id: 7, name: "최가나", phone: "010-0000-5787" }, secondaryEmployee: null,
  type: "B가2형", duration: 10, fullPrice: "1000000", grant: "700000", actualPrice: "300000",
  startDate: "2027-03-02", endDate: "2027-03-15", careCenter: false, voucherClient: true, breastPump: false,
  serviceStatus: null, bookingConfirmedAt: null, eDocId: null, areaId: "인천", hasSigned: false, documentStatus: null,
};
const CLIENT_B: Client = {
  ...CLIENT_A, id: 603, name: "정하늘", phone: "010-5555-6666", address: "인천시 연수구",
  primaryEmployee: { id: 8, name: "박다라", phone: "010-0000-8765" },
  fullPrice: "900000", grant: "600000", actualPrice: "300000", startDate: "2027-05-03", endDate: "2027-05-18",
};

let queryClient: QueryClient;
const withClient = (ui: ReactNode) => <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const contractUi = (activeStep = CONTACT_STEP) => withClient(
  <ContractCreationForm activeStep={activeStep} onActiveStepChange={jest.fn()} />,
);
const templateScreen = (requiresRecipientName = true) => withClient(
  <TemplateSendForm
    templateId="builtin:greeting"
    templateName="인사 안내"
    message="안녕하세요"
    requiresRecipientName={requiresRecipientName}
  />,
);
const nameField = () => screen.getByRole("textbox", { name: "입력 산모님 성함" });
const phoneField = () => screen.getByRole("textbox", { name: /휴대 전화번호/ });
const clickClient = (id: number) => fireEvent.click(screen.getByRole("button", { name: `고객 선택 ${id}` }));

// Every value the contract store holds.
const contractDraft = () => Object.fromEntries(
  Object.entries(useFormStore.getState()).filter(([, value]) => typeof value !== "function"),
);

async function openForm() {
  const view = render(contractUi());
  await settle();
  return view;
}

// Picks A in the contract form, changes the end date and the payment date by hand, and leaves.
async function leaveContractOfA() {
  const view = await openForm();
  clickClient(601);
  await settle();
  // Staff choose the area, which also chooses the contract template.
  act(() => useFormStore.getState().setArea("인천"));
  view.rerender(contractUi(CONTRACT_INFO_STEP));
  fireEvent.change(screen.getByLabelText("계약 종료일"), { target: { value: "2027-03-30" } });
  fireEvent.change(screen.getByLabelText("본인부담금 결제일"), { target: { value: "2027-02-11" } });
  view.unmount();
  expect(useFormStore.getState()).toMatchObject({
    clientId: 601, employeeName: "최가나", endDate: "2027-03-30", paymentDate: "2027-02-11", fullPrice: "1000000",
  });
  return contractDraft();
}

// Visits the message screens: picks B, types another recipient, and sends a message to B.
async function useMessageScreens() {
  const picked = render(templateScreen());
  clickClient(603);
  picked.unmount();

  const typed = render(templateScreen());
  fireEvent.change(nameField(), { target: { value: "새고객" } });
  fireEvent.change(phoneField(), { target: { value: "010-9999-8888" } });
  typed.unmount();

  const linkScreen = render(withClient(<ServiceRecordLinkMessageForm mode="service-feedback-link" />));
  clickClient(603);
  linkScreen.unmount();

  const priceScreen = render(withClient(<PriceInfoMessageForm />));
  await settle();
  priceScreen.unmount();

  const sendsBefore = jest.mocked(messageDeliveryApi.sendSms).mock.calls.length;
  const sent = render(templateScreen());
  clickClient(603);
  const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
  await waitFor(() => expect(sendButton).toBeEnabled());
  await act(async () => { fireEvent.click(sendButton); });
  // Picking B on the link tab emptied the number typed earlier, so only B, picked again here, is sent to.
  await waitFor(() => expect(jest.mocked(messageDeliveryApi.sendSms).mock.calls.slice(sendsBefore))
    .toEqual([[expect.objectContaining({ clientId: 603, recipientName: "정하늘", receiver: CLIENT_B.phone }), "branch-a"]]));
  await waitFor(() => expect(phoneField()).toHaveValue(""));
  sent.unmount();

  // Leaves B picked on a message screen.
  const last = render(templateScreen());
  clickClient(603);
  last.unmount();
}

describe("the contract draft and the message screens", () => {
  beforeAll(() => {
    class ResizeObserverMock {
      observe = jest.fn();
      unobserve = jest.fn();
      disconnect = jest.fn();
    }
    global.ResizeObserver = ResizeObserverMock;
    Element.prototype.scrollIntoView = jest.fn();
    // JSDOM omits this browser API, which the message screen uses.
    Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID });
  });
  afterAll(() => {
    Reflect.deleteProperty(globalThis.crypto, "randomUUID");
  });

  beforeEach(() => {
    jest.clearAllMocks();
    document.cookie = "selected_branch_id=branch-a; path=/";
    mockLoadedClients = [CLIENT_A, CLIENT_B];
    mockGet.mockImplementation((_url: string, config: PriceRequest) => Promise.resolve(answerFor(config)));
    mockEnqueueMutateAsync.mockResolvedValue({});
    jest.mocked(messageDeliveryApi.checkSmsDuplicate).mockResolvedValue({
      checkedAt: "2026-11-06T12:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "a".repeat(64),
    });
    jest.mocked(messageDeliveryApi.sendSms).mockResolvedValue({
      provider: "aligo_sms", triggerType: "immediate",
      request: { receiver: "", msgType: "SMS", testMode: false },
      result: { resultCode: 1, message: "success", successCount: 1, errorCount: 0 },
    });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    useFormStore.getState().resetAll();
    useMessageFormStore.getState().resetAll();
  });
  afterEach(() => {
    document.cookie = "selected_branch_id=; Max-Age=0; path=/";
  });

  // First in the file: these are the first visits to the message screens in this session.
  it("leaves a contract draft unchanged through the first visit to the message screens and a later one", async () => {
    const left = await leaveContractOfA();

    await useMessageScreens();
    expect(contractDraft()).toEqual(left);

    await useMessageScreens();
    expect(contractDraft()).toEqual(left);

    const view = await openForm();
    expect(contractDraft()).toEqual(left);
    view.rerender(contractUi(CONTRACT_INFO_STEP));
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2027-03-30");
    expect(screen.getByLabelText("본인부담금 결제일")).toHaveValue("2027-02-11");
  });

  it("sends only the values of the client picked in the form after a visit to the message screens", async () => {
    // The session has seen a message screen before the contract is started.
    render(templateScreen()).unmount();
    await leaveContractOfA();
    await useMessageScreens();

    const view = await openForm();
    clickClient(603);
    await settle();
    act(() => useFormStore.getState().setArea("인천"));
    view.rerender(contractUi(CONTRACT_INFO_STEP));
    await waitFor(() => expect(screen.getByTestId("contract-creation-submit")).toBeEnabled());
    await act(async () => { fireEvent.click(screen.getByTestId("contract-creation-submit")); });
    const dialog = screen.queryByRole("dialog");
    if (dialog) {
      await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "계약서에만 반영" })); });
    }
    await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));

    expect(mockEnqueueMutateAsync.mock.calls[0][0]).toMatchObject({
      clientId: 603,
      contractData: {
        customerName: "정하늘",
        customerContact: "010-5555-6666",
        caretaker1Name: "박다라",
        startDate: "2027-05-03",
        endDate: "2027-05-18",
        copaymentReceivedDate: "2027-05-03",
        fullPrice: "900000",
        grant: "600000",
        actualPrice: "300000",
      },
    });
  });

  it("shows nothing of the contract draft on a message screen", async () => {
    await leaveContractOfA();
    const template: MessageTemplate = {
      id: "custom-1", name: "사용자 안내", content: "{{name}} {{employeeName}} {{startDate}} {{fullPrice}}",
      variables: [
        { key: "name", label: "산모 이름", type: "text", required: true },
        { key: "employeeName", label: "제공인력 이름", type: "text", required: false },
        { key: "startDate", label: "시작일", type: "text", required: false },
        { key: "fullPrice", label: "서비스 총액", type: "text", required: false },
      ],
    } as MessageTemplate;

    const custom = render(withClient(<CustomTemplateForm template={template} />));
    screen.getAllByRole("textbox").forEach((input) => expect((input as HTMLInputElement).value)
      .not.toMatch(/김민지|최가나|2027-03|1000000|1,000,000/));
    custom.unmount();

    const link = render(withClient(<ServiceRecordLinkMessageForm mode="service-feedback-link" />));
    screen.getAllByTestId("picked-client").forEach((picked) => expect(picked).toBeEmptyDOMElement());
    expect(screen.queryByDisplayValue(/김민지|최가나|010-1111-2222/)).not.toBeInTheDocument();
    link.unmount();

    const price = render(withClient(<PriceInfoMessageForm />));
    await settle();
    expect(screen.queryByDisplayValue(/김민지|1,000,000|1000000/)).not.toBeInTheDocument();
    price.unmount();

    render(templateScreen());
    expect(nameField()).toHaveValue("");
    expect(phoneField()).toHaveValue("");
  });

  it("keeps the message fields when a contract is discarded, sent or closed", async () => {
    const typed = render(templateScreen());
    fireEvent.change(nameField(), { target: { value: "새고객" } });
    fireEvent.change(phoneField(), { target: { value: "010-9999-8888" } });
    typed.unmount();

    await leaveContractOfA();
    act(() => useFormStore.getState().discardDraft());
    const view = await openForm();
    clickClient(603);
    await settle();
    act(() => useFormStore.getState().setArea("인천"));
    view.rerender(contractUi(CONTRACT_INFO_STEP));
    await waitFor(() => expect(screen.getByTestId("contract-creation-submit")).toBeEnabled());
    await act(async () => { fireEvent.click(screen.getByTestId("contract-creation-submit")); });
    await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
    view.unmount();
    act(() => useFormStore.getState().resetAll());

    render(templateScreen());
    expect(nameField()).toHaveValue("새고객");
    expect(phoneField()).toHaveValue("010-9999-8888");
  });

  it("keeps what one message tab holds on another", () => {
    const template = render(templateScreen());
    fireEvent.change(nameField(), { target: { value: "새고객" } });
    template.unmount();

    render(withClient(<ThanksMessageForm />));

    expect(screen.getByDisplayValue("새고객")).toBeInTheDocument();
  });

  it("empties the message fields when the branch changes", () => {
    const template = render(templateScreen());
    fireEvent.change(nameField(), { target: { value: "새고객" } });
    template.unmount();

    document.cookie = "selected_branch_id=branch-b; path=/";
    render(templateScreen());

    expect(nameField()).toHaveValue("");
  });

  describe("when the branch changes without a reset, as another tab does", () => {
    it("does not open the earlier branch's contract draft", async () => {
      await leaveContractOfA();
      document.cookie = "selected_branch_id=branch-b; path=/";

      await openForm();

      expect(useFormStore.getState()).toMatchObject({
        clientId: null, name: "", phone: "", employeeName: "", paymentDate: "", endDate: "", fullPrice: "", area: "",
      });
    });

    it("empties a contract form that stays on screen, with what the form itself held", async () => {
      const view = await openForm();
      clickClient(601);
      await settle();
      view.rerender(contractUi(CONTRACT_INFO_STEP));
      // The form keeps a payment date staff typed even when the draft's date changes.
      fireEvent.change(screen.getByLabelText("본인부담금 결제일"), { target: { value: "2027-02-11" } });

      document.cookie = "selected_branch_id=branch-b; path=/";
      await act(async () => { window.dispatchEvent(new Event("focus")); });

      expect(useFormStore.getState()).toMatchObject({ clientId: null, name: "", employeeName: "" });
      expect(screen.getByLabelText("본인부담금 결제일")).toHaveValue("");
    });

    it("keeps the draft and shows the form while the branch cannot be read", async () => {
      const left = await leaveContractOfA();
      document.cookie = "selected_branch_id=; Max-Age=0; path=/";

      await openForm();

      expect(contractDraft()).toEqual(left);
      expect(nameField()).toHaveValue("김민지");
    });

    it("does not fill the client the form was opened from again once the branch changed", async () => {
      render(withClient(<ContractCreationForm initialClient={CLIENT_A} />));
      await settle();
      expect(useFormStore.getState().name).toBe("김민지");

      document.cookie = "selected_branch_id=branch-b; path=/";
      await act(async () => { window.dispatchEvent(new Event("focus")); });

      expect(useFormStore.getState()).toMatchObject({ clientId: null, name: "", employeeName: "", fullPrice: "" });
    });

    it("remembers the first branch it could read for a client it was opened from", async () => {
      useFormStore.setState({ draftBranchId: null });
      document.cookie = "selected_branch_id=; Max-Age=0; path=/";
      render(withClient(<ContractCreationForm initialClient={CLIENT_A} />));
      await settle();
      document.cookie = "selected_branch_id=branch-a; path=/";
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(useFormStore.getState().name).toBe("김민지");

      document.cookie = "selected_branch_id=branch-b; path=/";
      await act(async () => { window.dispatchEvent(new Event("focus")); });

      expect(useFormStore.getState()).toMatchObject({ clientId: null, name: "" });
    });

    it("fills the client a form is newly opened from after the branch changed", async () => {
      await leaveContractOfA();
      document.cookie = "selected_branch_id=branch-b; path=/";

      render(withClient(<ContractCreationForm initialClient={CLIENT_B} />));
      await settle();

      expect(useFormStore.getState()).toMatchObject({ clientId: 603, name: "정하늘", employeeName: "박다라" });
    });

    it("keeps the draft while the branch stays the same", async () => {
      const left = await leaveContractOfA();

      await openForm();
      await act(async () => { window.dispatchEvent(new Event("focus")); });

      expect(contractDraft()).toEqual(left);
    });
  });
});
