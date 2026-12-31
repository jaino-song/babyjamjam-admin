import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails, type ProblemCode, type ProblemError, type ProblemOutcome } from "@babyjamjam/shared";
import { normalizeApiError } from "@babyjamjam/shared/errors/problem-details";
import type { ClientEndDateChangePreview, ServiceRecordPlannedSession } from "@babyjamjam/shared/types/service-record";

import { clientsApi } from "@/features/clients/api/clients.api";
import { useCreateClient, useUpdateClient } from "@/hooks/useClients";
import { useOutOfPocketPriceInfos, useVoucherPriceInfos } from "@/hooks/useVoucherData";
import { useLocale } from "@/providers/LocaleProvider";
import { useClientDialogStore } from "@/stores/client-dialog-store";

import { ClientFormDialog } from "../ClientFormDialog";

jest.mock("@/features/clients/api/clients.api", () => {
    const a = jest.requireActual("@/features/clients/api/clients.api");
    return { ...a, clientsApi: { ...a.clientsApi, previewEndDateChange: jest.fn() } };
});

jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("@/hooks/useClients", () => ({
    useCreateClient: jest.fn(),
    useUpdateClient: jest.fn(),
    useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
    useVoucherYears: () => ({ data: [] }),
    useOutOfPocketPriceInfos: jest.fn(),
    useVoucherPriceInfos: jest.fn(),
}));

jest.mock("@/providers/LocaleProvider", () => ({
    useLocale: jest.fn(),
}));

jest.mock("@/stores/client-dialog-store", () => ({
    useClientDialogStore: jest.fn(),
}));

jest.mock("../EmployeeAutocomplete", () => ({
    EmployeeAutocomplete: () => null,
}));

jest.mock("../../employees/EmployeeFormDialog", () => ({
    EmployeeFormDialog: () => null,
}));

type DialogClient = NonNullable<ComponentProps<typeof ClientFormDialog>["client"]>;

const before = { startDate: "2026-04-03", endDate: "2026-04-30" };
const after = { startDate: before.startDate, endDate: "2026-04-28" };
const client = {
    id: 77,
    name: "홍길동",
    birthday: "1990-01-01",
    dueDate: "2026-03-20",
    address: "인천시 남동구",
    phone: "010-1234-5678",
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: 20,
    fullPrice: "900000",
    grant: "0",
    actualPrice: "900000",
    ...before,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: "pre_booking",
} as DialogClient;

type PreviewResponse = { data: ClientEndDateChangePreview };
const preview = clientsApi.previewEndDateChange as unknown as jest.Mock<Promise<PreviewResponse>>;
const updateMutateAsync = jest.fn();
const createMutateAsync = jest.fn();

const previewBody = { endDate: after.endDate, expectedEndDate: before.endDate };
const none: ClientEndDateChangePreview = {
    kind: "NONE",
    decisionKey: null,
    period: { before, after },
    sessionCount: null,
    refusal: null,
    preview: null,
};
const slide: ClientEndDateChangePreview = {
    ...none,
    kind: "SLIDE",
    decisionKey: "slide-key",
    period: { before, after: { ...after, startDate: "2026-04-01" } },
    sessionCount: 20,
};

const removedSession = (sessionIndex: number, serviceDate: string): ServiceRecordPlannedSession => ({
    sessionIndex,
    serviceDate,
    originalDate: serviceDate,
    assignmentId: "assignment",
    scheduleId: 1,
    employeeId: 2,
    provenanceVersion: "1",
});

const trim: ClientEndDateChangePreview = {
    ...none,
    kind: "TRIM",
    decisionKey: "trim-key",
    sessionCount: 20,
    preview: {
        requiredSessionCount: 20,
        before: { ...before, sessions: [removedSession(19, "2026-04-29"), removedSession(20, "2026-04-30")] },
        after: { ...after, sessions: [] },
        sessionCount: { before: 20, after: 18 },
        removedSessionIndexes: [19, 20],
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
        },
    },
};

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));
const slideDialog = () => screen.findByRole("dialog", { name: "서비스 기간 변경" });
const calledDto = () => updateMutateAsync.mock.calls[0]?.[0]?.dto;
const separateSaveMessage = "종료일 변경과 제공인력 변경은 따로 저장해 주세요.";
const genericConflictMessage = "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.";

