import { useState } from "react";
import { getDefaultClientBadgeStatusToken } from "@babyjamjam/shared/tokens/status-badge";
import { Badge as RedesignBadge, FilterPills } from "@/components/app/mobile-redesign/primitives";
import { FilterChips } from "@/components/app/v3/FilterChips";
import { TogglePill } from "@/components/app/ui/toggle-pill";
import { StatusBadge, StatusPill } from "@/components/app/ui/status-badge";
import { TagPill } from "@/components/app/ui/tag-pill";
import { StatusBadge as LegacyStatusBadge } from "@/components/app/v3/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { CatalogSample, CatalogSection, catalogSampleComponent, defineCatalogSample } from "../CatalogSection";
import { catalogCopy as copy } from "../catalog-sample-content";

const badgeVariants = [
  "default", "secondary", "destructive", "outline", "ghost", "link", "success", "warning",
  "info", "v3", "v3-active", "v3-pending", "v3-expired", "v3-info",
] as const;
const statusVariants = [
  "neutral", "primary", "info", "success", "warning", "danger", "rejected_by_reviewer",
  "amber", "outline", "waiting", "in_progress", "completed", "cancelled",
  "replacement_requested", "doc_created", "doc_requested", "doc_opened", "doc_completed",
  "doc_rejected", "doc_revoked", "doc_deleted", "default",
] as const;
const legacyStatuses = [
  ["active", "active"], ["preBooking", "pre-booking"], ["pending", "pending"], ["review", "review"],
  ["terminated", "terminated"], ["expired", "expired"], ["completed", "completed"], ["signed", "signed"],
  ["breastPump", "breast-pump"], ["careCenter", "care-center"], ["rejected_by_reviewer", "rejected-by-reviewer"],
] as const;
const tagVariants = ["amber", "emerald", "sky", "cyan", "indigo", "neutral"] as const;
const sizes = ["default", "sm", "lg"] as const;
const statusPath = "@/components/app/ui/status-badge";

const redesignPath = "@/components/app/mobile-redesign/primitives";
const redesignTones = ["primary", "green", "burgundy", "orange", "muted"] as const;

function TogglePillExample({
  base, leftSelected, disabled, fullWidth,
}: {
  base: string;
  leftSelected: boolean;
  disabled: boolean;
  fullWidth: boolean;
}) {
  const [value, setValue] = useState(leftSelected);
  return (
    <TogglePill
      data-component={base}
      indicatorDataComponent={`${base}_indicator`}
      leftButtonDataComponent={`${base}_left-button`}
      rightButtonDataComponent={`${base}_right-button`}
      ariaLabel={copy.category}
      leftLabel={copy.fieldOptions[0].label}
      rightLabel={copy.fieldOptions[1].label}
      value={value}
      onValueChange={setValue}
      disabled={disabled}
      fullWidth={fullWidth}
    />
  );
}

function FilterChipsExample({ base }: { base: string }) {
  const [active, setActive] = useState(copy.fieldOptions[0].value);
  return <FilterChips data-component={base} items={copy.fieldOptions} activeValue={active} onChange={setActive} />;
}

const statusSamples = statusVariants.map((variant) => {
  const slug = variant.replaceAll("_", "-");
  const legacySamples = legacyStatuses.filter(([status]) => (
    status === "rejected_by_reviewer" ? variant === status : getDefaultClientBadgeStatusToken(status).variant === variant
  ));
  return sizes.flatMap((size) => [
    defineCatalogSample({
      sampleId: `badge/app-ui-status-badge/${slug}/${size}/rest`,
      label: `StatusBadge · ${variant} · ${size}`,
      importPath: statusPath,
      frame: "inline",
      children: (base) => <StatusBadge variant={variant} size={size} data-component={`${base}_badge`}>{copy.badge}</StatusBadge>,
    }),
    defineCatalogSample({
      sampleId: `badge/app-ui-status-pill/${slug}/${size}/rest`,
      label: `StatusPill · ${variant} · ${size}`,
      importPath: statusPath,
      frame: "inline",
      children: (base) => <StatusPill variant={variant} size={size} data-component={`${base}_badge`}>{copy.badge}</StatusPill>,
    }),
    ...(size === "sm" ? legacySamples.map(([status, legacySlug]) => defineCatalogSample({
      sampleId: `badge/v3-status-badge/${legacySlug}/sm/rest`,
      label: `StatusBadge · ${status} · sm`,
      importPath: "@/components/app/v3/StatusBadge",
      frame: "inline",
      children: (base) => <LegacyStatusBadge status={status} data-component={`${base}_badge`} />,
    })) : []),
  ]);
}).flat();

