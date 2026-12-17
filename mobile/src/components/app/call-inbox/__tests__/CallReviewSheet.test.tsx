import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { normalizeApiError } from "@babyjamjam/shared";
import { createProblemDetails, resolveProblemMessage } from "@babyjamjam/shared/errors/problem-details";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { AxiosHeaders } from "axios";

import { fieldMessageId } from "@/components/app/ui/FieldLabelRow";
import { clientsApi } from "@/features/clients/api/clients.api";
import { toast } from "@/hooks/use-toast";
import { NEUTRAL_SPEAKER, type ClientDraftDetail } from "@/lib/call-inbox/types";
import { CallReviewSheet } from "../CallReviewSheet";
import { transcriptTurnId } from "../TranscriptView";

// scrollIntoView is not implemented in jsdom
beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});

// --------------------------------------------------------------------------
// Hook mocks
// --------------------------------------------------------------------------

const mockConfirmMutateAsync = jest.fn();
const mockDiscardMutateAsync = jest.fn();
const mockPatchMutate = jest.fn();
const mockUseClientDraft = jest.fn();
const mockRefreshAfterStale = jest.fn();

jest.mock("@/hooks/useCallInbox", () => ({
  useClientDraft: (...args: unknown[]) => mockUseClientDraft(...args),
  useCallInboxTerminationRefresh: () => mockRefreshAfterStale,
  useConfirmDraft: () => ({
    mutateAsync: mockConfirmMutateAsync,
    isPending: false,
  }),
  useDiscardDraft: () => ({
    mutateAsync: mockDiscardMutateAsync,
    isPending: false,
  }),
  usePatchDraft: () => ({
    mutate: mockPatchMutate,
    mutateAsync: jest.fn(),
    isPending: false,
  }),
  // Unused by CallReviewSheet but keep the module consistent
  useClientDrafts: jest.fn(),
  useCallRecords: jest.fn(),
  usePendingDraftCount: jest.fn(),
  useCallRecord: jest.fn(),
}));

jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: () => <div data-testid="client-autocomplete-stub" />,
}));

// toast is a side-effect only; mock to suppress DOM noise
jest.mock("@/hooks/use-toast", () => ({
  toast: jest.fn(),
}));

jest.mock("@/features/clients/api/clients.api", () => ({
  clientsApi: { previewTermination: jest.fn() },
}));

// --------------------------------------------------------------------------
// Shared fixture
// --------------------------------------------------------------------------

const baseDetail = {
  id: "draft-1",
  type: "NEW_CLIENT" as const,
  status: "PENDING" as const,
  clientId: null,
  callRecordId: "rec-1",
  requestSummary: "산후도우미 신규 문의",
  extractionMeta: { model: "gemini-2.5-flash", promptVersion: "v1" },
  proposals: [
    { field: "name", value: "김서연", evidence: "김서연이요", confidence: "high" as const },
    {
      field: "dueDate",
      value: "2026-07-15",
      evidence: "7월 15일이 예정일이에요",
      confidence: "high" as const,
    },
    {
      field: "address",
      value: "인천 부평구",
      evidence: "부평구청 근처 살아요",
      confidence: "low" as const,
    },
  ],
  callRecord: {
    id: "rec-1",
    driveFileId: "drive-1",
    fileName: "통화 녹음 김서연.m4a",
    recordedAt: "2026-06-10T05:02:11.000Z",
    createdAt: "2026-06-10T05:02:11.000Z",
    transcript: [
      { speaker: "아이미래로", text: "네, 아이미래로입니다." },
      { speaker: "산모", text: "7월 15일이 예정일이에요" },
    ],
    summary: null,
    category: "NEW_CONSULTATION" as const,
    callerName: "김서연",
    callerPhone: "01048217763",
    matchedClient: null,
  },
  client: null,
  reviewedBy: null,
  reviewedAt: null,
  discardReason: null,
  createdAt: "2026-06-10T05:10:00.000Z",
};

// --------------------------------------------------------------------------
// Tests
// --------------------------------------------------------------------------

