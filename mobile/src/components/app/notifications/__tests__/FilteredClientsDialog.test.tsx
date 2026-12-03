import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { FilteredClientsDialog } from '../FilteredClientsDialog';
import type { Client } from '@/lib/client/types';

const mockDeleteMutateAsync = jest.fn();

const mockClient: Client = {
    id: 1,
    name: 'Test Client',
    address: 'Test Address',
    phone: '010-1234-5678',
    type: 'A',
    duration: 30,
    fullPrice: '100000',
    grant: '50000',
    actualPrice: '50000',
    startDate: '2026-01-20',
    endDate: '2026-02-20',
    careCenter: false,
    voucherClient: true,
    birthday: '900101',
    serviceStatus: 'waiting',
    bookingConfirmedAt: null,
    breastPump: false,
    eDocId: null,
    documentStatus: null,
    primaryEmployee: null,
    secondaryEmployee: null,
    hasSigned: false,
    dueDate: null,
    birthDate: null,
};

let mockFilteredClients: Client[] = [];
let mockSingleClient: Client | undefined = undefined;
let mockFilteredLoading = false;
let mockSingleLoading = false;

jest.mock('@/hooks/useClients', () => ({
    useFilteredClients: (filter: string) => ({
        data: filter ? mockFilteredClients : [],
        isLoading: mockFilteredLoading,
        error: null,
    }),
    useClient: (id: number) => ({
        data: id ? mockSingleClient : undefined,
        isLoading: mockSingleLoading,
        error: null,
    }),
    useDeleteClient: () => ({
        mutateAsync: mockDeleteMutateAsync,
    }),
}));

jest.mock('../../clients/ClientDetailModal', () => ({
    ClientDetailModal: ({ open, client, onDelete }: {
        open: boolean; client: Client | null; onDelete: (id: number) => void;
    }) => (
        open ? <div data-testid="client-detail-modal">
            {client?.name}
            {client && <button type="button" onClick={() => onDelete(client.id)}>고객 삭제</button>}
        </div> : null
    ),
}));

jest.mock('../../clients/ClientFormDialog', () => ({
    ClientFormDialog: ({ open }: { open: boolean }) => (
        open ? <div data-testid="client-form-dialog">Form Dialog</div> : null
    ),
}));

beforeEach(() => {
    jest.clearAllMocks();
    mockFilteredClients = [];
    mockSingleClient = undefined;
    mockFilteredLoading = false;
    mockSingleLoading = false;
});

