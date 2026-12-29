/**
 * Component-level regression tests for TemplateSendForm.
 * Each test locks in a real bug fix. See inline comments for which bug each guards.
 *
 * Pure-helper unit tests live in TemplateSendForm.test.ts — do NOT merge them here.
 */
import { randomUUID } from "node:crypto";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StrictMode, Suspense, startTransition, useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react";

import type { MessageDeliverySmsDuplicateCheckResponse, SendMessageDeliverySmsQueueResponse } from "@babyjamjam/shared/types/message";
import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { useToast } from "@/hooks/use-toast";
import type { Client } from "@/lib/client/types";
import { eformsignApi, messageDeliveryApi } from "@/services/api";
import { useMessageFormStore } from "@/stores/message-form-store";
import { syncMessageDraftScope } from "@/stores/message-draft-scope";

import { TemplateSendForm } from "../TemplateSendForm";

const MUTATION_FAILURE_MESSAGE = "에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.";

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

// Mock ClientAutocomplete so we don't need to fight Radix Popover in JSDOM.
// Preserve both manual input and existing-customer selection callbacks.
jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: ({
    label,
    manualValue,
    onManualValueChange,
    onChange,
    labelMessage,
  }: ComponentProps<typeof import("@/components/app/clients/ClientAutocomplete").ClientAutocomplete>) => (
    <>
      {labelMessage ? (
        <span id={`autocomplete-message-${label}`} data-testid={`autocomplete-message-${label}`} data-tone={labelMessage.tone}>
          {labelMessage.text}
        </span>
      ) : null}
      <input
        aria-label={label}
        value={manualValue ?? ""}
        onChange={(e) => onManualValueChange?.(e.target.value)}
        aria-invalid={labelMessage?.tone === "error" ? true : undefined}
        aria-describedby={labelMessage ? `autocomplete-message-${label}` : undefined}
        data-testid={`autocomplete-${label}`}
      />
      <button
        type="button"
        onClick={() => onChange(42, {
          id: 42,
          name: "검수고객",
          phone: "010-1111-2222",
        } as Client)}
      >
        기존 고객 선택
      </button>
    </>
  ),
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: jest.fn(),
  useQueryClient: jest.fn(),
}));

// The voucher hooks read through the query mock above, which answers every query alike.
jest.mock("@/hooks", () => ({
  useVoucherYears: () => ({ data: [] }),
  useVoucherPriceInfos: () => ({ data: undefined }),
}));

jest.mock("@/hooks/use-toast", () => ({
  useToast: jest.fn(),
}));

// Mock ContactInput so phone fields that use the plain input stay easy to assert.
jest.mock(
  "@/components/app/messages/forms/form-components/ContactInput",
  () => ({
    ContactInput: ({
      label,
      phone,
      setPhone,
      submitted,
    }: {
      label: string;
      phone: string;
      setPhone: (v: string) => void;
      submitted?: boolean;
    }) => (
      <input
        aria-label={label}
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        data-testid="contact-input-phone"
        data-submitted={String(Boolean(submitted))}
        aria-invalid={submitted && phone === "" ? true : undefined}
      />
    ),
  }),
);

// Mock TemplateFieldGrid / TemplateFieldGridItem so children render normally.
jest.mock(
  "@/components/app/messages/forms/form-components/TemplateFieldGrid",
  () => ({
    TemplateFieldGrid: ({ children }: { children: React.ReactNode }) => (
      <div>{children}</div>
    ),
    TemplateFieldGridItem: ({
      children,
    }: {
      children: React.ReactNode;
      dataComponent?: string;
    }) => <div>{children}</div>,
  }),
);

// Mock the API module — only sendSms is exercised here.
jest.mock("@/services/api", () => ({
  messageDeliveryApi: {
    sendSms: jest.fn(),
    checkSmsDuplicate: jest.fn(),
  },
  eformsignApi: {
    sendReceiptLink: jest.fn(),
  },
  settingsApi: {
    getMessageAutomationPolicies: jest.fn(),
  },
}));

jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: {
    getClientOverview: jest.fn(),
    sendLink: jest.fn(),
  },
}));

// ---------------------------------------------------------------------------
// Typed references to mocks
// ---------------------------------------------------------------------------
const mockedCheckDuplicate = jest.mocked(messageDeliveryApi.checkSmsDuplicate);
const mockedUseQuery = jest.mocked(useQuery);
const mockedUseQueryClient = jest.mocked(useQueryClient);
const mockedUseToast = jest.mocked(useToast);
const mockedSendSms = jest.mocked(messageDeliveryApi.sendSms);
const mockedGetClientOverview = jest.mocked(serviceRecordsApi.getClientOverview);
const mockedSendServiceRecordLink = jest.mocked(serviceRecordsApi.sendLink);
const mockedSendReceiptLink = jest.mocked(eformsignApi.sendReceiptLink);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CHECKED_AT = "2026-11-06T12:00:00.000Z";
function duplicatePreflight(matchIds: number[] = []): MessageDeliverySmsDuplicateCheckResponse {
  return { checkedAt: CHECKED_AT, matchIds, latestSentAt: matchIds.length ? "2026-11-06T11:30:00.000Z" : null, payloadHash: "a".repeat(64) };
}
function mockEmptyPreflight() {
  mockedCheckDuplicate.mockResolvedValue(duplicatePreflight());
}

/** Build a success response for sendSms. */
function buildSendSuccess() {
  return {
    provider: "aligo_sms" as const,
    triggerType: "immediate" as const,
    request: { receiver: "", msgType: "SMS" as const, testMode: false },
    result: { resultCode: 1, message: "success", successCount: 1, errorCount: 0 },
  };
}

/** Build a failure response for sendSms (resultCode !== 1). */
function buildSendFailure() {
  return {
    provider: "aligo_sms" as const,
    triggerType: "immediate" as const,
    request: { receiver: "", msgType: "SMS" as const, testMode: false },
    result: { resultCode: 0, message: "failed", errorCount: 1 },
  };
}

/**
 * Render the form with a simple non-name-requiring template.
 * "builtin:info" uses the inline phone recipient layout (no name required).
 */
function renderInfoForm() {
  return render(
    <TemplateSendForm
      templateId="builtin:info"
      templateName="서비스 안내"
      message="안내 메시지입니다."
    />,
  );
}

/**
 * Render the greeting template without a recipient-name requirement.
 */
function renderGreetingPhoneOnlyForm() {
  return render(
    <TemplateSendForm
      templateId="builtin:greeting"
      templateName="인사 메시지"
      message="안내 메시지입니다."
    />,
  );
}

/**
 * Render the form with requiresRecipientName=true (e.g. greeting/thanks template).
 */
function renderNameRequiredForm() {
  return render(
    <TemplateSendForm
      templateId="builtin:greeting"
      templateName="인사 메시지"
      message="안내 메시지입니다."
      requiresRecipientName
    />,
  );
}

const MODE_FORM_PROPS = {
  templateId: "builtin:info",
  templateName: "서비스 안내",
  message: "안내 메시지입니다.",
} as const;
const MODE_SERVICE_PREPARATION = {
  scheduleId: 11,
  serviceStartDate: "2026-07-03",
  serviceRecordUrl: "https://mobile.test/service-record/efl_prepared",
  preparedLinkToken: "efl_prepared",
  expiresAt: "2026-07-20T00:00:00.000Z",
  recipientPhone: "01011112222",
} as const;
function modeForm(mode: "sms" | "service-feedback-link", children?: ReactNode) {
  return (
    <TemplateSendForm
      {...MODE_FORM_PROPS}
      deliveryMode={mode}
      serviceRecordLinkPreparation={MODE_SERVICE_PREPARATION}
    >
      {children}
    </TemplateSendForm>
  );
}

const preparedReceiptLink = {
  clientId: 20,
  clientName: "김산모",
  recipientPhone: "01012345678",
  documentId: "doc-receipt-1",
  receiptUrl: "https://mobile.test/receipt/efr_prepared",
  expiresAt: "2026-09-24T00:00:00.000Z",
};

