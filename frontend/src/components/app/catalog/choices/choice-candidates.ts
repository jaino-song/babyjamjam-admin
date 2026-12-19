import type { ToasterLook } from "@/components/ui/toaster-look";
import { catalogChoiceCopy as copy } from "../catalog-sample-content";
import { CHOICE_SETTINGS, type ChoiceRowId, type ChoiceSetting } from "../choice-settings";
import { smallTextMinimumValues } from "./small-text-minimum";

export interface ChoiceCandidate {
  id: string;
  label: string;
  values: Readonly<Record<string, string>>;
  attributes?: Readonly<Record<`data-choice-${string}`, string>>;
  toasterLook?: ToasterLook;
}

export interface ChoiceFacet {
  title: string;
  candidates: readonly ChoiceCandidate[];
}

export interface ChoiceRowSpec {
  id: ChoiceRowId;
  title: string;
  scope: "cell" | "page";
  facets: readonly ChoiceFacet[];
}

const today: ChoiceCandidate = { id: "today", label: copy.today, values: {} };

function candidate(
  id: string,
  title: string,
  overrides: ChoiceCandidate["values"] = {},
  attributes?: ChoiceCandidate["attributes"],
  toasterLook?: ToasterLook,
): ChoiceCandidate {
  const values = { ...overrides };
  for (const name of ["--ring", "--v3-text-muted"]) {
    if (!(name in overrides)) continue;
    for (const setting of CHOICE_SETTINGS) {
      if (setting.today.includes(`var(${name})`)) values[setting.name] = setting.today;
    }
  }
  const details = [
    ...Object.entries(values).map(([name, value]) => `${name}: ${value}`),
    ...Object.entries(attributes ?? {}).map(([name, value]) => `${name}="${value}"`),
    ...(toasterLook ? [`${copy.toasterLook}: ${toasterLook}`] : []),
  ];
  return {
    id,
    label: [
      title,
      ...(Object.keys(attributes ?? {}).some((name) => name !== "data-choice-error-border") ? [copy.drawn] : []),
      ...(attributes?.["data-choice-error-border"] ? [copy.errorBorderDrawn] : []),
      ...details,
    ].join(" · "),
    values,
    attributes,
    toasterLook,
  };
}

function facet(title: keyof typeof copy.facets, ...candidates: ChoiceCandidate[]): ChoiceFacet {
  return { title: copy.facets[title], candidates: [today, ...candidates] };
}

function row(id: ChoiceRowId, scope: ChoiceRowSpec["scope"], ...facets: ChoiceFacet[]): ChoiceRowSpec {
  return { id, title: copy.rows[id], scope, facets };
}

function settings(
  rowId: ChoiceRowId,
  value: string | ((setting: ChoiceSetting) => string),
  includes: (setting: ChoiceSetting) => boolean = () => true,
) {
  return Object.fromEntries(
    CHOICE_SETTINGS.filter((setting) => setting.row === rowId && includes(setting))
      .map((setting) => [setting.name, typeof value === "string" ? value : value(setting)]),
  );
}

function badgeSize(px: number, lineHeight: number) {
  const y = (20 - lineHeight - 2) / 2;
  return candidate(`size-${px}`, `${px}px · 600 · 20px`, settings("C3", ({ name, today }) => {
    if (name.endsWith("-text-size")) return `${px}px`;
    if (name.endsWith("-font-weight")) return "600";
    if (name.endsWith("-line-height")) return `calc(${lineHeight}px * var(--glint-ui-text-scale, 1))`;
    if (name.endsWith("-padding-y")) return `${y}px`;
    return today;
  }), { "data-choice-badge-line-height": String(lineHeight) });
}

function controlHeight(px: number, small: number) {
  return candidate(`height-${px}-small-${small}`, `${px}px / ${small}px · ${copy.iconUnchanged}`,
    settings("C4", ({ name }) => `${name.endsWith("-sm-height") || name.endsWith("-min-height") ? small : px}px`));
}

function fieldCorners(dropdown: number, item: number) {
  return candidate(
    `fields-12-dropdowns-${dropdown}-rows-${item}`,
    `12px / ${dropdown}px / ${item}px · ${copy.fieldPillUnchanged}`,
    {
      "--choice-field-radius": "12px",
      "--choice-input-radius": "12px",
      "--choice-textarea-radius": "12px",
      "--choice-select-content-radius": `${dropdown}px`,
      "--choice-select-item-radius": `${item}px`,
    },
  );
}