describe("CallReviewSheet — client termination", () => {
  const preview = jest.mocked(clientsApi.previewTermination);
  const statusProposal = {
    field: "serviceStatus",
    value: "terminated",
    currentValue: "active",
    confidence: "low" as const,
    evidence: "",
  };
  const nameProposal = { field: "name", value: "QA-고객", confidence: "high" as const, evidence: "" };
  const client = { id: 7, name: "QA-고객", phone: "", serviceStatus: "active" };
  const mixedGuidance = "중단은 다른 변경과 함께 적용할 수 없어요. 다른 항목을 끄고 중단만 적용하거나, 중단을 끄고 나머지를 적용한 뒤 고객 화면에서 중단해 주세요.";
  const apply = () => screen.getByRole("button", { name: /변경 적용/ });
  const statusSwitch = () => screen.getByRole("switch", { name: "서비스 상태 포함" });

  function previewResponse(data: ClientTerminationPreview): Awaited<ReturnType<typeof preview>> {
    return { data, status: 200, statusText: "OK", headers: {}, config: { headers: new AxiosHeaders() } };
  }

  function mockDraft(overrides: Partial<ClientDraftDetail> = {}) {
    const data: ClientDraftDetail = {
      ...baseDetail,
      type: "CLIENT_UPDATE",
      clientId: client.id,
      client,
      proposals: [statusProposal],
      ...overrides,
    };
    mockUseClientDraft.mockReturnValue({ data, isLoading: false });
    return data;
  }

  function renderDraft(overrides: Partial<ClientDraftDetail> = {}) {
    const onClose = jest.fn();
    mockDraft(overrides);
    render(<CallReviewSheet draftId="draft-1" onClose={onClose} />);
    return onClose;
  }

  async function openConfirmation() {
    fireEvent.click(apply());
    await screen.findByText("지금 기준 예상");
    return screen.getByRole("button", { name: "중단하기" });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockRefreshAfterStale.mockReset();
    mockConfirmMutateAsync.mockReset().mockResolvedValue({ clientId: client.id });
    preview.mockReset().mockResolvedValue(previewResponse({
      state: "estimate",
      terminatedOn: "2026-11-10",
      recordWindowClosesAt: "2026-11-10T23:59:00+09:00",
      endDate: { before: null, estimate: "2026-11-10", basis: "RETRY_FINALIZING" },
      sessionCount: { before: 10, estimate: 5 },
      sessionCut: null,
      cases: [],
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("shows a read-only 중단 proposal with the include switch and low-confidence caution", () => {
    renderDraft();

    expect(screen.getByText("서비스 상태").tagName).toBe("SPAN");
    expect(screen.getByText("중단")).toBeVisible();
    expect(screen.getByText("진행중")).toBeVisible();
    expect(screen.getByText("⚠ 확신도 낮음")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "서비스 상태" })).not.toBeInTheDocument();
    expect(statusSwitch()).toBeChecked();
  });

  it("previews once, then sends only the flagged status despite two confirmation presses", async () => {
    const onClose = renderDraft();
    const applyButton = apply();
    fireEvent.click(applyButton);
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    await screen.findByText("지금 기준 예상");
    const confirm = screen.getByRole("button", { name: "중단하기" });

    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith(client.id);
    expect(applyButton).toBeDisabled();
    expect(screen.getByRole("dialog", { name: "서비스를 중단할까요?" })).toBeVisible();
    expect(screen.getByText(/오늘 23:59까지/)).toBeVisible();
    expect(screen.getByText("5일")).toBeVisible();
    expect(screen.getByRole("button", { name: "취소" })).toBeVisible();

    jest.useFakeTimers();
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });

    expect(mockConfirmMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockConfirmMutateAsync).toHaveBeenCalledWith({
      changes: { serviceStatus: "terminated" },
      confirmTermination: true,
      expectedClientId: client.id,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const successToast = { title: "서비스를 중단했어요", variant: "success" };
    act(() => jest.advanceTimersByTime(419));
    expect(toast).not.toHaveBeenCalledWith(successToast);
    act(() => jest.advanceTimersByTime(1));
    expect(toast).toHaveBeenCalledWith(successToast);
  });

  it("closes on cancel without applying the draft", async () => {
    const onClose = renderDraft();
    await openConfirmation();

    fireEvent.click(screen.getByRole("button", { name: "취소" }));

    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(apply()).toBeEnabled();
  });

  it("sends the previewed target even if the draft object changes before the next render", async () => {
    const draft = mockDraft();
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    const confirm = await openConfirmation();

    // Change the hook fixture without committing a re-render. The click must use the open preview's ID.
    draft.clientId = 8;
    await act(async () => { fireEvent.click(confirm); });

    expect(preview).toHaveBeenCalledWith(client.id);
    expect(mockConfirmMutateAsync).toHaveBeenCalledWith({
      changes: { serviceStatus: "terminated" },
      confirmTermination: true,
      expectedClientId: client.id,
    });
  });

  it("closes and refreshes without applying when the draft is re-linked during confirmation", async () => {
    const onClose = jest.fn();
    const sheet = <CallReviewSheet draftId="draft-1" onClose={onClose} />;
    mockDraft();
    const { rerender } = render(sheet);
    await openConfirmation();

    mockDraft({ clientId: 8, client: { ...client, id: 8 } });
    rerender(<CallReviewSheet draftId="draft-1" onClose={onClose} />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith({
      title: resolveProblemMessage("REQUEST_CONFLICT", "ko-KR"),
      variant: "destructive",
    });
    expect(mockRefreshAfterStale).toHaveBeenCalledWith(client.id);
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("blocks mixed changes before preview and clears the status guidance when the name is excluded", async () => {
    renderDraft({ proposals: [nameProposal, statusProposal] });
    expect(screen.queryByText(mixedGuidance)).not.toBeInTheDocument();
    fireEvent.click(apply());

    const guidance = screen.getByText(mixedGuidance);
    const includeStatus = statusSwitch();
    expect(guidance.parentElement).toContainElement(includeStatus);
    expect(includeStatus).toHaveAttribute("aria-describedby", guidance.id);
    expect(includeStatus).toHaveAccessibleDescription(mixedGuidance);
    expect(preview).not.toHaveBeenCalled();
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("switch", { name: "산모명 포함" }));
    expect(screen.queryByText(mixedGuidance)).not.toBeInTheDocument();
    expect(includeStatus).not.toHaveAttribute("aria-describedby");

    const confirm = await openConfirmation();
    await act(async () => { fireEvent.click(confirm); });
    expect(mockConfirmMutateAsync).toHaveBeenCalledWith({
      changes: { serviceStatus: "terminated" },
      confirmTermination: true,
      expectedClientId: client.id,
    });
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "서비스를 중단했어요", variant: "success" }));
  });

  it("describes both controls for typed mixed termination and clears guidance on edit", () => {
    renderDraft({ proposals: [nameProposal, { ...statusProposal, value: "waiting" }] });
    const input = screen.getByRole("textbox", { name: "서비스 상태" });
    fireEvent.change(input, { target: { value: "terminated" } });
    fireEvent.click(apply());

    const guidance = screen.getByText(mixedGuidance);
    const fieldId = fieldMessageId(input.id);
    expect(input).toHaveAttribute("aria-describedby", `${fieldId} ${guidance.id}`);
    expect(statusSwitch()).toHaveAttribute("aria-describedby", guidance.id);
    expect(preview).not.toHaveBeenCalled();
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "산모명" }), { target: { value: "QA-수정" } });
    expect(screen.queryByText(mixedGuidance)).not.toBeInTheDocument();
    expect(input).toHaveAttribute("aria-describedby", fieldId);
  });

  it("blocks mixed termination with an included boolean proposal", async () => {
    renderDraft({
      proposals: [statusProposal, { field: "breastPump", value: true, confidence: "high", evidence: "" }],
    });

    await act(async () => { fireEvent.click(apply()); });

    expect(preview).not.toHaveBeenCalled();
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText(mixedGuidance)).toBeVisible();
  });

  it("blocks mixed termination with an address cleared to null", async () => {
    renderDraft({
      proposals: [statusProposal, { field: "address", value: "서울", confidence: "high", evidence: "" }],
    });
    fireEvent.change(screen.getByRole("textbox", { name: "주소" }), { target: { value: "" } });

    await act(async () => { fireEvent.click(apply()); });

    expect(preview).not.toHaveBeenCalled();
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText(mixedGuidance)).toBeVisible();
  });

  it("closes after a preview error, shows the read error, and enables apply", async () => {
    const error = new Error("preview unavailable");
    preview.mockRejectedValueOnce(error);
    renderDraft();

    fireEvent.click(apply());

    await waitFor(() => expect(toast).toHaveBeenCalledWith({
      title: normalizeApiError(error, { locale: "ko-KR", operation: "read" }).message,
      variant: "destructive",
    }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    expect(apply()).toBeEnabled();
  });

  it("closes a stale preview and refreshes the draft and linked client", async () => {
    preview.mockResolvedValueOnce(previewResponse({ state: "legacy" }));
    renderDraft();

    fireEvent.click(apply());

    await waitFor(() => expect(mockRefreshAfterStale).toHaveBeenCalledWith(client.id));
    expect(toast).toHaveBeenCalledWith({
      title: resolveProblemMessage("REQUEST_CONFLICT", "ko-KR"),
      variant: "destructive",
    });
    expect(screen.getByRole("button", { name: /변경 적용/ })).toBeEnabled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
  });

  it("closes after a mutation error, leaves the review open, and shows the apply error", async () => {
    mockConfirmMutateAsync.mockRejectedValueOnce(new Error("mutation unavailable"));
    const onClose = renderDraft();
    const confirm = await openConfirmation();

    await act(async () => { fireEvent.click(confirm); });

    expect(toast).toHaveBeenCalledWith({
      title: "적용하지 못했어요. 값을 확인해 주세요",
      variant: "destructive",
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(apply()).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes the confirmation and refreshes after a REQUEST_CONFLICT answer", async () => {
    mockConfirmMutateAsync.mockRejectedValueOnce({
      response: { status: 409, data: createProblemDetails("REQUEST_CONFLICT", "qa-target-changed") },
    });
    const onClose = renderDraft();
    const confirm = await openConfirmation();

    await act(async () => { fireEvent.click(confirm); });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith({
      title: resolveProblemMessage("REQUEST_CONFLICT", "ko-KR"),
      variant: "destructive",
    });
    expect(mockRefreshAfterStale).toHaveBeenCalledWith(client.id);
    expect(apply()).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("applies ordinarily when the stored client status is already terminated", async () => {
    const onClose = renderDraft({
      client: { ...client, serviceStatus: "terminated" },
      proposals: [nameProposal, statusProposal],
    });
    await act(async () => { fireEvent.click(apply()); });

    expect(mockConfirmMutateAsync).toHaveBeenCalledWith({
      changes: { name: nameProposal.value, serviceStatus: "terminated" },
    });
    expect(preview).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "변경사항 2건을 적용했어요", variant: "success" }));
  });

  it("keeps apply disabled for an unlinked termination draft", () => {
    renderDraft({ clientId: null, client: null });

    expect(apply()).toBeDisabled();
    expect(preview).not.toHaveBeenCalled();
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
  });

  it("shows the confirmed status in Korean and preserves unknown current values", () => {
    renderDraft({
      status: "CONFIRMED",
      proposals: [{ ...statusProposal, currentValue: "custom_status" }],
    });

    expect(screen.getByText("중단")).toBeVisible();
    expect(screen.getByText("custom_status")).toBeVisible();
    expect(screen.queryByText("terminated")).not.toBeInTheDocument();
  });
});

describe("CallReviewSheet — NEW_CLIENT PENDING", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseClientDraft.mockReturnValue({ data: baseDetail, isLoading: false });
    mockConfirmMutateAsync.mockResolvedValue({ clientId: 42 });
  });

  it("shows a retryable inline failure rather than endless loading", () => {
    const refetch = jest.fn();
    mockUseClientDraft.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    expect(screen.getByRole("alert")).toHaveAttribute("data-size", "inline");
    expect(screen.queryByRole("status", { name: "불러오는 중" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows loading without a failure while the request is pending", () => {
    mockUseClientDraft.mockReturnValue({ data: undefined, isLoading: true, isError: false, isFetching: true });
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    expect(screen.getByRole("status", { name: "불러오는 중" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps cached detail below one inline notice and disables an in-flight retry", () => {
    const refetch = jest.fn();
    mockUseClientDraft.mockReturnValue({ data: baseDetail, isError: true, isFetching: false, refetch });
    const { rerender } = render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    const alert = screen.getByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(alert.compareDocumentPosition(screen.getByRole("textbox", { name: /산모명/i })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    mockUseClientDraft.mockReturnValue({ data: baseDetail, isError: true, isFetching: true, refetch });
    rerender(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /산모명/i })).toHaveValue("김서연");
    mockUseClientDraft.mockReturnValue({ data: baseDetail, isError: false });
    rerender(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "불러오는 중" })).not.toBeInTheDocument();
  });

  it("pre-fills form inputs from proposals and seeds phone from callerPhone", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    // name input filled from proposals
    const nameInput = screen.getByRole("textbox", { name: /산모명/i });
    expect(nameInput).toHaveValue("김서연");

    // dueDate input filled from proposals
    const dueDateInput = screen.getByLabelText(/출산예정일/i);
    expect(dueDateInput).toHaveValue("2026-07-15");

    // phone seeded from callerPhone (formatPhoneNumber converts raw to 010-4821-7763)
    const phoneInput = screen.getByRole("textbox", { name: /연락처/i });
    expect(phoneInput).toHaveValue("010-4821-7763");
  });

  it.each(["1905-01-01", "2005-01-01", "1958-03-03"])("submits an explicit birthday century %s", async (birthday) => {
    const user = userEvent.setup();
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    await user.type(screen.getByLabelText(/생년월일/i), birthday.replace(/-/g, ""));
    expect(screen.getByLabelText(/생년월일/i)).toHaveValue(birthday);
    await user.click(screen.getByRole("button", { name: "고객 등록" }));
    expect(mockConfirmMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ fields: expect.objectContaining({ birthday }) }));
  });

  describe("input rules", () => {
    // The extraction returns bare digits; the reviewer sees, and types, the
    // punctuated form. The three ISO dates are typed rather than picked, so
    // they are text inputs with four-digit years, including birthdays.
    const rawDetail = {
      ...baseDetail,
      proposals: [
        { field: "phone", value: "01012345678", evidence: "발신 번호", confidence: "high" as const },
        { field: "dueDate", value: "20260715", evidence: "예정일", confidence: "high" as const },
        { field: "birthday", value: "990315", evidence: "생년월일", confidence: "high" as const },
      ],
    };

    it("punctuates the phone number and the ISO dates it was handed", () => {
      mockUseClientDraft.mockReturnValue({ data: rawDetail, isLoading: false });
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      expect(screen.getByRole("textbox", { name: /연락처/i })).toHaveValue("010-1234-5678");
      expect(screen.getByLabelText(/출산예정일/i)).toHaveValue("2026-07-15");
      // Legacy birthdays are shown with an explicit century.
      expect(screen.getByLabelText(/생년월일/i)).toHaveValue("1999-03-15");
    });

    it("takes dates from the keyboard instead of a native picker", () => {
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      for (const label of [/출산예정일/i, /시작일/i, /종료일/i]) {
        expect(screen.getByLabelText(label)).toHaveAttribute("type", "text");
      }
    });

    it("inserts the dashes as a date is typed", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      const endDate = screen.getByLabelText(/종료일/i);
      await user.type(endDate, "20261231");
      expect(endDate).toHaveValue("2026-12-31");
    });

    it("inserts the dashes as a phone number is typed", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      const phone = screen.getByRole("textbox", { name: /연락처/i });
      await user.clear(phone);
      await user.type(phone, "01099998888");
      expect(phone).toHaveValue("010-9999-8888");
    });

    it("keeps 출산일 separate from 출산예정일", async () => {
      // A "아기 낳았어요" call fills in the actual delivery date; the due date
      // it replaces stays put. They are different columns on the client.
      mockUseClientDraft.mockReturnValue({
        data: {
          ...baseDetail,
          proposals: [
            { field: "dueDate", value: "20260915", evidence: "예정일", confidence: "high" as const },
            { field: "birthDate", value: "20260805", evidence: "지난주에 낳았어요", confidence: "high" as const },
          ],
        },
        isLoading: false,
      });
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      expect(screen.getByLabelText(/출산일/i)).toHaveValue("2026-08-05");
      expect(screen.getByLabelText(/출산예정일/i)).toHaveValue("2026-09-15");
    });

    it("sends 출산일 through on confirm", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      await user.type(screen.getByLabelText(/출산일/i), "20260806");
      await user.click(screen.getByRole("button", { name: "고객 등록" }));

      expect(mockConfirmMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          fields: expect.objectContaining({ birthDate: "2026-08-06" }),
        }),
      );
    });

    it("names the service fields the way the registration wizard does", () => {
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      expect(screen.getByText("서비스 기간")).toBeInTheDocument();
      expect(screen.getByText("조리원 이용")).toBeInTheDocument();
      expect(screen.getByText("바우처 고객")).toBeInTheDocument();
      expect(screen.getByText("유축기 대여")).toBeInTheDocument();
    });
  });

  it("renders evidence chips for proposals that have evidence", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    // dueDate evidence text rendered in EvidenceChip (also appears in transcript turn,
    // so we scope to the chip's data-component attribute)
    const chips = document.querySelectorAll("[data-component='mobile_call-inbox_detail-sheet_stack_detail-page_review_evidence-chip']");
    const chipTexts = Array.from(chips).map((el) => el.textContent ?? "");
    expect(chipTexts.some((t) => t.includes("7월 15일이 예정일이에요"))).toBe(true);
  });

  it("marks the low-confidence address field with amber border class", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    const addressInput = screen.getByLabelText(/주소/i);
    // Low-confidence inputs receive border-amber-400 className
    expect(addressInput.className).toMatch(/amber/);
  });

  it("calls confirmDraft.mutateAsync with name and suppressGreetingSms:false on 고객 등록", async () => {
    const user = userEvent.setup();
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    const confirmBtn = screen.getByRole("button", { name: /고객 등록/i });
    await user.click(confirmBtn);

    expect(mockConfirmMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({ name: "김서연" }),
        suppressGreetingSms: false,
      }),
    );
  });
});

