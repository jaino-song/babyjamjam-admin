import { Skeleton } from "@/components/ui/skeleton";

// Loading placeholder for one row, shaped like the row it stands in for so the
// list does not reflow when the data lands: an upcoming row puts a badge above
// a timestamp in a split trailing column, a past row stacks three copy lines
// with the badge underneath. Mirrors desktop's AnimatedSlotList skeleton slots
// instead of the single centered spinner this replaced.
export function MessageHistoryRowSkeleton({ dataComponent, variant }: {
  dataComponent: string;
  variant: "upcoming" | "past";
}) {
  const line = "rounded-md bg-v3-dim-white";

  return (
    <div className="message-data-row" data-component={dataComponent} data-slot="message-data-row" data-source-component="MessageHistoryRowSkeleton" aria-hidden>
      <Skeleton className="h-10 w-10 flex-none rounded-xl bg-v3-dim-white" />
      {variant === "upcoming" ? (
        <div className="message-data-row-copy message-data-row-copy-split" data-slot="message-data-row-copy">
          <div className="message-data-row-info" data-slot="message-data-row-info">
            <Skeleton className={`h-3 w-24 ${line}`} />
            <Skeleton className={`mt-1 h-3 w-32 max-w-full ${line}`} />
          </div>
          <div className="message-data-status-group" data-slot="message-data-status-group">
            <Skeleton className="h-5 w-16 rounded-full bg-v3-dim-white" />
            <Skeleton className={`h-3 w-12 ${line}`} />
          </div>
        </div>
      ) : (
        <div className="message-data-row-copy" data-slot="message-data-row-copy">
          <div className="message-data-row-info" data-slot="message-data-row-info">
            <Skeleton className={`h-3 w-28 ${line}`} />
            <Skeleton className={`mt-1 h-3 w-40 max-w-full ${line}`} />
            <Skeleton className={`mt-1 h-3 w-20 ${line}`} />
          </div>
          <Skeleton className="mt-1 h-5 w-16 rounded-full bg-v3-dim-white" />
        </div>
      )}
    </div>
  );
}