function fieldText(px: number, weight: "regular" | "medium") {
  return candidate(`size-${px}-${weight}`, `${px}px · ${copy.candidates[weight]}`,
    settings("C6", `${px}px`, ({ name }) => name.endsWith("-text-size")),
    { "data-choice-field-weight": weight === "medium" ? "500" : "400" });
}

function errorBorder(fill: boolean) {
  return candidate(
    fill ? "error-light" : "error-border",
    `${fill ? copy.candidates.errorLight : copy.candidates.errorBorder} · ${copy.errorRingUnchanged}`,
    settings("C7", "hsl(var(--v3-burgundy))", ({ name }) => name.endsWith("-error-border-color")),
    { "data-choice-error-border": "burgundy", ...(fill ? { "data-choice-error-fill": "light" } : {}) },
  );
}

function ringColor(id: "navy" | "primary" | "light-blue", title: string, color: string) {
  return candidate(id, title, { "--ring": color }, { "data-choice-ring": id });
}

function fieldFocus(id: "glow-10" | "glow-25" | "ring", title: string) {
  return candidate(id, title, {}, { "data-choice-field-focus": id });
}

// Mobile button.tsx and mobile's :root back these literal colors and shadows.
const mobileShadow = "0 1px 3px 0 #0000001a, 0 1px 2px -1px #0000001a";
const mobileButtonLooks = [
  facet("primary", candidate("primary-mobile", copy.candidates.mobile, {
    "--choice-button-primary-bg": "hsl(214 100% 34%)",
    "--choice-button-primary-fg": "hsl(210 40% 98%)",
    "--choice-button-primary-shadow": mobileShadow,
    "--choice-button-primary-hover-lift": "0px",
    "--choice-button-primary-hover-bg": "color-mix(in oklab, hsl(214 100% 34%) 90%, transparent)",
    "--choice-button-primary-hover-shadow": mobileShadow,
  })),
  facet("soft", candidate("soft-mobile", copy.candidates.mobile, {
    "--choice-button-soft-bg": "hsl(210 40% 96%)",
    "--choice-button-soft-fg": "hsl(217 71% 24%)",
    "--choice-button-soft-shadow": mobileShadow,
    "--choice-button-soft-hover-bg": "color-mix(in oklab, hsl(210 40% 96%) 80%, transparent)",
  })),
  facet("outline", candidate("outline-mobile", copy.candidates.mobile, {
    "--choice-button-outline-border-width": "1px",
    "--choice-button-outline-border-color": "hsl(214 32% 85%)",
    "--choice-button-outline-bg": "hsl(210 20% 98%)",
    "--choice-button-outline-fg": "hsl(220 20% 10%)",
    "--choice-button-outline-shadow": mobileShadow,
    "--choice-button-outline-hover-bg": "hsl(217 91% 60%)",
    "--choice-button-outline-hover-fg": "hsl(0 0% 100%)",
  })),
  facet("destructive", candidate("destructive-mobile", copy.candidates.mobile, {
    "--choice-button-destructive-bg": "hsl(0 84.2% 60.2%)",
    "--choice-button-destructive-fg": "hsl(210 40% 98%)",
    "--choice-button-destructive-shadow": mobileShadow,
    "--choice-button-destructive-hover-lift": "0px",
    "--choice-button-destructive-hover-bg": "color-mix(in oklab, hsl(0 84.2% 60.2%) 90%, transparent)",
    "--choice-button-destructive-hover-shadow": mobileShadow,
  })),
];

const systemBody = '-apple-system, BlinkMacSystemFont, system-ui, Roboto, "Helvetica Neue", "Segoe UI", "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", sans-serif';
const systemMono = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const bundledBody = `var(--font-pretendard-catalog), "Pretendard Variable", Pretendard, ${systemBody}`;

