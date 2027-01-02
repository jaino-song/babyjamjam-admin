"use client";

import { Calculator } from "lucide-react";

import { MobileDetailHeader, MobileDetailPage } from "@/components/app/mobile-redesign/detail-sheet";

export type PriceTypeVariant = "A형" | "B형" | "C형" | "D형" | "기타";

export interface DurationEntry {
  id: number;
  durationDays: number;
  totalPrice: number;
  grantAmount: number;
  ownAmount: number;
}

export interface DisplayRow {
  name: string;
  variant: PriceTypeVariant;
  durations: DurationEntry[];
}

function formatWon(amount: number): string {
  return `${amount.toLocaleString("ko-KR")}원`;
}

export function PriceDetailContent({ row, year }: { row: DisplayRow; year: number }) {
  return (
    <MobileDetailPage data-component="mobile_prices_page_detail-sheet_stack_detail-page_body" name="prices">
      <MobileDetailHeader data-component="mobile_prices_page_detail-sheet_stack_detail-page_body_header"
        name="prices"
        avatar={<Calculator size={24} strokeWidth={2.5} aria-hidden="true" />}
        avatarClassName="price-detail-avatar"
        title={row.name}
        badges={[
          { label: row.variant, tone: "primary" },
          ...(year > 0 ? [{ label: `${year}년`, tone: "muted" as const }] : []),
        ]}
      />

      {row.durations.map((d) => (
        <div key={d.id} className="price-breakdown pop-up" data-component="mobile_prices_page_detail-sheet_stack_detail-page_body_breakdown">
          <div className="price-breakdown-row" data-component="mobile_prices_page_detail-sheet_stack_detail-page_body_breakdown_duration">
            <span className="label">기간</span>
            <span className="value">{d.durationDays}일</span>
          </div>
          <div className="price-breakdown-row" data-component="mobile_prices_page_detail-sheet_stack_detail-page_body_breakdown_total">
            <span className="label">서비스가격 (총액)</span>
            <span className="value">{formatWon(d.totalPrice)}</span>
          </div>
          <div className="price-breakdown-row grant" data-component="mobile_prices_page_detail-sheet_stack_detail-page_body_breakdown_grant">
            <span className="label">정부지원금</span>
            <span className="value">{formatWon(d.grantAmount)}</span>
          </div>
          <div className="price-breakdown-row own" data-component="mobile_prices_page_detail-sheet_stack_detail-page_body_breakdown_own">
            <span className="label">본인부담금</span>
            <span className="value">{formatWon(d.ownAmount)}</span>
          </div>
        </div>
      ))}

    </MobileDetailPage>
  );
}
