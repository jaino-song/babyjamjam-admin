import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails, PROBLEM_CATALOG, type OutOfPocketPriceInfo, type ProblemError, type ProblemOutcome } from "@babyjamjam/shared";
import type {
  ClientEndDateChangePreview,
  ServiceRecordEditPreviewView,
} from "@babyjamjam/shared/types/service-record";
import { useState } from "react";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import { expectNoFieldMessageBelowControl } from "@/test-utils/field-message-slot";
import { render } from "@/test-utils/render-client-form";

import { ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

let mockOutOfPocketPrices: OutOfPocketPriceInfo[] = [];
let mockOutOfPocketPriceError = false;
let mockVoucherYears = [2026];
jest.mock("@/hooks/useVoucherData", () => {
  const prices = [{ type: "A가1형", duration: 20, fullPrice: "1000000", grant: "800000", actualPrice: "200000" }];
  return {
    useAvailableClientAreas: () => ({ data: [], isLoading: false }),
    useAreaTemplates: () => ({ data: [], isLoading: false }),
    useOutOfPocketPriceInfos: () => ({ data: mockOutOfPocketPrices, isError: mockOutOfPocketPriceError, isLoading: false }),
    useVoucherPriceInfos: () => ({ data: prices, isLoading: false }),
    useVoucherYears: () => ({ data: mockVoucherYears, isLoading: false }),
  };
});

jest.mock("@/stores/client-dialog-store", () => {
  const state = { prefillName: "", clearPrefillName: jest.fn() };
  return {
    useClientDialogStore: (selector: (value: typeof state) => unknown) => selector(state),
  };
});

jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("../EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({ label, onChange }: { label: string; onChange: (id: number) => void }) =>
    label === "주 제공인력" ? (
      <button type="button" onClick={() => onChange(12)}>주 제공인력 바꾸기</button>
    ) : null,
}));
jest.mock("@/hooks/useClients", () => ({
  ...jest.requireActual("@/hooks/useClients"),
  useCreateClient: () => ({ mutateAsync: mockCreateClient, isPending: false }),
}));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), patch: jest.fn(), post: jest.fn() } }));
jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: { getClientOverview: jest.fn() },
}));

const mockApiGet = jest.mocked(api.get);
const mockPatch = jest.mocked(api.patch);
const mockPost = jest.mocked(api.post);
const mockCreateClient = jest.fn();
const mockOverview = jest.mocked(serviceRecordsApi.getClientOverview);
const client: Client = {
  id: 2, name: "종료일 변경 테스트", birthday: "900101", dueDate: "2026-03-01",
  address: "인천시", phone: "01012345678", voucherClient: false, duration: 20,
  startDate: "2026-04-03", endDate: "2026-04-30", createdAt: "2026-03-01",
  breastPump: false, careCenter: false, primaryEmployee: null, secondaryEmployee: null,
  serviceStatus: "completed", bookingConfirmedAt: null, hasSigned: false, documentStatus: null,
  eDocId: null, birthDate: null, type: null, fullPrice: null, grant: null, actualPrice: null,
};
const newEndDate = "2026-04-28";
const extendedEnd = "2026-05-06";
const base = "desktop_clients_test-form";
const panelBase = "desktop_clients_page_sections_section-content_list-section_split-layout_detail-panel_form-panel";
const slideTitle = "서비스 기간 변경";
const durationTitle = "서비스 기간 확인";
const previewTitle = "수정 내용 확인";
const before = { startDate: "2026-04-03", endDate: "2026-04-30" };
const slide: ClientEndDateChangePreview = {
  kind: "SLIDE",
  decisionKey: "slide-1",
  period: { before, after: { startDate: "2026-04-01", endDate: newEndDate } },
  sessionCount: 20,
  refusal: null,
  preview: null,
};
const none: ClientEndDateChangePreview = { ...slide, kind: "NONE", decisionKey: null, sessionCount: null };
const refusal = {
  code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION",
  title: "제출된 회차의 날짜보다 이전으로 수정할 수 없어요",
  detail: "종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.",
} as const;
const refused: ClientEndDateChangePreview = { ...none, kind: "REFUSED", refusal };

function recordPreview(endDate: string): ServiceRecordEditPreviewView {
  const vector = { ...before, sessions: [] };
  return {
    before: vector,
    after: vector,
    period: { before, after: { startDate: before.startDate, endDate } },
    requiredSessionCount: 20,
    contentChanges: { headerChanged: false, changedSessionIndexes: [] },
    impactedAssignments: [],
    blockingReasons: [],
    signatureMetadata: { treatment: "preserve_existing", evidence: "observed", sessions: [] },
    documentScope: {
      evidence: "observed",
      serviceRecordSnapshot: { documentIds: [], snapshotVersion: null, chunks: [] },
      currentRevision: { id: null, revisionNumber: null, formVersion: null },
      form: { version: null },
      contract: { currentDocumentId: null, stage: null },
      receipt: { evidence: "observed", eformsignDocId: null, tokenIds: [], sourceDocumentId: null },
    },
  };
}

const trimPreview = {
  ...recordPreview(newEndDate),
  removedSessionIndexes: [19, 20],
  sessionCount: { before: 20, after: 18 },
};
const trim: ClientEndDateChangePreview = {
  ...slide,
  kind: "TRIM",
  decisionKey: "trim-1",
  period: { before, after: { startDate: before.startDate, endDate: newEndDate } },
  preview: trimPreview,
};

const pricedClient: Client = { ...client, fullPrice: "1000000", grant: "0", actualPrice: "1000000" };
const sessionCut = {
  duration: { before: 20, after: 18 },
  fullPrice: { before: "1000000", after: "900000" },
  grant: { before: "0", after: "0" },
  actualPrice: { before: "1000000", after: "900000" },
};
const cutClient: Client = {
  ...client, endDate: newEndDate, duration: 18,
  fullPrice: "900000", grant: "0", actualPrice: "900000",
  originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
};
const cutVoucherClient: Client = {
  ...cutClient, voucherClient: true, type: "A통합1형", duration: 14, originalDuration: 15,
  fullPrice: "2049600", grant: "1216133", actualPrice: "833467",
  originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
};
const unpricedCutClient: Client = {
  ...client, duration: 10, endDate: "2026-04-16",
  originalDuration: 15, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
};
const trimPricingMessage = "종료일을 앞당겨 회차가 줄어드는 저장에서는 금액·바우처 정보를 함께 바꿀 수 없어요. 금액·바우처 변경을 먼저 저장한 뒤 종료일을 바꿔 주세요.";
const cutFieldMessage = "회차 조정으로 바뀐 값이에요";

function problem(
  code: "CLIENT_END_DATE_CHANGE_STALE" | "SERVICE_RECORD_WRITE_TARGET_CHANGED" | "INTERNAL_ERROR" | "REQUEST_CONFLICT"
    | typeof refusal.code,
  status = 409,
  outcome?: ProblemOutcome,
  errors?: ProblemError[],
) {
  return {
    response: { status, data: createProblemDetails({ code, status, outcome, errors, requestId: "req-end-date-1" }) },
  };
}

