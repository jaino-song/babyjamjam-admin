import { getDefaultClientBadgeStatusToken } from "@babyjamjam/shared/tokens/status-badge";
import { StatusBadge, StatusPill } from "@/components/app/ui/status-badge";
import { TagPill } from "@/components/app/ui/tag-pill";
import { StatusBadge as LegacyStatusBadge } from "@/components/app/v3/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { CatalogSection, defineCatalogSample } from "../CatalogSection";
import { catalogCopy as copy } from "../catalog-sample-content";

const badgeVariants = [
  "default", "secondary", "destructive", "outline", "ghost", "link", "success", "warning",
  "info", "v3", "v3-active", "v3-pending", "v3-expired", "v3-info",
] as const;
const statusVariants = [
  "neutral", "primary", "info", "success", "warning", "danger", "rejected_by_reviewer",
  "amber", "outline", "pre_booking", "waiting", "in_progress", "completed", "terminated",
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

const samples = new Map([
  ...statusVariants.flatMap((variant) => sizes.flatMap((size) => {
    const slug = variant.replaceAll("_", "-");
    const legacySamples = size === "sm"
      ? legacyStatuses.filter(([status]) => (
          status === "rejected_by_reviewer" ? variant === status : getDefaultClientBadgeStatusToken(status).variant === variant
        ))
      : [];
    return [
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
      ...legacySamples.map(([status, legacySlug]) => defineCatalogSample({
        sampleId: `badge/v3-status-badge/${legacySlug}/sm/rest`,
        label: `StatusBadge · ${status} · sm`,
        importPath: "@/components/app/v3/StatusBadge",
        frame: "inline",
        children: () => <LegacyStatusBadge status={status} />,
      })),
    ];
  })),
  ...tagVariants.flatMap((variant) => sizes.map((size) => defineCatalogSample({
    sampleId: `badge/app-ui-tag-pill/${variant}/${size}/rest`,
    label: `TagPill · ${variant} · ${size}`,
    importPath: "@/components/app/ui/tag-pill",
    frame: "inline",
    children: (base) => <TagPill variant={variant} size={size} data-component={`${base}_badge`}>{copy.badge}</TagPill>,
  }))),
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
]);

export function renderBadgeSample(id: string, choiceBase?: string) {
  const render = samples.get(id);
  if (!render) throw new Error(`Unknown catalog sample ${id}`);
  return render(choiceBase);
}

export function InventoryBadges() {
  return (
    <CatalogSection family="badge">
      {Array.from(samples.keys(), (id) => renderBadgeSample(id))}
    </CatalogSection>
  );
}
