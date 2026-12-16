import { StrictMode, useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { createProblemDetails, PROBLEM_CATALOG } from "@babyjamjam/shared";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import { render } from "@/test-utils/render-client-form";
import { ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
    useRouter: () => ({ replace: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/hooks/useVoucherData", () => ({
    useAvailableClientAreas: () => ({ data: [] }),
    useOutOfPocketPriceInfos: () => ({ data: mockPrices }),
    useVoucherPriceInfos: (type: string) => ({ data: type === voucherPrice.type ? [voucherPrice] : [] }),
    useVoucherYears: () => ({ data: [2026, 2027] }),
}));
jest.mock("@/stores/client-dialog-store", () => {
    const state = { prefillName: "", clearPrefillName: jest.fn() };
    return { useClientDialogStore: (selector: (value: typeof state) => unknown) => selector(state) };
});
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("../EmployeeAutocomplete", () => ({ EmployeeAutocomplete: () => null }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), patch: jest.fn(), post: jest.fn() } }));

const mockGet = jest.mocked(api.get);
const mockPatch = jest.mocked(api.patch);
const mockPost = jest.mocked(api.post);
const mockPrices = [{ id: 1, duration: 10, fullPrice: "2100000" }];
const voucherPrice = { id: 2, type: "D가1형", duration: "10", fullPrice: "2100000", grant: "1200000", actualPrice: "900000" };
const client: Client = {
    id: 2, name: "중단 테스트", birthday: "1990-01-01", dueDate: "2026-11-30",
    address: "인천시", phone: "01012345678", voucherClient: false, duration: 10,
    startDate: "2026-12-14", endDate: "2026-12-28", createdAt: "2026-11-30",
    breastPump: false, careCenter: false, primaryEmployee: null, secondaryEmployee: null,
    serviceStatus: "active", bookingConfirmedAt: "2026-12-10",
    hasSigned: false, documentStatus: null, eDocId: null, birthDate: null,
    type: null, fullPrice: "2100000", grant: "0", actualPrice: "2100000",
};
const terminated: Client = { ...client, serviceStatus: "terminated" };
const estimate: Extract<ClientTerminationPreview, { state: "estimate" }> = {
    state: "estimate",
    terminatedOn: "2026-12-17",
    recordWindowClosesAt: "2026-12-18T00:00:00+09:00",
    endDate: { before: "2026-12-28", estimate: "2026-12-17", basis: "SETTLE" },
    sessionCount: { before: 10, estimate: 4 },
    sessionCut: {
        duration: { before: 10, after: 4 },
        fullPrice: { before: "2100000", after: "1993600" },
        grant: { before: "1200000", after: "1173500" },
        actualPrice: { before: "900000", after: "820100" },
    },
    cases: [],
};

const title = "서비스를 중단할까요?";
const mixed = "중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.";
const nowLine = "지금: 상태가 '중단'으로 바뀌고 남은 제공인력 일정이 닫혀요. 서비스 종료 문자(영수증·설문)는 보내지 않아요.";
const openWindowLine = "오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.";
const noWindowLine = "담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.";
const midnightLine = "자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.";
const manualEditLine = "자정 전에 종료일·일수·금액이나 제공인력을 직접 고치면 자동으로 확정하지 않아요.";
const noRecordLine = "지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.";
const closedSchedulesLine = "상태를 다시 바꿔도 닫힌 일정은 다시 열리지 않아요.";

function problem(code: "INTERNAL_ERROR" | "REQUEST_CONFLICT") {
    const data = createProblemDetails(code, "req-termination");
    return { response: { status: data.status, data } };
}