function renderReceiptForm(
  preparation: typeof preparedReceiptLink | null = preparedReceiptLink,
) {
  return render(
    <TemplateSendForm
      templateId="builtin:system:SERVICE_END_NOTICE"
      templateName="서비스 종료 안내"
      message="김산모 {{receiptUrl}}"
      deliveryMode="receipt-link"
      receiptLinkPreparation={preparation}
    >
      <div data-testid="receipt-fields" />
    </TemplateSendForm>,
  );
}

/**
 * Queue a recipient by directly manipulating the Zustand store.
 * The component's useEffect auto-queues when currentQueueItem changes.
 */
async function queueRecipient(phone: string, name = "") {
  await act(async () => {
    useMessageFormStore.setState({ phone, name });
  });
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

// JSDOM omits this browser API; use Node's secure UUID implementation in this suite.
const originalRandomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
beforeAll(() => {
  Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID });
});
afterAll(() => {
  if (originalRandomUUID) Object.defineProperty(globalThis.crypto, "randomUUID", originalRandomUUID);
  else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
});

beforeEach(() => {
  jest.clearAllMocks();
  mockedCheckDuplicate.mockReset();
  document.cookie = "selected_branch_id=branch-a; path=/";
  // The draft scope is module-level state: the first mount of the form for a branch resets the
  // shared form store, wiping what a test seeded before rendering. Settle the scope here, before
  // any seeding, so every test starts from the same scope whether it runs alone or after others.
  syncMessageDraftScope("branch-a");
  mockedUseQueryClient.mockReturnValue({
    invalidateQueries: jest.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useQueryClient>);
  mockedUseQuery.mockReturnValue({
    data: { policyActivations: { "duplicate-send-confirmation": true } },
  } as unknown as ReturnType<typeof useQuery>);
  mockedUseToast.mockReturnValue({
    toast: jest.fn(),
  } as unknown as ReturnType<typeof useToast>);
  // Reset Zustand store to blank state between tests.
  useMessageFormStore.setState({
    clientId: null,
    name: "",
    phone: "",
    employeeId: null,
    employeeName: "",
    employeePhone: "",
    birthday: "",
    address: "",
    startDate: "",
    endDate: "",
    fullPrice: "",
    grant: "",
    actualPrice: "",
    voucherType: "",
    voucherDuration: "",
    area: "",
  });
  mockEmptyPreflight();
});

afterEach(() => {
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

// ---------------------------------------------------------------------------
// Recipient phone input layout
// ---------------------------------------------------------------------------
describe("recipient phone input layout", () => {
  it.each([
    ["greeting", renderGreetingPhoneOnlyForm],
    ["service info", renderInfoForm],
  ])("pins the selected %s recipient to its customer id after searching by phone", async (_template, renderForm) => {
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    renderForm();

    fireEvent.change(screen.getByRole("textbox", { name: "휴대 전화번호" }), {
      target: { value: "01011112222" },
    });
    fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }));
    const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
    await waitFor(() => expect(sendButton).toBeEnabled());
    fireEvent.click(sendButton);

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledWith(
      expect.objectContaining({ receiver: "010-1111-2222", clientId: 42 }),
      "branch-a",
    ));
    expect(mockedSendSms).toHaveBeenCalledTimes(1);
  });

  it("does not attach the previous customer id to a manually added greeting recipient", async () => {
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    renderGreetingPhoneOnlyForm();

    fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }));
    fireEvent.change(screen.getByRole("textbox", { name: "휴대 전화번호" }), {
      target: { value: "01033334444" },
    });
    const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
    await waitFor(() => expect(sendButton).toBeEnabled());
    fireEvent.click(sendButton);

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(2));
    const manualRecipient = mockedSendSms.mock.calls.find(([payload]) => payload.receiver === "010-3333-4444");
    expect(manualRecipient).toBeDefined();
    expect(manualRecipient?.[0]).not.toHaveProperty("clientId");
  });

  it("keeps the client autocomplete for the service info template", () => {
    renderInfoForm();

    expect(screen.getByTestId("autocomplete-휴대 전화번호")).toBeInTheDocument();
    expect(screen.queryByTestId("contact-input-phone")).not.toBeInTheDocument();
  });

  it("uses the service-record backend path when the selected employee id is zero", async () => {
    useMessageFormStore.setState({
      clientId: 20,
      name: "김산모",
      employeeId: 0,
      employeeName: "홍제공",
      employeePhone: "010-1111-2222",
    });
    mockedGetClientOverview.mockResolvedValue({
      data: {
        assignments: [
          {
            scheduleId: 11,
            replaced: false,
            employee: {
              id: 0,
              name: "홍제공",
              phone: "010-1111-2222",
            },
          },
        ],
      },
    } as never);
    mockedSendServiceRecordLink.mockResolvedValue({
      data: {
        ok: true,
        jobId: "job-11",
        status: "sent",
        scheduledFor: "2026-07-10T00:00:00.000Z",
      },
    } as never);

    const onSubmitStateChange = jest.fn();

    render(
      <TemplateSendForm
        templateId="builtin:service-feedback-link"
        templateName="제공기록지 작성 링크"
        message="{{employeeName}} {{clientName}} {{serviceRecordUrl}}"
        deliveryMode="service-feedback-link"
        serviceRecordLinkPreparation={{
          scheduleId: 11,
          serviceStartDate: "2026-07-03",
          serviceRecordUrl: "https://mobile.test/service-record/efl_prepared",
          preparedLinkToken: "efl_prepared",
          expiresAt: "2026-07-20T00:00:00.000Z",
          recipientPhone: "01011112222",
        }}
        onSubmitStateChange={onSubmitStateChange}
      >
        <div data-testid="service-feedback-fields" />
      </TemplateSendForm>,
    );

    expect(screen.getByTestId("service-feedback-fields")).toBeInTheDocument();
    expect(screen.queryByTestId("autocomplete-휴대 전화번호")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(onSubmitStateChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ isSubmitDisabled: false }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => {
      expect(mockedSendServiceRecordLink).toHaveBeenCalledWith(11, {
        preparedLinkToken: "efl_prepared",
        recipientPhone: "01011112222",
      });
    });
    expect(mockedGetClientOverview).not.toHaveBeenCalled();
    expect(mockedSendSms).not.toHaveBeenCalled();
    expect(
      document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
    ).toHaveTextContent("제공기록지 링크를 바로 보냈어요");
    const queryClient = mockedUseQueryClient.mock.results[0]?.value;
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: messageTriggerKeys.upcoming(),
    });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: messageTriggerKeys.history(),
    });
    const toast = mockedUseToast.mock.results[0]?.value.toast;
    expect(toast).toHaveBeenCalledWith({
      variant: "success",
      description: "제공기록지 링크를 바로 보냈어요",
    });
  });

  it.each(["processing", "dispatching"] as const)(
    "reports a %s service-record link as being sent, not as a failure",
    async (status) => {
      useMessageFormStore.setState({
        clientId: 20,
        name: "김산모",
        employeeId: 0,
        employeeName: "홍제공",
        employeePhone: "010-1111-2222",
      });
      mockedGetClientOverview.mockResolvedValue({
        data: {
          assignments: [
            { scheduleId: 11, replaced: false, employee: { id: 0, name: "홍제공", phone: "010-1111-2222" } },
          ],
        },
      } as never);
      mockedSendServiceRecordLink.mockResolvedValue({
        data: { ok: true, jobId: "job-11", status, scheduledFor: "2026-07-10T00:00:00.000Z" },
      } as never);
      const onSubmitStateChange = jest.fn();

      render(
        <TemplateSendForm
          templateId="builtin:service-feedback-link"
          templateName="제공기록지 작성 링크"
          message="{{employeeName}} {{clientName}} {{serviceRecordUrl}}"
          deliveryMode="service-feedback-link"
          serviceRecordLinkPreparation={{
            scheduleId: 11,
            serviceStartDate: "2026-07-03",
            serviceRecordUrl: "https://mobile.test/service-record/efl_prepared",
            preparedLinkToken: "efl_prepared",
            expiresAt: "2026-07-20T00:00:00.000Z",
            recipientPhone: "01011112222",
          }}
          onSubmitStateChange={onSubmitStateChange}
        >
          <div data-testid="service-feedback-fields" />
        </TemplateSendForm>,
      );
      await waitFor(() => {
        expect(onSubmitStateChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ isSubmitDisabled: false }),
        );
      });

      fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

      await waitFor(() => expect(
        document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
      ).toHaveTextContent("제공기록지 링크를 보내고 있어요"));
      const toast = mockedUseToast.mock.results[0]?.value.toast;
      expect(toast).toHaveBeenCalledWith({ description: "제공기록지 링크를 보내고 있어요" });
    },
  );

  it("explains why a service-record link could not be sent without exposing error codes", async () => {
    useMessageFormStore.setState({
      clientId: 20,
      name: "김산모",
      employeeId: 30,
      employeeName: "홍제공",
      employeePhone: "010-1111-2222",
    });
    mockedGetClientOverview.mockResolvedValue({
      data: {
        assignments: [
          {
            scheduleId: 11,
            replaced: false,
            employee: {
              id: 30,
              name: "홍제공",
              phone: "010-1111-2222",
            },
          },
        ],
      },
    } as never);
    mockedSendServiceRecordLink.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          statusCode: 400,
          error: "Bad Request",
          message: "제공인력 전화번호가 없습니다",
        },
      },
    });

    render(
      <TemplateSendForm
        templateId="builtin:service-feedback-link"
        templateName="제공기록지 작성 링크"
        message="{{employeeName}} {{clientName}} {{serviceRecordUrl}}"
        deliveryMode="service-feedback-link"
        serviceRecordLinkPreparation={{
          scheduleId: 11,
          serviceStartDate: "2026-07-03",
          serviceRecordUrl: "https://mobile.test/service-record/efl_prepared",
          preparedLinkToken: "efl_prepared",
          expiresAt: "2026-07-20T00:00:00.000Z",
          recipientPhone: "01011112222",
        }}
      />,
    );

    const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
    await waitFor(() => expect(sendButton).toBeEnabled());
    fireEvent.click(sendButton);

    // EM v1.0: a legacy body message is never matched or rendered — an
    // unverified 400 falls back to the send-stage copy.
    await waitFor(() => {
      expect(
        document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
      ).toHaveTextContent(
        "서버가 제공기록지 링크 발송 요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요",
      );
    });
    const feedback = document.querySelector(
      '[data-component="desktop_messages_sections_template-send-form_feedback"]',
    );
    expect(feedback).not.toHaveTextContent("400");
    expect(feedback).not.toHaveTextContent("Bad Request");
    expect(feedback).not.toHaveTextContent("제공인력 전화번호가 없습니다");
    const toast = mockedUseToast.mock.results[0]?.value.toast;
    expect(toast).toHaveBeenCalledWith({
      variant: "destructive",
      description: "서버가 제공기록지 링크 발송 요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요",
    });
  });
});

