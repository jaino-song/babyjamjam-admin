import { randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ServiceRecordLinkResetDialog } from "@/components/app/clients/ServiceRecordLinkResetDialog";
import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { serviceRecordKeys } from "@/features/service-records/hooks/keys";
import { useSystemTemplate } from "@/features/system-templates/hooks";
import { eformsignApi } from "@/services/api";
import { useMessageFormStore } from "@/stores/message-form-store";
import { renderServiceRecordLinks, SERVICE_RECORD_LINK_DEFAULT_TEMPLATE } from "@babyjamjam/shared/message/service-record-links";
import type { AdminServiceRecordCaseSummary, ServiceRecordOverview } from "@babyjamjam/shared/types/service-record";

import { ServiceRecordLinkMessageForm } from "../ServiceRecordLinkMessageForm";
import { TemplateSendForm } from "../TemplateSendForm";

jest.mock("@/features/system-templates/hooks", () => ({ useSystemTemplate: jest.fn() }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: { getClientOverview: jest.fn(), prepareLink: jest.fn(), sendLink: jest.fn(), resetLink: jest.fn() },
}));
jest.mock("@/services/api", () => ({
  messageDeliveryApi: {},
  eformsignApi: { prepareReceiptLink: jest.fn(), sendReceiptLink: jest.fn() },
}));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({ onChange, onManualInputChange }: {
    onChange: (id: number, employee: unknown) => void;
    onManualInputChange: (name: string) => void;
  }) => (
    <>
      <button type="button" onClick={() => onChange(31, { name: "주관리사", phone: "01011112222" })}>주관리사 선택</button>
      <button type="button" onClick={() => onChange(32, { name: "보조관리사", phone: "01033334444" })}>보조관리사 선택</button>
      <button type="button" onClick={() => onManualInputChange("수동 관리사")}>관리사 수동 입력</button>
    </>
  ),
}));
jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: ({ onChange }: { onChange: (id: number, client: unknown) => void }) => (
    <button type="button" onClick={() => onChange(20, { name: "테스트 산모", phone: "01055556666" })}>산모 선택</button>
  ),
}));
jest.mock("../../templates/AutoFillMsgCard", () => ({
  AutoFillMsgCard: ({ message }: { message: string }) => <pre aria-label="메시지 미리보기">{message}</pre>,
}));

const scheduleId = 11;
const requestId = expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
const caseIds = [
  "10000000-0000-4000-8000-000000000001",
  "10000000-0000-4000-8000-000000000002",
];
const expiry = "2099-12-20T15:00:00.000Z";
const api = jest.mocked(serviceRecordsApi);

function overview(secondEmployee = 31, secondVersion = 7): ServiceRecordOverview {
  return {
    legacyLinkAssignment: null, record: null, assignments: [],
    cases: caseIds.map((caseId, index): AdminServiceRecordCaseSummary => {
      const employeeId = index === 0 ? 31 : secondEmployee;
      return {
        caseId, babyId: `20000000-0000-4000-8000-00000000000${index + 1}`,
        rank: index + 1, babyCount: 2, legacyName: null, retired: false, status: "IN_PROGRESS",
        assignees: [{ id: employeeId, name: employeeId === 31 ? "주관리사" : "보조관리사" }],
        linkAssignments: [{ scheduleId, employeeId, assignmentVersion: index === 0 ? 3 : secondVersion }],
        totalSessions: 5, submittedSessions: 0,
      };
    }),
    scheduleProjection: { entries: [], blockingReasons: [] },
  };
}

function prepared(employeeId: number, selection: number[], secondVersion = 7) {
  const members = selection.map((index) => {
    const preparedLinkToken = `efl_${(index === 0 ? "A" : "B").repeat(42)}${secondVersion % 10}`;
    return {
      caseId: caseIds[index], babyId: `20000000-0000-4000-8000-00000000000${index + 1}`,
      activeRank: index + 1, assignmentVersion: index === 0 ? 3 : secondVersion,
      serviceRecordUrl: `https://example.test/service-record/${preparedLinkToken}`, preparedLinkToken, expiresAt: expiry,
    };
  });
  return {
    kind: "group" as const, employeeId, householdBabyCount: 2, members, buttonUrl: null,
    previewContent: members.map((member) =>
      `${member.activeRank === 1 ? "첫째" : "둘째"} 아기 제공기록지\n${member.serviceRecordUrl}`).join("\n\n"),
  };
}