async function openForm(record = client) {
  const onClose = jest.fn();
  const view = render(<ClientFormDialog data-component={base} open client={record} onClose={onClose} />);
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
  return { ...view, onClose };
}

async function openFormOn(surface: "dialog" | "panel") {
  if (surface === "dialog") {
    await openForm();
  } else {
    render(<ClientFormPanel data-component={panelBase} open client={client} activeStep={3} onClose={jest.fn()} />);
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
  }
}

function changeEnd(date = newEndDate) {
  fireEvent.change(screen.getByLabelText("종료일"), { target: { value: date } });
}

function save() {
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
}

function clickIn(modal: HTMLElement, name: string) {
  fireEvent.click(within(modal).getByRole("button", { name }));
}

const findSlide = () => screen.findByRole("dialog", { name: slideTitle });
const findPreview = () => screen.findByRole("dialog", { name: previewTitle });
const findDuration = () => screen.findByRole("dialog", { name: durationTitle });
const separateSaveMessage = "종료일 변경과 제공인력 변경은 따로 저장해 주세요.";
const genericConflictMessage = "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.";

const editedAddress = "인천시 연수구";

function changeAddress() {
  fireEvent.change(screen.getByLabelText(/주소/), { target: { value: editedAddress } });
}

function holdPreview() {
  let finish!: (result: { data: ClientEndDateChangePreview }) => void;
  let fail!: (cause: unknown) => void;
  mockPost.mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
  }));
  return {
    resolve: (data: ClientEndDateChangePreview) => act(async () => { finish({ data }); }),
    reject: (cause: unknown) => act(async () => { fail(cause); }),
  };
}

function expectNoConfirmation() {
  for (const name of [slideTitle, previewTitle, durationTitle]) {
    expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument();
  }
}

async function rejectTrimSave(pointer: string) {
  mockPost.mockResolvedValue({ data: trim });
  mockPatch.mockRejectedValueOnce(problem("REQUEST_CONFLICT", 409, "NOT_APPLIED", [
    { pointer, code: "INVALID_VALUE", location: "body", detail: "Rejected field" },
  ]));
  await openForm();
  changeEnd();
  save();
  clickIn(await findPreview(), "수정 확정");
}

