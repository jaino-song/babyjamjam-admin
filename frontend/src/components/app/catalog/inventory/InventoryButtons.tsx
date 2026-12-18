import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CatalogSample, CatalogSection, catalogSampleComponent } from "../CatalogSection";
import { catalogCopy } from "../catalog-sample-content";

const variants = [
  "default", "positive", "destructive", "negative", "outline", "neutral", "secondary",
  "subtle", "positive-outline", "negative-outline", "ghost", "link", "kakao", "google",
] as const;
const sizes = ["default", "md", "sm", "lg", "icon"] as const;
const states = ["rest", "disabled", "loading"] as const;
const widths = [
  { prop: "sm", name: "quarter" },
  { prop: "md", name: "half" },
  { prop: "lg", name: "full" },
] as const;
const importPath = "@/components/ui/button";

export function InventoryButtons() {
  return (
    <CatalogSection family="button">
      {variants.flatMap((variant) => sizes.flatMap((size) => states.map((state) => {
        const id = `button/ui-button/${variant}/${size}/${state}`;
        return (
          <CatalogSample key={id} sampleId={id} label={`${variant} · ${size} · ${state}`} importPath={importPath} frame="inline">
            <Button
              type="button"
              variant={variant}
              size={size}
              disabled={state === "disabled"}
              loading={state === "loading"}
              loadingLabel={catalogCopy.loading}
              aria-label={size === "icon" && state !== "loading" ? catalogCopy.add : undefined}
              data-component={`${catalogSampleComponent(id)}_control`}
            >
              {size === "icon" ? <Plus aria-hidden="true" /> : catalogCopy.save}
            </Button>
          </CatalogSample>
        );
      })))}
      {widths.map(({ name, prop }) => {
        const id = `button/ui-button/positive.${name}/md/rest`;
        return (
          <CatalogSample key={id} sampleId={id} label={`positive · md · width=${prop}`} importPath={importPath} frame="card">
            <Button
              type="button"
              variant="positive"
              size="md"
              width={prop}
              data-component={`${catalogSampleComponent(id)}_control`}
            >
              {catalogCopy.save}
            </Button>
          </CatalogSample>
        );
      })}
      <CatalogSample sampleId="button/ui-button/link/default/as-child" label="link · asChild" importPath={importPath} frame="inline">
        <Button variant="link" asChild>
          <a
            href="#catalog-inventory"
            data-component="desktop_catalog_page_inventory_buttons_ui-button_link-default-as-child_control"
          >
            {catalogCopy.inventory}
          </a>
        </Button>
      </CatalogSample>
    </CatalogSection>
  );
}