function renderComposer(mode: "service-feedback-link" | "receipt-link" = "service-feedback-link", resetCaseId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Composer() {
    const [message, setMessage] = useState("");
    const [resetCase, setResetCase] = useState<string>();
    return (
      <>
        <ServiceRecordLinkMessageForm mode={mode} onPreviewMessageChange={setMessage}
          renderLayout={({ fields, messageCard, ...layout }) => (
            <>
              <TemplateSendForm {...layout} templateId="system-link" templateName="링크" message={message}>
                {fields}
              </TemplateSendForm>
              {messageCard}
            </>
          )}
        />
        {resetCaseId ? (
          <button type="button" onClick={() => setResetCase(resetCaseId)}>둘째 아기 링크 재설정 열기</button>
        ) : null}
        <ServiceRecordLinkResetDialog dataComponent="desktop_clients_detail_reset-link"
          target={resetCase ? { clientId: 20, caseId: resetCase, scheduleId: 11, employeeId: 31 } : null} onClose={() => setResetCase(undefined)} />
      </>
    );
  }
  render(<QueryClientProvider client={client}><Composer /></QueryClientProvider>);
  return client;
}

const send = () => screen.getByRole("button", { name: "즉시 발송" });
const preview = () => screen.getByLabelText("메시지 미리보기").textContent;
const select = (name = "주관리사 선택") => {
  fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.click(screen.getByRole("button", { name: "산모 선택" }));
};

function mockReset(secondVersion: number) {
  const [{ caseId, babyId, activeRank, assignmentVersion, serviceRecordUrl, expiresAt }] = prepared(31, [1], secondVersion).members;
  const second = { caseId, babyId, activeRank, assignmentVersion, serviceRecordUrl, expiresAt };
  api.resetLink.mockResolvedValue({ data: { kind: "group", employeeId: 31, members: [second] } } as never);
  return second;
}

async function resetSecond() {
  fireEvent.click(screen.getByRole("button", { name: "둘째 아기 링크 재설정 열기" }));
  const approval = await screen.findByRole("dialog", { name: /재설정하시겠습니까/ });
  fireEvent.click(within(approval).getByRole("button", { name: "링크 재설정" }));
}

const originalTextDecoder = Object.getOwnPropertyDescriptor(globalThis, "TextDecoder");
const originalResizeObserver = globalThis.ResizeObserver;
const originalRandomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
beforeAll(() => {
  Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: TextDecoder });
  Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterAll(() => {
  if (originalTextDecoder) Object.defineProperty(globalThis, "TextDecoder", originalTextDecoder);
  else Reflect.deleteProperty(globalThis, "TextDecoder");
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalRandomUUID) Object.defineProperty(globalThis.crypto, "randomUUID", originalRandomUUID);
  else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
});

beforeEach(() => {
  jest.resetAllMocks();
  document.cookie = "selected_branch_id=branch-a; path=/";
  useMessageFormStore.getState().resetAll();
  jest.mocked(useSystemTemplate).mockReturnValue({
    data: { content: "{{serviceRecordLinks}}", requiredVariables: [{ key: "serviceRecordLinks", label: "아기별 제공기록지" }] },
  } as never);
  api.getClientOverview.mockResolvedValue({ data: overview() } as never);
  api.sendLink.mockResolvedValue({ data: { status: "sent" } } as never);
});

it("the composer prepares one employee with both assigned cases", async () => {
  const response = prepared(31, [0, 1]);
  api.prepareLink.mockResolvedValue({ data: response } as never);
  renderComposer();
  expect(send()).toBeDisabled();
  select();
  await waitFor(() => expect(preview()).toBe(response.previewContent));
  expect(screen.getByRole("checkbox", { name: "첫째 아기" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "둘째 아기" })).toBeChecked();
  expect(api.prepareLink).toHaveBeenCalledTimes(1);
  expect(api.prepareLink).toHaveBeenCalledWith(11, { employeeId: 31, caseIds, recipientPhone: "01011112222" });
  fireEvent.click(send());
  expect(api.sendLink.mock.calls).toEqual([[11, {
    employeeId: 31, recipientPhone: "01011112222", requestId,
    members: response.members.map(({ caseId, assignmentVersion, preparedLinkToken }) =>
      ({ caseId, assignmentVersion, preparedLinkToken })),
  }]]);
});

