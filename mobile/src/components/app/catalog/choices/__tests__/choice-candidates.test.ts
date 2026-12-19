import { catalogChoiceCopy as copy } from "../../catalog-sample-content";
import { CHOICE_SETTINGS } from "../../choice-settings";
import { MOBILE_CHOICE_ROWS } from "../choice-candidates";

const expected = [
  [["radius-16", "radius-20", "radius-28"]],
  [["border-gray", "border-light", "shadow", "fill"]],
  [["size-10", "size-11", "size-12"]],
  [["height-44", "fields-44-buttons-40"]],
  [["fields-12-dropdowns-16-rows-12", "fields-12-dropdowns-22-rows-16"]],
  [["size-16"]],
  [["border-1", "border-1-5"], ["disabled-50", "disabled-55-gray"], ["error-border", "error-light"]],
  [["navy", "primary", "light-blue"], ["glow-10", "glow-25", "ring"]],
  [["weight-600"]],
  [["primary-desktop"], ["soft-desktop"], ["outline-desktop"], ["destructive-desktop"]],
  [["square"]],
  [["radius-24"]],
  [["card-12", "card-16"]],
  [["bundled-pretendard", "without-pretendard"], ["pretendard-tabular", "system-mono"]],
  [["muted-gray"]],
];

const attributes: Record<string, readonly string[]> = {
  "data-choice-card-surface": ["border-gray", "border-light", "shadow", "fill"],
  "data-choice-badge-line-height": ["12", "14", "16"],
  "data-choice-disabled-fill": ["gray"],
  "data-choice-error-fill": ["light"],
  "data-choice-focus": ["narrow"],
  "data-choice-keep-card-corners": ["true"],
  "data-choice-keep-select-corners": ["true"],
  "data-choice-keep-checkbox-corners": ["true"],
  "data-choice-keep-modal-corners": ["true"],
  "data-choice-button-look": ["primary", "outline", "destructive"],
  "data-choice-field-focus": ["glow-10", "glow-25", "ring"],
  "data-choice-field-font": ["inherit"],
};

