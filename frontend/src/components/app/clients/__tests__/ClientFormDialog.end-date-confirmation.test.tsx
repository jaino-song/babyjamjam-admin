import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import { render } from "@/test-utils/render-client-form";

import { ClientFormDialog } from "../ClientFormDialog";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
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

jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("../EmployeeAutocomplete", () => ({ EmployeeAutocomplete: () => null }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), patch: jest.fn() } }));
jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: { getClientOverview: jest.fn() },
}));

const mockApiGet = jest.mocked(api.get);
const mockPatch = jest.mocked(api.patch);
const mockOverview = serviceRecordsApi.getClientOverview as jest.Mock;
const client: Client = {
  id: 2, name: "종료일 확인 테스트", birthday: "900101", dueDate: "2026-08-01",
  address: "인천시", phone: "01012345678", voucherClient: false, duration: 15,
  startDate: "2026-08-26", endDate: "2026-09-14", createdAt: "2026-08-01",
  breastPump: false, careCenter: false, primaryEmployee: null, secondaryEmployee: null,
  serviceStatus: "completed", bookingConfirmedAt: null, hasSigned: false, documentStatus: null,
  eDocId: null, birthDate: null, type: null, fullPrice: null, grant: null, actualPrice: null,
};
const newEndDate = "2026-09-15";
const title = "종료일 확인";
const durationTitle = "서비스 기간 확인";
const active = { caseId: "A", retired: false };
const retired = { caseId: "C", retired: true };

function overview(date: string, recordCase = active, cases = [recordCase]) {
  return {
    data: {
      cases,
      record: { id: recordCase.caseId },
      assignments: [],
      scheduleProjection: {
        entries: [{
          sessionIndex: 1, serviceDate: date, originalDate: date,
          assignmentId: "assignment-1", scheduleId: 1, employeeId: 1, provenanceVersion: "v1",
        }],
        blockingReasons: [],
      },
    },
  };
}

async function openForm(record = client) {
  const onClose = jest.fn();
  const view = render(<ClientFormDialog open client={record} onClose={onClose} />);
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
  return { ...view, onClose };
}

function changeEnd(date: string) {
  fireEvent.change(screen.getByLabelText("종료일"), { target: { value: date } });
}

function save() {
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
}

function confirm(modal: HTMLElement, name = "수정") {
  fireEvent.click(within(modal).getByRole("button", { name }));
}

const findConfirmation = () => screen.findByRole("dialog", { name: title });
const queryConfirmation = () => screen.queryByRole("dialog", { name: title });

