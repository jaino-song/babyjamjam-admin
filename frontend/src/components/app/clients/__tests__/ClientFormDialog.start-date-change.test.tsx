import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render } from "@/test-utils/render-client-form";

import { useState } from "react";
import { createProblemDetails, PROBLEM_CATALOG } from "@babyjamjam/shared";
import type { UpdateClientDto } from "@/features/clients/types";

import { api } from "@/lib/api/client";

import type { Client } from "@/lib/client/types";

import { ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: function useUpdateClient() {
    const [isPending, setIsPending] = useState(false);
    return {
      isPending,
      mutateAsync: async (args: { id: number; dto: UpdateClientDto }) => {
        setIsPending(true);
        try {
          return await mockUpdateClient(args);
        } finally {
          setIsPending(false);
        }
      },
    };
  },
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useAvailableClientAreas: () => ({ data: [], isLoading: false }),
  useAreaTemplates: () => ({ data: [], isLoading: false }),
  useOutOfPocketPriceInfos: () => ({ data: [], isError: false, isLoading: false }),
  useVoucherPriceInfos: () => ({ data: [], isLoading: false }),
  useVoucherYears: () => ({ data: [], isLoading: false }),
}));

jest.mock("@/stores/client-dialog-store", () => {
  const state = { prefillName: "", clearPrefillName: jest.fn() };

  return {
    useClientDialogStore: (selector: (value: typeof state) => unknown) => selector(state),
  };
});

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("../EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => <div data-testid="employee-autocomplete" />,
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: () => null,
}));

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
  },
}));

const mockApiGet = api.get as jest.MockedFunction<typeof api.get>;

const client: Client = {
  id: 2, name: "시작일 변경 테스트", birthday: "900101", dueDate: "2026-08-01",
  address: "인천시", phone: "01012345678", voucherClient: false, duration: 15,
  startDate: "2026-08-26", endDate: "2026-09-14", createdAt: "2026-08-01",
  breastPump: false, careCenter: false, primaryEmployee: null, secondaryEmployee: null,
  serviceStatus: "active", bookingConfirmedAt: "2026-08-01", hasSigned: false,
  documentStatus: null, eDocId: null, birthDate: null, type: null,
  fullPrice: null, grant: null, actualPrice: null,
};
const startedTitle = "서비스 시작 후 변경";
const recordsTitle = "제공기록지 회차 처리";
// "서비스 시작 후 변경" is asked only while the saved service runs (2026-08-26 to 2026-09-14),
// so the clock is pinned inside it. Only Date is faked; timers stay real.
const DURING_SERVICE = new Date("2026-09-01T12:00:00+09:00");
const AFTER_SERVICE = new Date("2026-09-15T12:00:00+09:00");
const FAKE_DATE_ONLY = [
  "nextTick", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
  "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback",
  "hrtime", "performance",
] as const;

function lockError(lock?: { serviceStarted: boolean; recordedSessionCount: number; finalized?: true }) {
  return {
    response: {
      status: 409,
      data: {
        ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-start-date" }),
        ...(lock && { startDateLock: lock }),
      },
    },
  };
}

