import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CatalogSection, defineCatalogSample } from "../CatalogSection";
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

const samples = new Map([
  ...variants.flatMap((variant) => sizes.flatMap((size) => states.map((state) => defineCatalogSample({
    sampleId: `button/ui-button/${variant}/${size}/${state}`,
    label: `${variant} · ${size} · ${state}`,
    importPath,
    frame: "inline",
    children: (base) => (
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={state === "disabled"}
        loading={state === "loading"}
        loadingLabel={catalogCopy.loading}
        aria-label={size === "icon" && state !== "loading" ? catalogCopy.add : undefined}
        data-component={`${base}_control`}
      >
        {size === "icon" ? <Plus aria-hidden="true" /> : catalogCopy.save}
      </Button>
    ),
  })))),
  ...widths.map(({ name, prop }) => defineCatalogSample({
    sampleId: `button/ui-button/positive.${name}/md/rest`,
    label: `positive · md · width=${prop}`,
    importPath,
    frame: "card",
    children: (base) => (
      <Button type="button" variant="positive" size="md" width={prop} data-component={`${base}_control`}>
        {catalogCopy.save}
      </Button>
    ),
  })),
  defineCatalogSample({
    sampleId: "button/ui-button/link/default/as-child",
    label: "link · asChild",
    importPath,
    frame: "inline",
    children: (base) => (
      <Button variant="link" asChild>
        <a href="#catalog-inventory" data-component={`${base}_control`}>{catalogCopy.inventory}</a>
      </Button>
    ),
  }),
]);

export function renderButtonSample(id: string, choiceBase?: string) {
  const render = samples.get(id);
  if (!render) throw new Error(`Unknown catalog sample ${id}`);
  return render(choiceBase);
}

export function InventoryButtons() {
  return (
    <CatalogSection family="button">
      {Array.from(samples.keys(), (id) => renderButtonSample(id))}
    </CatalogSection>
  );
}