const bundleToken = `efl_bundle__${"B".repeat(35)}`;
const bundleUrl = `https://example.test/service-record/${bundleToken}`;

function bundleFor(template: string) {
  const group = prepared(31, [0, 1]);
  const members = group.members.map((member) => ({ ...member, serviceRecordUrl: bundleUrl, preparedLinkToken: bundleToken }));
  const rendered = renderServiceRecordLinks({
    version: 2, template, householdBabyCount: 2,
    variables: { employeeName: "주관리사", clientName: "테스트 산모", serviceStartDate: "2026-12-20" },
    members: members.map(({ activeRank }) => ({ activeRank, url: bundleUrl })),
  });
  if (!rendered.ok) throw new Error(rendered.reason);
  return {
    ...group, members, version: 2 as const, bundleId: "30000000-0000-4000-8000-000000000001",
    serviceRecordUrl: bundleUrl, previewContent: rendered.content, buttonUrl: rendered.buttonUrl,
  };
}

it.each([
  SERVICE_RECORD_LINK_DEFAULT_TEMPLATE,
  "작성 부탁드려요.\n{{serviceRecordUrl}}\n{{serviceRecordLinks}}",
])("uses the renderer's v2 preview and retries the versioned send with the same request ID", async (template) => {
  const response = bundleFor(template);
  jest.mocked(useSystemTemplate).mockReturnValue({ data: { content: template } } as never);
  api.prepareLink.mockResolvedValue({ data: response } as never);
  api.sendLink.mockRejectedValueOnce(new Error("Network Error"));
  renderComposer();
  select();

  await waitFor(() => expect(preview()).toBe(response.previewContent));
  expect(preview()?.split(bundleUrl)).toHaveLength(2);
  expect(preview()).toContain("첫째");
  expect(preview()).toContain("둘째");
  await act(async () => { fireEvent.click(send()); });
  await act(async () => { fireEvent.click(send()); });

  expect(api.sendLink).toHaveBeenCalledTimes(2);
  const body = api.sendLink.mock.calls[0]?.[1];
  expect(body).toEqual({
    employeeId: 31, recipientPhone: "01011112222", requestId, version: 2,
    members: response.members.map(({ caseId, assignmentVersion, preparedLinkToken }) =>
      ({ caseId, assignmentVersion, preparedLinkToken })),
  });
  expect(api.sendLink.mock.calls[1]?.[1]).toEqual(body);
});

it.each([
  ["employee", (bundle: ReturnType<typeof bundleFor>) => ({ ...bundle, employeeId: 32 })],
  ["button", (bundle: ReturnType<typeof bundleFor>) => ({ ...bundle, buttonUrl: null })],
  ["repeated URL", (bundle: ReturnType<typeof bundleFor>) => ({ ...bundle, previewContent: bundle.previewContent + `\n${bundleUrl}` })],
  ["assignment version", (bundle: ReturnType<typeof bundleFor>) => ({
    ...bundle, members: [bundle.members[0], { ...bundle.members[1], assignmentVersion: 8 }],
  })],
  ["baby ID", (bundle: ReturnType<typeof bundleFor>) => ({
    ...bundle, members: [bundle.members[0], { ...bundle.members[1], babyId: bundle.members[0].babyId }],
  })],
  ["active rank", (bundle: ReturnType<typeof bundleFor>) => ({
    ...bundle, members: [
      { ...bundle.members[1], activeRank: bundle.members[0].activeRank },
      { ...bundle.members[0], activeRank: bundle.members[1].activeRank },
    ],
  })],
  ["member token", (bundle: ReturnType<typeof bundleFor>) => ({
    ...bundle, members: [bundle.members[0], { ...bundle.members[1], preparedLinkToken: prepared(31, [1]).members[0].preparedLinkToken }],
  })],
  ["unversioned bundle", (bundle: ReturnType<typeof bundleFor>) => ({ ...bundle, version: undefined })],
] as const)("blocks a mismatched v2 preparation (%s)", async (_label, change) => {
  api.prepareLink.mockResolvedValue({ data: change(bundleFor("{{serviceRecordLinks}}")) } as never);
  renderComposer();
  select();

  expect(await screen.findByRole("button", { name: "링크 다시 준비" })).toBeVisible();
  expect(send()).toBeDisabled();
  expect(preview()).not.toContain(bundleUrl);
  expect(api.sendLink).not.toHaveBeenCalled();
});