async function openForm(record = client, surface: "dialog" | "panel" = "dialog") {
    const onClose = jest.fn();
    const onSuccess = jest.fn();
    const onDirtyChange = jest.fn();
    function Form({ current = record, open: requestedOpen = true }: { current?: Client; open?: boolean }) {
        const [closed, setClosed] = useState(false);
        const props = {
            client: current, open: requestedOpen && !closed, onSuccess, onDirtyChange,
            onClose: () => { onClose(); setClosed(true); },
        };
        return surface === "panel" ? <ClientFormPanel {...props} activeStep={3} /> : <ClientFormDialog {...props} />;
    }
    const view = render(<StrictMode><Form /></StrictMode>);
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
    return { onClose, onSuccess, onDirtyChange, show: (props: { current?: Client; open?: boolean }) =>
        view.rerender(<StrictMode><Form {...props} /></StrictMode>) };
}

const status = () => screen.getByLabelText<HTMLSelectElement>("계약 상태");
const selectStatus = (value: Client["serviceStatus"]) => fireEvent.change(status(), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));

function requestTermination() {
    selectStatus("terminated");
    save();
}

async function readyConfirmation() {
    const modal = await screen.findByRole("dialog", { name: title });
    const approve = within(modal).getByRole("button", { name: "중단하기" });
    await waitFor(() => expect(approve).toBeEnabled());
    return { modal, approve };
}

