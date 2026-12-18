import type { ReactNode } from "react";
import { catalogCopy } from "./catalog-sample-content";
import styles from "./catalog.module.css";

type Family = keyof typeof catalogCopy.families;

const sectionComponents: Record<Family, string> = {
  button: "desktop_catalog_page_inventory_buttons",
  input: "desktop_catalog_page_inventory_inputs",
  card: "desktop_catalog_page_inventory_cards",
  badge: "desktop_catalog_page_inventory_badges",
  overlay: "desktop_catalog_page_inventory_overlays",
  toast: "desktop_catalog_page_inventory_toasts",
};

export function catalogSampleComponent(sampleId: string, choiceBase?: string) {
  const [family, component, variant, size, state] = sampleId.split("/");
  const descriptor = [variant, size, state].filter((part) => part !== "-").join("-").replaceAll(".", "-");
  const base = choiceBase ?? sectionComponents[family as Family];
  return `${base}_${component}_${descriptor}`;
}

export function CatalogSection({ family, children }: { family: Family; children: ReactNode }) {
  const component = sectionComponents[family];
  const headingId = `catalog-${family}`;

  return (
    <section
      data-component={component}
      data-slot="catalog-section"
      data-source-component="CatalogSection"
      aria-labelledby={headingId}
      className={styles["catalog-section"]}
    >
      <h3 id={headingId} data-component={`${component}_heading`} className="text-label font-semibold">
        {catalogCopy.families[family]}
      </h3>
      <div data-slot="catalog-grid" className={styles["catalog-grid"]}>
        {children}
      </div>
    </section>
  );
}

interface CatalogSampleProps {
  sampleId: string;
  label: string;
  importPath: string;
  frame: "inline" | "card";
  choiceKind?: string;
  choiceBase?: string;
  children: ReactNode;
}

export function CatalogSample({ sampleId, label, importPath, frame, choiceKind, choiceBase, children }: CatalogSampleProps) {
  return (
    <div
      data-component={catalogSampleComponent(sampleId, choiceBase)}
      data-slot="catalog-sample"
      data-source-component="CatalogSample"
      data-catalog-sample={sampleId}
      className={styles["catalog-sample"]}
    >
      <div
        data-slot={frame === "card" ? "catalog-sample-body-card" : undefined}
        data-catalog-sample-body=""
        data-choice-kind={choiceKind}
        className={frame === "card" ? styles["catalog-sample-body-card"] : undefined}
      >
        {children}
      </div>
      <p className="text-label">{label}</p>
      <code className="text-caption break-all">{importPath}</code>
    </div>
  );
}

type SampleDefinition = Omit<CatalogSampleProps, "children" | "choiceBase"> & {
  children: (base: string) => ReactNode;
};

export function defineCatalogSample({ children, ...props }: SampleDefinition) {
  return [props.sampleId, (choiceBase?: string) => (
    <CatalogSample key={props.sampleId} {...props} choiceBase={choiceBase}>
      {children(catalogSampleComponent(props.sampleId, choiceBase))}
    </CatalogSample>
  )] as const;
}