async function confirmSlide() {
    const confirm = within(await slideDialog()).getByRole("button", { name: "수정" });
    await act(async () => { fireEvent.click(confirm); });
}

function holdPreview() {
    let resolve!: (response: PreviewResponse) => void;
    let reject!: (error: Error) => void;
    const response = new Promise<PreviewResponse>((finish, fail) => {
        resolve = finish;
        reject = fail;
    });
    return {
        response,
        finish: (data: ClientEndDateChangePreview) => act(async () => { resolve({ data }); }),
        fail: (error: Error) => act(async () => { reject(error); }),
    };
}

// A NONE preview still uses the #995 mismatch guard. Match the edited period in
// tests that isolate NONE, rather than confirming a mismatch unrelated to the test.
const clientMatchingEndEdit = { ...client, duration: 18 };

async function renderEdit(editingClient = client, endDate = after.endDate) {
    const props = { open: true, client: editingClient, onClose: jest.fn() };
    const view = render(<ClientFormDialog {...props} />);
    await waitFor(() => expect(input("endDate")).toHaveValue(before.endDate));
    fireEvent.change(input("endDate"), { target: { value: endDate } });
    return { ...view, props };
}

function problem(code: ProblemCode, status: number, outcome?: ProblemOutcome, errors?: ProblemError[]) {
    return {
        response: {
            status,
            data: createProblemDetails({ code, status, requestId: "req-end-date", outcome, errors }),
        },
    };
}

async function rejectTrimSave(pointer: string) {
    preview.mockResolvedValue({ data: trim });
    updateMutateAsync.mockRejectedValueOnce(problem("REQUEST_CONFLICT", 409, "NOT_APPLIED", [
        { pointer, code: "INVALID_VALUE", location: "body", detail: "Rejected field" },
    ]));
    await renderEdit();
    save();
    const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
    await act(async () => { fireEvent.click(within(modal).getByRole("button", { name: "수정 확정" })); });
}