async function submitChangedStartDate(surface: "panel" | "dialog" = "panel", confirmDurationMismatch = true) {
  const onClose = jest.fn();
  const onSuccess = jest.fn();
  const onDirtyChange = jest.fn();
  const props = { open: true, client, onClose, onSuccess, onDirtyChange };
  const view = render(surface === "panel"
    ? <ClientFormPanel {...props} activeStep={3} />
    : <ClientFormDialog {...props} />);
  await act(async () => { await Promise.resolve(); });
  await act(async () => {
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-08-27" } });
  });
  const endDate = confirmDurationMismatch ? "2026-09-14" : "2026-09-16";
  fireEvent.change(screen.getByLabelText("종료일"), { target: { value: endDate } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  if (confirmDurationMismatch) {
    const durationModal = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
    fireEvent.click(within(durationModal).getByRole("button", { name: "확인" }));
  }
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalled());
  expect(mockUpdateClient.mock.calls[0][0].dto).toEqual({
    startDate: "2026-08-27", endDate, duration: 15,
    expectedEndDate: "2026-09-14", ...(confirmDurationMismatch ? { allowBusinessDayMismatch: true } : {}),
  });
  return { ...view, ...props };
}

function expectNoInlineError() {
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
}

function expectRetry(mode: string) {
  expect(mockUpdateClient).toHaveBeenCalledTimes(2);
  const first = mockUpdateClient.mock.calls[0][0];
  expect(first.dto).not.toHaveProperty("startDateChangeMode");
  expect(mockUpdateClient.mock.calls[1][0]).toEqual({
    id: client.id, dto: { ...first.dto, startDateChangeMode: mode },
  });
}

describe("client start-date change confirmation", () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = jest.fn();
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockCreateClient.mockReset();
    mockUpdateClient.mockReset().mockResolvedValue(client);
    jest.useFakeTimers({ now: DURING_SERVICE, doNotFake: [...FAKE_DATE_ONLY] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("silently retries an unstarted service with no records using the exact rejected dto", async () => {
    let rejectSave!: (cause: unknown) => void;
    let finishRetry!: (value: Client) => void;
    mockUpdateClient
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishRetry = resolve; }));
    const selector = '[data-component="desktop_clients_form-dialog_start-date-started-confirmation"], '
      + '[data-component="desktop_clients_form-dialog_start-date-records-confirmation"]';
    const renderedConfirmations: Element[] = [];
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(selector)) renderedConfirmations.push(node);
        renderedConfirmations.push(...node.querySelectorAll(selector));
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      const { onSuccess, onClose } = await submitChangedStartDate("dialog");
      const saveButton = document.querySelector('[data-component="desktop_clients_form-dialog_submit"]') as HTMLButtonElement;
      await act(async () => { rejectSave(lockError({ serviceStarted: false, recordedSessionCount: 0 })); });
      expectRetry("CONFIRM_STARTED");
      expect(document.querySelector(selector)).not.toBeInTheDocument();
      fireEvent.click(saveButton);
      expect(mockUpdateClient).toHaveBeenCalledTimes(2);
      await act(async () => { finishRetry(client); });
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onSuccess).toHaveBeenCalledWith(client);
      expect(onClose).toHaveBeenCalledTimes(1);
      expectNoInlineError();
      expect(document.querySelector(selector)).not.toBeInTheDocument();
      expect(renderedConfirmations).toEqual([]);
      expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    } finally {
      observer.disconnect();
    }
  });

  it("confirms an already started service in the desktop dialog and preserves the exact DTO", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }));
    const { onSuccess, onClose } = await submitChangedStartDate("dialog", false);
    const modal = await screen.findByRole("dialog", { name: startedTitle });
    expect(modal).toHaveAttribute("data-component", "desktop_clients_form-dialog_start-date-started-confirmation");
    expect(within(modal).getByText("서비스가 이미 시작되었어요. 그래도 변경할까요?", { selector: "p:not(.sr-only)" })).toBeVisible();
    expectNoInlineError();
    fireEvent.click(within(modal).getByRole("button", { name: "진행" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(client));
    expectRetry("CONFIRM_STARTED");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("automatically confirms a running service after the period question and a server lock", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }));
    const { onSuccess } = await submitChangedStartDate();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(client));
    expectRetry("CONFIRM_STARTED");
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
  });

  it.each([
    ["처음부터 시작", "RESTART"],
    ["모두 옮기기", "MOVE"],
  ])("asks about records directly and %s sends %s", async (label, mode) => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 3 }));
    const { onSuccess, onDirtyChange } = await submitChangedStartDate("panel", false);
    const records = await screen.findByRole("dialog", { name: recordsTitle });
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expectNoInlineError();
    fireEvent.click(within(records).getByRole("button", { name: label }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(client));
    expectRetry(mode);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("still asks the started question on the saved end date itself", async () => {
    jest.setSystemTime(new Date("2026-09-14T23:30:00+09:00"));
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }));
    await submitChangedStartDate("panel", false);
    expect(await screen.findByRole("dialog", { name: startedTitle })).toBeVisible();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("goes straight to the records question once the service has ended", async () => {
    jest.setSystemTime(AFTER_SERVICE);
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 3 }));
    const { onSuccess } = await submitChangedStartDate();
    const records = await screen.findByRole("dialog", { name: recordsTitle });
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(within(records).getByRole("button", { name: "처음부터 시작" })).toBeEnabled();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    fireEvent.click(within(records).getByRole("button", { name: "모두 옮기기" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(client));
    expectRetry("MOVE");
  });

  it("saves an ended service with no records without asking", async () => {
    jest.setSystemTime(AFTER_SERVICE);
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }));
    const { onSuccess } = await submitChangedStartDate();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(client));
    expectRetry("CONFIRM_STARTED");
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
    expectNoInlineError();
  });

  it.each(["취소", "Escape", "overlay"])("%s cancels the started confirmation without losing form values", async (action) => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }));
    const { onClose, onSuccess } = await submitChangedStartDate("panel", false);
    const modal = await screen.findByRole("dialog", { name: startedTitle });
    if (action === "Escape") fireEvent.keyDown(modal, { key: "Escape" });
    else if (action === "overlay") {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      const overlay = document.querySelector('[data-slot="dialog-overlay"]');
      expect(overlay).toBeInTheDocument();
      fireEvent.pointerDown(overlay as HTMLElement);
    }
    else fireEvent.click(within(modal).getByRole("button", { name: action }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument());
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByLabelText("시작일")).toHaveValue("2026-08-27");
    expectNoInlineError();
  });

  it.each(["Escape", "overlay"])("%s cancels the records confirmation with no retry or error", async (action) => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: false, recordedSessionCount: 2 }));
    const { onClose } = await submitChangedStartDate();
    const modal = await screen.findByRole("dialog", { name: recordsTitle });
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    if (action === "Escape") fireEvent.keyDown(modal, { key: "Escape" });
    else if (action === "overlay") {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      const overlay = document.querySelector('[data-slot="dialog-overlay"]');
      expect(overlay).toBeInTheDocument();
      fireEvent.pointerDown(overlay as HTMLElement);
    }
    else fireEvent.click(within(modal).getByRole("button", { name: action }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument());
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("시작일")).toHaveValue("2026-08-27");
    expectNoInlineError();
  });

  it("asks a finalized household the records question with 처음부터 시작 disabled, and 모두 옮기기 moves them", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 3, finalized: true }));
    const { onSuccess, onClose } = await submitChangedStartDate("dialog");
    const modal = await screen.findByRole("dialog", { name: recordsTitle });
    expect(modal).toHaveAttribute("data-component", "desktop_clients_form-dialog_start-date-records-confirmation");
    expect(within(modal).getByText(
      "이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?",
      { selector: "p:not(.sr-only)" },
    )).toBeVisible();
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    const restart = within(modal).getByRole("button", { name: "처음부터 시작" });
    expect(restart).toBeDisabled();
    fireEvent.click(restart);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expectNoInlineError();
    fireEvent.click(within(modal).getByRole("button", { name: "모두 옮기기" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(client));
    expectRetry("MOVE");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("skips the silent retry for a finalized household even before service starts", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: false, recordedSessionCount: 0, finalized: true }));
    await submitChangedStartDate();
    const modal = await screen.findByRole("dialog", { name: recordsTitle });
    expect(modal).toHaveAttribute("data-component", "desktop_clients_form-panel_start-date-records-confirmation");
    expect(within(modal).getByRole("button", { name: "처음부터 시작" })).toBeDisabled();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it.each(["Escape", "overlay"])("%s leaves a finalized household's start date unsaved and the form as typed", async (action) => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 3, finalized: true }));
    const { onClose, onSuccess } = await submitChangedStartDate();
    const modal = await screen.findByRole("dialog", { name: recordsTitle });
    if (action === "Escape") fireEvent.keyDown(modal, { key: "Escape" });
    else {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      const overlay = document.querySelector('[data-slot="dialog-overlay"]');
      expect(overlay).toBeInTheDocument();
      fireEvent.pointerDown(overlay as HTMLElement);
    }
    await waitFor(() => expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument());
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByLabelText("시작일")).toHaveValue("2026-08-27");
    expectNoInlineError();
  });

  it("goes directly to records before service starts and disables both choices during retry", async () => {
    let finish!: (value: Client) => void;
    mockUpdateClient
      .mockRejectedValueOnce(lockError({ serviceStarted: false, recordedSessionCount: 2 }))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { onSuccess } = await submitChangedStartDate();
    const modal = await screen.findByRole("dialog", { name: recordsTitle });
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    const move = within(modal).getByRole("button", { name: "모두 옮기기" });
    fireEvent.click(move);
    fireEvent.click(move);
    expect(move).toBeDisabled();
    expect(within(modal).getByRole("button", { name: "처음부터 시작" })).toBeDisabled();
    expectRetry("MOVE");
    await act(async () => { finish(client); });
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("keeps the inline error for an older backend without a usable extension", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockError());
    await submitChangedStartDate();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the case is now FINALIZING", "SERVICE_RECORD_FINALIZED", PROBLEM_CATALOG.SERVICE_RECORD_FINALIZED.detail["ko-KR"]],
    ["the guarded write target changed", "SERVICE_RECORD_WRITE_TARGET_CHANGED", "종료일"],
  ] as const)("shows the guarded retry error when %s", async (_reason, code, message) => {
    mockUpdateClient
      .mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }))
      .mockRejectedValueOnce({ response: { status: 409, data: createProblemDetails({ code, requestId: "req-retry" }) } });
    const { onSuccess, onClose } = await submitChangedStartDate("panel", false);
    const modal = await screen.findByRole("dialog", { name: startedTitle });
    fireEvent.click(within(modal).getByRole("button", { name: "진행" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toBeVisible();
    expect(alert).toHaveTextContent(message);
    expectRetry("CONFIRM_STARTED");
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["MOVE", { serviceStarted: false, recordedSessionCount: 2 }, recordsTitle, "모두 옮기기"],
    ["CONFIRM_STARTED", { serviceStarted: true, recordedSessionCount: 0 }, null, null],
  ] as const)("shows the locked-session rejection in the end-date slot after the %s retry", async (mode, lock, title, action) => {
    mockUpdateClient
      .mockRejectedValueOnce(lockError(lock))
      .mockRejectedValueOnce({ response: { status: 409, data: createProblemDetails({
        code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION", requestId: "req-end-date-retry",
      }) } });
    await submitChangedStartDate();
    if (title && action) {
      const modal = await screen.findByRole("dialog", { name: title });
      fireEvent.click(within(modal).getByRole("button", { name: action }));
      await waitFor(() => expect(modal).not.toBeInTheDocument());
    }
    const message = PROBLEM_CATALOG.SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION.title["ko-KR"];
    const endDateError = await screen.findByText(message);
    expect(endDateError).toHaveAttribute("data-slot", "field-error-message");
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expectRetry(mode);
    expectNoInlineError();
    await waitFor(() => expect(screen.getByLabelText("종료일")).toHaveFocus());
  });

  it("clears the remembered confirmation when the panel closes and reopens", async () => {
    mockUpdateClient.mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }));
    const { rerender, onClose, onSuccess } = await submitChangedStartDate("panel", false);
    await screen.findByRole("dialog", { name: startedTitle });
    rerender(<ClientFormPanel open={false} client={client} onClose={onClose} onSuccess={onSuccess} activeStep={3} />);
    await act(async () => { await Promise.resolve(); });
    rerender(<ClientFormPanel open client={client} onClose={onClose} onSuccess={onSuccess} activeStep={3} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expectNoInlineError();
  });

  it.each([
    { serviceStarted: true, recordedSessionCount: 3 },
    { serviceStarted: false, recordedSessionCount: 0 },
  ])("ignores a late lock for a closed session: %j", async (lock) => {
    let rejectSave!: (cause: unknown) => void;
    mockUpdateClient.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
    const { rerender, onClose, onSuccess, onDirtyChange } = await submitChangedStartDate("dialog");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "고객 정보 수정" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    const callbacks = { onClose, onSuccess, onDirtyChange };
    await act(async () => {
      rerender(<ClientFormDialog open={false} client={null} {...callbacks} />);
    });
    const other = { ...client, id: 3, name: "다른 고객" };
    await act(async () => {
      rerender(<ClientFormDialog open client={other} {...callbacks} />);
    });
    fireEvent.change(screen.getByRole("textbox", { name: /주소/ }), { target: { value: "저장하지 않은 주소" } });
    onClose.mockClear();
    onDirtyChange.mockClear();

    await act(async () => { rejectSave(lockError(lock)); });

    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "고객 정보 수정" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: /주소/ })).toHaveValue("저장하지 않은 주소");
    expect(onClose).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onDirtyChange).not.toHaveBeenCalled();
    expectNoInlineError();
  });

  it.each(["success", "failure"])("ignores a stale retry's %s after another client opens", async (outcome) => {
    let finishRetry!: (value: Client) => void;
    let rejectRetry!: (cause: unknown) => void;
    mockUpdateClient
      .mockRejectedValueOnce(lockError({ serviceStarted: true, recordedSessionCount: 0 }))
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        finishRetry = resolve;
        rejectRetry = reject;
      }));
    const { rerender, onClose, onSuccess, onDirtyChange } = await submitChangedStartDate("dialog", false);
    const started = await screen.findByRole("dialog", { name: startedTitle });
    fireEvent.click(within(started).getByRole("button", { name: "진행" }));
    expectRetry("CONFIRM_STARTED");
    fireEvent.keyDown(started, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument());
    fireEvent.keyDown(screen.getByRole("dialog", { name: "고객 정보 수정" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    const callbacks = { onClose, onSuccess, onDirtyChange };
    await act(async () => {
      rerender(<ClientFormDialog open={false} client={null} {...callbacks} />);
    });
    const other = { ...client, id: 3, name: "다른 고객" };
    await act(async () => {
      rerender(<ClientFormDialog open client={other} {...callbacks} />);
    });
    fireEvent.change(screen.getByRole("textbox", { name: /주소/ }), { target: { value: "저장하지 않은 주소" } });
    onClose.mockClear();
    onDirtyChange.mockClear();

    await act(async () => {
      if (outcome === "success") finishRetry(client);
      else rejectRetry(lockError({ serviceStarted: true, recordedSessionCount: 3 }));
    });

    expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onDirtyChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "고객 정보 수정" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: /주소/ })).toHaveValue("저장하지 않은 주소");
    expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
    expectNoInlineError();
  });
});