describe('FilteredClientsDialog', () => {
    describe('given dialog is open with filter type', () => {
        it('should display correct title for starting-soon filter', () => {
            mockFilteredClients = [mockClient];

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType="starting-soon"
                />
            );

            expect(screen.getByText('7일 내 서비스 시작 예정')).toBeInTheDocument();
        });

        it('should display correct title for incomplete-contracts filter', () => {
            mockFilteredClients = [mockClient];

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType="incomplete-contracts"
                />
            );

            expect(screen.getByText('계약서 미완료')).toBeInTheDocument();
        });

        it('should show a pending cancellation (040) as 철회 요청됨 from the shared status meta', () => {
            mockFilteredClients = [{ ...mockClient, documentStatus: 'revoke_requested' }];

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType="incomplete-contracts"
                />
            );

            expect(screen.getByText('철회 요청됨')).toBeInTheDocument();
            expect(screen.queryByText('철회됨')).not.toBeInTheDocument();
        });

        it('should display client data in table', () => {
            mockFilteredClients = [mockClient];

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType="starting-soon"
                />
            );

            expect(screen.getByText('Test Client')).toBeInTheDocument();
        });
    });

    describe('given dialog is open with clientId', () => {
        it('should display single client', () => {
            mockSingleClient = mockClient;

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType={null}
                    clientId={1}
                />
            );

            expect(screen.getAllByText('Test Client').length).toBeGreaterThanOrEqual(1);
        });
    });

    describe('given no clients match filter', () => {
        it('should display empty message', () => {
            mockFilteredClients = [];

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType="starting-soon"
                />
            );

            expect(screen.getByText('해당하는 클라이언트가 없습니다')).toBeInTheDocument();
        });
    });

    describe('given loading state', () => {
        it('should display loading spinner', () => {
            mockFilteredLoading = true;

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType="starting-soon"
                />
            );

            expect(document.querySelector('[data-slot="spinner"]')).toBeInTheDocument();
        });
    });

    describe('given user clicks a client row', () => {
        it('should open client detail modal', async () => {
            mockFilteredClients = [mockClient];

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={jest.fn()}
                    filterType="starting-soon"
                />
            );

            fireEvent.click(screen.getByText('Test Client'));

            await waitFor(() => {
                expect(screen.getByTestId('client-detail-modal')).toBeInTheDocument();
            });
        });
    });

    it('shows the full delete question and keeps only the failure heading visible on error', async () => {
        mockFilteredClients = [mockClient];
        mockDeleteMutateAsync.mockRejectedValueOnce(new Error("Delete failed"));
        const error = jest.spyOn(console, "error").mockImplementation(() => {});
        try {
            render(<FilteredClientsDialog open onClose={jest.fn()} filterType="starting-soon" />);
            fireEvent.click(screen.getByText(mockClient.name));
            fireEvent.click(within(screen.getByTestId("client-detail-modal")).getByText("고객 삭제"));
            const approval = screen.getByRole("dialog", { name: "고객을 삭제하시겠습니까?" });
            const copy = "삭제한 고객은 목록에서 사라지고 복구할 수 없어요. 고객을 삭제하시겠어요?";
            expect(approval).toHaveAccessibleDescription(copy);
            expect(within(approval).getByText(copy)).toHaveClass("text-balance");
            expect(within(approval).getByRole("heading")).toHaveClass("sr-only");

            fireEvent.click(within(approval).getByRole("button", { name: "삭제" }));
            const failure = await screen.findByRole("dialog", { name: "삭제하지 못했어요" });
            const heading = within(failure).getByRole("heading", { name: "삭제하지 못했어요" });
            expect(heading).toHaveClass("text-balance");
            expect(heading).not.toHaveClass("sr-only");
            const descriptionId = failure.getAttribute("aria-describedby") ?? "";
            expect(document.getElementById(descriptionId)).toHaveClass("sr-only");
        } finally {
            error.mockRestore();
        }
    });

    it("keeps the delete failure title, hidden description and labels while closing", async () => {
        mockFilteredClients = [mockClient];
        mockDeleteMutateAsync.mockRejectedValueOnce(new Error("Delete failed"));
        const error = jest.spyOn(console, "error").mockImplementation(() => {});
        const original = window.getComputedStyle.bind(window);
        const style = jest.spyOn(window, "getComputedStyle").mockImplementation((element) => {
          const computed = original(element);
          if (element.getAttribute("data-component") === "mobile_notifications_filtered-clients_dialog_delete-approval") {
            // Radix reads a live animation name in the browser. JSDOM returns a snapshot.
            Object.defineProperty(computed, "animationName", {
              get: () => element.getAttribute("data-state") === "closed" ? "test-exit" : "none",
            });
          }
          return computed;
        });
        try {
            render(<FilteredClientsDialog open onClose={jest.fn()} filterType="starting-soon" />);
            fireEvent.click(screen.getByText(mockClient.name));
            fireEvent.click(within(screen.getByTestId("client-detail-modal")).getByText("고객 삭제"));
            const approval = screen.getByRole("dialog", { name: "고객을 삭제하시겠습니까?" });
            fireEvent.click(within(approval).getByRole("button", { name: "삭제" }));
            const failure = await screen.findByRole("dialog", { name: "삭제하지 못했어요" });
            const description = document.getElementById(failure.getAttribute("aria-describedby")!)!;
            const copy = description.textContent;
            expect(copy).toBeTruthy();
            fireEvent.click(within(failure).getByRole("button", { name: "확인" }));

            expect(failure).toBeInTheDocument();
            expect(failure).toHaveAttribute("data-state", "closed");
            const content = within(failure);
            expect(content.getByText("삭제하지 못했어요")).toHaveClass("text-balance");
            expect(content.getByText("삭제하지 못했어요")).not.toHaveClass("sr-only");
            expect(description.textContent).toBe(copy);
            expect(description).toHaveClass("sr-only");
            expect(content.getByText("취소")).toBeInTheDocument();
            expect(content.getByText("확인")).toBeInTheDocument();
            expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1);
        } finally {
            style.mockRestore();
            error.mockRestore();
        }
    });

    it("opens a normal delete question for the next client after dismissing a failure", async () => {
        const next = { ...mockClient, id: 2, name: "Next Client" };
        mockFilteredClients = [mockClient, next];
        mockDeleteMutateAsync.mockRejectedValueOnce(new Error("Delete failed")).mockResolvedValueOnce(undefined);
        const error = jest.spyOn(console, "error").mockImplementation(() => {});
        try {
            render(<FilteredClientsDialog open onClose={jest.fn()} filterType="starting-soon" />);
            const requestDelete = (name: string) => {
                fireEvent.click(screen.getByText(name));
                fireEvent.click(within(screen.getByTestId("client-detail-modal")).getByText("고객 삭제"));
                return screen.getByRole("dialog", { name: "고객을 삭제하시겠습니까?" });
            };
            const first = requestDelete(mockClient.name);
            fireEvent.click(within(first).getByRole("button", { name: "삭제" }));
            const failure = await screen.findByRole("dialog", { name: "삭제하지 못했어요" });
            fireEvent.click(within(failure).getByRole("button", { name: "취소" }));

            const second = requestDelete(next.name);
            const copy = "삭제한 고객은 목록에서 사라지고 복구할 수 없어요. 고객을 삭제하시겠어요?";
            expect(second).toHaveAccessibleDescription(copy);
            expect(within(second).getByText(copy)).toHaveClass("text-balance");
            expect(within(second).getByRole("heading")).toHaveClass("sr-only");
            fireEvent.click(within(second).getByRole("button", { name: "삭제" }));
            await waitFor(() => expect(second).not.toBeInTheDocument());
            expect(mockDeleteMutateAsync.mock.calls).toEqual([[mockClient.id], [next.id]]);
        } finally {
            error.mockRestore();
        }
    });

    describe('given user clicks close button', () => {
        it('should call onClose callback', () => {
            const mockOnClose = jest.fn();
            mockFilteredClients = [mockClient];

            render(
                <FilteredClientsDialog
                    open={true}
                    onClose={mockOnClose}
                    filterType="starting-soon"
                />
            );

            const closeButton = screen.getByRole('button', { name: 'Close' });
            fireEvent.click(closeButton);

            expect(mockOnClose).toHaveBeenCalled();
        });
    });
});
