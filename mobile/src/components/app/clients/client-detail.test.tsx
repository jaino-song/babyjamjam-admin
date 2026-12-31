import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { MESSAGE_FAILURE_REASON_FALLBACK } from "@babyjamjam/shared";

import { ClientDetailContent } from "./client-detail";
import type { Client } from "@/lib/client/types";
import type { EformsignLinkConfirmation } from "@/services/api";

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
jest.mock("./contract-link-confirm-sheet", () => ({ ContractLinkConfirmSheet: ({ entry }: { entry: EformsignLinkConfirmation }) => <div role="dialog">{entry.documentId}</div> }));
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  DetailTabPills: () => null, MobileDetailActions: () => null, MobileDetailHeader: () => null,
  InfoCard: ({ title, children }: { title: string; children: ReactNode }) => <section><h2>{title}</h2>{children}</section>,
  InfoRow: ({ label, value }: { label: string; value: ReactNode }) => <div>{label}{value}</div>,
  MobileDetailPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  MobileDetailTabPanel: ({ children, tabId, activeTab }: { children: ReactNode; tabId: string; activeTab: string }) => <div aria-hidden={tabId !== activeTab}>{children}</div>,
}));

const client: Client = {
  id: 7, name: "고객", phone: "01012345678", birthday: null, dueDate: null, birthDate: null, address: null,
  primaryEmployee: null, secondaryEmployee: null, type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
  startDate: null, endDate: null, careCenter: false, voucherClient: false, breastPump: false, serviceStatus: null,
  bookingConfirmedAt: null, eDocId: null, hasSigned: false, documentStatus: null,
};
const entry: EformsignLinkConfirmation = {
  documentId: "doc-1", documentName: "계약서 A", statusType: "020", statusDetail: "", createdDate: "2026-10-13T00:00:00Z",
  document: { name: "A", phone: "01012345678", birthday: "1990-01-01" },
  client: { id: 7, name: "B", phone: "01012345678", birthday: null }, differences: ["name", "birthday"], canConfirm: true,
};
function mount(props: Partial<ComponentProps<typeof ClientDetailContent>> = {}) {
  return render(<ClientDetailContent data-component="mobile_clients_detail-sheet_content" client={client} activeTab="contracts"
    onTabChange={jest.fn()} onMessage={jest.fn()} onIssueContract={jest.fn()} onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()} {...props} />);
}

it.each([
  ["failed", "Aligo SMS integration is not configured.", MESSAGE_FAILURE_REASON_FALLBACK],
  ["failed", "발송 실패: Aligo error.", MESSAGE_FAILURE_REASON_FALLBACK],
  ["failed", "잔액 부족", "잔액 부족"],
  ["failed", " \t ", null],
  ["canceled", "Related client or schedule deleted", null],
  ["needs_setup", "Aligo error.", null],
])("formats only the failed client-message reason (%s, %s)", (status, errorMessage, expected) => {
  const { container } = mount({ activeTab: "message", notificationLogs: [{
    id: 1,
    provider: "aligo_sms",
    templateKey: "SERVICE_INFO",
    receiver: "01012345678",
    recipientName: "고객",
    clientId: client.id,
    status,
    variables: {},
    messageBody: "안녕하세요",
    errorMessage,
    createdAt: "2026-10-13T00:00:00Z",
    ruleName: null,
  }] });
  fireEvent.click(container.querySelector('[data-component$="_history-card_log-row"]') as HTMLElement);
  if (expected) {
    expect(screen.getByText(expected, { exact: false })).toBeInTheDocument();
  } else {
    expect(screen.queryByText(MESSAGE_FAILURE_REASON_FALLBACK, { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText("실패 사유", { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText("취소 사유", { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText("추가 필요 정보", { exact: false })).not.toBeInTheDocument();
  }
  expect(screen.queryByText(".")).not.toBeInTheDocument();
});

it("renders every pending document, badge, count, differences and opens the selected sheet", () => {
  mount({ linkConfirmations: [entry, { ...entry, documentId: "doc-2", documentName: null, differences: ["name"] }], refetchLinkConfirmations: jest.fn() });
  expect(screen.getByText("확인 필요 계약서 2건")).toBeInTheDocument();
  expect(screen.getAllByText("연결 확인 필요")).toHaveLength(2);
  expect(screen.getByText("계약서 A")).toBeInTheDocument(); expect(screen.getByText("계약서")).toBeInTheDocument();
  expect(screen.getByText("이름이 다릅니다 · 생년월일이 다릅니다")).toBeInTheDocument();
  expect(screen.getByText("이름이 다릅니다")).toBeInTheDocument();
  expect(screen.queryByText("계약서 정보가 없습니다.")).not.toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: "확인" })[1]);
  expect(screen.getByRole("dialog")).toHaveTextContent("doc-2");
});
it("birthday-only differences and manager-only restriction", () => {
  mount({ linkConfirmations: [{ ...entry, differences: ["birthday"], canConfirm: false }] });
  expect(screen.getByText("생년월일이 다릅니다")).toBeInTheDocument();
  expect(screen.getByText("지점 관리자만 연결을 확정할 수 있습니다")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "확인" })).not.toBeInTheDocument();
});
it.each(["loading", "paused", "empty"])("%s adds no pending UI and preserves the existing empty card", state => {
  const { container } = mount({ linkConfirmations: state === "empty" ? [] : undefined, isLinkConfirmationsFetching: state === "loading" });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(container.querySelector('[data-component$="_link-confirmations"]')).toBeNull();
  expect(screen.getByText("계약서 정보가 없습니다.")).toBeInTheDocument();
});
it("a failed initial load has a retryable alert, not a zero-count result", () => {
  const refetch = jest.fn(); mount({ isLinkConfirmationsError: true, refetchLinkConfirmations: refetch });
  expect(screen.getByRole("alert")).toHaveTextContent("연결 확인이 필요한 계약서를 불러오지 못했습니다");
  fireEvent.click(screen.getByRole("button", { name: /다시 시도/ })); expect(refetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/확인 필요 계약서 0건/)).not.toBeInTheDocument();
});
it("a failed cached refetch retains entries and gives a stale retry", () => {
  const refetch = jest.fn(); mount({ linkConfirmations: [entry], isLinkConfirmationsError: true, refetchLinkConfirmations: refetch });
  expect(screen.getByText("계약서 A")).toBeInTheDocument(); expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");
  fireEvent.click(screen.getByRole("button", { name: /다시 시도/ })); expect(refetch).toHaveBeenCalledTimes(1);
});
it("linked contract projection remains alongside pending entries", () => {
  mount({ client: { ...client, eDocId: "linked" }, linkConfirmations: [entry] });
  expect(screen.getAllByText("서비스 계약서").length).toBeGreaterThan(0);
  expect(screen.getByText("계약서 A")).toBeInTheDocument();
});

