import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { FormCard } from "@/components/app/v3/FormCard";
import { InfoCard } from "@/components/app/v3/InfoCard";
import { DEFAULT_QUICK_ACTION_COLORS, QuickActionButton } from "@/components/app/v3/QuickActionButton";
import { StatMini, type StatMiniProps } from "@/components/app/v3/StatMini";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  APP_CONTENT_BODY_CARD_CLASS_NAME,
  APP_CONTENT_BODY_CARD_OUTLINED_CLASS_NAME,
  AppContentCard,
} from "@/components/ui/app-surface";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CardShell } from "@/components/ui/card-shell";
import { SurfaceCard } from "@/components/ui/surface-card";
import { CatalogSample, CatalogSection, catalogSampleComponent } from "../CatalogSection";
import { catalogCopy as copy } from "../catalog-sample-content";

const cardVariants = ["default", "v3"] as const;
const contentVariants = ["default", "muted", "outlined"] as const;
const alertVariants = ["default", "destructive", "success", "warning", "info"] as const;
const bodyCards = [
  ["body", APP_CONTENT_BODY_CARD_CLASS_NAME],
  ["body-outlined", APP_CONTENT_BODY_CARD_OUTLINED_CLASS_NAME],
] as const;

const statSamples: Array<{
  variant: string;
  state: string;
  props: Partial<StatMiniProps>;
}> = [
  { variant: "default", state: "rest", props: {} },
  { variant: "responsive-square", state: "rest", props: { density: "responsive-square" } },
  { variant: "default.color-1", state: "rest", props: { colorIndex: 1 } },
  { variant: "default.color-2", state: "rest", props: { colorIndex: 2 } },
  { variant: "default.color-3", state: "rest", props: { colorIndex: 3 } },
  { variant: "default", state: "loading", props: { isLoading: true } },
  { variant: "default", state: "marked", props: { marker: copy.statMarker } },
  { variant: "default.interactive", state: "rest", props: { interactive: true } },
  { variant: "default.interactive", state: "disabled", props: { interactive: true, disabled: true } },
];

function CardSample({
  component, variant = "-", state = "rest", importPath, choiceKind, children,
}: {
  component: string; variant?: string; state?: string; importPath: string; choiceKind?: string;
  children: (base: string) => React.ReactNode;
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

function DismissibleAlert({ base }: { base: string }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <Alert data-component={`${base}_surface`} onClose={() => setDismissed(true)}>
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
      {([
        ["default", "rest", true],
        ["default", "static", false],
        ["v3", "rest", true],
      ] as const).map(([variant, state, animated]) => (
        <CardSample key={`shell-${variant}-${state}`} component="ui-card-shell" variant={variant} state={state} importPath="@/components/ui/card-shell" choiceKind="content-card">
          {(base) => (
            <CardShell data-component={`${base}_surface`} variant={variant} animated={animated}>
              {copy.cardDescription}
            </CardShell>
          )}
        </CardSample>
      ))}
      {[true, false].map((animated) => (
        <CardSample key={String(animated)} component="ui-surface-card" state={animated ? "rest" : "static"} importPath="@/components/ui/surface-card" choiceKind="content-card">
          {(base) => (
            <SurfaceCard
              data-component={`${base}_surface`}
              dataComponents={{ card: `${base}_surface` }}
              title={copy.cardTitle}
              subtitle={copy.cardDescription}
              animated={animated}
            >
              {copy.notesValue}
            </SurfaceCard>
          )}
        </CardSample>
      ))}
      {contentVariants.map((variant) => (
        <CardSample
          key={variant}
          component="ui-app-content-card"
          variant={variant}
          importPath="@/components/ui/app-surface"
          choiceKind={variant === "default" ? "content-card" : undefined}
        >
          {(base) => (
            <AppContentCard data-component={`${base}_surface`} title={copy.cardTitle} description={copy.cardDescription} variant={variant}>
              {copy.notesValue}
            </AppContentCard>
          )}
        </CardSample>
      ))}
      <CardSample component="ui-app-content-card" variant="default.eyebrow" importPath="@/components/ui/app-surface" choiceKind="content-card">
        {(base) => (
          <AppContentCard data-component={`${base}_surface`} title={copy.cardTitle} titleVariant="eyebrow">
            {copy.notesValue}
          </AppContentCard>
        )}
      </CardSample>
      {bodyCards.map(([variant, className]) => (
        <CardSample key={variant} component="ui-app-content-card" variant={variant} importPath="@/components/ui/app-surface">
          {(base) => (
            <AppContentCard data-component={`${base}_surface`} variant="muted" title={copy.cardTitle}>
              <div data-component={`${base}_surface_body_card`} className={className}>{copy.notesValue}</div>
            </AppContentCard>
          )}
        </CardSample>
      ))}
      <CardSample component="v3-info-card" importPath="@/components/app/v3/InfoCard" choiceKind="content-card">
        {(base) => (
          <InfoCard data-component={`${base}_surface`} title={copy.cardTitle} description={copy.cardDescription}>
            {copy.notesValue}
          </InfoCard>
        )}
      </CardSample>
      <CardSample component="v3-form-card" importPath="@/components/app/v3/FormCard">
        {(base) => (
          <FormCard data-component={`${base}_surface`} title={copy.cardTitle} description={copy.cardDescription}>
            {copy.notesValue}
          </FormCard>
        )}
      </CardSample>
      {statSamples.map(({ variant, state, props }) => (
        <CardSample key={`stat-${variant}-${state}`} component="v3-stat-mini" variant={variant} state={state} importPath="@/components/app/v3/StatMini">
          {(base) => (
            <StatMini
              data-component={`${base}_tile`}
              icon={CalendarDays}
              value={copy.statValue}
              label={copy.statLabel}
              counter={copy.statCounter}
              {...props}
            />
          )}
        </CardSample>
      ))}
      {DEFAULT_QUICK_ACTION_COLORS.map((color, index) => (
        <CardSample
          key={color.bg}
          component="v3-quick-action-button"
          variant={`color-${index}`}
          importPath="@/components/app/v3/QuickActionButton"
        >
          {() => <QuickActionButton href="#catalog-inventory" label={copy.quickAction} icon={CalendarDays} color={color} />}
        </CardSample>
      ))}
      <CardSample component="v3-quick-action-button" variant="color-0" state="animated" importPath="@/components/app/v3/QuickActionButton">
        {() => <QuickActionButton href="#catalog-inventory" label={copy.quickAction} icon={CalendarDays} animationDelay={0.1} />}
      </CardSample>
      {alertVariants.map((variant) => (
        <CardSample key={variant} component="ui-alert" variant={variant} importPath="@/components/ui/alert">
          {(base) => (
            <Alert data-component={`${base}_surface`} variant={variant}>
              <AlertTitle>{copy.alert}</AlertTitle>
              <AlertDescription>{copy.cardDescription}</AlertDescription>
            </Alert>
          )}
        </CardSample>
      ))}
      <CardSample component="ui-alert" variant="default" state="dismissible" importPath="@/components/ui/alert">
        {(base) => <DismissibleAlert base={base} />}
      </CardSample>
    </CatalogSection>
  );
}
