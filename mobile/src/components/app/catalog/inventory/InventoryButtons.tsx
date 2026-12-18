import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CatalogSection, defineCatalogSample } from "../CatalogSection";
import { catalogCopy } from "../catalog-sample-content";

const variants = [
  "default", "destructive", "outline", "neutral", "secondary", "ghost",
  "link", "kakao", "google", "v3", "v3-soft", "v3-outline",
] as const;
const sizes = ["default", "md", "sm", "lg", "icon"] as const;
const states = ["rest", "disabled", "loading"] as const;
const widths = [
  { prop: "sm", name: "quarter" },
  { prop: "md", name: "half" },
  { prop: "lg", name: "full" },
] as const;
const importPath = "@/components/ui/button";

const samples = [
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
    sampleId: `button/ui-button/v3.${name}/md/rest`,
    label: `v3 · md · width=${prop}`,
    importPath,
    frame: "card",
    children: (base) => (
      <Button type="button" variant="v3" size="md" width={prop} data-component={`${base}_control`}>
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
        <a href="#catalog-inventory" data-component={`${base}_control`}>
          {catalogCopy.inventory}
        </a>
      </Button>
    ),
  }),
];

const samplesById = new Map(samples);

export function renderButtonSample(id: string, choiceBase: string) {
  const render = samplesById.get(id);
  if (!render) throw new Error(`Unknown catalog sample ${id}`);
  return render(choiceBase);
}

export function InventoryButtons() {
  return (
    <CatalogSection family="button">
      {samples.map(([, render]) => render())}
    </CatalogSection>
  );
}