it("saved baby names label the active ranks while selection still sends the selected case's link", async () => {
  const data = overview();
  const [firstCase, secondCase] = data.cases ?? [];
  api.getClientOverview.mockResolvedValue({
    data: { ...data, cases: [
      { ...secondCase, babyName: "이애기" },
      { ...firstCase, babyName: " 이아기 " },
    ] },
  } as never);
  const both = prepared(31, [0, 1]);
  const onlySecond = prepared(31, [1]);
  api.prepareLink.mockResolvedValueOnce({ data: both } as never)
    .mockResolvedValueOnce({ data: onlySecond } as never);
  renderComposer();
  select();
  await waitFor(() => expect(preview()).toBe(both.previewContent));

  const first = screen.getByRole("checkbox", { name: "첫째(이아기)" });
  const second = screen.getByRole("checkbox", { name: "둘째(이애기)" });
  expect(first).toBeChecked();
  expect(second).toBeChecked();
  fireEvent.click(first);
  expect(first).not.toBeChecked();
  expect(second).toBeChecked();
  await waitFor(() => expect(preview()).toBe(onlySecond.previewContent));
  expect(api.prepareLink).toHaveBeenLastCalledWith(scheduleId, {
    employeeId: 31, caseIds: [caseIds[1]], recipientPhone: "01011112222",
  });
  await act(async () => { fireEvent.click(send()); });
  expect(api.sendLink.mock.calls).toEqual([[scheduleId, {
    employeeId: 31, recipientPhone: "01011112222", requestId,
    members: [{ caseId: caseIds[1], assignmentVersion: 7, preparedLinkToken: onlySecond.members[0].preparedLinkToken }],
  }]]);
});

it("the assistant sees only the selected baby and server preview", async () => {
  api.getClientOverview.mockResolvedValue({ data: overview(32) } as never);
  const response = prepared(32, [1]);
  api.prepareLink.mockResolvedValue({ data: response } as never);
  renderComposer();
  select("보조관리사 선택");
  await waitFor(() => expect(preview()).toBe(response.previewContent));
  expect(screen.queryByRole("checkbox", { name: "첫째 아기" })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "둘째 아기" })).toBeChecked();
  expect(api.prepareLink).toHaveBeenCalledWith(11, { employeeId: 32, caseIds: [caseIds[1]], recipientPhone: "01033334444" });
  fireEvent.click(send());
  expect(api.sendLink).toHaveBeenCalledWith(11, {
    employeeId: 32, recipientPhone: "01033334444", requestId,
    members: [{ caseId: caseIds[1], assignmentVersion: 7, preparedLinkToken: response.members[0].preparedLinkToken }],
  });
});

it("reuses a request after a lost response and renews it after a definite answer", async () => {
  const response = prepared(31, [0, 1]);
  api.prepareLink.mockResolvedValue({ data: response } as never);
  api.sendLink.mockRejectedValueOnce(new Error("Network Error"))
    .mockRejectedValueOnce({ response: { status: 400 } });
  renderComposer();
  select();
  await waitFor(() => expect(preview()).toBe(response.previewContent));

  for (let press = 1; press <= 3; press += 1) {
    await act(async () => { fireEvent.click(send()); });
    expect(api.sendLink).toHaveBeenCalledTimes(press);
  }
  const ids = api.sendLink.mock.calls.map(([, body]) => body && "requestId" in body ? body.requestId : undefined);
  expect(ids).toEqual([requestId, ids[0], requestId]);
  expect(ids[2]).not.toBe(ids[0]);
});

