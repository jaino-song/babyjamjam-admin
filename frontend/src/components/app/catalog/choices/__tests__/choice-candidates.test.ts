import { catalogChoiceCopy as copy } from "../../catalog-sample-content";
import { CHOICE_SETTINGS } from "../../choice-settings";
import { DESKTOP_CHOICE_ROWS } from "../choice-candidates";
import { smallTextMinimumValues } from "../small-text-minimum";

const expected = [
  [["radius-16", "radius-20", "radius-28"]],
  [["border-gray", "border-light", "shadow", "fill"]],
  [["size-10", "size-11", "size-12"]],
  [["height-40-small-36", "height-36-small-32"]],
  [["fields-12-dropdowns-16-rows-12", "fields-12-dropdowns-22-rows-16"]],
  [["size-12-regular", "size-12-medium", "size-13-regular", "size-13-medium", "size-14-regular", "size-14-medium"], ["touch-16"]],
  [["border-1", "border-1-5"], ["disabled-50", "disabled-55-gray"], ["error-border", "error-light"]],
  [["navy", "primary", "light-blue"], ["glow-10", "glow-25", "ring"]],
  [["weight-500"]],
  [["primary-mobile"], ["soft-mobile"], ["outline-mobile"], ["destructive-mobile"]],
  [["circle"]],
  [["radius-24"]],
  [["card-12", "card-16", "bar"]],
  [["minimum-11", "minimum-12"]],
  [["bundled-pretendard", "without-pretendard"], ["pretendard-tabular", "system-mono"]],
  [["muted-gray"]],
];

const attributes: Record<string, readonly string[]> = {
  "data-choice-card-surface": ["border-gray", "border-light", "shadow", "fill"],
  "data-choice-badge-line-height": ["12", "14", "16"],
  "data-choice-field-weight": ["400", "500"],
  "data-choice-touch-text": ["16"],
  "data-choice-disabled-fill": ["gray"],
  "data-choice-error-fill": ["light"],
  "data-choice-error-border": ["burgundy"],
  "data-choice-ring": ["navy", "primary", "light-blue"],
  "data-choice-field-focus": ["glow-10", "glow-25", "ring"],
  "data-choice-field-font": ["inherit"],
};

it("defines all sixteen rows and their exact facet options", () => {
  expect(DESKTOP_CHOICE_ROWS.map(({ id }) => id)).toEqual(expected.map((_, i) => `C${i + 1}`));
  expect(DESKTOP_CHOICE_ROWS.filter(({ scope }) => scope === "page").map(({ id }) => id))
    .toEqual(["C5", "C6", "C12", "C13"]);
  DESKTOP_CHOICE_ROWS.forEach(({ facets }, index) => {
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

it("compensates for the desktop scale in the C11 circle radius", () => {
  const checkboxRow = DESKTOP_CHOICE_ROWS.find(({ id }) => id === "C11");
  const circle = checkboxRow?.facets.flatMap(({ candidates }) => candidates)
    .find(({ id }) => id === "circle");

  expect(circle?.values["--choice-checkbox-radius"]).toBe("calc(50% / var(--glint-ui-scale, 1))");
});

it("rejects bare percentages in candidate radius settings", () => {
  for (const { facets } of DESKTOP_CHOICE_ROWS) {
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
    ...CHOICE_SETTINGS.map(({ name }) => name), ...Object.keys(smallTextMinimumValues(12)),
    "--ring", "--v3-text-muted", "--font-geist-mono", "font-family", "font-variant-numeric",
  ]);
  for (const { facets } of DESKTOP_CHOICE_ROWS) {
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
  const candidates = DESKTOP_CHOICE_ROWS.flatMap(({ facets }) => facets.flatMap((facet) => facet.candidates))
    .filter(({ values }) => name in values);
  expect(candidates.length).toBeGreaterThan(0);
  for (const { values } of candidates) {
    for (const { name: derived, today } of CHOICE_SETTINGS.filter(({ today }) => today.includes(`var(${name})`))) {
      expect(values[derived]).toBe(today);
    }
  }
});

it("identifies the two candidates with catalog-drawn borders on titled error fields", () => {
  const marked = DESKTOP_CHOICE_ROWS.flatMap(({ id: row, facets }) => facets.flatMap(({ candidates }) =>
    candidates.filter(({ attributes }) => attributes?.["data-choice-error-border"] !== undefined)
      .map(({ id, attributes, label }) => {
        const parts = label.split(" · ");
        expect(attributes?.["data-choice-error-border"]).toBe("burgundy");
        expect(parts).toContain("제목 있는 텍스트 영역과 제목 있는 선택 상자의 테두리는 카탈로그에서 그렸습니다.");
        expect(parts.includes(copy.drawn)).toBe(id === "error-light");
        return [row, id];
      })));
  expect(marked).toEqual([["C7", "error-border"], ["C7", "error-light"]]);
});
