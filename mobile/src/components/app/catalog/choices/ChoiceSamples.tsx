import Link from "next/link";
import { ListItemRow } from "@/components/app/mobile-redesign/primitives";
import { cn } from "@/lib/utils";
import { defineCatalogSample } from "../CatalogSection";
import { catalogChoiceCopy as copy, catalogCopy } from "../catalog-sample-content";
import styles from "../catalog.module.css";
import type { ChoiceRowId } from "../choice-settings";
import { renderBadgeSample } from "../inventory/InventoryBadges";
import { renderButtonSample } from "../inventory/InventoryButtons";
import { renderCardSample } from "../inventory/InventoryCards";
import { renderInputSample } from "../inventory/InventoryInputs";
import { INVENTORY_SAMPLE_IDS } from "../inventory/inventory-checklist";

const cards = [
  "card/v3-info-card/-/-/rest",
  "card/ui-card/default/-/rest",
  "card/ui-card/v3/-/rest",
  "card/redesign-list-card/-/-/rest",
  "card/redesign-info-card/-/-/rest",
  "card/v3-stat-mini/default/-/rest",
  "card/v3-stat-mini/compact/-/rest",
  "card/v3-quick-action-button/color-0/-/animated",
  "card/ui-alert/default/-/rest",
];

const badges = INVENTORY_SAMPLE_IDS.filter((id) => {
  const [family, component, , size, state] = id.split("/");
  return family === "badge" && state === "rest" && (
    component === "ui-badge" || (
      (component === "app-ui-status-badge" || component === "app-ui-tag-pill") &&
      (size === "sm" || size === "default")
    )
  );
});

const buttons = ["default", "md", "lg", "sm", "icon"].map((size) => `button/ui-button/default/${size}/rest`);
const heightFields = [
  "input/ui-input/default/-/filled",
  "input/ui-input/v3/-/filled",
  "input/v3-input/-/-/filled",
  "input/v3-input-field/-/-/filled",
  "input/app-ui-form-native-select/-/-/selected",
  "input/ui-select/-/default/selected",
  "input/ui-select/-/sm/selected",
];

const pillField = "input/ui-input/v3-pill/-/filled";
const fields = [
  ...heightFields,
  pillField,
  "input/ui-textarea/-/-/filled",
];

const stateFields = fields.flatMap((id) => {
  const prefix = id.slice(0, id.lastIndexOf("/") + 1);
  return [id, `${prefix}disabled`, `${prefix}error`].filter((sample) => INVENTORY_SAMPLE_IDS.includes(sample));
});

const focusFields = [
  "input/ui-input/v3/-/filled",
  "input/ui-select/-/default/selected",
  "input/ui-switch/-/-/unchecked",
  "input/ui-checkbox/-/-/unchecked",
];

const checkboxes = [
  "input/ui-checkbox/-/-/unchecked",
  "input/ui-checkbox/-/-/checked",
  "input/ui-checkbox/-/-/unchecked.disabled",
  "input/ui-checkbox/-/-/indeterminate",
];

const colorVariants = ["default", "secondary", "outline", "destructive"];
const renderers = {
  badge: renderBadgeSample,
  button: renderButtonSample,
  card: renderCardSample,
  input: renderInputSample,
} as const;

function inventory(id: string, base: string) {
  const family = id.slice(0, id.indexOf("/")) as keyof typeof renderers;
  return renderers[family](id, base);
}

const samplePath = "@/components/app/catalog/choices/ChoiceSamples";
const renderFocusLink = defineCatalogSample({
  sampleId: "cell-only/link/-/-/rest",
  label: copy.link,
  importPath: "next/link",
  frame: "inline",
  children: (base) => <Link href="#c8" data-component={`${base}_link`} className="text-body underline">{copy.link}</Link>,
})[1];

const renderFocusRow = defineCatalogSample({
  sampleId: "cell-only/list-row/-/-/rest",
  label: copy.listRow,
  importPath: "@/components/app/mobile-redesign/primitives",
  frame: "card",
  children: (base) => (
    <ListItemRow
      data-component={`${base}_row`}
      left={null}
      name={catalogCopy.name}
      meta={catalogCopy.category}
    />
  ),
})[1];

const renderBodyText = defineCatalogSample({
  sampleId: "cell-only/text/body/-/rest",
  label: copy.bodyText,
  importPath: samplePath,
  frame: "inline",
  children: (base) => <p data-component={`${base}_text`} className="text-body">{copy.reference}</p>,
})[1];

const renderMonoText = defineCatalogSample({
  sampleId: "cell-only/text/mono/-/rest",
  label: copy.monoText,
  importPath: samplePath,
  frame: "inline",
  children: (base) => (
    <p data-component={`${base}_text`} className="font-mono text-body">
      {copy.reference} · {copy.digits}
    </p>
  ),
})[1];

// Mobile’s neutral variant is the outline surface that uses the muted text token.
const mutedSurfaces = [
  { surface: "page", className: "bg-v3-bg", label: copy.mutedPage, buttonSize: "default" },
  { surface: "white", className: "bg-white", label: copy.mutedWhite, buttonSize: "md" },
] as const;

function renderMutedSamples(base: string) {
  return mutedSurfaces.map(({ surface, className, label, buttonSize }) => {
    const surfaceBase = `${base}_${surface}-surface`;
    const [, text] = defineCatalogSample({
      sampleId: `cell-only/muted-text/${surface}/-/rest`,
      label,
      importPath: samplePath,
      frame: "inline",
      children: (base) => (
        <div data-component={`${base}_text`}>
          <p className="text-label text-v3-text-muted">{catalogCopy.field}</p>
          <p className="text-caption text-v3-text-muted">{catalogCopy.hint}</p>
        </div>
      ),
    });
    return (
      <div
        key={surface}
        data-component={surfaceBase}
        data-slot="catalog-choice-surface"
        className={cn(styles["catalog-choice-surface"], className)}
      >
        {text(surfaceBase)}
        {inventory(`button/ui-button/neutral/${buttonSize}/rest`, surfaceBase)}
      </div>
    );
  });
}

export function renderChoiceSamples(id: ChoiceRowId, facetIndex: number, base: string) {
  switch (id) {
    case "C1":
    case "C2":
      return cards.map((sample) => inventory(sample, base));
    case "C3":
      return badges.map((sample) => inventory(sample, base));
    case "C4":
      return [...buttons, ...heightFields, pillField].map((sample) => inventory(sample, base));
    case "C7":
      return [
        ...stateFields,
        ...checkboxes.slice(0, 3),
        "input/ui-switch/-/-/unchecked",
        "input/ui-switch/-/-/unchecked.disabled",
        "button/ui-button/default/default/disabled",
      ].map((sample) => inventory(sample, base));
    case "C8":
      return [
        inventory("button/ui-button/default/default/rest", base),
        ...focusFields.map((sample) => inventory(sample, base)),
        renderFocusLink(base),
        renderFocusRow(base),
      ];
    case "C9":
      return [
        inventory("button/ui-button/default/default/rest", base),
        inventory("button/ui-button/outline/sm/rest", base),
      ];
    case "C10":
      return inventory(`button/ui-button/${colorVariants[facetIndex]}/default/rest`, base);
    case "C11":
      return checkboxes.map((sample) => inventory(sample, base));
    case "C15":
      return facetIndex === 0
        ? [renderBodyText(base), ...fields.map((sample) => inventory(sample, base))]
        : renderMonoText(base);
    case "C16":
      return renderMutedSamples(base);
    default:
      return null;
  }
}