describe("receipt-link delivery", () => {
  beforeEach(() => {
    useMessageFormStore.setState({
      clientId: 20,
      name: "김산모",
      phone: "010-1234-5678",
    });
  });

  it("keeps send disabled while the receipt link is pending or cleared", async () => {
    const { rerender } = renderReceiptForm(null);

    const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
    expect(sendButton).toBeDisabled();
    fireEvent.click(sendButton);
    expect(mockedSendReceiptLink).not.toHaveBeenCalled();

    rerender(
      <TemplateSendForm
        templateId="builtin:system:SERVICE_END_NOTICE"
        templateName="서비스 종료 안내"
        message="김산모 {{receiptUrl}}"
        deliveryMode="receipt-link"
        receiptLinkPreparation={null}
      />,
    );
    expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeDisabled();
  });

  it("sends the prepared document and pinned identity through the receipt-link endpoint", async () => {
    mockedSendReceiptLink.mockResolvedValue({
      jobId: "job-receipt-1",
      scheduledFor: "2026-09-10T00:00:00.000Z",
      clientName: "김산모",
    });

    renderReceiptForm();
    const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
    await waitFor(() => expect(sendButton).toBeEnabled());
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(mockedSendReceiptLink).toHaveBeenCalledWith("doc-receipt-1", {
        clientId: 20,
        recipientPhone: "01012345678",
      });
    });
    expect(mockedSendSms).not.toHaveBeenCalled();
    expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'))
      .toHaveTextContent("서비스 종료 안내 발송 요청을 접수했어요");
  });

  it("surfaces a known receipt eligibility failure without attempting a generic SMS", async () => {
    mockedSendReceiptLink.mockRejectedValue({
      response: {
        status: 400,
        data: { reason: "not_voucher_client", message: "바우처 이용 산모가 아닙니다" },
      },
    });

    renderReceiptForm();
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => {
      expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'))
        .toHaveTextContent("바우처 이용 산모가 아니어서 영수증 안내를 보낼 수 없어요.");
    });
    expect(mockedSendSms).not.toHaveBeenCalled();
  });

  it("rejects a prepared receipt send after the active branch changes before submit", async () => {
    mockedSendReceiptLink.mockResolvedValue({
      jobId: "job-receipt-branch",
      scheduledFor: "2026-09-10T00:00:00.000Z",
      clientName: "김산모",
    });
    renderReceiptForm();

    const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
    await waitFor(() => expect(sendButton).toBeEnabled());

    document.cookie = "selected_branch_id=branch-b; path=/";
    const form = document.querySelector(
      '[data-component="desktop_messages_sections_template-send-form"]',
    );
    expect(form).toBeInstanceOf(HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);

    await waitFor(() => {
      expect(mockedSendReceiptLink).not.toHaveBeenCalled();
      expect(mockedSendSms).not.toHaveBeenCalled();
      expect(sendButton).toBeDisabled();
      expect(form).toHaveTextContent("지점 정보를 확인하는 중이라 수신자 입력을 잠시 사용할 수 없습니다.");
    });
  });
});

