import { getDefaultClientBadgeStatusToken } from "@babyjamjam/shared/tokens/status-badge";
import { StatusBadge, StatusPill } from "@/components/app/ui/status-badge";
import { TagPill } from "@/components/app/ui/tag-pill";
import { StatusBadge as LegacyStatusBadge } from "@/components/app/v3/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { CatalogSample, CatalogSection, catalogSampleComponent } from "../CatalogSection";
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

export function InventoryBadges() {
  return (
    <CatalogSection family="badge">
      {statusVariants.flatMap((variant) => sizes.flatMap((size) => {
        const slug = variant.replaceAll("_", "-");
        const badgeId = `badge/app-ui-status-badge/${slug}/${size}/rest`;
        const pillId = `badge/app-ui-status-pill/${slug}/${size}/rest`;
        const legacySamples = size === "sm"
          ? legacyStatuses.filter(([status]) => (
              status === "rejected_by_reviewer" ? variant === status : getDefaultClientBadgeStatusToken(status).variant === variant
            ))
          : [];
        return [
          <CatalogSample key={badgeId} sampleId={badgeId} label={`StatusBadge · ${variant} · ${size}`} importPath={statusPath} frame="inline">
            <StatusBadge variant={variant} size={size} data-component={`${catalogSampleComponent(badgeId)}_badge`}>{copy.badge}</StatusBadge>
          </CatalogSample>,
          <CatalogSample key={pillId} sampleId={pillId} label={`StatusPill · ${variant} · ${size}`} importPath={statusPath} frame="inline">
            <StatusPill variant={variant} size={size} data-component={`${catalogSampleComponent(pillId)}_badge`}>{copy.badge}</StatusPill>
          </CatalogSample>,
          ...legacySamples.map(([status, slug]) => {
            const id = `badge/v3-status-badge/${slug}/sm/rest`;
            return (
              <CatalogSample key={id} sampleId={id} label={`StatusBadge · ${status} · sm`} importPath="@/components/app/v3/StatusBadge" frame="inline">
                <LegacyStatusBadge status={status} />
              </CatalogSample>
            );
          }),
        ];
      }))}
      {tagVariants.flatMap((variant) => sizes.map((size) => {
        const id = `badge/app-ui-tag-pill/${variant}/${size}/rest`;
        return (
          <CatalogSample key={id} sampleId={id} label={`TagPill · ${variant} · ${size}`} importPath="@/components/app/ui/tag-pill" frame="inline">
            <TagPill variant={variant} size={size} data-component={`${catalogSampleComponent(id)}_badge`}>{copy.badge}</TagPill>
          </CatalogSample>
        );
      }))}
      {badgeVariants.map((variant) => {
        const id = `badge/ui-badge/${variant}/-/rest`;
        return (
          <CatalogSample key={id} sampleId={id} label={`Badge · ${variant}`} importPath="@/components/ui/badge" frame="inline">
            <Badge variant={variant} data-component={`${catalogSampleComponent(id)}_badge`}>{copy.badge}</Badge>
          </CatalogSample>
        );
      })}
      <CatalogSample sampleId="badge/ui-badge/default/-/error" label="Badge · aria-invalid" importPath="@/components/ui/badge" frame="inline">
        <Badge aria-invalid="true" data-component="desktop_catalog_page_inventory_badges_ui-badge_default-error_badge">{copy.badge}</Badge>
      </CatalogSample>
      <CatalogSample sampleId="badge/ui-badge/link/-/as-child" label="Badge · link · asChild" importPath="@/components/ui/badge" frame="inline">
        <Badge variant="link" asChild>
          <a href="#catalog-inventory" data-component="desktop_catalog_page_inventory_badges_ui-badge_link-as-child_badge">{copy.badge}</a>
        </Badge>
      </CatalogSample>
    </CatalogSection>
  );
}
