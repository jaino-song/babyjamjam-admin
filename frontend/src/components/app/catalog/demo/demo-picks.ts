import type { ToasterLook } from "@/components/ui/toaster-look";
import { CHOICE_SETTINGS, type ChoiceRowId } from "../choice-settings";
import type { ChoiceCandidate, ChoiceRowSpec } from "../choices/choice-candidates";
import { lineHeightFloorPx, smallTextMinimumValues } from "../choices/small-text-minimum";

export type DemoPageId = "list" | "detail" | "form" | "feedback";
export type DemoPicks = Readonly<Record<string, string>>;

export interface DemoApplied {
  rootValues: Record<string, string>;
  rootAttributes: Record<string, string>;
  scopeStyle: Record<string, string>;
  scopeAttributes: Record<string, string>;
  toasterLook: ToasterLook | null;
}

const scopeStyleNames: Readonly<Record<string, string>> = {
  "font-family": "fontFamily",
  "font-variant-numeric": "fontVariantNumeric",
};

const derivedSettings = new Map(
  ["--ring", "--v3-text-muted"].map((variable) => [
    variable,
    CHOICE_SETTINGS.filter(({ today }) => today.includes(`var(${variable})`)).map(({ name }) => name),
  ]),
);

function rootValuesFor({ values }: ChoiceCandidate) {
  const applied = { ...values };
  for (const [variable, settings] of derivedSettings) {
    if (!(variable in values)) continue;
    for (const name of settings) delete applied[name];
  }
  return applied;
}

export function applyPick(
  rows: readonly ChoiceRowSpec[],
  picks: DemoPicks,
  rowId: ChoiceRowId,
  facetIndex: number,
  candidateId: string,
): DemoPicks {
  const row = rows.find(({ id }) => id === rowId);
  if (!row?.facets[facetIndex]?.candidates.some(({ id }) => id === candidateId)) return picks;

  const next = { ...picks };
  if (row.scope === "page") {
    row.facets.forEach((_, index) => { delete next[`${rowId}/${index}`]; });
  }
  const key = `${rowId}/${facetIndex}`;
  if (candidateId === "today") delete next[key];
  else next[key] = candidateId;
  return next;
}

export function resolveDemoPicks(rows: readonly ChoiceRowSpec[], picks: DemoPicks): DemoApplied {
  const applied: DemoApplied = {
    rootValues: {},
    rootAttributes: {},
    scopeStyle: {},
    scopeAttributes: {},
    toasterLook: null,
  };
  let minimum: 11 | 12 | undefined;
  let badge: ChoiceCandidate | undefined;

  for (const row of rows) {
    const cellAttributes = new Map<string, Set<string>>();
    row.facets.forEach(({ candidates }, index) => {
      const candidate = candidates.find(({ id }) => id === picks[`${row.id}/${index}`]);
      if (!candidate || candidate.id === "today") return;

      if (row.id === "C14") {
        if (candidate.id === "minimum-11") minimum = 11;
        if (candidate.id === "minimum-12") minimum = 12;
      } else if (row.id === "C15") {
        for (const [name, value] of Object.entries(candidate.values)) {
          applied.scopeStyle[scopeStyleNames[name] ?? name] = value;
        }
      } else {
        Object.assign(applied.rootValues, rootValuesFor(candidate));
      }

      if (row.id === "C3") badge = candidate;
      if (row.id === "C13") applied.toasterLook = candidate.toasterLook ?? null;
      for (const [name, value] of Object.entries(candidate.attributes ?? {})) {
        if (row.scope === "page") {
          applied.rootAttributes[name] = value;
        } else {
          const values = cellAttributes.get(name) ?? new Set<string>();
          values.add(value);
          cellAttributes.set(name, values);
        }
      }
    });
    for (const [name, values] of cellAttributes) {
      applied.scopeAttributes[name] = Array.from(values).join(" ");
    }
  }

  if (minimum !== undefined) {
    Object.assign(applied.rootValues, smallTextMinimumValues(minimum, applied.rootValues));
    const badgeLineHeight = badge?.attributes?.["data-choice-badge-line-height"];
    const badgeSize = badge?.values["--choice-badge-text-size"];
    if (badgeLineHeight && badgeSize) {
      const floor = lineHeightFloorPx(Number(badgeLineHeight), parseFloat(badgeSize), minimum);
      applied.rootValues["--catalog-badge-line-height-floor"] = `${floor}px`;
    }
  }
  return applied;
}
