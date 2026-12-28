"use client";

import { ClipboardX } from "lucide-react";
import { useRef, useState } from "react";
import { StatMini, type StatMiniDensity } from "@/components/app/v3/StatMini";
import { useServiceRecordMissingClients } from "@/features/clients/hooks/use-clients";
import { ServiceRecordMissingModal } from "./ServiceRecordMissingModal";

interface ServiceRecordMissingStatMiniProps {
  name: string;
  density?: StatMiniDensity;
  onSelectClient: (clientId: number, caseId?: string) => boolean;
}

export function ServiceRecordMissingStatMini({ name, density, onSelectClient }: ServiceRecordMissingStatMiniProps) {
  const { data, error, fetchStatus, isFetching, isLoading, refetch } = useServiceRecordMissingClients();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | HTMLDivElement>(null);
  const hasError = error != null;
  const isPausedWithoutData = fetchStatus === "paused" && data === undefined && !hasError;
  const isWaitingForData = isLoading || isPausedWithoutData;
  const countDescription = hasError
    ? "미작성 고객 수를 확인하지 못했습니다. 목록에서 다시 시도할 수 있습니다."
    : data ? `미작성 고객 ${data.count}명` : undefined;
  if (open && data === undefined && !hasError && !isFetching && !isPausedWithoutData) setOpen(false);
  const base = `${name}_stats_service-record-missing`;

  return (
    <>
      <StatMini
        ref={anchorRef}
        data-component={`${base}_trigger`}
        interactive
        icon={ClipboardX}
        value={hasError ? "—" : data?.count ?? "—"}
        counter="명"
        label="기록지 미작성"
        colorIndex={3}
        density={density}
        className="disabled:opacity-100"
        isLoading={isWaitingForData}
        disabled={!open && !hasError && !data?.count}
        aria-label="제공기록지 미작성 고객 보기"
        aria-description={countDescription}
        aria-busy={isFetching || isPausedWithoutData || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      />
      <ServiceRecordMissingModal
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        items={data?.items ?? []}
        isLoading={isWaitingForData}
        error={error}
        onRetry={() => void refetch()}
        data-component={`${base}_modal`}
        onSelectClient={(clientId, caseId) => {
          if (onSelectClient(clientId, ...(caseId ? [caseId] : []))) setOpen(false);
        }}
      />
    </>
  );
}
