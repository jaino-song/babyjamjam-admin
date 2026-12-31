import { useCallback, useState } from "react";

import {
  CONTRACT_AND_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION,
  CONTRACT_INFO_CHANGE_CONFIRM_DESCRIPTION,
  CONTRACT_INFO_CHANGE_CONFIRM_TITLE,
  SERVICE_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION,
  SERVICE_RECORD_DOCUMENT_CHANGE_LIST_TITLE,
} from "@babyjamjam/shared/utils/contract-info-changes";
import {
  MobileContractInfoChangeList,
  MobileContractInfoChangeListGroup,
} from "@/components/app/ui/MobileContractInfoChangeList";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { t, type Locale } from "@/lib/i18n/translations";
import type { PendingDocumentConfirmation } from "./contract-info-changes";

interface SaveConfirmationProps {
  "data-component": string;
  open: boolean;
  loading: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function useClientDocumentConfirmation() {
  const [confirmation, setConfirmation] = useState<{
    open: boolean;
    shown: PendingDocumentConfirmation | null;
  }>({ open: false, shown: null });
  const setPending = useCallback((pending: PendingDocumentConfirmation | null) => {
    // Keep the description and lists mounted while the dismissed dialog animates out.
    if (pending) {
      setConfirmation({ open: true, shown: pending });
    } else {
      setConfirmation((current) => current.open ? { ...current, open: false } : current);
    }
  }, []);

  return {
    pending: confirmation.open ? confirmation.shown : null,
    shown: confirmation.shown,
    setPending,
  };
}

export function ClientServicePeriodConfirmation(props: SaveConfirmationProps) {
  return (
    <MobileTwoButtonModal
      {...props}
      title="서비스 기간 확인"
      description="서비스 제공 일수 기준으로 서비스 기간이 맞지 않아요. 그래도 저장할까요?"
      cancelLabel="취소"
      confirmLabel="확인"
      confirmVariant="default"
      onOpenChange={(open) => { if (!open) props.onCancel(); }}
    />
  );
}

export function ClientDocumentConfirmation({
  pending,
  locale,
  ...props
}: SaveConfirmationProps & { pending: PendingDocumentConfirmation | null; locale: Locale }) {
  const base = props["data-component"];
  const description = pending?.contractRows.length
    ? pending.recordRows.length
      ? CONTRACT_AND_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION
      : CONTRACT_INFO_CHANGE_CONFIRM_DESCRIPTION
    : SERVICE_RECORD_DOCUMENT_CHANGE_CONFIRM_DESCRIPTION;
  const toListRows = (rows: PendingDocumentConfirmation["contractRows"]) => rows.map((row) => ({
    key: row.field,
    label: t(locale, row.labelKey),
    previous: row.previous,
    next: row.next,
  }));

  return (
    <MobileTwoButtonModal
      {...props}
      title={CONTRACT_INFO_CHANGE_CONFIRM_TITLE}
      description={description}
      cancelLabel="취소"
      confirmLabel="수정"
      confirmVariant="default"
      onOpenChange={(open) => { if (!open) props.onCancel(); }}
    >
      {pending && pending.contractRows.length > 0 ? (
        <MobileContractInfoChangeListGroup data-component={`${base}_lists`}>
          <MobileContractInfoChangeList data-component={`${base}_lists_contract`} rows={toListRows(pending.contractRows)} />
          {pending.recordRows.length > 0 ? (
            <MobileContractInfoChangeList
              data-component={`${base}_lists_record-document`}
              title={SERVICE_RECORD_DOCUMENT_CHANGE_LIST_TITLE}
              rows={toListRows(pending.recordRows)}
            />
          ) : null}
        </MobileContractInfoChangeListGroup>
      ) : null}
    </MobileTwoButtonModal>
  );
}