// ---------------------------------------------------------------------------
// BUG FIX A — Partial-failure send must NOT re-queue already-sent recipients.
//
// Before the fix: all recipients were re-queued on any failure, causing
// already-sent recipients to be re-sent on retry.
// After the fix: only failed recipients remain in the queue; succeeded
// recipients are removed so retrying re-sends only the failure.
// ---------------------------------------------------------------------------
describe("A: partial-failure send keeps only failed recipients in queue", () => {
  it("removes the succeeded recipient and keeps only the failed one after a mixed result", async () => {
    renderInfoForm();

    // Queue recipient 1 (01011111111 → 010-1111-1111) then recipient 2.
    await queueRecipient("01011111111");
    await queueRecipient("01022222222");

    await waitFor(() => {
      expect(
        document.querySelectorAll('[data-component="desktop_messages_sections_template-send-form-recipient"]').length,
      ).toBe(2);
    });

    // sendSms: recipient 1 succeeds, recipient 2 fails (rejects).
    mockedSendSms.mockImplementation(
      (payload) => {
        if (payload.receiver === "010-1111-1111") {
          return Promise.resolve(buildSendSuccess());
        }
        return Promise.reject(new Error("send failed"));
      },
    );

    // Submit the form.
    const submitButton = screen.getByRole("button", { name: /즉시 발송/ });
    fireEvent.click(submitButton);

    // Wait for async send to complete.
    await waitFor(() => {
      // Feedback element should be visible with partial summary.
      expect(
        document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
      ).toBeInTheDocument();
    });

    const feedback = document.querySelector(
      '[data-component="desktop_messages_sections_template-send-form_feedback"]',
    );

    expect(feedback?.textContent).toContain("메시지 발송 요청 1건을 접수했어요");
    expect(feedback).toHaveTextContent(MUTATION_FAILURE_MESSAGE);
    expect(feedback).not.toHaveTextContent("작업 상태를 확인해 주세요");
    expect(submitButton).toBeDisabled();

    // Only the FAILED recipient (010-2222-2222) must remain in the queue.
    // The succeeded recipient (010-1111-1111) must be gone.
    const remainingPills = document.querySelectorAll(
      '[data-component="desktop_messages_sections_template-send-form-recipient"]',
    );
    expect(remainingPills).toHaveLength(1);
    expect(remainingPills[0].textContent).toContain("010-2222-2222");
    expect(remainingPills[0].textContent).not.toContain("010-1111-1111");
    expect(mockedSendSms.mock.calls.map(([, expectedBranchId]) => expectedBranchId)).toEqual([
      "branch-a",
      "branch-a",
    ]);
  });

  it("removes succeeded recipients even when sendSms resolves with a non-1 resultCode for another", async () => {
    renderInfoForm();

    await queueRecipient("01011111111");
    await queueRecipient("01022222222");

    await waitFor(() => {
      expect(
        document.querySelectorAll('[data-component="desktop_messages_sections_template-send-form-recipient"]').length,
      ).toBe(2);
    });

    // Recipient 1 succeeds; recipient 2 resolves but with resultCode=0 (failure result object).
    mockedSendSms.mockImplementation(
      (payload) => {
        if (payload.receiver === "010-1111-1111") {
          return Promise.resolve(buildSendSuccess());
        }
        return Promise.resolve(buildSendFailure());
      },
    );

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => {
      expect(
        document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
      ).toBeInTheDocument();
    });

    const feedback = document.querySelector(
      '[data-component="desktop_messages_sections_template-send-form_feedback"]',
    );
    expect(feedback?.textContent).toContain("메시지 발송 요청 1건을 접수했어요");
    expect(feedback).toHaveTextContent(MUTATION_FAILURE_MESSAGE);
    expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeDisabled();

    const remainingPills = document.querySelectorAll(
      '[data-component="desktop_messages_sections_template-send-form-recipient"]',
    );
    expect(remainingPills).toHaveLength(1);
    expect(remainingPills[0].textContent).toContain("010-2222-2222");
  });

  it("rejects a queued recipient after the active branch changes before submit", async () => {
    renderInfoForm();
    await queueRecipient("01011111111");

    await waitFor(() => {
      expect(
        document.querySelector('[data-component="desktop_messages_sections_template-send-form-recipient"]'),
      ).toBeInTheDocument();
    });

    document.cookie = "selected_branch_id=branch-b; path=/";
    const form = document.querySelector(
      '[data-component="desktop_messages_sections_template-send-form"]',
    );
    expect(form).toBeInstanceOf(HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);

    await waitFor(() => {
      expect(mockedSendSms).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeDisabled();
      expect(form).toHaveTextContent("지점 정보를 확인하는 중이라 수신자 입력을 잠시 사용할 수 없습니다.");
    });
  });

  it("keeps send disabled while the branch-effective template is unavailable", async () => {
    render(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message="기본 문구"
        templateReady={false}
      />,
    );

    const sendButton = screen.getByRole("button", { name: /즉시 발송/ });
    await waitFor(() => expect(sendButton).toBeDisabled());

    fireEvent.submit(screen.getByTestId("autocomplete-휴대 전화번호").closest("form") as HTMLFormElement);

    await waitFor(() => {
      expect(mockedSendSms).not.toHaveBeenCalled();
      expect(
        document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
      ).toHaveTextContent("지점 기본 템플릿을 불러오는 중이라 발송할 수 없습니다.");
    });
  });

  it("fences an async duplicate lookup from sending after a branch switch", async () => {
    let resolveHistory!: (value: MessageDeliverySmsDuplicateCheckResponse) => void;
    mockedCheckDuplicate.mockImplementation(() => new Promise((resolve) => { resolveHistory = resolve; }));

    renderInfoForm();
    await queueRecipient("01011111111");
    await waitFor(() => {
      expect(
        document.querySelector('[data-component="desktop_messages_sections_template-send-form-recipient"]'),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /확인 중/ })).toBeDisabled());

    document.cookie = "selected_branch_id=branch-b; path=/";
    resolveHistory(duplicatePreflight());

    await waitFor(() => {
      expect(mockedSendSms).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeDisabled();
    });
  });
});

