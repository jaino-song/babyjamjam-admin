import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import type { EformsignDocument } from "@/lib/eformsign/types";

import { ClientDetailContent } from "./client-detail";
import type { Client } from "@/lib/client/types";

jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("next/navigation", () => ({ usePathname: () => "/clients", useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({ useRetryMessageHistory: () => ({ mutateAsync: jest.fn(), isPending: false }), useResendMessageTriggerJob: () => ({ mutateAsync: jest.fn(), isPending: false }) }));
jest.mock("@/hooks/useEmployees", () => ({ useEmployees: () => ({ data: [] }) }));
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => ({ data: { role: "user", branchRole: "manager" } }) }));
jest.mock("@/hooks/useServiceRecords", () => ({ useClientServiceRecords: () => ({ data: undefined }), fetchClientServiceRecords: jest.fn(), resetServiceRecordLink: jest.fn() }));
jest.mock("@/hooks/useClients", () => ({ fetchClient: jest.fn() }));
jest.mock("@/features/clients", () => ({ useConfirmBooking: () => ({ mutateAsync: jest.fn(), isPending: false }) }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/hooks/use-send-client-receipt", () => ({ useSendClientReceipt: () => ({ isSending: false, sendReceipt: jest.fn() }) }));
jest.mock("@/services/api", () => ({ eformsignApi: { getDocument: jest.fn(), getLinkConfirmations: jest.fn() } }));
jest.mock("./client-service-records", () => ({ ClientServiceRecords: () => null }));
jest.mock("./ServiceRecordLinkResetResultModal", () => ({ ServiceRecordLinkResetResultModal: () => null }));
jest.mock("./contract-link-confirm-sheet", () => ({ ContractLinkConfirmSheet: () => null }));
const mockUseBackClosesLayer = jest.fn();
jest.mock("@/hooks/use-back-closes-layer", () => ({ useBackClosesLayer: (...args: unknown[]) => mockUseBackClosesLayer(...args) }));
jest.mock("@/components/app/contracts/contract-document-preview", () => ({
  ContractDocumentPreview: ({ documentId, fileName, backLabel, onBack }: { documentId: string; fileName: string; backLabel: string; onBack: () => void }) => (
    <section aria-label="계약서 PDF 미리보기" data-document-id={documentId} data-file-name={fileName}>
      <button type="button" aria-label={backLabel} onClick={onBack}>돌아가기</button>
    </section>
  ),
}));
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  DetailTabPills: () => <nav aria-label="탭" />, MobileDetailActions: () => <div data-testid="actions" />, MobileDetailHeader: () => null,
  InfoCard: ({ title, children }: { title: string; children: ReactNode }) => <section><h2>{title}</h2>{children}</section>,
  InfoRow: ({ label, value, isLoading }: { label: string; value: ReactNode; isLoading?: boolean }) => (
    <div data-testid={`row-${label}`} aria-busy={Boolean(isLoading)}>{label}{isLoading ? null : value}</div>
  ),
  MobileDetailPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  MobileDetailTabPanel: ({ children, tabId, activeTab }: { children: ReactNode; tabId: string; activeTab: string }) => <div aria-hidden={tabId !== activeTab}>{children}</div>,
}));

const client: Client = {
  id: 7, name: "고객", phone: "01012345678", birthday: null, dueDate: null, birthDate: null, address: null,
  primaryEmployee: null, secondaryEmployee: null, type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
  startDate: null, endDate: null, careCenter: false, voucherClient: false, breastPump: false, serviceStatus: null,
  bookingConfirmedAt: null, eDocId: null, hasSigned: false, documentStatus: null,
};
const signedDocument = { id: "doc-9", display_status: "completed" } as unknown as EformsignDocument;
function mount(props: Partial<ComponentProps<typeof ClientDetailContent>> = {}) {
  return render(<ClientDetailContent data-component="mobile_clients_detail-sheet_content" client={client} activeTab="contracts"
    onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()} onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} {...props} />);
}

beforeEach(() => mockUseBackClosesLayer.mockClear());
const contractPreviewBack = () => mockUseBackClosesLayer.mock.calls.slice(-8)[0];

describe("contract document in the client detail", () => {
  const withContract = { ...client, eDocId: "doc-9", documentStatus: "completed" as Client["documentStatus"], hasSigned: true };

  it("offers no document button for a client without a contract", () => {
    mount();
    expect(screen.queryByRole("button", { name: "문서 보기" })).not.toBeInTheDocument();
  });

  it("opens the document in place of the tabs and returns to them", () => {
    mount({ client: withContract, contractDocument: signedDocument });
    expect(screen.queryByRole("region", { name: "계약서 PDF 미리보기" })).not.toBeInTheDocument();
    expect(contractPreviewBack()).toEqual([false, expect.any(Function)]);

    fireEvent.click(screen.getByRole("button", { name: "문서 보기" }));
    const preview = screen.getByRole("region", { name: "계약서 PDF 미리보기" });
    expect(preview).toHaveAttribute("data-document-id", "doc-9");
    expect(preview).toHaveAttribute("data-file-name", "고객 서비스 계약서");
    expect(screen.queryByRole("navigation", { name: "탭" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("actions")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "문서 보기" })).not.toBeInTheDocument();
    expect(contractPreviewBack()).toEqual([true, expect.any(Function)]);

    fireEvent.click(screen.getByRole("button", { name: "고객 상세로 돌아가기" }));
    expect(screen.queryByRole("region", { name: "계약서 PDF 미리보기" })).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "탭" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "문서 보기" })).toBeInTheDocument();
  });

  it("closes the document when the browser goes back", () => {
    mount({ client: withContract, contractDocument: signedDocument });
    fireEvent.click(screen.getByRole("button", { name: "문서 보기" }));
    const closeFromBack = contractPreviewBack()[1] as () => void;
    act(() => closeFromBack());
    expect(screen.queryByRole("region", { name: "계약서 PDF 미리보기" })).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "탭" })).toBeInTheDocument();
  });
});

describe("values that may still arrive", () => {
  it("shows a skeleton for an empty value while the detail is loading, and the value it already has", () => {
    mount({ activeTab: "basic", areValuesPending: true });
    expect(screen.getByTestId("row-생년월일")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("row-주소")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("row-연락처")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByTestId("row-연락처")).toHaveTextContent("010-1234-5678");
  });

  it("shows '-' for an empty value once loading has finished", () => {
    mount({ activeTab: "basic" });
    expect(screen.getByTestId("row-생년월일")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByTestId("row-생년월일")).toHaveTextContent("생년월일-");
  });
});