describe("ClientFormDialog end-date changes", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        preview.mockReset().mockResolvedValue({ data: slide });
        (useLocale as jest.Mock).mockReturnValue("ko");
        (useClientDialogStore as unknown as jest.Mock).mockImplementation(
            (selector: (state: { prefillName: string; clearPrefillName: jest.Mock }) => unknown) =>
                selector({ prefillName: "", clearPrefillName: jest.fn() }),
        );
        (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false, isError: false });
        (useVoucherPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false });
        (useCreateClient as jest.Mock).mockReturnValue({ mutateAsync: createMutateAsync, isPending: false });
        (useUpdateClient as jest.Mock).mockReturnValue({ mutateAsync: updateMutateAsync, isPending: false });
        updateMutateAsync.mockReset().mockResolvedValue({ id: client.id });
    });

    it("an end-date-only edit still opens the 서비스 기간 변경 window", async () => {
        await renderEdit();
        save();

        expect(await slideDialog()).toHaveAccessibleDescription("20일 제공일을 유지한 채 시작일도 변경할까요?");
        expect(preview).toHaveBeenCalledTimes(1);
        expect(preview).toHaveBeenCalledWith(client.id, previewBody);
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("saves with the decision", async () => {
        await renderEdit();
        save();
        await confirmSlide();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(calledDto()).toMatchObject({
            ...previewBody,
            endDateChange: { kind: "SLIDE", decisionKey: slide.decisionKey },
        });
        expect(calledDto()).not.toHaveProperty("allowBusinessDayMismatch");
        expect(preview).toHaveBeenCalledTimes(1);
    });

    it("cancelling saves nothing", async () => {
        await renderEdit();
        save();
        fireEvent.click(within(await slideDialog()).getByRole("button", { name: "취소" }));

        expect(screen.queryByRole("dialog", { name: "서비스 기간 변경" })).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
        save();
        expect(await slideDialog()).toBeInTheDocument();
        expect(preview).toHaveBeenCalledTimes(2);
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("saves a trim", async () => {
        preview.mockResolvedValue({ data: trim });
        await renderEdit();
        save();

        const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
        expect(within(modal).getByText("19회차 04.29(수) 삭제")).toBeInTheDocument();
        expect(within(modal).getByText("20회차 04.30(목) 삭제")).toBeInTheDocument();
        fireEvent.click(within(modal).getByRole("button", { name: "수정 확정" }));
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(calledDto().endDateChange).toEqual({ kind: "TRIM", decisionKey: trim.decisionKey });
    });

    describe("session cut saves", () => {
        const priced = { ...client, fullPrice: "1000000", grant: "0", actualPrice: "1000000" };
        const unpriced = { ...client, fullPrice: null, grant: null, actualPrice: null };
        const sessionCut = {
            duration: { before: 20, after: 18 },
            fullPrice: { before: "1000000", after: "900000" },
            grant: { before: "0", after: "0" },
            actualPrice: { before: "1000000", after: "900000" },
        };
        const guard = "종료일을 앞당겨 회차가 줄어드는 저장에서는 금액·바우처 정보를 함께 바꿀 수 없어요. 금액·바우처 변경을 먼저 저장한 뒤 종료일을 바꿔 주세요.";

        function mockTwentyDayPrice() {
            (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({
                data: [{ id: 1, duration: 20, fullPrice: "1000000" }], isLoading: false, isError: false,
            });
        }

        const recordChangeDialog = () => screen.findByRole("dialog", { name: "수정 내용 확인" });
        async function confirmRecordChange() {
            const button = within(await recordChangeDialog()).getByRole("button", { name: "수정 확정" });
            await act(async () => { fireEvent.click(button); });
        }

        it.each([true, false])("preserves the contract list and decision across confirmation (sessionCut: %s)", async (hasSessionCut) => {
            preview.mockResolvedValue({ data: hasSessionCut ? { ...trim, sessionCut } : trim });
            await renderEdit({ ...priced, documentStatus: "completed" });
            await act(async () => { save(); });
            await confirmRecordChange();

            const confirmation = await screen.findByRole("dialog", { name: "확인이 필요해요" });
            expect(within(confirmation).getByText("계약서와 달라지는 수정 사항")).toBeVisible();
            const rows = Array.from(confirmation.querySelectorAll("[data-field]"), (row) => [
                row.getAttribute("data-field"),
                row.querySelector("dt")?.textContent,
                row.querySelector('[data-slot="contract-info-change-previous"]')?.textContent,
                row.querySelector('[data-slot="contract-info-change-next"]')?.textContent,
            ]);
            expect(rows).toEqual([
                ["endDate", "종료일", "2026.04.30", "2026.04.28"],
                ...(hasSessionCut ? [
                    ["duration", "서비스 기간", "20일", "18일"],
                    ["fullPrice", "총 서비스 금액", "1,000,000원", "900,000원"],
                    ["actualPrice", "본인부담금", "1,000,000원", "900,000원"],
                ] : []),
            ]);
            expect(updateMutateAsync).not.toHaveBeenCalled();

            await act(async () => { fireEvent.click(within(confirmation).getByRole("button", { name: "수정" })); });
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(preview).toHaveBeenCalledTimes(1);
            expect(calledDto().endDateChange).toEqual({ kind: "TRIM", decisionKey: "trim-key" });
            expect(screen.queryByRole("dialog", { name: "확인이 필요해요" })).not.toBeInTheDocument();
        });

        it("drops the dismissed trim's session cut from the next contract confirmation", async () => {
            const endDate = "2026-04-29";
            const secondTrim = {
                ...trim, decisionKey: "second-trim-key", period: { before, after: { ...after, endDate } }, preview: null,
            };
            preview.mockResolvedValueOnce({ data: { ...trim, sessionCut } }).mockResolvedValueOnce({ data: secondTrim });
            await renderEdit({ ...priced, documentStatus: "completed" });
            await act(async () => { save(); });

            const firstConfirmation = within(await recordChangeDialog());
            expect(firstConfirmation.getByText("서비스 일수")).toBeVisible();
            fireEvent.click(firstConfirmation.getByRole("button", { name: "취소" }));
            expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
            expect(updateMutateAsync).not.toHaveBeenCalled();

            fireEvent.change(input("endDate"), { target: { value: endDate } });
            await act(async () => { save(); });
            await confirmRecordChange();

            const confirmation = within(await screen.findByRole("dialog", { name: "확인이 필요해요" }));
            expect(confirmation.getByText("계약서와 달라지는 수정 사항")).toBeVisible();
            expect(confirmation.getByText("종료일")).toBeVisible();
            expect(confirmation.queryByText("서비스 기간")).not.toBeInTheDocument();
            expect(updateMutateAsync).not.toHaveBeenCalled();

            await act(async () => { fireEvent.click(confirmation.getByRole("button", { name: "수정" })); });
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(preview).toHaveBeenCalledTimes(2);
            expect(preview).toHaveBeenNthCalledWith(2, priced.id, { ...previewBody, endDate });
            expect(calledDto()).toMatchObject({ endDate, endDateChange: { kind: "TRIM", decisionKey: secondTrim.decisionKey } });
        });

        it.each([true, false])("opens the trim modal only without a manual price change (price edited: %s)", async (editPrice) => {
            const held = holdPreview();
            preview.mockReturnValueOnce(held.response);
            await renderEdit(priced);
            if (editPrice) fireEvent.change(input("fullPrice"), { target: { value: "1,100,000" } });

            await act(async () => { save(); });
            await waitFor(() => expect(preview).toHaveBeenCalledWith(priced.id, previewBody));
            expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
            await held.finish({ ...trim, sessionCut });

            if (editPrice) {
                expect(screen.queryByRole("dialog", { name: "수정 내용 확인", hidden: true })).not.toBeInTheDocument();
                expect(screen.getByRole("alert")).toHaveTextContent(guard);
            } else {
                expect(await recordChangeDialog()).toBeInTheDocument();
                expect(screen.queryByText(guard)).not.toBeInTheDocument();
            }
            expect(updateMutateAsync).not.toHaveBeenCalled();
        });

        it("omits table-filled amounts when confirming a trim for a client without stored prices", async () => {
            mockTwentyDayPrice();
            const emptyAmount = { before: null, after: null };
            preview.mockResolvedValue({ data: { ...trim, sessionCut: {
                duration: sessionCut.duration, fullPrice: emptyAmount, grant: emptyAmount, actualPrice: emptyAmount,
            } } });
            await renderEdit(unpriced);
            await waitFor(() => expect(input("fullPrice")).toHaveValue("1,000,000"));

            await act(async () => { save(); });
            expect(await recordChangeDialog()).toBeInTheDocument();
            expect(screen.queryByText(guard)).not.toBeInTheDocument();
            await confirmRecordChange();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual({
                startDate: before.startDate, ...previewBody, duration: 20,
                endDateChange: { kind: "TRIM", decisionKey: "trim-key" },
            });
        });

        it.each(["SLIDE", "EXTEND"] as const)("keeps table-filled amounts when confirming %s", async (kind) => {
            mockTwentyDayPrice();
            const endDate = kind === "SLIDE" ? after.endDate : "2026-05-06";
            const decision = kind === "SLIDE" ? slide : {
                ...none,
                kind,
                decisionKey: "extend-key",
                period: { before, after: { ...before, endDate } },
                sessionCount: 20,
            };
            preview.mockResolvedValue({ data: decision });
            await renderEdit(unpriced, endDate);
            await waitFor(() => expect(input("fullPrice")).toHaveValue("1,000,000"));

            await act(async () => { save(); });
            if (kind === "SLIDE") await confirmSlide();
            else await confirmRecordChange();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toMatchObject({
                endDate,
                endDateChange: { kind, decisionKey: decision.decisionKey },
                fullPrice: "1000000",
                actualPrice: "1000000",
            });
        });

        it("keeps the stored duration in a cut client's confirmed end-date update", async () => {
            preview.mockResolvedValue({ data: trim });
            await renderEdit({
                ...client, duration: 18, originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
            });
            await act(async () => { save(); });
            await confirmRecordChange();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual({
                startDate: before.startDate, ...previewBody, duration: 18,
                endDateChange: { kind: "TRIM", decisionKey: "trim-key" },
            });
        });
    });

    it.each([
        ["TRIM", after.endDate, "2026.04.03 ~ 2026.04.28"],
        ["EXTEND", "2026-05-06", "2026.04.03 ~ 2026.05.06"],
    ] as const)("shows the server period and saves a finalized-only %s decision", async (kind, endDate, displayedPeriod) => {
        const period = { before, after: { ...before, endDate } };
        const record = trim.preview!;
        const decision: ClientEndDateChangePreview = {
            ...none, kind, decisionKey: "finalized-decision", period,
            preview: {
                ...record, after: record.before, period, removedSessionIndexes: undefined, sessionCount: undefined,
            },
        };
        preview.mockResolvedValue({ data: decision });
        await renderEdit();
        fireEvent.change(input("endDate"), { target: { value: endDate } });
        save();

        const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
        expect(within(modal).getByText("2026.04.03 ~ 2026.04.30")).toBeVisible();
        expect(within(modal).getByText(displayedPeriod)).toBeVisible();
        expect(within(modal).queryByText(/삭제|회차 수/)).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
        fireEvent.click(within(modal).getByRole("button", { name: "수정 확정" }));

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(calledDto()).toMatchObject({ endDate, endDateChange: { kind, decisionKey: decision.decisionKey } });
    });

    it("shows the refusal to end before a finalized session and saves nothing", async () => {
        const title = "제출된 회차의 날짜보다 이전으로 수정할 수 없어요";
        preview.mockResolvedValue({
            data: {
                ...none,
                kind: "REFUSED",
                refusal: {
                    code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION",
                    title,
                    detail: "종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.",
                },
            },
        });
        await renderEdit();
        save();

        expect(await screen.findByRole("alert")).toHaveTextContent(title);
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("saves as before when nothing needs deciding", async () => {
        preview.mockResolvedValue({ data: none });
        await renderEdit(clientMatchingEndEdit);
        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(calledDto()).toMatchObject(previewBody);
        expect(calledDto()).not.toHaveProperty("endDateChange");
    });

    it("does not ask when the start changes too", async () => {
        await renderEdit(clientMatchingEndEdit);
        fireEvent.change(input("startDate"), { target: { value: "2026-04-01" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-04-24"));
        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(preview).not.toHaveBeenCalled();
    });

    it("asks again after a stale decision", async () => {
        preview.mockResolvedValueOnce({ data: slide }).mockResolvedValueOnce({ data: trim });
        updateMutateAsync.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE", 409));
        await renderEdit();
        save();
        await confirmSlide();

        expect(await screen.findByRole("dialog", { name: "수정 내용 확인" })).toBeInTheDocument();
        expect(preview).toHaveBeenCalledTimes(2);
        expect(preview).toHaveBeenNthCalledWith(2, client.id, previewBody);
        expect(updateMutateAsync).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["the same decision key", slide],
        ["NONE", none],
    ])("shows the stale save error if the new answer is %s", async (_label, answer) => {
        preview.mockResolvedValueOnce({ data: slide }).mockResolvedValueOnce({ data: answer });
        updateMutateAsync.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE", 409));
        await renderEdit();
        save();
        await confirmSlide();

        expect(await screen.findByText("그동안 제공기록지가 바뀌었어요. 변경 내용을 다시 확인해 주세요.")).toBeInTheDocument();
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        expect(preview).toHaveBeenCalledTimes(2);
        expect(updateMutateAsync).toHaveBeenCalledTimes(1);
    });

    it("tells the user to save the end date and the caregiver separately", async () => {
        await rejectTrimSave("/endDateChange");

        expect(await screen.findByText(separateSaveMessage)).toBeVisible();
        expect(screen.queryByText(/허용되지 않는 값이에요\./)).not.toBeInTheDocument();
        expect(screen.queryByText(genericConflictMessage)).not.toBeInTheDocument();
        expect(within(screen.getByRole("alert")).queryByRole("listitem")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();

        save();
        expect(await screen.findByRole("dialog", { name: "수정 내용 확인" })).toBeInTheDocument();
        expect(preview).toHaveBeenCalledTimes(2);
        expect(updateMutateAsync).toHaveBeenCalledTimes(1);
    });

    it("keeps the generic conflict for a caregiver-pointer refusal", async () => {
        await rejectTrimSave("/primaryEmployeeId");

        expect(await screen.findByText(genericConflictMessage)).toBeVisible();
        expect(screen.queryByText(separateSaveMessage)).not.toBeInTheDocument();
    });

    it("shows the end-date-moved message when the preview is refused as stale", async () => {
        preview.mockRejectedValueOnce(problem("SERVICE_RECORD_WRITE_TARGET_CHANGED", 409));
        await renderEdit();
        save();

        expect(await screen.findByText(
            "그동안 서비스 종료일이 바뀌어 저장하지 않았어요. 창을 닫고 다시 열어 최신 정보로 수정해 주세요.",
        )).toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it.each([
        ["a network failure", new Error("Network Error")],
        ["a 500 problem with unknown outcome", problem("INTERNAL_ERROR", 500, "UNKNOWN")],
        ["a 404 without problem details", { response: { status: 404, data: {} } }],
    ])("lets the user try again after %s", async (_label, error) => {
        preview.mockRejectedValueOnce(error);
        await renderEdit();
        save();

        const message = normalizeApiError(error, { locale: "ko-KR", operation: "read" }).message;
        expect(await screen.findByRole("alert")).toHaveTextContent(message);
        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
        save();
        expect(await slideDialog()).toBeInTheDocument();
        expect(preview).toHaveBeenCalledTimes(2);
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("keeps the save button busy while the preview loads", async () => {
        let resolvePreview!: (response: PreviewResponse) => void;
        preview.mockReturnValueOnce(new Promise((resolve) => { resolvePreview = resolve; }));
        await renderEdit();
        const saveButton = screen.getByRole("button", { name: "저장" });
        fireEvent.click(saveButton);

        expect(saveButton).toBeDisabled();
        expect(saveButton).toHaveAttribute("aria-busy", "true");
        fireEvent.click(saveButton);
        await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).not.toHaveBeenCalled();

        await act(async () => { resolvePreview({ data: slide }); });
        expect(await slideDialog()).toBeInTheDocument();
    });

    it("T1 discards NONE after an address edit and previews the updated draft on the next save", async () => {
        const held = holdPreview();
        preview.mockReturnValueOnce(held.response).mockResolvedValueOnce({ data: none });
        const { props } = await renderEdit(clientMatchingEndEdit);
        await act(async () => { save(); });
        expect(preview).toHaveBeenCalledTimes(1);

        const address = "인천시 서구";
        fireEvent.change(input("address"), { target: { value: address } });
        await held.finish(none);

        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(input("address")).toHaveValue(address);
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();

        save();
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(preview).toHaveBeenCalledTimes(2);
        expect(preview).toHaveBeenNthCalledWith(2, client.id, previewBody);
        expect(calledDto()).toMatchObject({ ...previewBody, address });
    });

    it("T2 discards SLIDE after the end date changes again", async () => {
        const held = holdPreview();
        preview.mockReturnValueOnce(held.response);
        await renderEdit();
        await act(async () => { save(); });
        expect(preview).toHaveBeenCalledWith(client.id, previewBody);

        fireEvent.change(input("endDate"), { target: { value: "2026-04-27" } });
        await held.finish(slide);

        expect(screen.queryByRole("dialog", { name: "서비스 기간 변경" })).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("T2r discards a refusal after an address edit", async () => {
        const held = holdPreview();
        preview.mockReturnValueOnce(held.response);
        await renderEdit();
        await act(async () => { save(); });
        expect(preview).toHaveBeenCalledTimes(1);

        const title = "제출된 회차의 날짜보다 이전으로 수정할 수 없어요";
        fireEvent.change(input("address"), { target: { value: "인천시 서구" } });
        await held.finish({
            ...none,
            kind: "REFUSED",
            refusal: {
                code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION",
                title,
                detail: "종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.",
            },
        });

        expect(screen.queryByText(title, { exact: false })).not.toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("T3 discards a network failure after an address edit", async () => {
        const held = holdPreview();
        preview.mockReturnValueOnce(held.response);
        await renderEdit();
        await act(async () => { save(); });
        expect(preview).toHaveBeenCalledTimes(1);

        fireEvent.change(input("address"), { target: { value: "인천시 서구" } });
        await held.fail(new Error("Network Error"));

        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("T4 discards a replacement TRIM after an edit during the stale-decision preview", async () => {
        const held = holdPreview();
        preview.mockResolvedValueOnce({ data: slide }).mockReturnValueOnce(held.response);
        updateMutateAsync.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE", 409));
        await renderEdit();
        save();
        await confirmSlide();
        await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));

        fireEvent.change(input("address"), { target: { value: "인천시 서구" } });
        await held.finish(trim);

        expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(updateMutateAsync).toHaveBeenCalledTimes(1);
    });

    it.each([
        { answer: slide, dialog: "서비스 기간 변경", confirm: "수정", field: "endDate", value: "2026-04-27" },
        { answer: trim, dialog: "수정 내용 확인", confirm: "수정 확정", field: "startDate", value: "2026-04-01" },
    ])("T5 drops $answer.kind on confirm if a control changed while its modal was open", async ({ answer, dialog, confirm, field, value }) => {
        preview.mockResolvedValueOnce({ data: answer }).mockResolvedValue({ data: none });
        await renderEdit();
        save();
        const modal = await screen.findByRole("dialog", { name: dialog });
        expect(preview).toHaveBeenCalledTimes(1);

        fireEvent.change(input(field), { target: { value } });
        expect(input(field)).toHaveValue(value);
        await act(async () => { fireEvent.click(within(modal).getByRole("button", { name: confirm })); });

        expect(modal).not.toBeInTheDocument();
        expect(preview).toHaveBeenCalledTimes(1);
        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it.each([false, true])("T6 saves after a held NONE with the same form values (restored address: %s)", async (restoreAddress) => {
        const held = holdPreview();
        preview.mockReturnValueOnce(held.response);
        await renderEdit(clientMatchingEndEdit);
        await act(async () => { save(); });
        expect(preview).toHaveBeenCalledTimes(1);

        if (restoreAddress) {
            const address = input("address").value;
            fireEvent.change(input("address"), { target: { value: "인천시 서구" } });
            fireEvent.change(input("address"), { target: { value: address } });
        }
        await held.finish(none);

        expect(updateMutateAsync).toHaveBeenCalledTimes(1);
        expect(calledDto()).toMatchObject(previewBody);
        expect(calledDto()).not.toHaveProperty("address");
    });

    it("does not save when an in-flight NONE preview resolves after the dialog closes", async () => {
        let resolvePreview!: (response: PreviewResponse) => void;
        preview.mockReturnValueOnce(new Promise((resolve) => { resolvePreview = resolve; }));
        const { rerender, props } = await renderEdit();
        await act(async () => { save(); });
        expect(preview).toHaveBeenCalledWith(client.id, previewBody);
        expect(updateMutateAsync).not.toHaveBeenCalled();

        rerender(<ClientFormDialog {...props} open={false} />);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        // Keep the dialog closed so reopening cannot cancel the request in this test.
        await act(async () => { resolvePreview({ data: none }); });

        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("drops the modal when the dialog closes", async () => {
        const { rerender, props } = await renderEdit();
        save();
        expect(await slideDialog()).toBeInTheDocument();

        rerender(<ClientFormDialog {...props} open={false} />);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        await act(async () => { rerender(<ClientFormDialog {...props} />); });
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        expect(screen.queryByRole("dialog", { name: "서비스 기간 변경" })).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("T8 saves the re-asked decision when the draft is unchanged", async () => {
        preview.mockResolvedValueOnce({ data: slide }).mockResolvedValueOnce({ data: trim });
        updateMutateAsync.mockRejectedValueOnce(problem("CLIENT_END_DATE_CHANGE_STALE", 409));
        await renderEdit();
        save();
        await confirmSlide();

        const modal = await screen.findByRole("dialog", { name: "수정 내용 확인" });
        expect(updateMutateAsync).toHaveBeenCalledTimes(1);
        await act(async () => { fireEvent.click(within(modal).getByRole("button", { name: "수정 확정" })); });

        expect(updateMutateAsync).toHaveBeenCalledTimes(2);
        expect(calledDto()).toMatchObject(previewBody);
        expect(updateMutateAsync.mock.calls[1][0].dto).toMatchObject({
            endDate: calledDto().endDate,
            endDateChange: { kind: "TRIM", decisionKey: trim.decisionKey },
        });
        expect(preview).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
    });

    it("T9 discards NONE after a price edit and previews the updated draft on the next save", async () => {
        const held = holdPreview();
        preview.mockReturnValueOnce(held.response).mockResolvedValueOnce({ data: none });
        const { props } = await renderEdit(clientMatchingEndEdit);
        save();
        await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));

        const fullPrice = "950000";
        fireEvent.change(input("fullPrice"), { target: { value: fullPrice } });
        await held.finish(none);

        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();

        save();
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(preview).toHaveBeenCalledTimes(2);
        expect(preview).toHaveBeenNthCalledWith(2, client.id, previewBody);
        expect(calledDto()).toMatchObject({ ...previewBody, fullPrice });
    });
});
