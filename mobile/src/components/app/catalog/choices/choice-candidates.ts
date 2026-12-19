import type { ToasterLook } from "@/components/ui/toaster-look";
import { catalogChoiceCopy as copy } from "../catalog-sample-content";
import { CHOICE_SETTINGS, type ChoiceRowId, type ChoiceSetting } from "../choice-settings";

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
  const attributeNames = Object.keys(attributes ?? {});
  const focusCornerAttributes = attributeNames.filter((name) => name.startsWith("data-choice-keep-"));
  const hasOtherDrawnLook = attributeNames.some((name) =>
    name !== "data-choice-focus" && !focusCornerAttributes.includes(name));
  const details = [
    ...Object.entries(values).map(([name, value]) => `${name}: ${value}`),
    ...Object.entries(attributes ?? {}).map(([name, value]) => `${name}="${value}"`),
    ...(toasterLook ? [`${copy.toasterLook}: ${toasterLook}`] : []),
  ];
  return {
    id,
    label: [
      title,
      ...(hasOtherDrawnLook ? [copy.drawn] : []),
      ...(focusCornerAttributes.length ? [copy.focusCornersKept] : []),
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

function row(id: keyof typeof copy.rows, scope: ChoiceRowSpec["scope"], ...facets: ChoiceFacet[]): ChoiceRowSpec {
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
  const tagPillPaddingY = (20 - lineHeight) / 2;
  const borderedPaddingY = (20 - lineHeight - 2) / 2;
  return candidate(`size-${px}`, `${px}px · 600 · 20px`, settings("C3", ({ name, today }) => {
    if (name.endsWith("-text-size")) return `${px}px`;
    if (name.endsWith("-font-weight")) return "600";
    if (name.endsWith("-line-height")) return `${lineHeight}px`;
    if (name === "--choice-tag-pill-padding-y") return `${tagPillPaddingY}px`;
    if (name.endsWith("-padding-y")) return `${borderedPaddingY}px`;
    return today;
  }), { "data-choice-badge-line-height": String(lineHeight) });
}

function controlHeight(buttonHeight: 40 | 44) {
  const all44 = buttonHeight === 44;
  return candidate(
    all44 ? "height-44" : "fields-44-buttons-40",
    `${all44 ? copy.candidates.height44 : copy.candidates.fields44Buttons40} · ${copy.smallHeightsUnchanged} · ${copy.iconUnchanged} · ${copy.pillHeightUnchanged}`,
    settings("C4", ({ name }) => name === "--choice-button-height" ? `${buttonHeight}px` : "44px",
      ({ name }) => !name.endsWith("-sm-height")),
  );
}

function fieldCorners(dropdown: number, item: number) {
  return candidate(
    `fields-12-dropdowns-${dropdown}-rows-${item}`,
    `12px / ${dropdown}px / ${item}px · ${copy.fieldPillUnchanged}`,
    {
      "--choice-field-radius": "12px",
      "--choice-textarea-radius": "12px",
      "--choice-select-trigger-radius": "12px",
      "--choice-select-content-radius": `${dropdown}px`,
      "--choice-select-item-radius": `${item}px`,
    },
    { "data-choice-keep-select-corners": "true" },
  );
}

function disabledFields(fill: boolean) {
  return candidate(
    fill ? "disabled-55-gray" : "disabled-50",
    fill ? copy.candidates.disabled55 : copy.candidates.disabled50,
    {
      ...settings("C7", fill ? "0.55" : "0.5", ({ name }) => name.endsWith("-disabled-opacity")),
      ...settings("C7", ({ today }) => fill ? today : "#fff", ({ name }) => name === "--choice-field-disabled-bg"),
    },
    fill ? { "data-choice-disabled-fill": "gray" } : undefined,
  );
}

function errorBorder(fill: boolean) {
  return candidate(
    fill ? "error-light" : "error-border",
    `${fill ? copy.candidates.errorLight : copy.candidates.errorBorder} · ${copy.errorRingUnchanged}`,
    {
      ...settings("C7", "hsl(var(--v3-burgundy))", ({ name }) => name.endsWith("-error-border-color")),
      ...settings("C7", ({ today }) => fill ? today : "#fff", ({ name }) => name === "--choice-input-field-error-bg"),
    },
    fill ? { "data-choice-error-fill": "light" } : undefined,
  );
}

function ringColor(id: "navy" | "primary" | "light-blue", title: string, color: string) {
  return candidate(id, title, { "--ring": color }, { "data-choice-focus": "narrow" });
}

function fieldFocus(id: "glow-10" | "glow-25" | "ring", title: string) {
  return candidate(id, title, {}, { "data-choice-focus": "narrow", "data-choice-field-focus": id });
}

// Resolve desktop button settings against the desktop theme before using them here.
const desktopButtonLooks = [
  facet("primary", candidate("primary-desktop", copy.candidates.desktopPrimary, {
    "--choice-button-primary-bg": "#004bad",
    "--choice-button-primary-fg": "#fff",
    "--choice-button-primary-shadow": "0 4px 24px #19304d0f",
    "--choice-button-primary-hover-bg": "#004299",
  }, { "data-choice-button-look": "primary" })),
  facet("soft", candidate("soft-desktop", copy.candidates.desktop, {
    "--choice-button-soft-bg": "#e8f1fc",
    "--choice-button-soft-fg": "#004bad",
    "--choice-button-soft-shadow": "0 0 #0000",
    "--choice-button-soft-hover-bg": "#d4e3f7",
  })),
  facet("outline", candidate("outline-desktop", copy.candidates.desktopOutline, {
    "--choice-button-outline-border-width": "2px",
    "--choice-button-outline-border-color": "hsl(214 20% 92%)",
    "--choice-button-outline-bg": "#fff",
    "--choice-button-outline-shadow": "0 0 #0000",
    "--choice-button-outline-hover-bg": "hsl(220 20% 97%)",
    "--choice-button-outline-hover-fg": "hsl(214 40% 18%)",
  }, { "data-choice-button-look": "outline" })),
  facet("destructive", candidate("destructive-desktop", copy.candidates.desktopDestructive, {
    "--choice-button-destructive-bg": "hsl(355 36% 45%)",
    "--choice-button-destructive-fg": "#fff",
    "--choice-button-destructive-shadow": "0 4px 24px #56252f14",
    "--choice-button-destructive-hover-bg": "#892439",
  }, { "data-choice-button-look": "destructive" })),
];

const systemBody = '-apple-system, BlinkMacSystemFont, system-ui, Roboto, "Helvetica Neue", "Segoe UI", "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", sans-serif';
const systemMono = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const bundledBody = `var(--font-pretendard-catalog), "Pretendard Variable", Pretendard, ${systemBody}`;

export const MOBILE_CHOICE_ROWS: readonly ChoiceRowSpec[] = [
  row("C1", "cell", facet("corners", ...[16, 20, 28].map((px) =>
    candidate(`radius-${px}`, `${px}px`, settings("C1", `${px}px`), { "data-choice-keep-card-corners": "true" })))),
  row("C2", "cell", facet("surface",
    candidate("border-gray", copy.candidates.borderGray, {}, { "data-choice-card-surface": "border-gray" }),
    candidate("border-light", copy.candidates.borderLight, {}, { "data-choice-card-surface": "border-light" }),
    candidate("shadow", copy.candidates.shadow, {}, { "data-choice-card-surface": "shadow" }),
    candidate("fill", copy.candidates.fill, {}, { "data-choice-card-surface": "fill" }),
  )),
  row("C3", "cell", facet("badgeSize", badgeSize(10, 12), badgeSize(11, 14), badgeSize(12, 16))),
  row("C4", "cell", facet("height", controlHeight(44), controlHeight(40))),
  row("C5", "page", facet("fieldCorners", fieldCorners(16, 12), fieldCorners(22, 16))),
  row("C6", "page", facet("selectSize", candidate("size-16", copy.candidates.select16,
    settings("C6", "16px", ({ name }) => name.endsWith("-text-size")),
  ))),
  row("C7", "cell",
    facet("border", ...["1px", "1.5px"].map((value) => candidate(
      value === "1px" ? "border-1" : "border-1-5", value,
      settings("C7", value, ({ name }) => name.endsWith("-border-width")),
    ))),
    facet("disabled", disabledFields(false), disabledFields(true)),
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
  row("C9", "cell", facet("weight", candidate("weight-600", "600", settings("C9", "600")))),
  row("C10", "cell", ...desktopButtonLooks),
  row("C11", "cell", facet("shape", candidate(
    "square", copy.candidates.square, settings("C11", "4px"), { "data-choice-keep-checkbox-corners": "true" },
  ))),
  row("C12", "page", facet("corners", candidate(
    "radius-24", "24px", settings("C12", "24px"), { "data-choice-keep-modal-corners": "true" },
  ))),
  row("C13", "page", facet("toast",
    candidate("card-12", copy.candidates.card12, settings("C13", "12px"), undefined, "card"),
    candidate("card-16", copy.candidates.card16, settings("C13", "16px"), undefined, "card"),
  )),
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
