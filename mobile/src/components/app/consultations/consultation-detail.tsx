"use client";

import {
  DetailTabPills,
  InfoCard,
  InfoRow,
  MobileDetailHeader,
  MobileDetailPage,
  MobileDetailTabPanel,
} from "@/components/app/mobile-redesign/detail-sheet";

export type ConsultationStatus = "unread" | "confirmed";
export type VoucherKind = "govt" | "self";
export type ConsultationDetailTabId = "info" | "inquiry";

export interface ConsultationRow {
  id: string;
  initial: string;
  name: string;
  voucher: string;
  voucherKind: VoucherKind;
  due: string;
  right: string;
  status: ConsultationStatus;
  contact: string;
  source: string;
  sourceShort: string;
  region: string;
  address: string;
  birthExperience: string;
  preferredCaregiverName: string | null;
  selectedPlan: string | null;
  selectedPlanPrice: string | null;
  selectedDurationDays: number | null;
  selectedAddons: Array<{ name: string; quantity: number; priceLabel: string }>;
  inquiryStatus: string;
  referralSource: string;
  additionalNotes: string | null;
  confirmedAtLabel: string | null;
  dueDateLabel: string;
  branchName: string;
  privacyAcceptedAtLabel: string;
  createdAtLabel: string;
  createdAt: string;
}

function inquiryStatusLabel(status: string): string {
  if (status === "new") return "신규";
  if (status === "contacted") return "연락 중";
  if (status === "closed") return "완료";
  return status;
}

function serviceDurationLabel(durationDays: number | null): string {
  if (typeof durationDays !== "number") return "-";
  return `${durationDays}일`;
}

export function ConsultationDetail({
  row,
  activeTab,
  onTabChange,
  previousConsultationDates,
}: {
  row: ConsultationRow;
  activeTab: ConsultationDetailTabId;
  onTabChange: (id: ConsultationDetailTabId) => void;
  previousConsultationDates: string[];
}) {
  return (
    <MobileDetailPage data-component="mobile_consultations_detail-sheet_stack_detail-page_body" name="consultations">
      <MobileDetailHeader data-component="mobile_consultations_detail-sheet_stack_detail-page_body_header"
        name="consultations"
        avatar={row.initial}
        avatarTone={row.status === "unread" ? "burgundy" : "green"}
        title={row.name}
        badges={[
          {
            label: row.status === "unread" ? "미확인" : "확인 완료",
            tone: row.status === "unread" ? "burgundy" : "green",
          },
          { label: `${row.sourceShort} · ${row.right}`, tone: "muted" },
        ]}
      />

      <DetailTabPills
        data-component="mobile_consultations_detail-sheet_stack_detail-page_body_tabs"
        tabs={[
          { id: "info", label: "고객 정보" },
          { id: "inquiry", label: "상담 내용" },
        ]}
        activeTab={activeTab}
        onTabChange={(id) => onTabChange(id as ConsultationDetailTabId)}
      />

      <MobileDetailTabPanel data-component="mobile_consultations_detail-sheet_stack_detail-page_body_tab-panel" name="consultations" tabId="inquiry" activeTab={activeTab}>
        <InfoCard data-component="mobile_consultations_detail-panel_info-card" title="문의 정보">
          <InfoRow label="근무 지역" value={row.region} />
          <InfoRow label="담당 지점" value={row.branchName} />
          <InfoRow
            label="서비스 플랜"
            value={row.selectedPlan ? `${row.selectedPlan} · ${row.selectedPlanPrice ?? "-"}` : "선택 서비스 없음"}
          />
          <InfoRow label="서비스 기간" value={serviceDurationLabel(row.selectedDurationDays)} />
          <InfoRow
            label="추가 서비스"
            value={
              row.selectedAddons.length > 0 ? (
                <span className="addon-stack">
                  {row.selectedAddons.map((addon) => (
                    <span key={`${addon.name}-${addon.priceLabel}`} className="addon-stack-item">
                      {addon.quantity > 1
                        ? `${addon.name} × ${addon.quantity} · ${addon.priceLabel}`
                        : `${addon.name} · ${addon.priceLabel}`}
                    </span>
                  ))}
                </span>
              ) : (
                "-"
              )
            }
          />
          <InfoRow label="추천 경로" value={row.referralSource || "-"} />
          <InfoRow label="선호 매니저" value={row.preferredCaregiverName || "-"} />
          {previousConsultationDates.length > 0 ? (
            <InfoRow
              label="이전 상담"
              value={(
                <span className="status-value-with-time">
                  {previousConsultationDates.map((date) => <span key={date}>{date}</span>)}
                </span>
              )}
            />
          ) : null}
          <InfoRow
            label="추가 사항"
            value={
              row.additionalNotes ? (
                <span className="additional-notes-value">{row.additionalNotes}</span>
              ) : (
                "-"
              )
            }
          />
        </InfoCard>
      </MobileDetailTabPanel>

      <MobileDetailTabPanel data-component="mobile_consultations_detail-sheet_stack_detail-page_body_tab-panel-2" name="consultations" tabId="info" activeTab={activeTab}>
        <InfoCard data-component="mobile_consultations_detail-panel_info-card-2" title="기본 정보">
          <InfoRow label="이름" value={row.name} />
          <InfoRow label="연락처" value={row.contact} />
          <InfoRow label="주소" value={row.address || "-"} />
          <InfoRow label="출산 예정일" value={row.dueDateLabel} />
          <InfoRow label="출산 경험" value={row.birthExperience || "-"} />
          <InfoRow
            data-component="mobile_consultations_detail-panel_info-card-2_voucher-row"
            label="바우처 유형"
            value={
              <span
                data-slot="consult-voucher-value"
                data-component="mobile_consultations_detail-panel_info-card-2_voucher-row_value_text"
              >
                {row.voucher}
              </span>
            }
          />
        </InfoCard>
        <InfoCard data-component="mobile_consultations_detail-panel_info-card-3" title="문의 상태" delay={60}>
          <InfoRow label="출처" value={row.source} />
          <InfoRow
            label="확인 여부"
            value={
              row.status === "unread" ? (
                "미확인"
              ) : (
                <span className="status-value-with-time">
                  <span>확인 완료</span>
                  {row.confirmedAtLabel && (
                    <span className="status-value-time">{row.confirmedAtLabel}</span>
                  )}
                </span>
              )
            }
            tone={row.status === "unread" ? "burgundy" : "green"}
          />
          <InfoRow label="진행 상태" value={inquiryStatusLabel(row.inquiryStatus)} />
          <InfoRow label="개인정보 동의" value={row.privacyAcceptedAtLabel} />
        </InfoCard>
      </MobileDetailTabPanel>

    </MobileDetailPage>
  );
}
