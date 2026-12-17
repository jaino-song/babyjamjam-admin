import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { AxiosHeaders } from "axios";

import { clientsApi } from "@/features/clients/api/clients.api";
import { ClientTerminationConfirmation } from "../ClientTerminationConfirmation";

jest.mock("@/features/clients/api/clients.api", () => ({
    clientsApi: { previewTermination: jest.fn() },
}));

const preview = jest.mocked(clientsApi.previewTermination);
type PreviewResponse = Awaited<ReturnType<typeof preview>>;

function response(data: ClientTerminationPreview): PreviewResponse {
    return { data, status: 200, statusText: "OK", headers: {}, config: { headers: new AxiosHeaders() } };
}
const estimate: Extract<ClientTerminationPreview, { state: "estimate" }> = {
    state: "estimate",
    terminatedOn: "2026-11-10",
    recordWindowClosesAt: null,
    endDate: { before: null, estimate: null, basis: "RETRY_FINALIZING" },
    sessionCount: { before: null, estimate: null },
    sessionCut: {
        duration: { before: 10, after: 5 },
        fullPrice: { before: null, after: null },
        grant: { before: null, after: null },
        actualPrice: { before: null, after: null },
    },
    cases: [],
};

function callbacks() {
    return { onCancel: jest.fn(), onConfirm: jest.fn(), onPreviewError: jest.fn(), onStale: jest.fn() };
}

const props = { clientId: 77, loading: false, "data-component": "mobile_clients_test_termination-confirmation" };
const confirm = () => screen.getByRole("button", { name: "중단하기" });

beforeEach(() => { preview.mockReset(); });

it("fetches once per opening without a query provider, even with effect replay and new callbacks", async () => {
    let resolvePreview!: (response: PreviewResponse) => void;
    preview.mockReturnValueOnce(new Promise((resolve) => { resolvePreview = resolve; }));
    const first = callbacks();
    const next = callbacks();
    const view = (open: boolean, handlers: ReturnType<typeof callbacks>) => (
        <StrictMode><ClientTerminationConfirmation {...props} {...handlers} open={open} /></StrictMode>
    );
    const { rerender } = render(view(false, first));
    expect(preview).not.toHaveBeenCalled();

    rerender(view(true, first));
    expect(confirm()).toBeDisabled();
    fireEvent.click(confirm());
    expect(first.onConfirm).not.toHaveBeenCalled();
    await waitFor(() => expect(preview).toHaveBeenCalledWith(77));

    rerender(view(true, next));
    await act(async () => { resolvePreview(response(estimate)); });

    expect(confirm()).toBeEnabled();
    expect(screen.getByText("지금 기준 예상")).toBeVisible();
    expect(screen.getAllByText("미정")).toHaveLength(5);
    expect(preview).toHaveBeenCalledTimes(1);
    fireEvent.click(confirm());
    expect(next.onConfirm).toHaveBeenCalledTimes(1);
});

it("ignores a late answer from a closed opening, including after reopening", async () => {
    let resolveFirst!: (response: PreviewResponse) => void;
    preview.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
    preview.mockResolvedValueOnce(response(estimate));
    const handlers = callbacks();
    const { rerender } = render(<ClientTerminationConfirmation {...props} {...handlers} open />);
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));

    rerender(<ClientTerminationConfirmation {...props} {...handlers} open={false} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    rerender(<ClientTerminationConfirmation {...props} {...handlers} open />);
    await waitFor(() => expect(confirm()).toBeEnabled());
    await act(async () => {
        resolveFirst(response({ state: "legacy" }));
    });

    expect(preview).toHaveBeenCalledTimes(2);
    expect(handlers.onStale).not.toHaveBeenCalled();
    expect(handlers.onPreviewError).not.toHaveBeenCalled();
    expect(confirm()).toBeEnabled();
});

it("calls onStale for a non-estimate response and removes the confirmation", async () => {
    preview.mockResolvedValueOnce(response({ state: "legacy" }));
    const handlers = callbacks();
    render(<ClientTerminationConfirmation {...props} {...handlers} open />);

    await waitFor(() => expect(handlers.onStale).toHaveBeenCalledTimes(1));
    expect(handlers.onPreviewError).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("calls onPreviewError for a rejected request and removes the confirmation", async () => {
    const error = new Error("preview failed");
    preview.mockRejectedValueOnce(error);
    const handlers = callbacks();
    render(<ClientTerminationConfirmation {...props} {...handlers} open />);

    await waitFor(() => expect(handlers.onPreviewError).toHaveBeenCalledWith(error));
    expect(handlers.onStale).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