it("a stale preparation cannot submit after changing the selected employee", async () => {
  const primary = prepared(31, [0]);
  const assistant = prepared(32, [1]);
  let resolvePrimary!: (value: { data: typeof primary }) => void;
  const primaryRequest = new Promise<{ data: typeof primary }>((resolve) => { resolvePrimary = resolve; });
  api.getClientOverview.mockResolvedValue({ data: overview(32) } as never);
  api.prepareLink.mockReturnValueOnce(primaryRequest as never).mockResolvedValueOnce({ data: assistant } as never);
  renderComposer();
  select();
  await waitFor(() => expect(api.prepareLink).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "보조관리사 선택" }));
  expect(send()).toBeDisabled();
  fireEvent.click(send());
  expect(api.sendLink).not.toHaveBeenCalled();
  await waitFor(() => expect(preview()).toBe(assistant.previewContent));
  await act(async () => resolvePrimary({ data: primary }));
  expect(preview()).toBe(assistant.previewContent);
});

it("changing one baby reset does not include the sibling", async () => {
  const second = mockReset(7);
  renderComposer("service-feedback-link", second.caseId);
  await resetSecond();
  expect(api.getClientOverview).toHaveBeenCalledWith(20, second.caseId);
  await waitFor(() => expect(api.resetLink.mock.calls).toEqual([[11, {
    employeeId: 31, members: [{ caseId: second.caseId, assignmentVersion: 7 }],
  }]]));
  expect(await screen.findByRole("textbox", { name: "제공기록지 링크" })).toHaveValue(second.serviceRecordUrl);
  expect(api.sendLink).not.toHaveBeenCalled();
});

it("receipt mode keeps its original preparation and preview", async () => {
  jest.mocked(useSystemTemplate).mockReturnValue({ data: { content: "{{name}}|{{phone}}|{{receiptUrl}}" } } as never);
  const receipt = {
    clientId: 20, clientName: "테스트 산모", recipientPhone: "01055556666", documentId: "doc-receipt",
    receiptUrl: "https://example.test/receipt/receipt", expiresAt: expiry,
  };
  jest.mocked(eformsignApi.prepareReceiptLink).mockResolvedValue(receipt);
  renderComposer("receipt-link");
  fireEvent.click(screen.getByRole("button", { name: "산모 선택" }));
  await waitFor(() => expect(preview()).toBe(`테스트 산모|01055556666|${receipt.receiptUrl}`));
  expect(eformsignApi.prepareReceiptLink).toHaveBeenCalledWith(20);
  expect(api.getClientOverview).not.toHaveBeenCalled();
  expect(api.prepareLink).not.toHaveBeenCalled();
});

it("a selected record uses the registered phone while generic composition stays editable", async () => {
  api.prepareLink.mockResolvedValue({ data: prepared(31, [0, 1]) } as never);
  renderComposer();
  const phone = () => screen.getByRole("textbox", { name: /관리사님 전화번호/ });
  expect(phone()).toBeEnabled();
  fireEvent.change(phone(), { target: { value: "01099998888" } });
  expect(phone()).toHaveValue("010-9999-8888");
  expect(api.prepareLink).not.toHaveBeenCalled();
  select();
  await waitFor(() => expect(phone()).toBeDisabled());
  expect(phone()).toHaveValue("010-1111-2222");
  fireEvent.click(screen.getByRole("button", { name: "관리사 수동 입력" }));
  expect(phone()).toBeEnabled();
  fireEvent.change(phone(), { target: { value: "01077778888" } });
  expect(phone()).toHaveValue("010-7777-8888");
  expect(send()).toBeDisabled();
});

it("a same-employee case version refresh discards old preparation and resets with its new version", async () => {
  const old = prepared(31, [0, 1], 7);
  api.prepareLink.mockResolvedValueOnce({ data: old } as never).mockReturnValue(new Promise(() => {}));
  const second = mockReset(9);
  const client = renderComposer("service-feedback-link", second.caseId);
  select();
  await waitFor(() => expect(preview()).toBe(old.previewContent));
  expect(send()).toBeEnabled();

  api.getClientOverview.mockResolvedValue({ data: overview(31, 9) } as never);
  await act(async () => { await client.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(20) }); });
  await waitFor(() => expect(api.prepareLink).toHaveBeenCalledTimes(2));
  expect(send()).toBeDisabled();
  expect(preview()).not.toContain(old.members[1].serviceRecordUrl);
  fireEvent.click(send());
  expect(api.sendLink).not.toHaveBeenCalled();

  await resetSecond();
  await waitFor(() => expect(api.resetLink.mock.calls).toEqual([[11, {
    employeeId: 31, members: [{ caseId: second.caseId, assignmentVersion: 9 }],
  }]]));
  expect(api.sendLink).not.toHaveBeenCalled();
});