it("defines all fifteen rows and their exact facet options", () => {
  expect(MOBILE_CHOICE_ROWS.map(({ id }) => id)).toEqual([...Array.from({ length: 13 }, (_, i) => `C${i + 1}`), "C15", "C16"]);
  expect(MOBILE_CHOICE_ROWS.filter(({ scope }) => scope === "page").map(({ id }) => id))
    .toEqual(["C5", "C6", "C12", "C13"]);
  MOBILE_CHOICE_ROWS.forEach(({ facets }, index) => {
    const ids = facets.flatMap(({ candidates }) => candidates.slice(1).map(({ id }) => id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(facets.map(({ candidates }) => candidates.map(({ id }) => id)))
      .toEqual(expected[index].map((options) => ["today", ...options]));
    for (const { candidates } of facets) {
      expect(candidates[0]).toEqual({ id: "today", label: expect.any(String), values: {} });
      for (const { id } of candidates) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });
});

describe.each([
  { id: "size-10", tagPillPadding: "4px", borderedPadding: "3px" },
  { id: "size-11", tagPillPadding: "3px", borderedPadding: "2px" },
  { id: "size-12", tagPillPadding: "2px", borderedPadding: "1px" },
])("C3 $id", ({ id, tagPillPadding, borderedPadding }) => {
  const candidate = MOBILE_CHOICE_ROWS.find((row) => row.id === "C3")?.facets[0].candidates
    .find((choice) => choice.id === id);
  const borders = { badge: 2, "badge-v3": 2, "status-badge": 2, "tag-pill": 0 };

  it("sets the tag pill's vertical padding", () => {
    expect(candidate?.values["--choice-tag-pill-padding-y"]).toBe(tagPillPadding);
  });

  it("sets the bordered badges' vertical padding", () => {
    expect(candidate?.values["--choice-badge-padding-y"]).toBe(borderedPadding);
    expect(candidate?.values["--choice-badge-v3-padding-y"]).toBe(borderedPadding);
    expect(candidate?.values["--choice-status-badge-padding-y"]).toBe(borderedPadding);
  });

  it.each(Object.entries(borders))("draws %s at 20px tall", (kind, border) => {
    const lineHeight = Number(candidate?.attributes?.["data-choice-badge-line-height"]);
    const padding = Number.parseFloat(candidate?.values[`--choice-${kind}-padding-y`] ?? "");
    expect(lineHeight + 2 * padding + border).toBe(20);
  });
});

it("defines a 4px radius for the C11 square checkbox", () => {
  const row = MOBILE_CHOICE_ROWS.find(({ id }) => id === "C11");
  expect(row?.facets[0].candidates[1].values["--choice-checkbox-radius"]).toBe("4px");
});

it("rejects bare percentages in candidate radius settings", () => {
  for (const { facets } of MOBILE_CHOICE_ROWS) {
    for (const { candidates } of facets) {
      for (const { values } of candidates) {
        for (const [name, value] of Object.entries(values)) {
          if (name.startsWith("--choice-") && name.endsWith("-radius")) {
            expect(value).not.toMatch(/^\d+(\.\d+)?%$/);
          }
        }
      }
    }
  }
});

it("lists every supported value, attribute and toaster look in the label", () => {
  const names = new Set([
    ...CHOICE_SETTINGS.map(({ name }) => name),
    "--ring", "--v3-text-muted", "--font-geist-mono", "font-family", "font-variant-numeric",
  ]);
  for (const { facets } of MOBILE_CHOICE_ROWS) {
    for (const { candidates } of facets) {
      for (const candidate of candidates) {
        for (const [name, value] of Object.entries(candidate.values)) {
          expect(names.has(name)).toBe(true);
          expect(candidate.label).toContain(value);
        }
        for (const [name, value] of Object.entries(candidate.attributes ?? {})) {
          expect(attributes[name]).toContain(value);
          expect(candidate.label).toContain(`${name}="${value}"`);
        }
        if (candidate.toasterLook) expect(candidate.label).toContain(candidate.toasterLook);
      }
    }
  }
});

it.each(["--ring", "--v3-text-muted"])("redeclares settings derived from %s", (name) => {
  const candidates = MOBILE_CHOICE_ROWS.flatMap(({ facets }) => facets.flatMap((facet) => facet.candidates))
    .filter(({ values }) => name in values);
  expect(candidates.length).toBeGreaterThan(0);
  for (const { values } of candidates) {
    for (const { name: derived, today } of CHOICE_SETTINGS.filter(({ today }) => today.includes(`var(${name})`))) {
      expect(values[derived]).toBe(today);
    }
  }
});

it("marks exactly the corner candidates whose previews preserve keyboard focus corners", () => {
  const marked = MOBILE_CHOICE_ROWS.flatMap(({ id: row, facets }) => facets.flatMap(({ candidates }) =>
    candidates.flatMap(({ id, attributes, label }) => Object.entries(attributes ?? {})
      .filter(([name]) => name.startsWith("data-choice-keep-"))
      .map(([name, value]) => {
        const parts = label.split(" · ");
        expect(parts).toContain(
          "키보드 포커스에서도 이 모서리를 유지합니다(카탈로그에서 그린 미리보기). 지금 앱은 포커스된 요소의 모서리를 28px로 바꿉니다.",
        );
        expect(parts).not.toContain(copy.drawn);
        return [row, id, name, value];
      }))));
  expect(marked).toEqual([
    ["C1", "radius-16", "data-choice-keep-card-corners", "true"],
    ["C1", "radius-20", "data-choice-keep-card-corners", "true"],
    ["C1", "radius-28", "data-choice-keep-card-corners", "true"],
    ["C5", "fields-12-dropdowns-16-rows-12", "data-choice-keep-select-corners", "true"],
    ["C5", "fields-12-dropdowns-22-rows-16", "data-choice-keep-select-corners", "true"],
    ["C11", "square", "data-choice-keep-checkbox-corners", "true"],
    ["C12", "radius-24", "data-choice-keep-modal-corners", "true"],
  ]);
});

it.each([["height-44", "44px"], ["fields-44-buttons-40", "40px"]])(
  "states the pill height exception in C4 %s and keeps the existing settings",
  (id, buttonHeight) => {
    const candidate = MOBILE_CHOICE_ROWS.find(({ id }) => id === "C4")!.facets[0].candidates
      .find((choice) => choice.id === id)!;
    expect(candidate.label).toContain("필 형태 입력은 46px을 유지합니다.");
    expect(candidate.values).toEqual({
      "--choice-button-height": buttonHeight,
      "--choice-select-trigger-height": "44px",
      "--choice-field-height": "44px",
    });
  },
);