// ---------------------------------------------------------------------------
// BUG FIX C — Duplicate-send confirm dialog must surface ALL duplicates.
//
// Before the fix: only the first duplicate was detected; additional duplicates
// were silently omitted.
// After the fix: every queued recipient with a matching recent "sent" history
// record appears in the confirm dialog list.
// ---------------------------------------------------------------------------
describe("C: server duplicate confirmation lists every matched recipient", () => {
  it("uses server preflight even when an obsolete local activation cache says OFF", async () => {
    mockedUseQuery.mockReturnValue({ data: { policyActivations: { "duplicate-send-confirmation": false } } } as never);
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    expect(mockedCheckDuplicate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument();
  });

  it("shows one confirm-recent entry per duplicate recipient and pluralizes the description", async () => {
    mockedCheckDuplicate.mockImplementation(async (payload) => duplicatePreflight(payload.receiver === "010-1111-1111" ? [101] : [102]));

    renderInfoForm();

    // Queue both recipients.
    await queueRecipient("01011111111");
    await queueRecipient("01022222222");

    await waitFor(() => {
      expect(
        document.querySelectorAll('[data-component="desktop_messages_sections_template-send-form-recipient"]').length,
      ).toBe(2);
    });

    // sendSms should NOT be called — we expect the duplicate dialog to intercept.
    mockedSendSms.mockResolvedValue(buildSendSuccess());

    // Submit the form.
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    // Wait for the duplicate confirm dialog to appear.
    await waitFor(() => {
      expect(
        document.querySelector('[data-component="desktop_messages_sections_duplicate-send-confirm-dialog"]'),
      ).toBeInTheDocument();
    });

    // The duplicate list must contain exactly 2 entries — one per duplicate recipient.
    const confirmList = document.querySelector(
      '[data-component="desktop_messages_sections_template-send-form_duplicate-send-confirm-list"]',
    );
    expect(confirmList).toBeInTheDocument();

    const recentItems = document.querySelectorAll(
      '[data-component="desktop_messages_sections_template-send-form_duplicate-send-confirm-list_recent"]',
    );
    expect(recentItems).toHaveLength(2);

    // The dialog description must mention "2건" (plural).
    const dialogDescription = document.querySelector('[data-component="desktop_messages_sections_duplicate-send-confirm-dialog_header"]');
    expect(dialogDescription?.textContent).toContain("2건");

    // sendSms must NOT have been called (dialog intercepted the send).
    expect(mockedSendSms).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// BUG FIX B — requiresRecipientName template: name edit updates queued entry.
//
// Before the fix: updating the name for an already-queued phone silently dropped
// the correction — the queued entry kept the stale name.
// After the fix: the queued entry is updated in place via a targeted array splice.
// ---------------------------------------------------------------------------
describe("B: editing name for already-queued phone updates the pill in place", () => {
  it("updates the queued recipient name when the same phone is re-queued with a new name", async () => {
    renderNameRequiredForm();

    // Queue recipient with initial name.
    await queueRecipient("01011111111", "김철수");

    // Pill should show initial name.
    await waitFor(() => {
      const pills = document.querySelectorAll(
        '[data-component="desktop_messages_sections_template-send-form-recipient"]',
      );
      expect(pills).toHaveLength(1);
      expect(pills[0].textContent).toContain("김철수");
    });

    // Change only the name (same phone) — the in-place update fix handles this.
    await queueRecipient("01011111111", "김영희");

    // Queue must still have exactly 1 entry (no duplicate), and name is corrected.
    await waitFor(() => {
      const pills = document.querySelectorAll(
        '[data-component="desktop_messages_sections_template-send-form-recipient"]',
      );
      expect(pills).toHaveLength(1);
      expect(pills[0].textContent).toContain("김영희");
      expect(pills[0].textContent).not.toContain("김철수");
    });
  });
});

// ---------------------------------------------------------------------------
// A refused send hands the phone field's problem to its own label-row message.
// ---------------------------------------------------------------------------
describe("recipient phone message on a refused send", () => {
  it("passes submitted to the phone field, focuses it and keeps the top alert empty", async () => {
    const { container } = renderNameRequiredForm();
    await queueRecipient("", "김철수");

    const phoneInput = screen.getByTestId("contact-input-phone");
    expect(phoneInput).toHaveAttribute("data-submitted", "false");

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    await waitFor(() => expect(phoneInput).toHaveAttribute("data-submitted", "true"));
    expect(phoneInput).toHaveFocus();
    expect(screen.queryByText("휴대 전화번호를 입력해 주세요")).not.toBeInTheDocument();
    expect(mockedSendSms).not.toHaveBeenCalled();
  });

  it("shows the phone problem of an autocomplete layout in its own label row, not the top alert", async () => {
    const { container } = renderGreetingPhoneOnlyForm();
    const phoneInput = screen.getByRole("textbox", { name: "휴대 전화번호" });
    expect(screen.queryByTestId("autocomplete-message-휴대 전화번호")).not.toBeInTheDocument();

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    const required = await screen.findByTestId("autocomplete-message-휴대 전화번호");
    expect(required).toHaveTextContent("휴대 전화번호를 입력해 주세요");
    expect(required).toHaveAttribute("data-tone", "error");
    expect(phoneInput).toHaveAttribute("aria-invalid", "true");
    expect(phoneInput).toHaveFocus();
    // Shown once, in the slot: nothing else on the page repeats it.
    expect(screen.getAllByText("휴대 전화번호를 입력해 주세요")).toHaveLength(1);
    expect(mockedSendSms).not.toHaveBeenCalled();

    fireEvent.change(phoneInput, { target: { value: "0101234" } });
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    expect(await screen.findByTestId("autocomplete-message-휴대 전화번호"))
      .toHaveTextContent("010-1234-5678로 입력해 주세요");
    expect(screen.queryByText("휴대 전화번호 형식이 올바르지 않아요")).not.toBeInTheDocument();
  });

  it("does not report the phone as required after a successful send cleared it", async () => {
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    const { container } = renderGreetingPhoneOnlyForm();
    const phoneInput = screen.getByRole("textbox", { name: "휴대 전화번호" });

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    await screen.findByTestId("autocomplete-message-휴대 전화번호");
    fireEvent.change(phoneInput, { target: { value: "01033334444" } });
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(phoneInput).toHaveValue(""));
    expect(screen.queryByTestId("autocomplete-message-휴대 전화번호")).not.toBeInTheDocument();
    expect(phoneInput).not.toHaveAttribute("aria-invalid");
  });

  it("explains a missing recipient name in the name field's own slot, not the top alert", async () => {
    const { container } = renderNameRequiredForm();
    await queueRecipient("01011112222", "");

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    const nameMessage = await screen.findByTestId("autocomplete-message-산모님 성함");
    expect(nameMessage).toHaveTextContent("산모님 성함을 입력해 주세요");
    expect(nameMessage).toHaveAttribute("data-tone", "error");
    expect(screen.getByTestId("autocomplete-산모님 성함")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("산모님 성함을 입력하거나 기존 고객을 선택해 주세요")).not.toBeInTheDocument();
    expect(
      container.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
    ).toBeNull();
  });

  it("keeps the top alert for a problem that belongs to no single field", async () => {
    const { container } = render(
      <TemplateSendForm templateId="builtin:greeting" templateName="인사 메시지" message="" />,
    );
    await queueRecipient("01011112222", "");

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    expect(await screen.findByText("메시지 본문을 입력해 주세요")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// BUG FIX D — an edited message body must replace only the active recipient's
// queued snapshot before SMS submission and duplicate confirmation.
// ---------------------------------------------------------------------------
describe("D: editing the message body updates the active recipient snapshot", () => {
  it("submits the newest body for a phone-only recipient", async () => {
    const latestMessage = "수정한 메시지 본문";
    const view = render(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message="초기 메시지 본문"
      />,
    );
    await queueRecipient("01011111111");
    view.rerender(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message={latestMessage}
      />,
    );
    mockedSendSms.mockResolvedValue(buildSendSuccess());

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    expect(mockedSendSms.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ message: latestMessage }),
    );
  });

  it("submits the newest body for a recipient-name template", async () => {
    const latestMessage = "이름 포함 수정 메시지";
    const view = render(
      <TemplateSendForm
        templateId="builtin:greeting"
        templateName="인사 메시지"
        message="초기 이름 포함 메시지"
        requiresRecipientName
      />,
    );
    await queueRecipient("01011111111", "김철수");
    view.rerender(
      <TemplateSendForm
        templateId="builtin:greeting"
        templateName="인사 메시지"
        message={latestMessage}
        requiresRecipientName
      />,
    );
    mockedSendSms.mockResolvedValue(buildSendSuccess());

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    expect(mockedSendSms.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ message: latestMessage }),
    );
  });

  it("preserves the selected customer identity while updating the body", async () => {
    const latestMessage = "고객 식별 정보를 유지한 수정 메시지";
    const view = render(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message="고객 식별 정보가 있는 초기 메시지"
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "휴대 전화번호" }), {
      target: { value: "01011112222" },
    });
    fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeEnabled());
    view.rerender(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message={latestMessage}
      />,
    );
    mockedSendSms.mockResolvedValue(buildSendSuccess());

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    expect(mockedSendSms.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ clientId: 42, message: latestMessage }),
    );
  });

  it("preserves an unrelated queued recipient's individualized body", async () => {
    const latestMessage = "두 번째 수신자에게 보낼 메시지";
    const view = render(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message="첫 번째 수신자에게 보낼 메시지"
      />,
    );
    await queueRecipient("01011111111");
    await queueRecipient("01022222222");
    view.rerender(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message={latestMessage}
      />,
    );
    mockedSendSms.mockResolvedValue(buildSendSuccess());

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(2));
    const messagesByReceiver = new Map(
      mockedSendSms.mock.calls.map(([payload]) => [payload.receiver, payload.message]),
    );
    expect(messagesByReceiver).toEqual(new Map([
      ["010-1111-1111", "첫 번째 수신자에게 보낼 메시지"],
      ["010-2222-2222", latestMessage],
    ]));
  });

  it("uses the edited body for duplicate confirmation and the confirmed send", async () => {
    const latestMessage = "중복 확인에 사용할 최신 메시지";
    mockedCheckDuplicate.mockResolvedValue(duplicatePreflight([77]));
    const view = render(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message="중복 확인의 이전 메시지"
      />,
    );
    await queueRecipient("01011111111");
    view.rerender(
      <TemplateSendForm
        templateId="builtin:info"
        templateName="서비스 안내"
        message={latestMessage}
      />,
    );
    mockedSendSms.mockResolvedValue(buildSendSuccess());

    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "전송" })).toBeInTheDocument();
    });
    expect(mockedSendSms).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "전송" }));

    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    expect(mockedSendSms.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ message: latestMessage }),
    );
  });
});