function expectCopyInOrder(modal: HTMLElement, texts: string[]) {
    const lines = texts.map((line) => within(modal).getByText(line));
    lines.forEach((line, index) => {
        expect(line).toBeVisible();
        if (index) expect(lines[index - 1].compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
}

describe("client form termination", () => {
    beforeEach(() => {
        mockGet.mockReset().mockResolvedValue({ data: { exists: false } });
        mockPatch.mockReset().mockResolvedValue({ data: terminated });
        mockPost.mockReset().mockResolvedValue({ data: estimate });
    });

    afterEach(() => jest.restoreAllMocks());

    it("blocks mixed edits underneath the status select and clears the message when the draft changes", async () => {
        await openForm();
        const name = screen.getByLabelText(/이름/);
        fireEvent.change(name, { target: { value: "바뀐 이름" } });
        requestTermination();

        const message = screen.getByText(mixed);
        expect(message).toHaveAttribute("id");
        expect(status()).toHaveAccessibleDescription(mixed);
        expect(status()).toHaveAttribute("aria-invalid", "true");
        expect(status().compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(mockPost).not.toHaveBeenCalled();
        expect(mockPatch).not.toHaveBeenCalled();

        selectStatus("active");
        expect(screen.queryByText(mixed)).not.toBeInTheDocument();
        requestTermination();
        expect(screen.getByText(mixed)).toBeVisible();
        fireEvent.change(name, { target: { value: client.name } });
        expect(screen.queryByText(mixed)).not.toBeInTheDocument();
    });

    it("blocks a baby-count draft edit mixed with termination underneath the status select", async () => {
        mockGet.mockImplementation(async (url) => ({ data: url === "/employees" ? [] : { exists: false } }));
        const babies = [1, 2, 3].map((ordinal) => ({ babyId: `baby-${ordinal}`, ordinal }));
        await openForm({
            ...client, type: voucherPrice.type, voucherClient: true, voucherIssuanceYear: 2026,
            grant: voucherPrice.grant, actualPrice: voucherPrice.actualPrice,
            fetalConfirmation: "CONFIRMED", fetalType: "SEVERE_TRIPLETS_PLUS", babyCount: 3,
            babies, historicalMaxOrdinal: 3, allocationVersion: "allocation-1",
            primaryEmployee: { id: 11, name: "테스트 제공인력" }, providers: [{ slot: 0, employeeId: 11 }],
            babyAssignments: babies.map((baby) => ({ ...baby, providerSlot: 0 })),
        });
        const count = screen.getByRole("spinbutton", { name: "실제 아기 수" });
        expect(count).toHaveValue(3);
        fireEvent.change(count, { target: { value: "4" } });
        expect(count).toHaveValue(4);
        requestTermination();

        const message = screen.getByText(mixed);
        expect(message).toBeVisible();
        expect(status()).toHaveAccessibleDescription(mixed);
        expect(status().compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(mockPost).not.toHaveBeenCalled();
        expect(mockPatch).not.toHaveBeenCalled();
    });

    it("loads one bodyless preview, disables approval while loading and shows the settlement estimate in order", async () => {
        let respond!: (value: { data: ClientTerminationPreview }) => void;
        mockPost.mockReturnValueOnce(new Promise((resolve) => { respond = resolve; }));
        await openForm();
        requestTermination();

        const loading = await screen.findByRole("dialog", { name: title });
        expect(within(loading).getByRole("button", { name: "중단하기" })).toBeDisabled();
        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(mockPost).toHaveBeenCalledWith("/clients/2/terminate/preview");
        expect(mockPatch).not.toHaveBeenCalled();
        await act(async () => { respond({ data: estimate }); });

        const { modal } = await readyConfirmation();
        expect(modal).toHaveAttribute("data-component", "desktop_clients_form-dialog_termination-confirmation");
        expectCopyInOrder(modal, [nowLine, openWindowLine, midnightLine, manualEditLine, "지금 기준 예상",
            "종료일", "2026-12-17", "일수", "4일", "총금액", "1,993,600원", "정부지원금", "1,173,500원", "본인부담금", "820,100원",
            closedSchedulesLine]);
    });

    it("shows the no-provider and no-record copy in the panel and cancels without changing the form", async () => {
        mockPost.mockResolvedValueOnce({ data: {
            ...estimate, recordWindowClosesAt: null, endDate: { ...estimate.endDate, basis: "NO_RECORD" }, sessionCut: null,
        } });
        const { onClose, onSuccess } = await openForm(client, "panel");
        requestTermination();
        const { modal } = await readyConfirmation();

        expect(modal).toHaveAttribute("data-component", "desktop_clients_form-panel_termination-confirmation");
        expectCopyInOrder(modal, [nowLine, noWindowLine, midnightLine, manualEditLine, noRecordLine, closedSchedulesLine]);
        expect(within(modal).queryByText("지금 기준 예상")).not.toBeInTheDocument();
        fireEvent.click(within(modal).getByRole("button", { name: "취소" }));
        expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
        expect(status()).toHaveValue("terminated");
        expect(mockPatch).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(onSuccess).not.toHaveBeenCalled();
    });

    it("shows undecided dates and days before start and omits amounts without a session cut", async () => {
        mockPost.mockResolvedValueOnce({ data: {
            ...estimate, endDate: { ...estimate.endDate, estimate: null, basis: "BEFORE_START" },
            sessionCount: { before: 10, estimate: null }, sessionCut: null,
        } });
        await openForm();
        requestTermination();
        const { modal } = await readyConfirmation();

        expectCopyInOrder(modal, [nowLine, openWindowLine, midnightLine, manualEditLine, "지금 기준 예상", "종료일", "일수", closedSchedulesLine]);
        expect(within(modal).getAllByText("미정")).toHaveLength(2);
        for (const label of ["총금액", "정부지원금", "본인부담금"]) {
            expect(within(modal).queryByText(label)).not.toBeInTheDocument();
        }
    });

    it.each(["dialog", "panel"] as const)("sends one status-only PATCH on double approval in the %s with opening-table prices", async (surface) => {
        const { onClose, onSuccess, onDirtyChange } = await openForm({
            ...client, fullPrice: null, actualPrice: null, grant: null,
        }, surface);
        if (surface === "dialog") {
            await waitFor(() => expect(screen.getByLabelText("총 서비스 금액")).toHaveValue("2,100,000"));
        }
        requestTermination();
        const { approve } = await readyConfirmation();
        act(() => {
            approve.click();
            approve.click();
        });

        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(mockPatch.mock.calls).toEqual([["/clients/2", { serviceStatus: "terminated", confirmTermination: true }]]);
        expect(onSuccess).toHaveBeenCalledWith(terminated);
        if (surface === "panel") expect(onDirtyChange).toHaveBeenLastCalledWith(false);
        expect(screen.queryByLabelText("계약 상태")).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
    });

    it("shows the normalized preview error and lets staff retry the read", async () => {
        mockPost.mockRejectedValueOnce(problem("INTERNAL_ERROR"));
        await openForm();
        requestTermination();

        expect(await screen.findByText(PROBLEM_CATALOG.INTERNAL_ERROR.detail["ko-KR"])).toBeVisible();
        expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
        expect(mockPatch).not.toHaveBeenCalled();
        save();
        await readyConfirmation();
    });

    it("refreshes client queries and shows the catalog conflict when the preview is already pending", async () => {
        const invalidate = jest.spyOn(QueryClient.prototype, "invalidateQueries");
        mockPost.mockResolvedValueOnce({ data: { ...estimate, state: "pending", editedAfterPress: false, differences: [] } });
        await openForm();
        requestTermination();

        expect(await screen.findByText(PROBLEM_CATALOG.REQUEST_CONFLICT.detail["ko-KR"])).toBeVisible();
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ["clients"] });
        expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
        expect(mockPatch).not.toHaveBeenCalled();
    });

    it("closes the confirmation on a failed PATCH and leaves the selected status in the open form", async () => {
        mockPatch.mockRejectedValueOnce(problem("REQUEST_CONFLICT"));
        const { onClose, onSuccess } = await openForm();
        requestTermination();
        const { approve } = await readyConfirmation();
        fireEvent.click(approve);

        expect(await screen.findByText(PROBLEM_CATALOG.REQUEST_CONFLICT.detail["ko-KR"])).toBeVisible();
        expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
        expect(status()).toHaveValue("terminated");
        expect(onClose).not.toHaveBeenCalled();
        expect(onSuccess).not.toHaveBeenCalled();
    });

    it.each(["edit", "revert"] as const)("uses the ordinary save to %s an already terminated client", async (action) => {
        const { onClose } = await openForm(terminated);
        if (action === "revert") selectStatus("active");
        else fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "바뀐 이름" } });
        save();

        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(mockPost).not.toHaveBeenCalled();
        expect(mockPatch.mock.calls).toEqual([["/clients/2", action === "revert" ? { serviceStatus: "active" } : { name: "바뀐 이름" }]]);
    });

    it("drops a preview from a form that closed and reopened", async () => {
        let respond!: (value: { data: ClientTerminationPreview }) => void;
        mockPost.mockReturnValueOnce(new Promise((resolve) => { respond = resolve; }));
        const { show } = await openForm();
        requestTermination();
        await screen.findByRole("dialog", { name: title });

        show({ open: false });
        show({ open: true });
        await act(async () => { respond({ data: estimate }); });
        expect(status()).toHaveValue("active");
        expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
        expect(mockPatch).not.toHaveBeenCalled();
    });

    it("drops a late PATCH success after the form changes clients", async () => {
        let respond!: (value: { data: Client }) => void;
        mockPatch.mockReturnValueOnce(new Promise((resolve) => { respond = resolve; }));
        const { onClose, onSuccess, show } = await openForm();
        requestTermination();
        const { approve } = await readyConfirmation();
        fireEvent.click(approve);
        await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));

        show({ current: { ...client, id: 3, name: "다른 고객" } });
        await act(async () => { respond({ data: terminated }); });
        expect(screen.getByLabelText(/이름/)).toHaveValue("다른 고객");
        expect(onClose).not.toHaveBeenCalled();
        expect(onSuccess).not.toHaveBeenCalled();
    });

    it("drops a late PATCH failure after the form changes clients", async () => {
        let rejectPatch!: (reason: unknown) => void;
        mockPatch.mockReturnValueOnce(new Promise((_, reject) => { rejectPatch = reject; }));
        const { show } = await openForm();
        requestTermination();
        const { approve } = await readyConfirmation();
        fireEvent.click(approve);
        await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));

        show({ current: { ...client, id: 3, name: "다른 고객" } });
        await act(async () => { rejectPatch(problem("REQUEST_CONFLICT")); });
        expect(screen.getByLabelText(/이름/)).toHaveValue("다른 고객");
        expect(screen.queryByText(PROBLEM_CATALOG.REQUEST_CONFLICT.detail["ko-KR"])).not.toBeInTheDocument();
    });
});