describe("client detail service cut values", () => {
  const nonVoucher = { ...client, duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000" };

  function serviceRow(label: string) {
    const card = screen.getByRole("heading", { name: "서비스 정보" }).parentElement!;
    const row = Array.from(card.children).find((child) => child.firstChild?.textContent === label);
    if (!row) throw new Error(`Missing service row ${label}`);
    return row;
  }

  function expectCut(label: string, before: string, after: string, rowName: string) {
    const row = serviceRow(label);
    const original = row.querySelector('[data-slot="original"]');
    const current = row.querySelector('[data-slot="current"]');
    const base = `mobile_clients_detail-sheet_content_tab-panel_basic_service-card_${rowName}_value_session-cut`;
    expect(original?.parentElement).toHaveAttribute("data-component", base);
    expect(original?.parentElement).toHaveAttribute("data-source-component", "SessionCutValue");
    expect(original).toHaveAttribute("data-component", `${base}_original`);
    expect(current).toHaveAttribute("data-component", `${base}_current`);
    expect(original).toHaveClass("text-v3-text-muted", "line-through");
    expect(original?.textContent).toBe(`변경 전 ${before}`);
    expect(current?.textContent).toBe(`변경 후 ${after}`);
  }

  it("shows cut days and changed amounts while leaving the zero grant plain", () => {
    mount({ activeTab: "basic", client: {
      ...nonVoucher, originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
    } });

    expectCut("서비스 기간", "20일", "18일", "service-period");
    expect(serviceRow("서비스 기간")).toHaveTextContent("20일 → 변경 후 18일");
    expectCut("총 서비스 금액", "1,000,000원", "900,000원", "full-price");
    expectCut("본인부담금", "1,000,000원", "900,000원", "actual-price");
    expect(serviceRow("정부지원금").textContent).toBe("정부지원금0원");
    expect(serviceRow("정부지원금").querySelector('[data-slot="original"]')).toBeNull();
  });

  it("shows all three original voucher amounts and their current values", () => {
    mount({ activeTab: "basic", client: {
      ...client, voucherClient: true, type: "A통합1형", duration: 14, fullPrice: "2049600", grant: "1216133", actualPrice: "833467",
      originalDuration: 15, originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
    } });

    expectCut("서비스 기간", "15일", "14일", "service-period");
    expectCut("총 서비스 금액", "2,196,000원", "2,049,600원", "full-price");
    expectCut("정부지원금", "1,303,000원", "1,216,133원", "grant");
    expectCut("본인부담금", "893,000원", "833,467원", "actual-price");
  });

  it("keeps the exact plain row text for a client without originals", () => {
    const { container } = mount({ activeTab: "basic", client: nonVoucher });

    expect(container.querySelector('[data-slot="original"]')).toBeNull();
    expect(serviceRow("서비스 기간").textContent).toBe("서비스 기간18일");
    expect(serviceRow("총 서비스 금액").textContent).toBe("총 서비스 금액900,000원");
    expect(serviceRow("정부지원금").textContent).toBe("정부지원금0원");
    expect(serviceRow("본인부담금").textContent).toBe("본인부담금900,000원");
  });

  it("keeps the total plain when only the original duration is known", () => {
    mount({ activeTab: "basic", client: { ...nonVoucher, originalDuration: 20, originalFullPrice: null } });

    expectCut("서비스 기간", "20일", "18일", "service-period");
    expect(serviceRow("총 서비스 금액").textContent).toBe("총 서비스 금액900,000원");
    expect(serviceRow("총 서비스 금액").querySelector('[data-slot="original"]')).toBeNull();
  });
});