const tagSamples = tagVariants.flatMap((variant) => sizes.map((size) => defineCatalogSample({
  sampleId: `badge/app-ui-tag-pill/${variant}/${size}/rest`,
  label: `TagPill · ${variant} · ${size}`,
  importPath: "@/components/app/ui/tag-pill",
  frame: "inline",
  children: (base) => <TagPill variant={variant} size={size} data-component={`${base}_badge`}>{copy.badge}</TagPill>,
})));

const badgeSamples = [
  ...badgeVariants.map((variant) => defineCatalogSample({
    sampleId: `badge/ui-badge/${variant}/-/rest`,
    label: `Badge · ${variant}`,
    importPath: "@/components/ui/badge",
    frame: "inline",
    children: (base) => <Badge variant={variant} data-component={`${base}_badge`}>{copy.badge}</Badge>,
  })),
  defineCatalogSample({
    sampleId: "badge/ui-badge/default/-/error",
    label: "Badge · aria-invalid",
    importPath: "@/components/ui/badge",
    frame: "inline",
    children: (base) => <Badge aria-invalid="true" data-component={`${base}_badge`}>{copy.badge}</Badge>,
  }),
  defineCatalogSample({
    sampleId: "badge/ui-badge/link/-/as-child",
    label: "Badge · link · asChild",
    importPath: "@/components/ui/badge",
    frame: "inline",
    children: (base) => (
      <Badge variant="link" asChild>
        <a href="#catalog-inventory" data-component={`${base}_badge`}>{copy.badge}</a>
      </Badge>
    ),
  }),
];

const samplesById = new Map([...statusSamples, ...tagSamples, ...badgeSamples]);

export function renderBadgeSample(id: string, choiceBase: string) {
  const render = samplesById.get(id);
  if (!render) throw new Error(`Unknown catalog sample ${id}`);
  return render(choiceBase);
}

export function InventoryBadges() {
  return (
    <CatalogSection family="badge">
      {statusSamples.map(([, render]) => render())}
      {redesignTones.map((tone) => {
        const id = `badge/redesign-badge/${tone}/sm/rest`;
        return (
          <CatalogSample key={id} sampleId={id} label={`Badge · ${tone}`} importPath={redesignPath} frame="inline">
            <RedesignBadge tone={tone} label={copy.badge} data-component={`${catalogSampleComponent(id)}_badge`} />
          </CatalogSample>
        );
      })}
      {tagSamples.map(([, render]) => render())}
      {badgeSamples.map(([, render]) => render())}
      {([
        ["-", "left-selected", true, false, false],
        ["-", "right-selected", false, false, false],
        ["-", "left-selected.disabled", true, true, false],
        ["full", "left-selected", true, false, true],
      ] as const).map(([variant, state, leftSelected, disabled, fullWidth]) => {
        const id = `badge/app-ui-toggle-pill/${variant}/-/${state}`;
        return (
          <CatalogSample key={id} sampleId={id} label={`TogglePill · ${variant} · ${state}`} importPath="@/components/app/ui/toggle-pill" frame={fullWidth ? "card" : "inline"}>
            <TogglePillExample base={`${catalogSampleComponent(id)}_pill`} leftSelected={leftSelected} disabled={disabled} fullWidth={fullWidth} />
          </CatalogSample>
        );
      })}
      <CatalogSample sampleId="badge/v3-filter-chips/-/-/rest" label="FilterChips" importPath="@/components/app/v3/FilterChips" frame="card">
        <FilterChipsExample base="mobile_catalog_page_inventory_badges_v3-filter-chips_rest_chips" />
      </CatalogSample>
      {(["rest", "loading"] as const).map((state) => {
        const id = `badge/redesign-filter-pills/-/-/${state}`;
        return (
          <CatalogSample key={id} sampleId={id} label={`FilterPills · ${state}`} importPath={redesignPath} frame="card">
            <FilterPills
              data-component={`${catalogSampleComponent(id)}_pills`}
              items={copy.fieldOptions.map(({ label }, index) => ({
                label,
                count: index + 1,
                active: index === 0,
                skeleton: state === "loading",
              }))}
            />
          </CatalogSample>
        );
      })}
    </CatalogSection>
  );
}
