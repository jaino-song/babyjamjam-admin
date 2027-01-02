import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

import { ClientDocumentReviewCard } from "@/components/app/clients/ClientDocumentReviewCard";
import { buildContractSteps } from "@/components/app/clients/client-document-steps";
import { contractDetailQueryKey } from "@/features/contracts/contract-detail-query";
import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { eformsignApi, type LocalEformsignDocRecord } from "@/services/api";

const mockUseClient = jest.fn();
jest.mock("@/features/clients/hooks/use-clients", () => ({ useClient: () => mockUseClient() }));
jest.mock("@/features/system-templates/branch-context", () => ({
    useActiveBranchId: () => "branch-1",
    isBranchContextAligned: () => true,
}));
jest.mock("@/hooks/useBusinessDayCalendar", () => ({
    useBusinessDayCalendar: () => ({
        calendar: jest.requireActual("@/lib/date/business-days").KR_BUILTIN_CALENDAR,
    }),
}));
const mockToast = jest.fn();
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@/features/service-records/api/service-records.api", () => ({
    serviceRecordsApi: { getClientOverview: jest.fn() },
}));
jest.mock("@/services/api", () => ({
    eformsignApi: { getDocument: jest.fn(), sendReceiptLink: jest.fn(), enqueueDocumentFinalization: jest.fn(), reRequestDocument: jest.fn(), deleteDocument: jest.fn() },
    withEformsignReauth: (run: () => unknown) => run(),
}));
jest.mock("@/components/app/contracts/ContractDocumentPreviewModal", () => ({
    ContractDocumentPreviewModal: () => null,
}));

const getDocument = eformsignApi.getDocument as jest.Mock;
const sendReceiptLink = eformsignApi.sendReceiptLink as jest.Mock;
const enqueue = eformsignApi.enqueueDocumentFinalization as jest.Mock;
const getOverview = serviceRecordsApi.getClientOverview as jest.Mock;

const row = {
    documentId: "doc-1",
    documentKind: "contract",
    statusType: "070",
    stepType: "06",
    stepName: "제공기관 검토",
    displayStatus: "review",
    createdDate: "2026-12-09T02:00:00.000Z",
    stepRecipientName: "이서연",
} as unknown as LocalEformsignDocRecord;

const detail = (display_status = "review", status_type = "070") => ({
    id: "doc-1",
    document_name: "계약서",
    created_date: Date.parse(row.createdDate),
    updated_date: Date.parse("2026-12-10T02:00:00.000Z"),
    current_status: { status_type, step_type: "06", step_name: "제공기관 검토" },
    display_status,
    contract_end_date: "2027-01-08",
});

let queryClient: QueryClient;
function renderCard(props: Partial<React.ComponentProps<typeof ClientDocumentReviewCard>> = {}) {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    return render(
        <ClientDocumentReviewCard
            data-component="card"
            kind="contract"
            clientId={7}
            clientName="이서연"
            doc={row}
            isActive
            {...props}
        />,
        { wrapper },
    );
}
const reviewButton = () => screen.getByRole("button", { name: "검토 완료 확인" });

beforeEach(() => {
    jest.clearAllMocks();
    mockUseClient.mockReturnValue({ data: { endDate: "2027-01-05" }, isFetching: false });
    getDocument.mockResolvedValue(detail());
    getOverview.mockResolvedValue({ data: { assignments: [], cases: [], record: null } });
    enqueue.mockResolvedValue({ jobId: "job-1", status: "queued", existing: false });
    sendReceiptLink.mockResolvedValue({ clientName: "이서연" });
});

