import type { LucideIcon } from "lucide-react";

export interface ListEmptyStateProps {
  message: string;
  name?: string;
  icon?: LucideIcon;
  hint?: string;
}

export function ListEmptyState({ message, name, icon: Icon, hint }: ListEmptyStateProps) {
  const hasDetails = Icon !== undefined || hint !== undefined;

  return (
    <div
      data-component={name}
      data-source-component={hasDetails ? "ListEmptyState" : undefined}
      className="text-center py-12 text-v3-text-muted text-[0.85rem]"
    >
      {hasDetails ? (
        <>
          {Icon && <Icon aria-hidden="true" className="mx-auto mb-3 h-10 w-10 opacity-30" />}
          <p data-slot="message">{message}</p>
          {hint !== undefined && <p data-slot="hint" className="mt-1 text-[0.78rem] font-normal opacity-80">{hint}</p>}
        </>
      ) : message}
    </div>
  );
}