describe("CallReviewSheet — CLIENT_UPDATE PENDING", () => {
  const updateDetail = {
    ...baseDetail,
    type: "CLIENT_UPDATE" as const,
    clientId: 7,
    client: { id: 7, name: "박지영", phone: "01099998888" },
    proposals: [
      {
        field: "startDate",
        value: "2026-07-20",
        currentValue: "2026-06-01",
        evidence: "7월 20일부터 시작하고 싶어요",
        confidence: "high" as const,
      },
      {
        field: "endDate",
        value: "2026-08-20",
        currentValue: null,
        evidence: "8월 20일까지요",
        confidence: "high" as const,
      },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockUseClientDraft.mockReturnValue({ data: updateDetail, isLoading: false });
    mockConfirmMutateAsync.mockResolvedValue({ clientId: 7 });
  });

  it.each([
    ["580303", "1958-03-03"],
    [580303, "1958-03-03"],
    ["1905-01-01", "1905-01-01"],
    ["2005-01-01", "2005-01-01"],
  ])("preserves proposed birthday %s when updating an existing client", async (value, expected) => {
    mockUseClientDraft.mockReturnValue({ data: { ...updateDetail, proposals: [
      { field: "birthday", value, confidence: "high", evidence: "생년월일" },
    ] }, isLoading: false });
    const user = userEvent.setup();
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    expect(screen.getByLabelText("생년월일")).toHaveValue(expected);
    await user.click(screen.getByRole("button", { name: /변경 적용/ }));
    expect(mockConfirmMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ changes: { birthday: expected } }));
  });

  it.each(["1905-02-30", "not-a-date", "1958-03-03junk"])("does not apply invalid birthday %s to an existing client", async (value) => {
    mockUseClientDraft.mockReturnValue({ data: { ...updateDetail, proposals: [
      { field: "birthday", value, confidence: "high", evidence: "생년월일" },
    ] }, isLoading: false });
    const user = userEvent.setup();
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
    expect(screen.getByLabelText("생년월일")).toHaveValue(value);
    await user.click(screen.getByRole("button", { name: /변경 적용/ }));
    expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
  });

  it("does NOT render Phase 2 notice", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    expect(screen.queryByText(/Phase 2에서 제공/i)).not.toBeInTheDocument();
  });

  it("enables 변경 적용 button when client is linked and proposals exist", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    const applyBtn = screen.getByRole("button", { name: /변경 적용/i });
    expect(applyBtn).not.toBeDisabled();
  });

  it("enables the 폐기 button for a pending CLIENT_UPDATE draft", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    const discardBtn = screen.getByRole("button", { name: /^폐기$/i });
    expect(discardBtn).not.toBeDisabled();
  });

  it("calls confirmDraft with only included changes and excludes toggled-off row", async () => {
    const user = userEvent.setup();
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    // Find the include toggles for each diff row — they are Switch components
    // with aria-label matching the field label
    const endDateToggle = screen.getByRole("switch", { name: /종료일 포함/i });
    await user.click(endDateToggle);

    const applyBtn = screen.getByRole("button", { name: /변경 적용/i });
    await user.click(applyBtn);

    expect(mockConfirmMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: expect.not.objectContaining({ endDate: expect.anything() }),
      }),
    );
    expect(mockConfirmMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: expect.objectContaining({ startDate: "2026-07-20" }),
      }),
    );
  });

  it("disables 변경 적용 button when client is not linked", () => {
    mockUseClientDraft.mockReturnValue({
      data: { ...updateDetail, clientId: null, client: null },
      isLoading: false,
    });

    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    const applyBtn = screen.getByRole("button", { name: /변경 적용/i });
    expect(applyBtn).toBeDisabled();
  });
});