describe("ClientDocumentReviewCard: 계약서", () => {
    it("keeps 검토 완료 확인 locked until the document's own detail has loaded", async () => {
        let resolve: (value: unknown) => void = () => undefined;
        getDocument.mockReturnValue(new Promise((done) => { resolve = done; }));
        renderCard();
        expect(reviewButton()).toBeDisabled();

        await act(async () => resolve(detail()));
        await waitFor(() => expect(reviewButton()).toBeEnabled());
    });

    it("stays locked when the detail no longer says 검토 필요, or failed to load", async () => {
        getDocument.mockResolvedValue(detail("completed", "003"));
        const { unmount } = renderCard();
        await waitFor(() => expect(queryClient.getQueryData(contractDetailQueryKey("doc-1"))).toBeDefined());
        expect(reviewButton()).toBeDisabled();
        unmount();

        getDocument.mockRejectedValue(new Error("down"));
        renderCard();
        expect(await screen.findByText("문서의 최신 상태를 불러오지 못했습니다")).toBeInTheDocument();
        expect(reviewButton()).toBeDisabled();
    });

    it("suggests the client's end date and sends it with the document", async () => {
        renderCard();
        await waitFor(() => expect(reviewButton()).toBeEnabled());
        fireEvent.click(reviewButton());

        const input = await screen.findByLabelText("서비스 완료일");
        await waitFor(() => expect(input).toHaveValue("2027-01-05"));
        fireEvent.click(screen.getByRole("button", { name: "완료" }));

        await waitFor(() => expect(enqueue).toHaveBeenCalledWith(
            expect.objectContaining({ documentId: "doc-1", prefillEndDate: "2027-01-05" }),
        ));
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });

    it("prefers the last submitted session over the client's end date, and a typed date over both", async () => {
        getOverview.mockResolvedValue({
            data: { assignments: [{ sessions: [{ locked: true, serviceDate: "2027-01-06" }] }], cases: [], record: null },
        });
        renderCard();
        await waitFor(() => expect(reviewButton()).toBeEnabled());
        fireEvent.click(reviewButton());
        const input = await screen.findByLabelText("서비스 완료일");
        await waitFor(() => expect(input).toHaveValue("2027-01-06"));

        fireEvent.change(input, { target: { value: "2027-01-07" } });
        fireEvent.click(screen.getByRole("button", { name: "완료" }));
        await waitFor(() => expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ prefillEndDate: "2027-01-07" })));
    });

    it("offers no suggestion and no submit while the client is being read again", async () => {
        mockUseClient.mockReturnValue({ data: { endDate: "2027-01-05" }, isFetching: true });
        renderCard();
        await waitFor(() => expect(reviewButton()).toBeEnabled());
        fireEvent.click(reviewButton());
        expect(await screen.findByLabelText("서비스 완료일")).toHaveValue("");
        expect(screen.getByRole("button", { name: "완료" })).toBeDisabled();
    });

    it("sends the receipt SMS only after the confirmation, bound to this client", async () => {
        renderCard();
        fireEvent.click(screen.getByRole("button", { name: "영수증 문자 발송" }));
        expect(sendReceiptLink).not.toHaveBeenCalled();

        fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "발송하기" }));
        await waitFor(() => expect(sendReceiptLink).toHaveBeenCalledWith("doc-1", { clientId: 7 }));
    });

    it("offers neither review nor receipt before the customer has signed", () => {
        renderCard({ doc: { ...row, statusType: "060", stepType: "05", stepName: "이용자", displayStatus: "pending" } });
        expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "영수증 문자 발송" })).not.toBeInTheDocument();
    });

    it("reads no detail while its tab is closed or the contract is archived", () => {
        renderCard({ isActive: false }).unmount();
        renderCard({ isArchived: true });
        expect(getDocument).not.toHaveBeenCalled();
        expect(document.querySelector('[data-component="card_steps"]')).toBeNull();
    });
});

describe("ClientDocumentReviewCard: 제공기록지", () => {
    it("completes after a confirmation, without an end date or a receipt action", async () => {
        renderCard({ kind: "service-record" });
        expect(screen.queryByRole("button", { name: "영수증 문자 발송" })).not.toBeInTheDocument();
        await waitFor(() => expect(reviewButton()).toBeEnabled());
        fireEvent.click(reviewButton());
        expect(enqueue).not.toHaveBeenCalled();

        fireEvent.click(await screen.findByRole("button", { name: "완료" }));
        await waitFor(() => expect(enqueue).toHaveBeenCalledWith(
            expect.objectContaining({ documentId: "doc-1", prefillEndDate: undefined }),
        ));
    });
});