describe("Phase2a SMS outcome state machine", () => {
  it("locks malformed, transport, and legacy errors without duplicating status guidance", async () => {
    const cases: Array<{ error?: unknown; response?: unknown }> = [
      { response: { result: { resultCode: 1, successCount: 2, errorCount: 0 } } },
      { error: new Error("Bearer secret; SELECT * FROM provider_tokens") },
      { error: { isAxiosError: true, response: { status: 409, data: { message: "provider secret" } } } },
    ];
    for (const testCase of cases) {
      cleanup();
      jest.clearAllMocks();
      mockEmptyPreflight();
      useMessageFormStore.setState({ clientId: null, name: "", phone: "" });
      renderInfoForm();
      await queueRecipient("01011111111");
      const submitButton = screen.getByRole("button", { name: /즉시 발송/ });

      if (testCase.response) mockedSendSms.mockResolvedValueOnce(testCase.response as never);
      else mockedSendSms.mockRejectedValueOnce(testCase.error);
      fireEvent.click(submitButton);
      // Disabled also describes preflight/sending; wait for the terminal outcome itself.
      const feedback = await screen.findByRole("status");
      await waitFor(() => expect(feedback).toHaveTextContent(MUTATION_FAILURE_MESSAGE));
      expect(feedback).not.toHaveTextContent("작업 상태를 확인해 주세요");
      expect(submitButton).toBeDisabled();
      expect(feedback).not.toHaveTextContent("Bearer");
      expect(feedback).not.toHaveTextContent("SELECT");
      expect(feedback).not.toHaveTextContent("provider secret");
      fireEvent.change(screen.getByTestId("autocomplete-휴대 전화번호"), {
        target: { value: "01022222222" },
      });
      expect(feedback).toHaveTextContent(MUTATION_FAILURE_MESSAGE);
      expect(mockedSendSms).toHaveBeenCalledTimes(1);
    }
  });
  it("allows a verified NOT_APPLIED request to be submitted again", async () => {
    renderInfoForm();
    await queueRecipient("01011111111");
    const problem = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId: "req-not-applied",
      status: 422,
      outcome: "NOT_APPLIED",
    });
    mockedSendSms
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 422, data: problem } })
      .mockResolvedValueOnce(buildSendSuccess());
    const submitButton = screen.getByRole("button", { name: /즉시 발송/ });
    fireEvent.click(submitButton);
    await waitFor(() => expect(submitButton).toBeEnabled());
    expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'))
      .toHaveTextContent("수정한 뒤 다시 시도해 주세요");
    expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback_request-id"]'))
      .toHaveTextContent("req-not-applied");

    fireEvent.click(submitButton);
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(2));
    expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'))
      .toHaveTextContent("메시지 발송 요청 1건을 접수했어요");
  });
  it("keeps accepted current input out of a NOT_APPLIED retry", async () => {
    renderInfoForm();
    await queueRecipient("01011111111");
    await queueRecipient("01022222222");
    const problem = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId: "req-not-applied",
      status: 422,
      outcome: "NOT_APPLIED",
    });
    mockedSendSms.mockImplementation((payload) => payload.receiver === "010-2222-2222"
      ? Promise.resolve(buildSendSuccess())
      : Promise.reject({ isAxiosError: true, response: { status: 422, data: problem } }));

    const submitButton = screen.getByRole("button", { name: /즉시 발송/ });
    fireEvent.click(submitButton);
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(2));
    expect(document.querySelectorAll('[data-component="desktop_messages_sections_template-send-form-recipient"]'))
      .toHaveLength(1);
    expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form-recipient"]'))
      .toHaveTextContent("010-1111-1111");
    fireEvent.click(submitButton);
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(3));
    expect(mockedSendSms.mock.calls[2]?.[0]).toEqual(expect.objectContaining({ receiver: "010-1111-1111" }));
  });
  it("locks a mixed UNKNOWN and NOT_APPLIED outcome without retry copy", async () => {
    const view = renderInfoForm();
    await queueRecipient("01011111111");
    await queueRecipient("01022222222");
    const unknown = createProblemDetails({
      code: "MESSAGE_SEND_UNCONFIRMED",
      requestId: "req-unknown",
      status: 502,
      outcome: "UNKNOWN",
    });
    const notApplied = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId: "req-not-applied",
      status: 422,
      outcome: "NOT_APPLIED",
    });
    mockedSendSms.mockImplementation((payload) => payload.receiver === "010-1111-1111"
      ? Promise.reject({ isAxiosError: true, response: { status: 502, data: unknown } })
      : Promise.reject({ isAxiosError: true, response: { status: 422, data: notApplied } }));
    const submitButton = screen.getByRole("button", { name: /즉시 발송/ });
    fireEvent.click(submitButton);
    const feedback = await screen.findByRole("status");
    await waitFor(() => expect(feedback).toHaveTextContent("작업 상태를 확인해 주세요"));
    expect(submitButton).toBeDisabled();
    expect(feedback).not.toHaveTextContent("수정한 뒤 다시 시도해 주세요");
    view.rerender(<TemplateSendForm templateId="builtin:service-feedback-link" templateName="제공기록지 작성 링크" message="안내 메시지입니다." deliveryMode="service-feedback-link" />);
    view.rerender(<TemplateSendForm templateId="builtin:info" templateName="서비스 안내" message="안내 메시지입니다." />);
    await waitFor(() => expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeDisabled());
    await waitFor(() => expect(
      document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
    ).toHaveTextContent("작업 상태를 확인해 주세요"));
  });
  it("guards same-tick submit and duplicate confirmation re-entry", async () => {
    mockedCheckDuplicate.mockResolvedValue(duplicatePreflight([81]));
    renderInfoForm();
    await queueRecipient("01011111111");
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    const submitButton = screen.getByRole("button", { name: /즉시 발송/ });

    fireEvent.click(submitButton);
    fireEvent.click(submitButton);
    await waitFor(() => expect(screen.getByRole("button", { name: "전송" })).toBeInTheDocument());
    expect(mockedCheckDuplicate).toHaveBeenCalledTimes(1);
    expect(mockedSendSms).not.toHaveBeenCalled();
    const approve = screen.getByRole("button", { name: "전송" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
  });
  it("does not send after editing while duplicate lookup is pending", async () => {
    let resolveRefetch!: (value: MessageDeliverySmsDuplicateCheckResponse) => void;
    mockedCheckDuplicate.mockImplementation(() => new Promise((resolve) => { resolveRefetch = resolve; }));
    renderInfoForm();
    await queueRecipient("01011111111");
    const submitButton = screen.getByRole("button", { name: /즉시 발송/ });
    fireEvent.click(submitButton);
    await waitFor(() => expect(mockedCheckDuplicate).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByTestId("autocomplete-휴대 전화번호"), {
      target: { value: "01022222222" },
    });
    await act(async () => resolveRefetch(duplicatePreflight()));
    await waitFor(() => expect(submitButton).toBeEnabled());
    expect(mockedSendSms).not.toHaveBeenCalled();
  });
  it("preserves a newer draft while a mixed provider response is pending", async () => {
    let resolveUnknown!: (value: unknown) => void;
    const unknown = new Promise((resolve) => { resolveUnknown = resolve; });
    renderInfoForm();
    await queueRecipient("01011111111");
    await queueRecipient("01022222222");
    mockedSendSms.mockImplementation((payload) => payload.receiver === "010-1111-1111"
      ? Promise.resolve(buildSendSuccess()) : unknown as Promise<never>);
    const submitButton = screen.getByRole("button", { name: /즉시 발송/ });
    fireEvent.click(submitButton);
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByTestId("autocomplete-휴대 전화번호"), { target: { value: "01033333333" } });
    await act(async () => resolveUnknown(new Error("provider unavailable")));
    await waitFor(() => expect(submitButton).toBeDisabled());
    expect(screen.getByTestId("autocomplete-휴대 전화번호")).toHaveValue("01033333333");
    await waitFor(() => expect(
      document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
    ).toHaveTextContent(MUTATION_FAILURE_MESSAGE));
    expect(mockedSendSms).toHaveBeenCalledTimes(2);
  });

  it("restores the mounted guard during StrictMode effect replay", async () => {
    render(
      <StrictMode>
        <TemplateSendForm templateId="builtin:info" templateName="서비스 안내" message="안내 메시지입니다." />
      </StrictMode>,
    );
    await queueRecipient("01011111111");
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
  });

  it("invalidates a pending duplicate lookup across an SMS mode roundtrip", async () => {
    let resolveLookup!: (value: MessageDeliverySmsDuplicateCheckResponse) => void;
    mockedCheckDuplicate.mockImplementation(() => new Promise((resolve) => { resolveLookup = resolve; }));
    const view = render(modeForm("sms"));
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedCheckDuplicate).toHaveBeenCalledTimes(1));

    view.rerender(modeForm("service-feedback-link"));
    view.rerender(modeForm("sms"));
    await act(async () => resolveLookup(duplicatePreflight([83])));

    await waitFor(() => expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument();
    expect(mockedSendSms).not.toHaveBeenCalled();
  });

  it("discards a pending duplicate confirmation when leaving SMS", async () => {
    mockedCheckDuplicate.mockResolvedValue(duplicatePreflight([84]));
    const view = render(modeForm("sms"));
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "전송" })).toBeInTheDocument());

    view.rerender(modeForm("service-feedback-link"));
    expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument();
    view.rerender(modeForm("sms"));
    expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument();
    expect(mockedSendSms).not.toHaveBeenCalled();
  });

  it("keeps active service loading and feedback isolated from a late SMS result", async () => {
    let rejectSms!: (reason: unknown) => void;
    const pendingSms = new Promise<never>((_, reject) => { rejectSms = reject; });
    let resolveService!: (value: unknown) => void;
    const pendingService = new Promise((resolve) => { resolveService = resolve; });
    mockedSendSms.mockReturnValue(pendingSms as never);
    mockedSendServiceRecordLink.mockReturnValue(pendingService as never);
    const unknown = createProblemDetails({
      code: "MESSAGE_SEND_UNCONFIRMED",
      requestId: "req-mode-switch",
      status: 502,
      outcome: "UNKNOWN",
    });
    const view = render(modeForm("sms"));
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));

    await act(async () => {
      useMessageFormStore.setState({
        clientId: 20,
        name: "김산모",
        phone: "010-1111-1111",
        employeeId: 30,
        employeeName: "홍제공",
        employeePhone: "010-1111-2222",
      });
    });
    view.rerender(modeForm("service-feedback-link", <div data-testid="service-draft" />));
    const serviceButton = screen.getByRole("button", { name: /즉시 발송/ });
    await waitFor(() => expect(serviceButton).toBeEnabled());
    fireEvent.click(serviceButton);
    await waitFor(() => expect(mockedSendServiceRecordLink).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: /발송 중/ })).toBeDisabled();

    await act(async () => rejectSms({ isAxiosError: true, response: { status: 502, data: unknown } }));
    expect(screen.getByRole("button", { name: /발송 중/ })).toBeDisabled();
    expect(screen.getByTestId("service-draft")).toBeInTheDocument();
    expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'))
      .not.toBeInTheDocument();
    expect(useMessageFormStore.getState()).toEqual(expect.objectContaining({
      clientId: 20,
      name: "김산모",
      phone: "010-1111-1111",
      employeeId: 30,
      employeeName: "홍제공",
      employeePhone: "010-1111-2222",
    }));

    await act(async () => resolveService({
      data: { ok: true, jobId: "job-11", status: "sent", scheduledFor: "2026-07-10T00:00:00.000Z" },
    }));
    await waitFor(() => expect(
      document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'),
    ).toHaveTextContent("제공기록지 링크를 바로 보냈어요"));

    view.rerender(modeForm("sms"));
    await waitFor(() => expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeDisabled());
    expect(document.querySelector('[data-component="desktop_messages_sections_template-send-form_feedback"]'))
      .toHaveTextContent("작업 상태를 확인해 주세요");
  });
  it("keeps a definitive service result after a mode roundtrip", async () => {
    let finish!: (value: unknown) => void;
    mockedSendServiceRecordLink.mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
    useMessageFormStore.setState({ clientId: 20, name: "김산모", phone: "01011111111", employeeId: 30, employeeName: "홍제공", employeePhone: "01011112222" });
    const view = render(modeForm("service-feedback-link"));
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedSendServiceRecordLink).toHaveBeenCalledTimes(1));
    view.rerender(modeForm("sms"));
    view.rerender(modeForm("service-feedback-link"));
    await act(async () => finish({ data: { status: "sent" } }));
    expect(screen.getByRole("status")).toHaveTextContent("제공기록지 링크를 바로 보냈어요");
    expect(useMessageFormStore.getState().clientId).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    expect(mockedSendServiceRecordLink).toHaveBeenCalledTimes(1);
  });

  it("ignores an abandoned mode render when completing the committed SMS", async () => {
    let finish!: (value: unknown) => void;
    mockedSendSms.mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
    let changeMode!: (mode: "sms" | "service-feedback-link") => void;
    const suspended = jest.fn();
    const pending = new Promise(() => {});
    function SuspendOtherMode({ mode }: { mode: string }) {
      if (mode !== "sms") { suspended(); throw pending; }
      return null;
    }
    function ConcurrentForm() {
      const [mode, setMode] = useState<"sms" | "service-feedback-link">("sms");
      useLayoutEffect(() => { changeMode = setMode; }, []);
      return <Suspense fallback={null}>{modeForm(mode)}<SuspendOtherMode mode={mode} /></Suspense>;
    }
    render(<ConcurrentForm />);
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    await act(async () => startTransition(() => changeMode("service-feedback-link")));
    expect(suspended).toHaveBeenCalled();
    expect(screen.getByTestId("autocomplete-휴대 전화번호")).toHaveValue("01011111111");
    await act(async () => finish(buildSendSuccess()));
    expect(screen.getByRole("status")).toHaveTextContent("메시지 발송 요청 1건을 접수했어요");
    expect(useMessageFormStore.getState().phone).toBe("");
    expect(mockedSendSms).toHaveBeenCalledTimes(1);
  });

});