it("changing selected cases discards the old links before the next preparation finishes", async () => {
  const both = prepared(31, [0, 1]);
  const onlyFirst = prepared(31, [0]);
  let resolveFirst!: (value: { data: typeof onlyFirst }) => void;
  const onlyFirstRequest = new Promise<{ data: typeof onlyFirst }>((resolve) => { resolveFirst = resolve; });
  api.prepareLink.mockResolvedValueOnce({ data: both } as never).mockReturnValueOnce(onlyFirstRequest as never);
  renderComposer();
  select();
  await waitFor(() => expect(preview()).toBe(both.previewContent));

  fireEvent.click(screen.getByRole("checkbox", { name: "둘째 아기" }));
  expect(send()).toBeDisabled();
  expect(preview()).not.toContain(both.members[1].serviceRecordUrl);
  expect(api.prepareLink).toHaveBeenLastCalledWith(11, { employeeId: 31, caseIds: [caseIds[0]], recipientPhone: "01011112222" });
  fireEvent.click(send());
  expect(api.sendLink).not.toHaveBeenCalled();

  await act(async () => resolveFirst({ data: onlyFirst }));
  expect(preview()).toBe(onlyFirst.previewContent);
  expect(send()).toBeEnabled();
});

it.each(["before", "after"])("a refetch caused by preparing the link (%s the response) does not prepare it again", async (timing) => {
  const response = prepared(31, [0]);
  let respond!: (value: { data: typeof response }) => void;
  api.prepareLink.mockReturnValue(new Promise((resolve) => { respond = resolve as typeof respond; }) as never);
  api.getClientOverview.mockImplementation(async () => ({ data: overview(32) }) as never);
  const client = renderComposer();
  select();
  await waitFor(() => expect(api.prepareLink).toHaveBeenCalledTimes(1));
  // The realtime stream announces the token write and refetches the unchanged overview.
  const refetch = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await client.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(20) });
  });

  if (timing === "before") await refetch();
  await act(async () => respond({ data: response }));
  if (timing === "after") await refetch();

  await waitFor(() => expect(send()).toBeEnabled());
  expect(api.getClientOverview).toHaveBeenCalledTimes(2);
  expect(preview()).toBe(response.previewContent);
  expect(api.prepareLink).toHaveBeenCalledTimes(1);
});

it.each([false, true])("a refused link is replaced by a freshly prepared one (refetch in progress: %s)", async (refetching) => {
  const old = prepared(31, [0, 1]);
  const fresh = prepared(31, [0, 1], 7);
  fresh.members[1].preparedLinkToken = `efl_${"C".repeat(43)}`;
  fresh.members[1].serviceRecordUrl = `https://example.test/service-record/${fresh.members[1].preparedLinkToken}`;
  fresh.previewContent = fresh.previewContent.replace(old.members[1].serviceRecordUrl, fresh.members[1].serviceRecordUrl);
  api.prepareLink.mockResolvedValueOnce({ data: old } as never).mockResolvedValue({ data: fresh } as never);
  let refuse!: (error: Error) => void;
  api.sendLink.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }) as never);
  const client = renderComposer();
  select();
  await waitFor(() => expect(send()).toBeEnabled());
  fireEvent.click(send());
  let finishRefetch: (() => void) | undefined;
  if (refetching) {
    api.getClientOverview.mockReturnValueOnce(new Promise((resolve) => {
      finishRefetch = () => resolve({ data: overview() } as never);
    }) as never);
    await act(async () => {
      void client.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(20) });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await act(async () => refuse(Object.assign(new Error("refused"), { response: { status: 400, data: {} } })));
  await act(async () => finishRefetch?.());

  await waitFor(() => expect(preview()).toBe(fresh.previewContent));
  expect(send()).toBeEnabled();
  expect(api.prepareLink).toHaveBeenCalledTimes(2);
});