export const DESKTOP_CHOICE_ROWS: readonly ChoiceRowSpec[] = [
  row("C1", "cell", facet("corners", ...[16, 20, 28].map((px) =>
    candidate(`radius-${px}`, `${px}px`, settings("C1", `${px}px`))))),
  row("C2", "cell", facet("surface",
    candidate("border-gray", copy.candidates.borderGray, {}, { "data-choice-card-surface": "border-gray" }),
    candidate("border-light", copy.candidates.borderLight, {}, { "data-choice-card-surface": "border-light" }),
    candidate("shadow", copy.candidates.shadow, {}, { "data-choice-card-surface": "shadow" }),
    candidate("fill", copy.candidates.fill, {}, { "data-choice-card-surface": "fill" }),
  )),
  row("C3", "cell", facet("badgeSize", badgeSize(10, 12), badgeSize(11, 14), badgeSize(12, 16))),
  row("C4", "cell", facet("height", controlHeight(40, 36), controlHeight(36, 32))),
  row("C5", "page", facet("fieldCorners", fieldCorners(16, 12), fieldCorners(22, 16))),
  row("C6", "page",
    facet("sizeWeight", ...[12, 13, 14].flatMap((px) => [fieldText(px, "regular"), fieldText(px, "medium")])),
    facet("touch", candidate("touch-16", copy.candidates.touch, {}, { "data-choice-touch-text": "16" })),
  ),
  row("C7", "cell",
    facet("border", ...["1px", "1.5px"].map((value) => candidate(
      value === "1px" ? "border-1" : "border-1-5", value,
      settings("C7", value, ({ name }) => name.endsWith("-border-width")),
    ))),
    facet("disabled",
      candidate("disabled-50", copy.candidates.disabled50,
        settings("C7", "0.5", ({ name }) => name.endsWith("-disabled-opacity"))),
      candidate("disabled-55-gray", copy.candidates.disabled55,
        settings("C7", "0.55", ({ name }) => name.endsWith("-disabled-opacity")),
        { "data-choice-disabled-fill": "gray" }),
    ),
    facet("error", errorBorder(false), errorBorder(true)),
  ),
  row("C8", "cell",
    facet("ring",
      ringColor("navy", copy.candidates.navy, "217 71% 24%"),
      ringColor("primary", copy.candidates.primary, "214 100% 34%"),
      ringColor("light-blue", copy.candidates.lightBlue, "214 100% 75%"),
    ),
    facet("fieldFocus",
      fieldFocus("glow-10", copy.candidates.glow10),
      fieldFocus("glow-25", copy.candidates.glow25),
      fieldFocus("ring", copy.candidates.ring),
    ),
  ),
  row("C9", "cell", facet("weight", candidate("weight-500", "500", settings("C9", "500")))),
  row("C10", "cell", ...mobileButtonLooks),
  row("C11", "cell", facet("shape", candidate(
    "circle", copy.candidates.circle, settings("C11", "calc(50% / var(--glint-ui-scale, 1))"),
  ))),
  row("C12", "page", facet("corners", candidate("radius-24", "24px", settings("C12", "24px")))),
  row("C13", "page", facet("toast",
    candidate("card-12", copy.candidates.card12, settings("C13", "12px"), undefined, "card"),
    candidate("card-16", copy.candidates.card16, settings("C13", "16px"), undefined, "card"),
    candidate("bar", copy.candidates.bar, {}, undefined, "bar"),
  )),
  row("C14", "cell", facet("minimum", ...([11, 12] as const).map((px) =>
    candidate(`minimum-${px}`, `${px}px`, smallTextMinimumValues(px))))),
  row("C15", "cell",
    facet("body",
      candidate("bundled-pretendard", copy.candidates.bundled,
        { "font-family": bundledBody }, { "data-choice-field-font": "inherit" }),
      candidate("without-pretendard", copy.candidates.without,
        { "font-family": systemBody }, { "data-choice-field-font": "inherit" }),
    ),
    facet("mono",
      candidate("pretendard-tabular", copy.candidates.tabular,
        { "--font-geist-mono": bundledBody, "font-variant-numeric": "tabular-nums" }),
      candidate("system-mono", copy.candidates.systemMono, { "--font-geist-mono": systemMono }),
    ),
  ),
  row("C16", "cell", facet("muted",
    candidate("muted-gray", copy.candidates.muted, { "--v3-text-muted": "214 10% 45%" }),
  )),
];
