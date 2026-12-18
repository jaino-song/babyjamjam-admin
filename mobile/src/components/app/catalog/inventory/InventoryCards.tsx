import { useState, type ComponentProps, type ReactNode } from "react";
import { CalendarDays } from "lucide-react";
import { InfoRow as AppInfoRow } from "@/components/app/ui/info-row";
import { InfoCard as RedesignInfoCard, InfoRow as RedesignInfoRow } from "@/components/app/mobile-redesign/detail-sheet";
import { ClientLikeRow, ListCard } from "@/components/app/mobile-redesign/primitives";
import { InfoCard } from "@/components/app/v3/InfoCard";
import { InfoRow } from "@/components/app/v3/InfoRow";
import { DEFAULT_QUICK_ACTION_COLORS, QuickActionButton } from "@/components/app/v3/QuickActionButton";
import { StatMini } from "@/components/app/v3/StatMini";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CatalogSample, CatalogSection, catalogSampleComponent } from "../CatalogSection";
import { catalogCopy as copy } from "../catalog-sample-content";

const cardVariants = ["default", "v3"] as const;
const alertVariants = ["default", "destructive", "success", "warning", "info"] as const;
const listFilters = [{ label: copy.listFilter, count: 1 }];
const listRow = {
  initial: copy.listInitial,
  name: copy.name,
  meta: copy.selectOptions[0].label,
  badge: copy.listStatus,
  badgeTone: "green",
} as const;

const statSamples: {
  variant: string;
  state: string;
  props: Partial<ComponentProps<typeof StatMini>>;
}[] = [
  { variant: "default", state: "rest", props: { counter: copy.statCounter } },
  { variant: "default.color-1", state: "rest", props: { colorIndex: 1 } },
  { variant: "default.color-2", state: "rest", props: { colorIndex: 2 } },
  { variant: "default.color-3", state: "rest", props: { colorIndex: 3 } },
  { variant: "default", state: "loading", props: { isLoading: true } },
  { variant: "default", state: "animated", props: { animationDelay: "100ms" } },
  { variant: "compact", state: "rest", props: { variant: "compact" } },
  { variant: "compact.primary", state: "rest", props: { variant: "compact", tone: "primary" } },
  { variant: "compact.orange", state: "rest", props: { variant: "compact", tone: "orange" } },
  { variant: "compact.green", state: "rest", props: { variant: "compact", tone: "green" } },
  { variant: "compact.burgundy", state: "urgent", props: { variant: "compact", tone: "burgundy", urgent: true } },
  { variant: "compact", state: "loading", props: { variant: "compact", isLoading: true } },
];

function CardSample({
  component, variant = "-", state = "rest", importPath, choiceKind, children,
}: {
  component: string;
  variant?: string;
  state?: string;
  importPath: string;
  choiceKind?: string;
  children: (base: string) => ReactNode;
}) {
  const id = `card/${component}/${variant}/-/${state}`;
  const label = [component.replace(/^(ui|v3)-/, ""), variant, state]
    .filter((part) => part !== "-").join(" · ");
  return (
    <CatalogSample sampleId={id} label={label} importPath={importPath} frame="card" choiceKind={choiceKind}>
      {children(catalogSampleComponent(id))}
    </CatalogSample>
  );
}

