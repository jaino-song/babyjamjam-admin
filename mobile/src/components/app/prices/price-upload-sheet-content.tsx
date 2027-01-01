"use client";

import { VoucherPriceUploadForm } from "@/components/app/settings/VoucherPriceUploadForm";

export function UploadSheetContent({
  year,
}: {
  year: number | undefined;
}) {
  return (
    <div
      className="detail-body"
      data-component="mobile_prices_page_detail-sheet_stack_detail-page_upload"
      style={{ display: "flex", flexDirection: "column", gap: 12 }}
    >
      <VoucherPriceUploadForm initialYear={year} />
    </div>
  );
}