describe("ClientFormDialog end-date change", () => {
  let restoreScrollIntoView: (() => void) | undefined;

  function mockScrollIntoView() {
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scroll = jest.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    restoreScrollIntoView = () => {
      if (previous) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    };
    return scroll;
  }

  afterEach(() => {
    restoreScrollIntoView?.();
    restoreScrollIntoView = undefined;
  });

  beforeEach(() => {
    mockOutOfPocketPrices = [];
    mockOutOfPocketPriceError = false;
    mockVoucherYears = [2026];
    HTMLElement.prototype.scrollTo = jest.fn();
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockPatch.mockReset().mockResolvedValue({ data: client });
    mockPost.mockReset().mockResolvedValue({ data: slide });
    mockCreateClient.mockReset().mockResolvedValue(client);
    mockOverview.mockReset();
  });

  it("renders the stored 본인부담금 수령일 directly after 종료일 and saves only its change", async () => {
    await openForm({ ...client, copaymentReceivedDate: "2026-04-10" });
    const receivedDate = screen.getByLabelText("본인부담금 수령일");
    const endDate = screen.getByLabelText("종료일");
    expect(endDate.closest('[data-source-component="FormField"]')?.nextElementSibling).toContainElement(receivedDate);
    expect(receivedDate).toHaveValue("2026-04-10");

    fireEvent.change(receivedDate, { target: { value: "20260401" } });
    save();

    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/clients/2", { copaymentReceivedDate: "2026-04-01" }));
    expect(mockPost).not.toHaveBeenCalled();
    expectNoConfirmation();
  });

  it("sends null when the desktop dialog's co-payment received date is cleared", async () => {
    await openForm({ ...client, copaymentReceivedDate: "2026-04-10" });
    fireEvent.change(screen.getByLabelText("본인부담금 수령일"), { target: { value: "" } });
    save();

    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/clients/2", { copaymentReceivedDate: null }));
  });

  it("omits the stored co-payment received date when editing only the address in the desktop dialog", async () => {
    await openForm({ ...client, copaymentReceivedDate: "2026-04-10" });
    changeAddress();
    save();

    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/clients/2", { address: editedAddress }));
  });

  it("blocks a malformed co-payment received date in the desktop dialog", async () => {
    await openForm();
    const receivedDate = screen.getByLabelText("본인부담금 수령일");
    fireEvent.change(receivedDate, { target: { value: "2026-13-40" } });
    save();

    await waitFor(() => expect(receivedDate).toHaveFocus());
    fireEvent.blur(receivedDate);
    expect(receivedDate).toHaveAccessibleDescription("존재하지 않는 날짜예요");
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("keeps the co-payment received date enabled on the desktop dialog for a session-cut client", async () => {
    await openForm(cutClient);
    expect(screen.getByLabelText("총 서비스 금액")).toBeDisabled();
    expect(screen.getByLabelText("본인부담금 수령일")).toBeEnabled();
  });

  it("keeps the co-payment received date enabled on the desktop panel for a session-cut client", async () => {
    const onClose = jest.fn();
    const view = render(<ClientFormPanel open client={cutClient} activeStep={1} onClose={onClose} />);
    expect(await screen.findByLabelText("총 서비스 금액")).toBeDisabled();
    view.rerender(<ClientFormPanel open client={cutClient} activeStep={3} onClose={onClose} />);
    expect(screen.getByLabelText("본인부담금 수령일")).toBeEnabled();
  });

  it("an end-date-only edit still opens the 서비스 기간 변경 window", async () => {
    await openForm();
    changeEnd();
    save();

    const modal = await findSlide();
    const slideBase = base + "_end-date-change-slide";
    expect(modal).toHaveAttribute("data-component", slideBase);
    expect(modal).toHaveAttribute("data-source-component", "TwoButtonModal");
    expect(within(modal).getByRole("heading", { name: slideTitle })).toHaveAttribute("data-component", slideBase + "_header_title");
    const description = within(modal).getByText("20일 제공일을 유지한 채 시작일도 변경할까요?");
    expect(description).toBeVisible();
    expect(description).not.toHaveClass("sr-only");
    expect(description).toHaveAttribute("data-component", slideBase + "_header_description");
    expect(within(modal).getByRole("button", { name: "취소" })).toHaveAttribute("data-component", slideBase + "_footer_cancel");
    expect(within(modal).getByRole("button", { name: "수정" })).toHaveAttribute("data-component", slideBase + "_footer_approve");

    const list = modal.querySelector("dl");
    expect(modal.querySelectorAll("dl")).toHaveLength(1);
    expect(list).toHaveAttribute("data-component", slideBase + "_body_dates");
    expect(list?.children).toHaveLength(2);
    for (const [slot, label, from, to] of [
      ["start-date", "시작일", "2026.04.03", "2026.04.01"],
      ["end-date", "종료일", "2026.04.30", "2026.04.28"],
    ]) {
      const row = list?.querySelector('[data-slot="' + slot + '"]');
      const rowBase = slideBase + "_body_dates_" + slot;
      expect(row).toHaveAttribute("data-component", rowBase);
      expect(row?.querySelector("dt[data-slot=label]")).toHaveAttribute("data-component", rowBase + "_label");
      expect(row?.querySelector("dt")).toHaveTextContent(label);
      expect(row?.querySelector("dd[data-slot=value]")).toHaveAttribute("data-component", rowBase + "_value");
      expect(row?.querySelector("dd")).toHaveTextContent(from + " → " + to);
      expect(row?.querySelector("[data-slot=before]")).toHaveAttribute("data-component", rowBase + "_value_before");
      expect(row?.querySelector("[data-slot=after]")).toHaveAttribute("data-component", rowBase + "_value_after");
    }
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith("/clients/2/end-date-change/preview", {
      endDate: newEndDate, expectedEndDate: before.endDate,
    });
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("saves the slide with the decision", async () => {
    const { onClose } = await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
      endDate: newEndDate, expectedEndDate: before.endDate, endDateChange: { kind: "SLIDE", decisionKey: slide.decisionKey },
    }));
    const dto = mockPatch.mock.calls[0][1];
    expect(dto).not.toHaveProperty("allowBusinessDayMismatch");
    expect([undefined, before.startDate]).toContain((dto as { startDate?: string }).startDate);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: durationTitle })).not.toBeInTheDocument();
  });

  it("cancelling the slide window saves nothing", async () => {
    const { onClose } = await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "취소");

    expect(mockPatch).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("종료일")).toHaveValue(newEndDate);
    save();
    await findSlide();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("shows removed sessions and saves a trim", async () => {
    mockPost.mockResolvedValue({ data: trim });
    await openForm();
    changeEnd();
    save();

    const modal = await findPreview();
    expect(modal).toHaveAttribute("data-component", base + "_end-date-change-preview");
    const count = within(modal).getByText("회차 수").closest("[data-slot=session-count]");
    expect(count).toHaveTextContent("20회 → 18회");
    expect(within(modal).getByRole("heading", { name: "19회차" })).toBeVisible();
    expect(within(modal).getByRole("heading", { name: "20회차" })).toBeVisible();
    expect(within(modal).getAllByText("삭제")).toHaveLength(2);
    expect(mockPatch).not.toHaveBeenCalled();

    clickIn(modal, "수정 확정");
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
      endDateChange: { kind: "TRIM", decisionKey: trim.decisionKey },
    }));
  });

  describe("session cuts", () => {
    const priceFields = ["fullPrice", "grant", "actualPrice"] as const;
    const lockedFields = ["voucherClient", "type", "duration", ...priceFields] as const;
    const priceError = "자부담 요금을 불러오지 못했어요";

    it("shows only the cut helper when self-pay price loading fails for a cut client", async () => {
      mockOutOfPocketPriceError = true;
      await openForm(cutClient);

      expect(screen.getByLabelText("서비스 기간")).toBeDisabled();
      expect(screen.queryByText(priceError)).not.toBeInTheDocument();
      expect(screen.getByText(cutFieldMessage)).toBeInTheDocument();
    });

    it("shows the self-pay price error for a never-cut client", async () => {
      mockOutOfPocketPriceError = true;
      await openForm(pricedClient);

      expect(screen.getByText(priceError)).toBeInTheDocument();
    });

    const openUnpricedCutForm = async () => {
      mockOutOfPocketPrices = [
        { duration: 5, fullPrice: "500000" },
        { duration: 10, fullPrice: "1000000" },
        { duration: 15, fullPrice: "1500000" },
      ];
      await openForm(unpricedCutClient);
    };

    it("passes the cut days through to the end-date preview dialog", async () => {
      mockPost.mockResolvedValue({ data: { ...trim, sessionCut } });
      await openForm(pricedClient);
      changeEnd();
      save();

      const modal = await findPreview();
      expect(within(modal).getByText("서비스 일수").closest('[data-slot="change-row"]')).toHaveTextContent("20일 → 18일");
    });

    it.each([
      [true, "1000000"],
      [true, "1100000"],
      [false, "1000000"],
    ] as const)("carries the TRIM through contract confirmation with sessionCut=%s and opening price %s", async (withCut, openingPrice) => {
      mockPost.mockResolvedValue({ data: withCut ? { ...trim, sessionCut } : trim });
      await openForm({ ...pricedClient, fullPrice: openingPrice, actualPrice: openingPrice, documentStatus: "completed" });
      changeEnd();
      save();
      clickIn(await findPreview(), "수정 확정");

      const modal = await screen.findByRole("dialog", { name: "확인이 필요해요" });
      const list = within(modal).getByText("계약서와 달라지는 수정 사항").closest('[data-source-component="ContractInfoChangeList"]')!;
      const rows = Array.from(list.querySelectorAll("[data-field]"));
      expect(rows.map((row) => row.getAttribute("data-field"))).toEqual(
        withCut ? ["endDate", "duration", "fullPrice", "actualPrice"] : ["endDate"],
      );
      expect(rows.map((row) => [row.querySelector("del")?.textContent, row.querySelector("strong")?.textContent])).toEqual(
        withCut ? [
          ["2026.04.30", "2026.04.28"],
          ["20일", "18일"],
          ["1,000,000원", "900,000원"],
          ["1,000,000원", "900,000원"],
        ] : [["2026.04.30", "2026.04.28"]],
      );
      expect(within(modal).queryByText("정부지원금")).not.toBeInTheDocument();
      expect(mockPatch).not.toHaveBeenCalled();
      clickIn(modal, "수정");

      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
      expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
        duration: 20, endDateChange: { kind: "TRIM", decisionKey: "trim-1" },
      }));
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog", { name: "확인이 필요해요" })).not.toBeInTheDocument();
      expectNoConfirmation();
    });

    it("does not reuse sessionCut from a dismissed preview", async () => {
      const secondEndDate = "2026-04-27";
      mockPost
        .mockResolvedValueOnce({ data: { ...trim, sessionCut } })
        .mockResolvedValueOnce({ data: {
          ...trim,
          decisionKey: "trim-2",
          period: { before, after: { startDate: before.startDate, endDate: secondEndDate } },
          preview: recordPreview(secondEndDate),
        } });
      await openForm({ ...pricedClient, documentStatus: "completed" });
      changeEnd();
      save();

      const firstPreview = await findPreview();
      expect(within(firstPreview).getByText("서비스 일수")).toBeVisible();
      fireEvent.click(within(firstPreview).getByText("닫기"));
      expectNoConfirmation();
      expect(mockPatch).not.toHaveBeenCalled();

      changeEnd(secondEndDate);
      save();
      const secondPreview = await findPreview();
      expect(mockPost).toHaveBeenNthCalledWith(2, "/clients/2/end-date-change/preview", {
        endDate: secondEndDate, expectedEndDate: before.endDate,
      });
      expect(within(secondPreview).queryByText("서비스 일수")).not.toBeInTheDocument();
      clickIn(secondPreview, "수정 확정");

      const modal = await screen.findByRole("dialog", { name: "확인이 필요해요" });
      const list = within(modal).getByText("계약서와 달라지는 수정 사항").closest('[data-source-component="ContractInfoChangeList"]')!;
      const rows = Array.from(list.querySelectorAll("[data-field]"));
      expect(rows.map((row) => row.getAttribute("data-field"))).toEqual(["endDate"]);
      expect(rows[0].querySelector("strong")).toHaveTextContent("2026.04.27");
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it("keeps the same TRIM decision through separate record document confirmation", async () => {
      mockPost.mockResolvedValue({ data: { ...trim, sessionCut } });
      await openForm({ ...pricedClient, serviceRecordCompleted: true });
      changeEnd();
      save();
      clickIn(await findPreview(), "수정 확정");
      const message = await screen.findByText("제공기록지 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?");
      expect(mockPatch).not.toHaveBeenCalled();
      clickIn(message.closest('[role="dialog"]') as HTMLElement, "수정");

      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
      expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
        endDateChange: { kind: "TRIM", decisionKey: "trim-1" },
      }));
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it("blocks TRIM when staff edited the full price and leaves the draft open", async () => {
      mockPost.mockResolvedValue({ data: { ...trim, sessionCut } });
      await openForm(pricedClient);
      changeEnd();
      fireEvent.change(screen.getByLabelText("총 서비스 금액"), { target: { value: "1200000" } });
      save();

      expect(await screen.findByText(trimPricingMessage)).toBeVisible();
      expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,200,000");
      expectNoConfirmation();
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it("opens TRIM confirmation without a manual price change", async () => {
      mockPost.mockResolvedValue({ data: { ...trim, sessionCut } });
      await openForm(pricedClient);
      changeEnd();
      save();

      expect(await findPreview()).toBeVisible();
      expect(screen.queryByText(trimPricingMessage)).not.toBeInTheDocument();
      expect(mockPatch).not.toHaveBeenCalled();
    });

    it("drops only the auto-filled prices from the decided TRIM of an unpriced client", async () => {
      mockOutOfPocketPrices = [{ duration: 20, fullPrice: "1000000" }];
      mockPost.mockResolvedValue({ data: {
        ...trim,
        sessionCut: {
          duration: sessionCut.duration,
          fullPrice: { before: null, after: null },
          grant: { before: null, after: null },
          actualPrice: { before: null, after: null },
        },
      } });
      await openForm(client);
      await waitFor(() => expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,000,000"));
      changeEnd();
      save();

      const modal = await findPreview();
      expect(screen.queryByText(trimPricingMessage)).not.toBeInTheDocument();
      clickIn(modal, "수정 확정");
      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
      expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
        endDate: newEndDate, expectedEndDate: before.endDate, duration: 20,
        endDateChange: { kind: "TRIM", decisionKey: "trim-1" },
      }));
      for (const field of priceFields) expect(mockPatch.mock.calls[0][1]).not.toHaveProperty(field);
    });

    it("keeps the auto-filled table prices when confirming an EXTEND", async () => {
      mockOutOfPocketPrices = [{ duration: 20, fullPrice: "1000000" }];
      mockPost.mockResolvedValue({ data: {
        ...trim,
        kind: "EXTEND",
        decisionKey: "extend-1",
        period: { before, after: { startDate: before.startDate, endDate: extendedEnd } },
        preview: recordPreview(extendedEnd),
      } });
      await openForm(client);
      await waitFor(() => expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("1,000,000"));
      changeEnd(extendedEnd);
      save();
      clickIn(await findPreview(), "수정 확정");

      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
      expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
        endDate: extendedEnd, fullPrice: "1000000", actualPrice: "1000000",
        endDateChange: { kind: "EXTEND", decisionKey: "extend-1" },
      }));
    });

    describe.each(["dialog", "panel"] as const)("%s layout", (surface) => {
      const openServiceFields = async (record: Client) => {
        if (surface === "dialog") {
          await openForm(record);
        } else {
          render(<ClientFormPanel data-component={panelBase} open client={record} activeStep={1} onClose={jest.fn()} />);
          await waitFor(() => expect(screen.getByLabelText("서비스 기간")).toHaveValue(String(record.duration)));
        }
      };
      const voucherToggle = () => within(screen.getByRole("tablist", { name: "고객 유형" })).getAllByRole("tab");
      const durationField = () => screen.getByLabelText<HTMLSelectElement>("서비스 기간");
      const expectCutHelper = () => {
        expect(screen.getAllByText(cutFieldMessage)).toHaveLength(1);
        expect(durationField()).toHaveAccessibleDescription(cutFieldMessage);
        expect(durationField().closest('[data-source-component="FormField"]')?.lastElementChild).toHaveTextContent(cutFieldMessage);
      };
      const voucherFields = [
        ["바우처 연도", "2026"],
        ["바우처 유형", "A통합1형"],
        ["서비스 기간", "14"],
        ["총 서비스 금액", "2,049,600"],
        ["정부지원금", "1,216,133"],
        ["본인부담금", "833,467"],
      ] as const;

      it("locks voucher fields and keeps all stored values visible", async () => {
        await openServiceFields(cutVoucherClient);
        voucherToggle().forEach((tab) => expect(tab).toBeDisabled());
        for (const [label, value] of voucherFields) {
          const field = screen.getByLabelText(label);
          expect(field).toBeDisabled();
          expect(field).toHaveValue(value);
        }
        expect(durationField().selectedOptions[0]).toHaveTextContent("14일");
        expectCutHelper();
      });

      it("locks regular client fields and still displays 18 days and the stored price", async () => {
        await openServiceFields(cutClient);
        voucherToggle().forEach((tab) => expect(tab).toBeDisabled());
        expect(durationField()).toBeDisabled();
        expect(durationField().selectedOptions[0]).toHaveTextContent("18일");
        const fullPrice = screen.getByLabelText("총 서비스 금액");
        expect(fullPrice).toBeDisabled();
        expect(fullPrice).toHaveValue("900,000");
        expectCutHelper();
      });

      it.each([
        { response: "an older response without original fields", originals: {} },
        { response: "a response with null original fields", originals: {
          originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
        } },
      ])("leaves all voucher controls editable on $response", async ({ originals }) => {
        await openServiceFields({ ...pricedClient, voucherClient: true, type: "A가1형", ...originals });
        voucherToggle().forEach((tab) => expect(tab).toBeEnabled());
        for (const [label] of voucherFields) expect(screen.getByLabelText(label)).toBeEnabled();
        expect(screen.queryByText(cutFieldMessage)).not.toBeInTheDocument();
      });
    });

    it("keeps the voucher year of a cut client when the draft end date crosses into another year", async () => {
      mockVoucherYears = [2026, 2027];
      await openForm(cutVoucherClient);
      const year = screen.getByLabelText("바우처 연도");
      expect(year).toHaveValue("2026");

      changeEnd("2027-01-04");

      expect(screen.getByLabelText("종료일")).toHaveValue("2027-01-04");
      expect(year).toHaveValue("2026");
    });

    it("keeps a cut client's null prices empty even with a matching price table row", async () => {
      await openUnpricedCutForm();
      const fullPrice = screen.getByLabelText("총 서비스 금액");
      expect(fullPrice).toBeDisabled();
      expect(fullPrice).toHaveValue("");
    });

    it("saves only the address for a cut client", async () => {
      await openForm(cutClient);
      expect(screen.getByLabelText("시작일")).toBeEnabled();
      expect(screen.getByLabelText("종료일")).toBeEnabled();
      changeAddress();
      save();

      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
      expect(mockPatch).toHaveBeenCalledWith("/clients/2", { address: editedAddress });
      for (const field of lockedFields) expect(mockPatch.mock.calls[0][1]).not.toHaveProperty(field);
    });

    it("sends the current cut duration when confirming a further cut", async () => {
      const secondEndDate = "2026-04-27";
      mockPost.mockResolvedValue({ data: {
        ...trim, decisionKey: "trim-2", preview: { ...trimPreview, sessionCount: { before: 18, after: 17 } },
      } });
      await openForm(cutClient);
      changeEnd(secondEndDate);
      save();
      clickIn(await findPreview(), "수정 확정");

      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
      expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
        endDate: secondEndDate, expectedEndDate: newEndDate, duration: 18,
        endDateChange: { kind: "TRIM", decisionKey: "trim-2" },
      }));
      for (const field of ["voucherClient", "type", ...priceFields]) expect(mockPatch.mock.calls[0][1]).not.toHaveProperty(field);
    });

    it("moves the start date of an unpriced cut client without including table prices", async () => {
      await openUnpricedCutForm();
      fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-04-06" } });
      await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveValue("2026-04-17"));
      save();

      await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
      expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
        startDate: "2026-04-06", duration: 10,
      }));
      for (const field of priceFields) expect(mockPatch.mock.calls[0][1]).not.toHaveProperty(field);
    });
  });

  it.each([
    ["TRIM", newEndDate, "2026.04.03 ~ 2026.04.28"],
    ["EXTEND", extendedEnd, "2026.04.03 ~ 2026.05.06"],
  ] as const)("shows the server period and saves a finalized-only %s decision", async (kind, endDate, displayedPeriod) => {
    mockPost.mockResolvedValue({ data: {
      ...trim, kind, decisionKey: "finalized-decision",
      period: { before, after: { startDate: before.startDate, endDate } },
      preview: recordPreview(endDate),
    } });
    await openForm();
    changeEnd(endDate);
    save();

    const modal = await findPreview();
    expect(within(modal).getByText("2026.04.03 ~ 2026.04.30")).toBeVisible();
    expect(within(modal).getByText(displayedPeriod)).toBeVisible();
    expect(within(modal).queryByText(/삭제/)).not.toBeInTheDocument();
    expect(within(modal).queryByText("회차 수")).not.toBeInTheDocument();

    clickIn(modal, "수정 확정");
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
      endDate, endDateChange: { kind, decisionKey: "finalized-decision" },
    }));
  });

  it("shows the refusal to end before a finalized session on the end-date field and saves nothing", async () => {
    mockPost.mockResolvedValue({ data: refused });
    await openForm();
    changeEnd();
    save();

    const fieldError = await screen.findByText(refusal.title);
    const endDateInput = screen.getByLabelText("종료일");
    expect(fieldError).toBeVisible();
    expect(endDateInput).toHaveAccessibleDescription(refusal.title);
    expect(endDateInput).toHaveAttribute("aria-invalid", "true");
    expect(endDateInput).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: slideTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: previewTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: durationTitle })).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("uses the server's refusal title on the end-date field", async () => {
    mockPost.mockResolvedValue({ data: { ...refused, refusal: { ...refusal, title: refusal.detail } } });
    await openForm();
    changeEnd();
    save();

    expect(await screen.findByText(refusal.detail)).toBeVisible();
    expect(screen.getByLabelText("종료일")).toHaveAccessibleDescription(refusal.detail);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  describe.each(["dialog", "panel"] as const)("%s surface", (surface) => {
    it("shows the refusal in full below the end-date input", async () => {
      mockPost.mockResolvedValue({ data: refused });
      await openFormOn(surface);
      changeEnd();
      save();

      const message = await screen.findByText(refusal.title);
      const endDateInput = screen.getByLabelText("종료일");
      const fieldComponent = surface === "dialog" ? `${base}_contract-grid_field-end-date` : `${panelBase}_end-date-input`;
      expect(message).toHaveAttribute("data-component", `${fieldComponent}_helper`);
      expect(message).toHaveAttribute("data-placement", "underneath");
      expect(message).not.toHaveClass("truncate");
      expect(message.closest('[data-source-component="FormField"]')).toContainElement(endDateInput);
      expect(endDateInput.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(message.closest('[data-component$="_label-accessory"]')).toBeNull();
      expect(screen.getAllByText(refusal.title)).toHaveLength(1);
      expect(endDateInput).toHaveAccessibleDescription(refusal.title);
      expect(() => expectNoFieldMessageBelowControl(document.body)).not.toThrow();
    });

    it("scrolls the refusal into view", async () => {
      const scroll = mockScrollIntoView();
      mockPost.mockResolvedValue({ data: refused });
      await openFormOn(surface);
      changeEnd();
      save();

      const message = await screen.findByText(refusal.title);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(message);
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    });

    it("leaves room below the refusal when it is scrolled into view", async () => {
      mockPost.mockResolvedValue({ data: refused });
      await openFormOn(surface);
      changeEnd();
      save();

      expect(await screen.findByText(refusal.title)).toHaveClass("scroll-mb-3");
    });
  });

  it("scrolls the refusal into view after a refused save", async () => {
    const scroll = mockScrollIntoView();
    mockPatch.mockRejectedValueOnce(problem(refusal.code));
    await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");

    const message = await screen.findByText(refusal.title);
    expect(message).toHaveAttribute("data-placement", "underneath");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(message);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("scrolls again for a second refusal", async () => {
    const scroll = mockScrollIntoView();
    mockPost.mockResolvedValue({ data: refused });
    await openForm();
    changeEnd();
    save();

    const firstMessage = await screen.findByText(refusal.title);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(firstMessage);

    save();

    const secondMessage = await screen.findByText(refusal.title);
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll.mock.contexts[1]).toBe(secondMessage);
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it("does not scroll for other end-date messages", async () => {
    const scroll = mockScrollIntoView();
    await openForm();
    const endDateInput = screen.getByLabelText("종료일");
    fireEvent.focus(endDateInput);
    changeEnd(before.endDate.slice(0, -1));
    fireEvent.blur(endDateInput);

    expect(screen.getByText("YYYY-MM-DD로 입력해 주세요")).not.toHaveAttribute("data-placement");
    expect(scroll).not.toHaveBeenCalled();
  });

  it("does not scroll when the refusal is replaced by another end-date message", async () => {
    const scroll = mockScrollIntoView();
    mockPost.mockResolvedValue({ data: refused });
    await openForm();
    changeEnd();
    save();

    const refusalMessage = await screen.findByText(refusal.title);
    const refusalMessageId = refusalMessage.id;
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(refusalMessage);

    const endDateInput = screen.getByLabelText("종료일");
    fireEvent.focus(endDateInput);
    changeEnd(newEndDate.slice(0, -1));
    fireEvent.blur(endDateInput);

    expect(screen.queryByText(refusal.title)).not.toBeInTheDocument();
    const replacementMessage = screen.getByText("YYYY-MM-DD로 입력해 주세요");
    expect(replacementMessage).toHaveAttribute("id", refusalMessageId);
    expect(replacementMessage.closest('[data-component$="_label-accessory"]')).toContainElement(replacementMessage);
    expect(replacementMessage).not.toHaveAttribute("data-placement");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("scrolls the refusal into view when the panel has to return to the contract step", async () => {
    function PanelHarness() {
      const [activeStep, setActiveStep] = useState(3);
      return (
        <>
          <button type="button" onClick={() => setActiveStep(0)}>Go to first step</button>
          <ClientFormPanel
            data-component={panelBase}
            open
            client={client}
            activeStep={activeStep}
            onActiveStepChange={setActiveStep}
            onClose={onClose}
          />
        </>
      );
    }

    const scroll = mockScrollIntoView();
    const onClose = jest.fn();
    const failure = problem(refusal.code);
    let rejectSave: (cause: typeof failure) => void = () => { throw new Error("Save has not started"); };
    mockPatch.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
    render(<PanelHarness />);
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));

    const goToFirstStep = screen.getByRole("button", { name: "Go to first step" });
    fireEvent.click(goToFirstStep);
    expect(screen.queryByLabelText("종료일")).not.toBeInTheDocument();

    await act(async () => { rejectSave(failure); });

    const message = await screen.findByText(refusal.title);
    expect(screen.getByLabelText("종료일")).toHaveFocus();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(message);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("keeps another field's label-row message while the refusal is shown", async () => {
    const scroll = mockScrollIntoView();
    mockPost.mockResolvedValue({ data: refused });
    await openForm();
    changeEnd();
    save();
    const endDateMessage = await screen.findByText(refusal.title);

    const startDateInput = screen.getByLabelText("시작일");
    fireEvent.focus(startDateInput);
    fireEvent.change(startDateInput, { target: { value: before.startDate.slice(0, -1) } });
    fireEvent.blur(startDateInput);

    const startDateMessage = screen.getByText("YYYY-MM-DD로 입력해 주세요");
    expect(startDateMessage).toHaveAttribute("data-slot", "field-error-message");
    expect(startDateMessage).not.toHaveAttribute("data-placement");
    expect(startDateMessage.closest('[data-component$="_label-accessory"]')).not.toBeNull();
    expect(startDateMessage.compareDocumentPosition(startDateInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(endDateMessage).toBeInTheDocument();
    expect(endDateMessage).toHaveAttribute("data-placement", "underneath");
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("keeps other end-date messages in the label row", async () => {
    await openForm();
    const endDateInput = screen.getByLabelText("종료일");
    fireEvent.focus(endDateInput);
    changeEnd("2026-04-02");
    fireEvent.blur(endDateInput);

    const message = screen.getByText("종료일은 시작일 이후여야 해요");
    expect(message).not.toHaveAttribute("data-placement");
    expect(message).toHaveClass("truncate");
    expect(message.compareDocumentPosition(endDateInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(message.closest('[data-component$="_label-accessory"]')).not.toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("gives label-row messages no scroll margin", async () => {
    await openForm();
    const endDateInput = screen.getByLabelText("종료일");
    fireEvent.focus(endDateInput);
    changeEnd("2026-04-02");
    fireEvent.blur(endDateInput);

    expect(screen.getByText("종료일은 시작일 이후여야 해요")).not.toHaveClass("scroll-mb-3");
  });

  it("shows the catalog refusal for a FINALIZING case and saves nothing", async () => {
    const { title, detail } = PROBLEM_CATALOG.SERVICE_RECORD_FINALIZED;
    mockPost.mockResolvedValue({ data: {
      ...refused,
      refusal: { code: "SERVICE_RECORD_FINALIZED", title: title["ko-KR"], detail: detail["ko-KR"] },
    } });
    await openForm();
    changeEnd();
    save();

    expect(await screen.findByRole("alert")).toHaveTextContent(detail["ko-KR"]);
    expect(screen.queryByRole("dialog", { name: previewTitle })).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("shows other refusals in the summary", async () => {
    const otherRefusal = createProblemDetails({
      code: "CLIENT_END_DATE_NOT_SERVICE_DAY", status: 409, requestId: "req-end-date-other-refusal",
    });
    mockPost.mockResolvedValue({ data: { ...refused, refusal: otherRefusal } });
    await openForm();
    changeEnd();
    save();

    expect(await screen.findByRole("alert")).toHaveTextContent(`${otherRefusal.title}. ${otherRefusal.detail}`);
    expect(screen.getByLabelText("종료일")).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText(refusal.title)).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("clears the field error on edit the same way as a save refusal", async () => {
    mockPost.mockResolvedValue({ data: refused });
    await openForm();
    changeEnd();
    save();

    expect(await screen.findByText(refusal.title)).toBeVisible();
    changeEnd(extendedEnd);

    expect(screen.queryByText(refusal.title)).not.toBeInTheDocument();
    expect(screen.getByLabelText("종료일")).not.toHaveAttribute("aria-invalid");
  });

  it("shows blocking reasons without a confirm button", async () => {
    const reason = "작성이 끝났거나 제출된 회차는 제공일을 바꿀 수 없어요.";
    mockPost.mockResolvedValue({ data: {
      ...refused, preview: { ...recordPreview(newEndDate), blockingReasons: [{ code: "LOCKED_SESSION_DATE_CHANGED", message: reason }] },
    } });
    await openForm();
    changeEnd();
    save();

    const modal = await findPreview();
    expect(within(modal).getByText(reason)).toBeVisible();
    expect(within(modal).queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("saves as before when nothing needs deciding", async () => {
    mockPost.mockResolvedValue({ data: none });
    await openForm({ ...client, endDate: "2026-04-29" });
    changeEnd("2026-04-30");
    save();

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).not.toHaveProperty("endDateChange");
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it("still confirms a mismatched period after NONE and previews again at confirmation", async () => {
    mockPost.mockResolvedValue({ data: none });
    await openForm();
    changeEnd();
    save();

    const modal = await findDuration();
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPatch).not.toHaveBeenCalled();
    clickIn(modal, "확인");

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPost.mock.calls[1]).toEqual(mockPost.mock.calls[0]);
    expect(mockPatch.mock.calls[0][1]).not.toHaveProperty("endDateChange");
    expect(mockPatch.mock.calls[0][1]).toHaveProperty("allowBusinessDayMismatch", true);
  });

  it("leaves focus alone when the service-period confirmation is cancelled without a server error", async () => {
    mockPost.mockResolvedValueOnce({ data: none });
    await openForm();
    changeEnd();
    save();
    clickIn(await findDuration(), "취소");

    expect(screen.queryByRole("dialog", { name: durationTitle })).not.toBeInTheDocument();
    // Radix defers close autofocus until after the dialog unmounts.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(screen.getByLabelText("종료일")).not.toHaveFocus();
    expect(screen.queryByText(refusal.title)).not.toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("keeps focus on the end date when the refusal follows the service-period confirmation", async () => {
    mockPost.mockResolvedValueOnce({ data: none }).mockResolvedValueOnce({ data: refused });
    await openForm();
    changeEnd();
    save();
    clickIn(await findDuration(), "확인");

    expect(await screen.findByText(refusal.title)).toBeVisible();
    expect(screen.queryByRole("dialog", { name: durationTitle })).not.toBeInTheDocument();
    // Radix defers close autofocus until after the dialog unmounts.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    const endDateInput = screen.getByLabelText("종료일");
    expect(endDateInput).toHaveAccessibleDescription(refusal.title);
    expect(endDateInput).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("returns to the form when a slide offered after duration confirmation is cancelled", async () => {
    mockPost.mockResolvedValueOnce({ data: none }).mockResolvedValueOnce({ data: slide });
    await openForm();
    changeEnd();
    save();
    clickIn(await findDuration(), "확인");
    clickIn(await findSlide(), "취소");

    expect(screen.queryByRole("dialog", { name: durationTitle })).not.toBeInTheDocument();
    expect(screen.getByLabelText("종료일")).toHaveValue(newEndDate);
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("does not ask when the start changes too", async () => {
    await openForm();
    await act(async () => {
      fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-04-02" } });
    });
    expect(screen.getByLabelText("종료일")).toHaveValue("2026-04-29");
    changeEnd();
    save();
    clickIn(await findDuration(), "확인");

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({ startDate: "2026-04-02", endDate: newEndDate }));
  });

  it("does not ask when the allocation is saved too", async () => {
    mockApiGet.mockImplementation(async (path) => ({
      data: path === "/employees" ? [{ id: 11, name: "관리사" }, { id: 12, name: "새 관리사" }] : { exists: false },
    }));
    const baby = { babyId: "c3a70030-e4a1-4dc0-976f-7d483fb4c4f1", ordinal: 1 };
    await openForm({
      ...client, voucherClient: true, type: "A가1형", voucherIssuanceYear: 2026,
      fetalConfirmation: "CONFIRMED", fetalType: "SINGLETON", babyCount: 1,
      babies: [baby], historicalMaxOrdinal: 1,
      providers: [{ slot: 0, employeeId: 11 }], babyAssignments: [{ ...baby, providerSlot: 0 }],
      primaryEmployee: { id: 11, name: "관리사" }, allocationVersion: "allocation-1",
    });
    fireEvent.click(screen.getByRole("button", { name: "주 제공인력 바꾸기" }));
    changeEnd();
    save();
    clickIn(await findDuration(), "확인");

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
      endDate: newEndDate, providers: [{ slot: 0, employeeId: 12 }], expectedAllocationVersion: "allocation-1",
    }));
  });

  it("still asks when the caregiver is edited without an allocation save", async () => {
    await openForm();
    fireEvent.click(screen.getByRole("button", { name: "주 제공인력 바꾸기" }));
    changeEnd();
    save();

    clickIn(await findSlide(), "수정");
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPatch.mock.calls[0][1]).toHaveProperty("primaryEmployeeId", 12);
    expect(mockPatch.mock.calls[0][1]).toHaveProperty("endDateChange");
    expect(mockPatch.mock.calls[0][1]).not.toHaveProperty("providers");
  });

  it("does not ask in create mode", async () => {
    render(<ClientFormDialog open onClose={jest.fn()} prefill={{
      name: client.name, birthday: client.birthday, dueDate: client.dueDate,
      address: client.address, phone: client.phone, startDate: before.startDate,
      endDate: before.endDate, duration: client.duration,
    }} />);
    await screen.findByText("등록 가능한 번호입니다.");
    await waitFor(() => expect(screen.getByRole("button", { name: "생성" })).toBeEnabled());
    changeEnd();
    fireEvent.click(screen.getByRole("button", { name: "생성" }));
    clickIn(await findDuration(), "확인");

    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("sends other edits with the decision", async () => {
    await openForm();
    fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "새 고객 이름" } });
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith("/clients/2", expect.objectContaining({
      name: "새 고객 이름", endDate: newEndDate, endDateChange: { kind: "SLIDE", decisionKey: slide.decisionKey },
    }));
  });

  it("asks again after a stale decision", async () => {
    mockPost.mockResolvedValueOnce({ data: slide }).mockResolvedValueOnce({ data: trim });
    mockPatch.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");

    const modal = await findPreview();
    expect(within(modal).getAllByText("삭제")).toHaveLength(2);
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPost.mock.calls[1]).toEqual(mockPost.mock.calls[0]);
    expect(mockPatch).toHaveBeenCalledTimes(1);
    clickIn(modal, "수정 확정");
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2));
    expect(mockPatch.mock.calls[1][1]).toHaveProperty("endDateChange", { kind: "TRIM", decisionKey: trim.decisionKey });
  });

  it.each([
    { result: "the same key", answer: slide },
    { result: "NONE", answer: none },
  ])("shows the stale error and stops if the second preview returns $result", async ({ answer }) => {
    mockPost.mockResolvedValueOnce({ data: slide }).mockResolvedValueOnce({ data: answer });
    mockPatch.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");

    expect(await screen.findByText("그동안 제공기록지가 바뀌었어요. 변경 내용을 다시 확인해 주세요.")).toBeVisible();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: slideTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: previewTitle })).not.toBeInTheDocument();
  });

  it("tells the user to save the end date and the caregiver separately", async () => {
    await rejectTrimSave("/endDateChange");

    expect(await screen.findByText(separateSaveMessage)).toBeVisible();
    expect(screen.queryByText(/허용되지 않는 값이에요\./)).not.toBeInTheDocument();
    expect(screen.queryByText(genericConflictMessage)).not.toBeInTheDocument();
    expect(within(screen.getByRole("alert")).queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();

    save();
    expect(await findPreview()).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).toHaveBeenCalledTimes(1);
  });

  it("keeps the generic conflict for a caregiver-pointer refusal", async () => {
    await rejectTrimSave("/primaryEmployeeId");

    expect(await screen.findByText(genericConflictMessage)).toBeVisible();
    expect(screen.queryByText(separateSaveMessage)).not.toBeInTheDocument();
  });

  it("shows the end-date-changed message when the preview is refused as stale", async () => {
    mockPost.mockRejectedValueOnce(problem("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
    await openForm();
    changeEnd();
    save();

    expect(await screen.findByText(
      "그동안 서비스 종료일이 바뀌어 저장하지 않았어요. 창을 닫고 다시 열어 최신 정보로 수정해 주세요.",
    )).toBeVisible();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("lets the user try again after a network failure", async () => {
    mockPost.mockRejectedValueOnce(new Error("Network Error"));
    await openForm();
    changeEnd();
    save();

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    save();
    await findSlide();
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it.each([
    { reason: "a server error with an unknown outcome", cause: problem("INTERNAL_ERROR", 500, "UNKNOWN") },
    { reason: "a refused preview request", cause: problem("REQUEST_CONFLICT", 409, "UNKNOWN") },
  ])("lets the user try again after $reason", async ({ cause }) => {
    mockPost.mockRejectedValueOnce(cause);
    await openForm();
    changeEnd();
    save();

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText("다시 실행하기 전에 작업 상태를 확인해 주세요.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    expect(mockPatch).not.toHaveBeenCalled();

    save();
    await findSlide();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("lets the user try again when the preview after a stale save fails", async () => {
    mockPost.mockResolvedValueOnce({ data: slide }).mockRejectedValueOnce(problem("INTERNAL_ERROR", 500, "UNKNOWN"));
    mockPatch.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText("다시 실행하기 전에 작업 상태를 확인해 주세요.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).toHaveBeenCalledTimes(1);
  });

  it("closing the preview dialog saves nothing", async () => {
    mockPost.mockResolvedValue({ data: trim });
    await openForm();
    changeEnd();
    save();
    fireEvent.keyDown(await findPreview(), { key: "Escape" });

    expect(mockPatch).not.toHaveBeenCalled();
    save();
    await findPreview();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("keeps the submit button busy while the preview loads", async () => {
    let finish!: (value: { data: ClientEndDateChangePreview }) => void;
    mockPost.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await openForm();
    changeEnd();
    const submit = screen.getByRole("button", { name: "저장" });
    fireEvent.click(submit);

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("aria-busy", "true");
    fireEvent.click(submit);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPatch).not.toHaveBeenCalled();
    await act(async () => { finish({ data: slide }); });
    await findSlide();
  });

  it("T1 discards NONE after an address edit and saves both edits on a fresh preview", async () => {
    const held = holdPreview();
    const { onClose } = await openForm({ ...client, endDate: "2026-04-29" });
    changeEnd("2026-04-30");
    save();
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    changeAddress();
    await held.resolve(none);

    expect(mockPatch).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/주소/)).toHaveValue(editedAddress);
    expectNoConfirmation();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();

    const next = holdPreview();
    save();
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    await next.resolve(none);
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch.mock.calls[0][1]).toMatchObject({
      endDate: "2026-04-30",
      address: editedAddress,
    });
  });

  it("T2 discards SLIDE after another end-date edit", async () => {
    const held = holdPreview();
    await openForm();
    changeEnd();
    save();
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    changeEnd(extendedEnd);
    await held.resolve(slide);

    expectNoConfirmation();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("T2r discards a refusal without marking, focusing, or scrolling to the end date", async () => {
    const scroll = mockScrollIntoView();
    const held = holdPreview();
    await openForm();
    changeEnd();
    save();
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    changeAddress();
    await held.resolve(refused);

    const endDate = screen.getByLabelText("종료일");
    expect(endDate).not.toHaveAttribute("aria-invalid");
    expect(endDate).not.toHaveFocus();
    expect(scroll).not.toHaveBeenCalled();
    expect(screen.queryByText(refusal.title)).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("T3 discards a preview request failure after an edit", async () => {
    const held = holdPreview();
    await openForm();
    changeEnd();
    save();
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    changeAddress();
    await held.reject(new Error("Network Error"));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
  });

  it("T3w discards a write-target preview failure after an address edit", async () => {
    const held = holdPreview();
    const { onClose } = await openForm();
    changeEnd();
    save();
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    changeAddress();
    await held.reject(problem("SERVICE_RECORD_WRITE_TARGET_CHANGED"));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/그동안 서비스 종료일이 바뀌어/)).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
  });

  it("T4 discards TRIM from the re-preview after a stale decision and an edit", async () => {
    mockPost.mockResolvedValueOnce({ data: slide });
    const held = holdPreview();
    mockPatch.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    changeAddress();
    await held.resolve(trim);

    expectNoConfirmation();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockPatch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { result: "NONE", answer: none },
    { result: "the same key", answer: slide },
  ])("T4n discards $result from the re-preview after a stale decision and an address edit", async ({ answer }) => {
    mockPost.mockResolvedValueOnce({ data: slide });
    const held = holdPreview();
    mockPatch.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE"));
    await openForm();
    changeEnd();
    save();
    clickIn(await findSlide(), "수정");
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    changeAddress();
    await held.resolve(answer);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("그동안 제공기록지가 바뀌었어요. 변경 내용을 다시 확인해 주세요.")).not.toBeInTheDocument();
    expectNoConfirmation();
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
  });

  it.each([
    { answer: slide, findModal: findSlide, confirm: "수정", edit: () => changeEnd(extendedEnd) },
    { answer: trim, findModal: findPreview, confirm: "수정 확정", edit: changeAddress },
  ])("T5 drops an approved $answer.kind decision if the form changed under the window", async ({
    answer, findModal, confirm, edit,
  }) => {
    mockPost.mockResolvedValue({ data: answer });
    await openForm();
    changeEnd();
    save();
    const modal = await findModal();
    edit();
    clickIn(modal, confirm);
    await act(async () => {});

    expectNoConfirmation();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("T6 saves after a delayed NONE if the form has not changed", async () => {
    const held = holdPreview();
    await openForm({ ...client, endDate: "2026-04-29" });
    changeEnd("2026-04-30");
    save();
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(mockPatch).not.toHaveBeenCalled();
    await held.resolve(none);

    expect(mockPatch).toHaveBeenCalledTimes(1);
  });

  it("T7 discards NONE after an edit during the calendar refresh before preview", async () => {
    const mockCalendar = jest.mocked(useBusinessDayCalendar);
    const original = mockCalendar.getMockImplementation();
    if (!original) throw new Error("The business-day calendar mock is missing");
    const ready = original();
    let finishRefresh!: () => void;
    const refreshForSave = jest.fn(() => new Promise<Awaited<ReturnType<typeof ready.refreshForSave>>>((resolve) => {
      finishRefresh = () => resolve({ ok: true, calendar: ready.calendar, changed: false });
    }));
    const held = { ...ready, refreshForSave };
    mockCalendar.mockImplementation(() => held);
    try {
      mockPost.mockResolvedValue({ data: none });
      const { onClose } = await openForm({ ...client, endDate: "2026-04-29" });
      changeEnd("2026-04-30");
      save();
      await waitFor(() => expect(refreshForSave).toHaveBeenCalledTimes(1));
      expect(mockPost).not.toHaveBeenCalled();
      changeAddress();
      await act(async () => { finishRefresh(); });

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPatch).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expectNoConfirmation();
      expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    } finally {
      mockCalendar.mockImplementation(original);
    }
  });

  it("drops a pending answer when another client is loaded into the form", async () => {
    const view = await openForm();
    changeEnd();
    save();
    await findSlide();

    const other = { ...client, id: 3, name: "다른 고객" };
    view.rerender(<ClientFormDialog data-component={base} open client={other} onClose={view.onClose} />);
    await waitFor(() => expect(screen.getByLabelText(/이름/)).toHaveValue(other.name));
    expect(screen.queryByRole("dialog", { name: slideTitle })).not.toBeInTheDocument();
    expect(screen.getByLabelText("종료일")).toHaveValue(before.endDate);
    expect(mockPatch).not.toHaveBeenCalled();
  });
});