function AlertExample({
  base, variant = "default", state = "rest",
}: {
  base: string;
  variant?: typeof alertVariants[number];
  state?: "rest" | "dismissible" | "no-icon";
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  const surface = `${base}_surface`;
  return (
    <Alert
      data-component={surface}
      dataComponents={{
        icon: `${surface}_icon`,
        content: `${surface}_content`,
        closeButton: `${surface}_close-button`,
      }}
      variant={variant}
      hideIcon={state === "no-icon"}
      onClose={state === "dismissible" ? () => setDismissed(true) : undefined}
      closeButtonLabel={copy.dialogClose}
    >
      <AlertTitle>{copy.alert}</AlertTitle>
      <AlertDescription>{copy.cardDescription}</AlertDescription>
    </Alert>
  );
}

export function InventoryCards() {
  return (
    <CatalogSection family="card">
      {cardVariants.map((variant) => (
        <CardSample key={variant} component="ui-card" variant={variant} importPath="@/components/ui/card" choiceKind="content-card">
          {(base) => (
            <Card data-component={`${base}_surface`} variant={variant}>
              <CardHeader data-component={`${base}_surface_header`} variant={variant}>
                <CardTitle data-component={`${base}_surface_header_title`}>{copy.cardTitle}</CardTitle>
                <CardDescription>{copy.cardDescription}</CardDescription>
              </CardHeader>
              <CardContent data-component={`${base}_surface_content`}>{copy.notesValue}</CardContent>
            </Card>
          )}
        </CardSample>
      ))}
      <CardSample component="v3-info-card" importPath="@/components/app/v3/InfoCard" choiceKind="content-card">
        {(base) => (
          <InfoCard data-component={`${base}_surface`} title={copy.cardTitle}>
            <InfoRow data-component={`${base}_surface_name`} label={copy.field} value={copy.name} />
            <InfoRow data-component={`${base}_surface_notes`} label={copy.notes} value={copy.notesValue} wrap="value" />
            <AppInfoRow data-component={`${base}_surface_schedule`} label={copy.category} value={copy.selectOptions[0].label} />
          </InfoCard>
        )}
      </CardSample>
      {(["rest", "action-loading", "action-disabled", "loading-more"] as const).map((state) => (
        <CardSample key={state} component="redesign-list-card" state={state} importPath="@/components/app/mobile-redesign/primitives">
          {(base) => (
            <div className="shell-content">
              <ListCard
                data-component={`${base}_surface`}
                title={copy.listTitle}
                count={copy.listCount}
                actionLabel={copy.add}
                actionLoading={state === "action-loading"}
                actionDisabled={state === "action-disabled"}
                filters={listFilters}
                loadMore={state === "rest" || state === "loading-more"}
                isLoadingMore={state === "loading-more"}
              >
                <ClientLikeRow data-component={`${base}_surface_body_row`} row={listRow} />
              </ListCard>
            </div>
          )}
        </CardSample>
      ))}
      {([
        ["-", "rest", false, false],
        ["padded", "rest", true, false],
        ["-", "loading", false, true],
      ] as const).map(([variant, state, padded, isLoading]) => (
        <CardSample key={`${variant}-${state}`} component="redesign-info-card" variant={variant} state={state} importPath="@/components/app/mobile-redesign/detail-sheet" choiceKind="content-card">
          {(base) => (
            <RedesignInfoCard data-component={`${base}_surface`} title={copy.cardTitle} padded={padded} isLoading={isLoading}>
              <RedesignInfoRow data-component={`${base}_surface_name`} label={copy.field} value={copy.name} />
              <RedesignInfoRow data-component={`${base}_surface_schedule`} label={copy.category} value={copy.selectOptions[0].label} />
            </RedesignInfoCard>
          )}
        </CardSample>
      ))}
      {statSamples.map(({ variant, state, props }) => (
        <CardSample key={`stat-${variant}-${state}`} component="v3-stat-mini" variant={variant} state={state} importPath="@/components/app/v3/StatMini">
          {(base) => (
            <StatMini data-component={`${base}_tile`} icon={CalendarDays} value={copy.statValue} label={copy.statLabel} {...props} />
          )}
        </CardSample>
      ))}
      {DEFAULT_QUICK_ACTION_COLORS.map((color, index) => (
        <CardSample key={color.bg} component="v3-quick-action-button" variant={`color-${index}`} importPath="@/components/app/v3/QuickActionButton">
          {(base) => (
            <QuickActionButton data-component={`${base}_tile`} href="#catalog-inventory" label={copy.quickAction} icon={CalendarDays} color={color} />
          )}
        </CardSample>
      ))}
      <CardSample component="v3-quick-action-button" variant="color-0" state="animated" importPath="@/components/app/v3/QuickActionButton">
        {(base) => (
          <QuickActionButton data-component={`${base}_tile`} href="#catalog-inventory" label={copy.quickAction} icon={CalendarDays} animationDelay={0.1} />
        )}
      </CardSample>
      {alertVariants.map((variant) => (
        <CardSample key={variant} component="ui-alert" variant={variant} importPath="@/components/ui/alert">
          {(base) => <AlertExample base={base} variant={variant} />}
        </CardSample>
      ))}
      {(["dismissible", "no-icon"] as const).map((state) => (
        <CardSample key={state} component="ui-alert" variant="default" state={state} importPath="@/components/ui/alert">
          {(base) => <AlertExample base={base} state={state} />}
        </CardSample>
      ))}
    </CatalogSection>
  );
}