describe("buildContractSteps", () => {
    const active = (status: Parameters<typeof buildContractSteps>[2]) => buildContractSteps(row, undefined, status).activeStep;
    it("marks the step that is waiting", () => {
        expect(active("pending")).toBe(2);
        expect(active("signed")).toBe(4);
        expect(active("review")).toBe(4);
        expect(active("completed")).toBe(6);
    });
    it("marks no waiting step on a closed contract", () => {
        expect(active("revoked")).toBeUndefined();
        expect(active("expired")).toBeUndefined();
    });
    it("shows the sent date without the year", () => {
        expect(buildContractSteps(row, undefined, "review").steps[1].caption).toBe("12.09");
    });
});

describe("ClientDocumentReviewCard: 재요청과 삭제", () => {
    const pendingRow = { ...row, statusType: "060", stepType: "05", stepIndex: "2", displayStatus: null } as unknown as LocalEformsignDocRecord;
    const pendingDetail = {
        ...detail(undefined, "060"),
        display_status: null,
        current_status: {
            status_type: "060", step_type: "05", step_index: "2", step_name: "이용자",
            step_recipients: [{ recipient_type: "02", name: "이서연", sms: "01000000000" }],
        },
    };
    const openDelete = async () => {
        fireEvent.keyDown(screen.getByRole("button", { name: "문서 작업 더보기" }), { key: "ArrowDown" });
        fireEvent.click(await screen.findByRole("menuitem", { name: "문서 삭제" }));
        return screen.findByRole("dialog");
    };

    it("re-requests a document that waits for a signature and refreshes the client's documents", async () => {
        getDocument.mockResolvedValue(pendingDetail);
        (eformsignApi.reRequestDocument as jest.Mock).mockResolvedValue({});
        renderCard({ doc: pendingRow });
        const invalidate = jest.spyOn(queryClient, "invalidateQueries");

        fireEvent.click(screen.getByRole("button", { name: "재요청" }));
        const submit = await within(await screen.findByRole("dialog")).findByRole("button", { name: "재요청" });
        await waitFor(() => expect(submit).toBeEnabled());
        fireEvent.click(submit);

        await waitFor(() => expect(eformsignApi.reRequestDocument).toHaveBeenCalledWith("doc-1", expect.objectContaining({
            stepType: "05", stepSeq: "2", recipientPhone: undefined,
        })));
        await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["eformsign-docs", "client"] }));
    });

    it("explains a locked re-request when refreshing an already loaded document fails", async () => {
        getDocument.mockResolvedValue(pendingDetail);
        renderCard({ doc: pendingRow });
        await waitFor(() => expect(queryClient.getQueryData(contractDetailQueryKey("doc-1"))).toBeDefined());
        getDocument.mockRejectedValue(new Error("down"));
        fireEvent.click(screen.getByRole("button", { name: "재요청" }));
        const dialog = await screen.findByRole("dialog");
        await act(async () => { await queryClient.refetchQueries({ queryKey: contractDetailQueryKey("doc-1") }); });
        expect(await within(dialog).findByText("문서의 최신 상태를 불러오지 못했습니다")).toBeInTheDocument();
        expect(within(dialog).getByRole("button", { name: "재요청" })).toBeDisabled();
    });

    it("offers no re-request once the document is under review, voided or archived", () => {
        const { unmount } = renderCard();
        expect(screen.queryByRole("button", { name: "재요청" })).not.toBeInTheDocument();
        unmount();
        renderCard({ doc: { ...pendingRow, displayStatus: "voided" } as LocalEformsignDocRecord });
        expect(screen.queryByRole("button", { name: "재요청" })).not.toBeInTheDocument();
    });

    it("deletes only after the confirmation and refreshes the client's documents", async () => {
        (eformsignApi.deleteDocument as jest.Mock).mockResolvedValue({ result: { success_result: ["doc-1"] } });
        renderCard();
        const invalidate = jest.spyOn(queryClient, "invalidateQueries");
        const dialog = await openDelete();
        expect(eformsignApi.deleteDocument).not.toHaveBeenCalled();

        const approve = within(dialog).getByRole("button", { name: "삭제" });
        await waitFor(() => expect(approve).toBeEnabled());
        fireEvent.click(approve);
        await waitFor(() => expect(eformsignApi.deleteDocument).toHaveBeenCalled());
        await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["eformsign-docs", "client", 7] }));
    });
});