describe("CallReviewSheet — non-PENDING (CONFIRMED)", () => {
  const confirmedDetail = {
    ...baseDetail,
    status: "CONFIRMED" as const,
    reviewedBy: { name: "홍길동" },
    reviewedAt: "2026-06-10T06:00:00.000Z",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockUseClientDraft.mockReturnValue({ data: confirmedDetail, isLoading: false });
  });

  it("shows the read-only banner and hides action buttons", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    // ReadOnlyBanner rendered with label "검토 완료"
    expect(
      screen.getByText(/검토 완료/, { selector: "[data-component='mobile_call-inbox_detail-sheet_stack_detail-page_review_readonly-banner']" }),
    ).toBeInTheDocument();

    // No action buttons (고객 등록 / 폐기) for a CONFIRMED draft
    expect(screen.queryByRole("button", { name: /고객 등록/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^폐기$/i })).not.toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------
// Role-less transcripts (design spec §4.3 — diarization unavailable past the
// 30-minute limit). None of these utterances carry a known role; the renderer
// must fall back to unattributed instead of guessing a staff/customer side,
// and evidence citations must still resolve because they match on text, not role.
// --------------------------------------------------------------------------

describe("CallReviewSheet — role-less transcript", () => {
  const roleLessDetail = {
    ...baseDetail,
    proposals: [
      { field: "name", value: "김서연", evidence: "김서연이라고 해요", confidence: "high" as const },
    ],
    callRecord: {
      ...baseDetail.callRecord,
      transcript: [
        { speaker: NEUTRAL_SPEAKER, text: "안녕하세요 문의드립니다" },
        { speaker: NEUTRAL_SPEAKER, text: "김서연이라고 해요" },
        { speaker: "화자 3", text: "네 확인해드릴게요" },
        { speaker: "", text: "감사합니다" },
      ],
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockUseClientDraft.mockReturnValue({ data: roleLessDetail, isLoading: false });
    mockConfirmMutateAsync.mockResolvedValue({ clientId: 42 });
  });

  it("renders every role-less utterance as unattributed — no staff/customer side or color", () => {
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    for (const text of [
      "안녕하세요 문의드립니다",
      "김서연이라고 해요",
      "네 확인해드릴게요",
      "감사합니다",
    ]) {
      const turn = screen.getByText(text);
      expect(turn.className).toMatch(/self-center/);
      expect(turn.className).not.toMatch(/self-start/);
      expect(turn.className).not.toMatch(/self-end/);
      expect(turn.className).not.toMatch(/bg-gray-200/);
      expect(turn.className).not.toMatch(/bg-blue-100/);
    }
  });

  it("resolves an evidence citation to the right utterance and scrolls to it, even though no speaker carries a role", async () => {
    const user = userEvent.setup();
    render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

    const chip = screen.getByRole("button", { name: /김서연이라고 해요/ });
    await user.click(chip);

    // "김서연이라고 해요" is the second turn (index 1) in roleLessDetail's transcript.
    const highlightedTurn = document.getElementById(transcriptTurnId(1));
    expect(highlightedTurn?.className).toMatch(/ring-2 ring-amber-400/);

    // Neighboring role-less turns are untouched.
    expect(document.getElementById(transcriptTurnId(0))?.className).not.toMatch(/ring-2/);
    expect(document.getElementById(transcriptTurnId(2))?.className).not.toMatch(/ring-2/);
  });
});

// --------------------------------------------------------------------------
// Field messages: one slot per field in the label row
// --------------------------------------------------------------------------

describe("CallReviewSheet — field messages", () => {
  const slotOf = (field: HTMLElement) =>
    document.getElementById(field.getAttribute("aria-describedby") ?? "") as HTMLElement;

  beforeEach(() => {
    jest.clearAllMocks();
    mockConfirmMutateAsync.mockResolvedValue({ clientId: 42 });
  });

  describe("CLIENT_UPDATE low confidence", () => {
    it("shows the low-confidence warning as guidance in the field slot, and an error replaces it", () => {
      mockUseClientDraft.mockReturnValue({
        data: {
          ...baseDetail,
          type: "CLIENT_UPDATE" as const,
          clientId: 7,
          client: { id: 7, name: "박지영", phone: "01099998888" },
          proposals: [
            { field: "startDate", value: "2026-07-20", currentValue: "2026-06-01", evidence: "7월 20일", confidence: "low" as const },
          ],
        },
        isLoading: false,
      });
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      const start = screen.getByLabelText("시작일");
      expect(slotOf(start)).toHaveTextContent("⚠ 확신도 낮음");

      fireEvent.change(start, { target: { value: "2026-07" } });
      fireEvent.blur(start);
      expect(slotOf(start)).not.toHaveTextContent("확신도 낮음");
      expect(slotOf(start)).toHaveTextContent("YYYY-MM-DD로 입력해 주세요");

      fireEvent.change(start, { target: { value: "2026-07-21" } });
      expect(slotOf(start)).toHaveTextContent("⚠ 확신도 낮음");
    });
  });

  describe("NEW_CLIENT", () => {
    beforeEach(() => {
      mockUseClientDraft.mockReturnValue({ data: baseDetail, isLoading: false });
    });

    it("shows nothing on first render and uses example placeholders instead of format text", () => {
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      ["산모명", "연락처", "주소", "출산예정일", "출산일", "생년월일", "시작일", "종료일"].forEach((label) => {
        const field = screen.getByLabelText(new RegExp(`^${label}$`));
        expect(slotOf(field)).toBeEmptyDOMElement();
        expect(slotOf(field)).toHaveAttribute("aria-live", "polite");
        expect(field).not.toHaveAttribute("aria-invalid", "true");
      });
      expect(screen.getByLabelText(/^생년월일$/)).toHaveAttribute("placeholder", "1958-03-03");
      expect(screen.getByLabelText(/^시작일$/)).toHaveAttribute("placeholder", "2026-12-01");
      expect(screen.getByLabelText(/^종료일$/)).toHaveAttribute("placeholder", "2026-12-19");
      expect(screen.queryByPlaceholderText("YYYY-MM-DD")).not.toBeInTheDocument();
    });

    it("errors on a partial phone number once the field is left", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
      const phone = screen.getByLabelText(/^연락처$/);

      await user.clear(phone);
      await user.type(phone, "0101234");
      expect(slotOf(phone)).toHaveTextContent("010-1234-5678 형식");
      expect(slotOf(phone)).not.toHaveTextContent("입력해 주세요");

      await user.tab();
      expect(slotOf(phone)).toHaveTextContent("010-1234-5678로 입력해 주세요");
      expect(phone).toHaveAttribute("aria-invalid", "true");
    });

    it("errors on a partial date once the field is left", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
      const startDate = screen.getByLabelText(/^시작일$/);

      await user.type(startDate, "202612");
      expect(startDate).toHaveValue("2026-12");
      expect(slotOf(startDate)).toHaveTextContent("YYYY-MM-DD 형식");

      await user.tab();
      expect(slotOf(startDate)).toHaveTextContent("YYYY-MM-DD로 입력해 주세요");
    });

    it("says the end date must follow the start date", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      await user.type(screen.getByLabelText(/^시작일$/), "20261219");
      await user.type(screen.getByLabelText(/^종료일$/), "20261201");

      expect(slotOf(screen.getByLabelText(/^종료일$/))).toHaveTextContent("종료일은 시작일 이후여야 해요");
    });

    it("blocks registering with a cleared name, shows it in the name slot, and focuses the name field", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      await user.clear(screen.getByLabelText(/^산모명$/));
      await user.click(screen.getByRole("button", { name: "고객 등록" }));

      expect(slotOf(screen.getByLabelText(/^산모명$/))).toHaveTextContent("산모명을 입력해 주세요");
      expect(screen.getByLabelText(/^산모명$/)).toHaveFocus();
      expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    });

    it("blocks registering with an incomplete birthday and takes the reviewer to it", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
      const birthday = screen.getByLabelText(/^생년월일$/);

      await user.type(birthday, "1958");
      await user.click(screen.getByRole("button", { name: "고객 등록" }));

      // Focus is back on the field, so its slot shows the format hint for what to type.
      expect(birthday).toHaveFocus();
      expect(slotOf(birthday)).toHaveTextContent("YYYY-MM-DD 형식");
      expect(mockConfirmMutateAsync).not.toHaveBeenCalled();

      await user.tab();
      expect(slotOf(birthday)).toHaveTextContent("YYYY-MM-DD로 입력해 주세요");
    });

    it("rejects a future birthday in the birthday slot", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      await user.type(screen.getByLabelText(/^생년월일$/), "29990101");

      expect(slotOf(screen.getByLabelText(/^생년월일$/))).toHaveTextContent("미래 날짜는 입력할 수 없어요");
    });

    it("shows no messages on a reviewed (read-only) draft", () => {
      mockUseClientDraft.mockReturnValue({
        data: { ...baseDetail, status: "CONFIRMED" as const, reviewedBy: { name: "홍길동" }, reviewedAt: "2026-06-10T06:00:00.000Z" },
        isLoading: false,
      });
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      expect(slotOf(screen.getByLabelText(/^산모명$/))).toBeEmptyDOMElement();
    });
  });

  describe("CLIENT_UPDATE", () => {
    const updateDetail = {
      ...baseDetail,
      type: "CLIENT_UPDATE" as const,
      clientId: 7,
      client: { id: 7, name: "박지영", phone: "01099998888" },
      proposals: [
        { field: "phone", value: "01012345678", currentValue: "01099998888", evidence: "번호가 바뀌었어요", confidence: "high" as const },
        { field: "startDate", value: "2026-07-20", currentValue: "2026-06-01", evidence: "7월 20일부터", confidence: "high" as const },
        { field: "endDate", value: "2026-08-20", currentValue: null, evidence: "8월 20일까지", confidence: "high" as const },
      ],
    };

    beforeEach(() => {
      mockUseClientDraft.mockReturnValue({ data: updateDetail, isLoading: false });
      mockConfirmMutateAsync.mockResolvedValue({ clientId: 7 });
    });

    it("shows nothing on first render for valid proposals", () => {
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      ["연락처", "시작일", "종료일"].forEach((label) => {
        const field = screen.getByLabelText(new RegExp(`^${label}$`));
        expect(slotOf(field)).toBeEmptyDOMElement();
        expect(field).not.toHaveAttribute("aria-invalid", "true");
      });
    });

    it("errors on a partial phone edit after leaving it and blocks applying it", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);
      const phone = screen.getByLabelText(/^연락처$/);

      await user.clear(phone);
      await user.type(phone, "0101234");
      await user.tab();
      expect(slotOf(phone)).toHaveTextContent("010-1234-5678로 입력해 주세요");

      await user.click(screen.getByRole("button", { name: /변경 적용/ }));
      expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
      expect(phone).toHaveFocus();
    });

    it("does not check a row that was toggled off", async () => {
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      await user.clear(screen.getByLabelText(/^연락처$/));
      await user.type(screen.getByLabelText(/^연락처$/), "010");
      await user.click(screen.getByRole("switch", { name: /연락처 포함/ }));
      await user.click(screen.getByRole("button", { name: /변경 적용/ }));

      expect(slotOf(screen.getByLabelText(/^연락처$/))).toBeEmptyDOMElement();
      expect(mockConfirmMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ changes: expect.not.objectContaining({ phone: expect.anything() }) }),
      );
    });

    it("explains an invalid birthday in its slot instead of a toast", async () => {
      mockUseClientDraft.mockReturnValue({
        data: { ...updateDetail, proposals: [{ field: "birthday", value: "1905-02-30", confidence: "high" as const, evidence: "생년월일" }] },
        isLoading: false,
      });
      const user = userEvent.setup();
      render(<CallReviewSheet draftId="draft-1" onClose={jest.fn()} />);

      expect(slotOf(screen.getByLabelText(/^생년월일$/))).toHaveTextContent("존재하지 않는 날짜예요");
      await user.click(screen.getByRole("button", { name: /변경 적용/ }));
      expect(mockConfirmMutateAsync).not.toHaveBeenCalled();
    });
  });
});
