import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { DetailPanel } from "@/components/app/v3/DetailPanel";
import { DetailSkeleton } from "@/components/app/v3/DetailSkeleton";

const sections = [
  { titleWidth: "w-16", rows: ["w-1/2", "w-2/3"] },
  { titleWidth: "w-16", rows: ["w-3/4", "w-1/2", "w-2/3"] },
  { titleWidth: "w-20", rows: ["w-full"] },
];

interface ContractDetailLoadStateProps {
  "data-component": string;
  isLoading: boolean;
  errorTitle: string;
  isRetrying: boolean;
  onRetry: () => void;
}

export function ContractDetailLoadState({
  "data-component": dataComponent,
  isLoading,
  errorTitle,
  isRetrying,
  onRetry,
}: ContractDetailLoadStateProps) {
  if (isLoading) {
    return <DetailSkeleton name={dataComponent} headerBadge headerBanner sections={sections} />;
  }

  return (
    <DetailPanel data-component={dataComponent}>
      <QueryErrorState
        dataComponent={`${dataComponent}_main_scroll-content_load-error`}
        size="panel"
        title={errorTitle}
        isRetrying={isRetrying}
        onRetry={onRetry}
      />
    </DetailPanel>
  );
}