describe("ClientFormDialog end date confirmation", () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = jest.fn();
    mockApiGet.mockReset().mockResolvedValue({ data: { exists: false } });
    mockPatch.mockReset().mockResolvedValue({ data: client });
    mockOverview.mockReset().mockResolvedValue(overview("2026-09-17"));
  });

  it("asks before saving an end date that differs from the last planned session", async () => {
    await openForm();
    changeEnd(newEndDate);
    save();

    const modal = await findConfirmation();
    const message = within(modal).getByText("종료일이 제공기록지의 마지막 회차의 예정일과 달라요.");
    const question = within(modal).getByText("그래도 변경할까요?");
    expect(modal).toHaveAttribute("data-source-component", "TwoButtonModal");
    expect(message).toBeVisible();
    expect(question).toBeVisible();
    expect(message.parentElement).toBe(question.parentElement);
    expect(message.parentElement).not.toHaveClass("sr-only");
    expect(within(modal).getByText("마지막 회차 예정일")).toBeVisible();
    expect(within(modal).getByText("2026.09.17")).toBeVisible();
    expect(within(modal).getByText("변경할 종료일")).toBeVisible();
    expect(within(modal).getByText("2026.09.15")).toBeVisible();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("saves the same request after 수정", async () => {
    mockOverview.mockResolvedValue(overview(newEndDate));
    const direct = await openForm();
    changeEnd(newEndDate);
    save();
    await waitFor(() => expect(direct.onClose).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(queryConfirmation()).not.toBeInTheDocument();
    const [path, body] = mockPatch.mock.calls[0];
    direct.unmount();

    mockPatch.mockClear();
    mockOverview.mockClear().mockResolvedValue(overview("2026-09-17"));
    const prompted = await openForm();
    changeEnd(newEndDate);
    save();
    confirm(await findConfirmation());
    await waitFor(() => expect(prompted.onClose).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith(path, body);
    expect(mockOverview.mock.calls).toEqual([[client.id], [client.id]]);
    expect(queryConfirmation()).not.toBeInTheDocument();
  });

  it("취소 keeps the form open and saves nothing", async () => {
    const { onClose } = await openForm();
    changeEnd(newEndDate);
    save();
    confirm(await findConfirmation(), "취소");

    expect(queryConfirmation()).not.toBeInTheDocument();
    expect(screen.getByLabelText("종료일")).toHaveValue(newEndDate);
    expect(onClose).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("asks for a later end date too", async () => {
    mockOverview.mockResolvedValue(overview("2026-09-14"));
    await openForm();
    changeEnd(newEndDate);
    save();

    expect(within(await findConfirmation()).getByText("2026.09.14")).toBeVisible();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("does not ask when the end date equals the last planned session", async () => {
    mockOverview.mockResolvedValue(overview(newEndDate));
    const { onClose } = await openForm();
    changeEnd(newEndDate);
    save();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockOverview.mock.calls).toEqual([[client.id]]);
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(queryConfirmation()).not.toBeInTheDocument();
  });

  it("does not ask when the end date is not changed", async () => {
    const { onClose } = await openForm();
    fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 연수구" } });
    save();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockOverview).not.toHaveBeenCalled();
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith(`/clients/${client.id}`, { address: "인천시 연수구" });
    expect(queryConfirmation()).not.toBeInTheDocument();
  });

  it("does not ask when the start date changes as well", async () => {
    const { onClose } = await openForm();
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-08-27" } });
    changeEnd("2026-09-16");
    save();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockOverview).not.toHaveBeenCalled();
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith(`/clients/${client.id}`, expect.objectContaining({
      startDate: "2026-08-27", endDate: "2026-09-16",
    }));
    expect(queryConfirmation()).not.toBeInTheDocument();
  });

  it("uses the latest planned date of several records", async () => {
    const sibling = { caseId: "B", retired: false };
    const cases = [active, sibling];
    mockOverview.mockImplementation((_id, caseId?: string) => Promise.resolve(
      caseId === "A" ? overview("2026-09-16", active, cases)
        : caseId === "B" ? overview("2026-09-18", sibling, cases)
          : { data: { cases, record: null, assignments: [] } },
    ));
    await openForm();
    changeEnd(newEndDate);
    save();

    expect(within(await findConfirmation()).getByText("2026.09.18")).toBeVisible();
    expect(mockOverview.mock.calls).toEqual([[client.id], [client.id, "A"], [client.id, "B"]]);
  });

  it("does not read a retired case", async () => {
    mockOverview.mockResolvedValue(overview("2026-09-17", active, [active, retired]));
    await openForm();
    changeEnd(newEndDate);
    save();

    expect(within(await findConfirmation()).getByText("2026.09.17")).toBeVisible();
    expect(mockOverview.mock.calls).toEqual([[client.id]]);
  });

  it("closes the confirmation and shows the error when the confirmed save is rejected", async () => {
    mockPatch.mockRejectedValueOnce({ response: {
      status: 409,
      data: createProblemDetails({ code: "SERVICE_RECORD_WRITE_TARGET_CHANGED", requestId: "req-end-date", status: 409 }),
    } });
    await openForm();
    changeEnd(newEndDate);
    save();
    confirm(await findConfirmation());

    expect(await screen.findByRole("alert")).toHaveTextContent("그동안 서비스 종료일이 바뀌어 저장하지 않았어요.");
    expect(queryConfirmation()).not.toBeInTheDocument();
    expect(mockPatch).toHaveBeenCalledTimes(1);
    save();
    expect(await findConfirmation()).toBeVisible();
    expect(mockPatch).toHaveBeenCalledTimes(1);
  });

  it("saves without asking when the record read fails", async () => {
    mockOverview.mockRejectedValue(new Error("overview unavailable"));
    const { onClose } = await openForm();
    changeEnd(newEndDate);
    save();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(queryConfirmation()).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the save as busy and does not continue a read after the form closes", async () => {
    let resolveOverview: (value: ReturnType<typeof overview>) => void = () => {};
    mockOverview.mockReturnValue(new Promise((resolve) => { resolveOverview = resolve; }));
    const { rerender, onClose } = await openForm();
    changeEnd(newEndDate);
    save();

    await waitFor(() => expect(mockOverview).toHaveBeenCalledWith(client.id));
    const busySave = screen.getByRole("button", { name: "저장 중" });
    expect(busySave).toBeDisabled();
    expect(busySave).toHaveAttribute("aria-busy", "true");
    rerender(<ClientFormDialog open={false} client={client} onClose={onClose} />);
    await act(async () => { resolveOverview(overview(newEndDate)); });
    expect(mockPatch).not.toHaveBeenCalled();
    expect(queryConfirmation()).not.toBeInTheDocument();
  });

  it("drops a pending end date confirmation when another client is loaded into the form", async () => {
    const { rerender, onClose } = await openForm();
    changeEnd(newEndDate);
    save();
    const pendingConfirmation = await findConfirmation();

    rerender(<ClientFormDialog open client={{ ...client, id: client.id + 1 }} onClose={onClose} />);
    await act(async () => { await Promise.resolve(); });

    expect(pendingConfirmation).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("asks again when the end date is changed after a cancel", async () => {
    await openForm({ ...client, duration: 13 });
    changeEnd("2026-09-12");
    save();
    confirm(await findConfirmation(), "취소");

    changeEnd("2026-09-13");
    save();
    const modal = within(await findConfirmation());
    expect(modal.getByText("2026.09.13")).toBeVisible();
    expect(modal.queryByText("2026.09.12")).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("keeps the duration confirmation when both apply", async () => {
    const { onClose } = await openForm();
    changeEnd("2026-09-16");
    save();
    const duration = await screen.findByRole("dialog", { name: durationTitle });
    expect(queryConfirmation()).not.toBeInTheDocument();
    expect(mockOverview).not.toHaveBeenCalled();
    confirm(duration, "확인");

    const mismatch = await findConfirmation();
    expect(screen.queryByRole("dialog", { name: durationTitle })).not.toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
    confirm(mismatch);

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith(`/clients/${client.id}`, expect.objectContaining({
      endDate: "2026-09-16", allowBusinessDayMismatch: true,
    }));
  });

  it("asks again if the planned date changes before approval", async () => {
    await openForm();
    changeEnd(newEndDate);
    save();
    const first = await findConfirmation();
    expect(within(first).getByText("2026.09.17")).toBeVisible();

    mockOverview.mockResolvedValue(overview("2026-09-18"));
    confirm(first);
    const second = await findConfirmation();
    expect(within(second).getByText("2026.09.18")).toBeVisible();
    expect(mockPatch).not.toHaveBeenCalled();
    confirm(second);
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
  });
});