describe("D4 server preflight, draft keys, and queue outcomes", () => {
  it.each([
    { kind: "system", key: "INFO" },
    { kind: "branch", id: "info-copy" },
    undefined,
  ] as const)("carries the exact selected reference through preflight and send (%p)", async templateRef => {
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    render(<TemplateSendForm templateId="builtin:info" templateName="안내" message="동일한 본문" templateRef={templateRef} />);
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    const [preflightPayload, branch] = mockedCheckDuplicate.mock.calls[0]!;
    expect(mockedSendSms).toHaveBeenCalledWith(preflightPayload, branch);
    expect(preflightPayload.templateRef).toEqual(templateRef);
  });

  it("carries the exact server acknowledgement only after explicit approval", async () => {
    const preflight = duplicatePreflight([501, 502]);
    mockedCheckDuplicate.mockResolvedValue(preflight);
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await screen.findByRole("button", { name: "전송" });
    expect(mockedSendSms).not.toHaveBeenCalled();
    const [preflightPayload, branch] = mockedCheckDuplicate.mock.calls[0];
    expect(branch).toBe("branch-a");
    expect(preflightPayload).toEqual({ receiver: "010-1111-1111", message: "안내 메시지입니다.", msgType: "AUTO", triggerType: "immediate", idempotencyKey: expect.any(String) });
    expect(preflightPayload).not.toHaveProperty("duplicateDecision");
    fireEvent.click(screen.getByRole("button", { name: "전송" }));
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    expect(mockedSendSms.mock.calls[0]).toEqual([{ ...preflightPayload, duplicateDecision: { confirmed: true, checkedAt: CHECKED_AT, matchIds: [501, 502], payloadHash: "a".repeat(64) } }, "branch-a"]);
  });

  it("cancels the confirmation with zero send requests", async () => {
    mockedCheckDuplicate.mockResolvedValue(duplicatePreflight([501]));
    renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await screen.findByRole("button", { name: "전송" });
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument());
    expect(mockedSendSms).not.toHaveBeenCalled();
  });

  it.each(["body", "title", "recipient", "identity"])("clears the confirmation after a bound %s edit", async (edit) => {
    mockedCheckDuplicate.mockResolvedValue(duplicatePreflight([501]));
    const view = renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await screen.findByRole("button", { name: "전송" });
    if (edit === "body" || edit === "title") view.rerender(<TemplateSendForm templateId="builtin:info" templateName={edit === "title" ? "다른 제목" : "서비스 안내"} message={edit === "body" ? "새 본문" : "안내 메시지입니다."} />);
    else if (edit === "identity") {
      // An asynchronous identity update can complete while the modal owns focus.
      await act(async () => {
        useMessageFormStore.setState({ clientId: 42, name: "검수고객" });
      });
      expect(useMessageFormStore.getState()).toEqual(expect.objectContaining({ clientId: 42, name: "검수고객" }));
    }
    else fireEvent.change(screen.getByTestId("autocomplete-휴대 전화번호"), { target: { value: "01022222222" } });
    await waitFor(() => expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument());
    expect(mockedSendSms).not.toHaveBeenCalled();
  });

  it("keeps a same-draft retry key and generates new keys for edits and a later draft", async () => {
    const problem = createProblemDetails({ code: "VALIDATION_FAILED", requestId: "retry-key", status: 422, outcome: "NOT_APPLIED" });
    mockedSendSms.mockRejectedValue({ isAxiosError: true, response: { status: 422, data: problem } });
    const view = renderInfoForm();
    await queueRecipient("01011111111");
    const submit = async (count: number) => {
      fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
      await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(count));
      await waitFor(() => expect(screen.queryByRole("button", { name: /발송 중|확인 중/ })).not.toBeInTheDocument());
    };
    await submit(1);
    const key = mockedSendSms.mock.calls[0][0].idempotencyKey;
    expect(key).toEqual(expect.any(String));
    await submit(2);
    expect(mockedSendSms.mock.calls[1][0].idempotencyKey).toBe(key);
    view.rerender(<TemplateSendForm templateId="builtin:info" templateName="서비스 안내" message="새 본문" />);
    await submit(3);
    const editedKey = mockedSendSms.mock.calls[2][0].idempotencyKey;
    expect(editedKey).not.toBe(key);
    mockedSendSms.mockResolvedValue(buildSendSuccess());
    await submit(4);
    expect(mockedSendSms.mock.calls[3][0].idempotencyKey).toBe(editedKey);
    await queueRecipient("01011111111");
    await submit(5);
    expect(mockedSendSms.mock.calls[4][0].idempotencyKey).not.toBe(editedKey);
  });

  it("captures each batch payload/key/branch and preserves a newer editor during an in-flight request", async () => {
    let finish!: (value: ReturnType<typeof buildSendSuccess>) => void;
    mockedSendSms.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(1));
    const captured = JSON.parse(JSON.stringify(mockedSendSms.mock.calls[0])) as typeof mockedSendSms.mock.calls[number];
    view.rerender(<TemplateSendForm templateId="builtin:info" templateName="변경한 제목" message="편집 중인 새 본문" />);
    fireEvent.change(screen.getByTestId("autocomplete-휴대 전화번호"), { target: { value: "01022222222" } });
    await act(async () => finish(buildSendSuccess()));
    expect(mockedSendSms.mock.calls[0]).toEqual(captured);
    expect(captured).toEqual([expect.objectContaining({ receiver: "010-1111-1111", message: "안내 메시지입니다.", idempotencyKey: expect.any(String) }), "branch-a"]);
    expect(screen.getByTestId("autocomplete-휴대 전화번호")).toHaveValue("01022222222");
    expect(mockedSendSms).toHaveBeenCalledTimes(1);
  });

  it("refreshes a server conflict and requires a new explicit acknowledgement", async () => {
    const fresh = { ...duplicatePreflight([502]), payloadHash: "b".repeat(64) };
    mockedCheckDuplicate.mockResolvedValueOnce(duplicatePreflight([501])).mockResolvedValue(fresh);
    mockedSendSms.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { code: "REQUEST_CONFLICT" } } }).mockResolvedValue(buildSendSuccess());
    renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    fireEvent.click(await screen.findByRole("button", { name: "전송" }));
    await waitFor(() => expect(mockedCheckDuplicate).toHaveBeenCalledTimes(2));
    const approve = await screen.findByRole("button", { name: "전송" });
    await waitFor(() => expect(approve).toBeEnabled());
    expect(mockedSendSms).toHaveBeenCalledTimes(1);
    fireEvent.click(approve);
    await waitFor(() => expect(mockedSendSms).toHaveBeenCalledTimes(2));
    expect(mockedSendSms.mock.calls[1][0].duplicateDecision).toEqual({ confirmed: true, checkedAt: CHECKED_AT, matchIds: [502], payloadHash: "b".repeat(64) });
    expect(mockedSendSms.mock.calls[1][0].idempotencyKey).toBe(mockedSendSms.mock.calls[0][0].idempotencyKey);
  });

  it("fails closed when server preflight fails", async () => {
    mockedCheckDuplicate.mockRejectedValue(new Error("private provider detail"));
    renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("중복 발송 여부를 확인하지 못했어요"));
    expect(mockedSendSms).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).not.toHaveTextContent("private provider detail");
  });

  it.each(["queued", "deferred", "canceled", "mixed"] as const)("reports the literal %s queue result and counts", async (outcome) => {
    const statuses = outcome === "mixed" ? ["queued", "deferred", "canceled"] as const : [outcome];
    const response: SendMessageDeliverySmsQueueResponse = {
      provider: "aligo_sms", triggerType: "immediate",
      request: { receiver: "010-1111-1111", msgType: "AUTO", testMode: false, idempotencyKey: "server-key" }, outcome,
      items: statuses.map((status, index) => ({ jobId: `job-${index}`, messageLogId: 601 + index, recipientPhone: `0101111111${index}`, status, scheduledAt: "2026-11-07T00:00:00.000Z", reason: status === "queued" ? null : `quiet-hours-${status}` })),
    };
    mockedSendSms.mockResolvedValue(response);
    renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    const labels = { queued: "발송 대기", deferred: "심야 보류", canceled: "취소" };
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(`${labels[statuses[0]]} 1건`));
    for (const item of response.items) {
      expect(screen.getByRole("status")).toHaveTextContent(item.recipientPhone);
      expect(screen.getByRole("status")).toHaveTextContent(item.scheduledAt);
      if (item.reason) expect(screen.getByRole("status")).toHaveTextContent(item.reason);
    }
    expect(screen.getByRole("status")).not.toHaveTextContent("발송 요청 1건을 접수했어요");
    expect(mockedSendSms).toHaveBeenCalledTimes(1);
  });

  it.each([
    { outcome: "queued", items: [] },
    { outcome: "deferred", items: [{ jobId: "job", messageLogId: 1, recipientPhone: "01011111111", status: "queued", scheduledAt: "2026-11-07T00:00:00.000Z", reason: null }] },
    { outcome: "queued", items: [{ jobId: "job", messageLogId: 1, recipientPhone: "01011111111", status: "queued", scheduledAt: "invalid", reason: null }] },
  ])("locks a malformed queue envelope %#", async (malformed) => {
    mockedSendSms.mockResolvedValue({ provider: "aligo_sms", triggerType: "immediate", request: { receiver: "01011111111", msgType: "AUTO", testMode: false, idempotencyKey: "k" }, ...malformed } as never);
    renderInfoForm();
    await queueRecipient("01011111111");
    fireEvent.click(screen.getByRole("button", { name: /즉시 발송/ }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(MUTATION_FAILURE_MESSAGE));
    expect(screen.getByRole("button", { name: /즉시 발송/ })).toBeDisabled();
  });
});
