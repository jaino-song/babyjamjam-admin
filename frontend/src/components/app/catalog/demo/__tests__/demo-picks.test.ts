import { CHOICE_SETTINGS, type ChoiceRowId } from "../../choice-settings";
import { DESKTOP_CHOICE_ROWS as rows, type ChoiceRowSpec } from "../../choices/choice-candidates";
import { applyPick, resolveDemoPicks } from "../demo-picks";

function choose(row: ChoiceRowId, facet: number, id: string) {
  return { [`${row}/${facet}`]: id };
}

it("starts with empty styles and attributes and the default toaster", () => {
  expect(resolveDemoPicks(rows, {})).toEqual({
    rootValues: {},
    rootAttributes: {},
    scopeStyle: {},
    scopeAttributes: {},
    toasterLook: null,
  });
});

it("routes settings, drawn looks, fonts and toaster look to their intended destinations", () => {
  const applied = resolveDemoPicks(rows, {
    ...choose("C1", 0, "radius-20"),
    ...choose("C2", 0, "fill"),
    ...choose("C6", 0, "size-13-medium"),
    ...choose("C13", 0, "bar"),
    ...choose("C15", 0, "bundled-pretendard"),
    ...choose("C15", 1, "pretendard-tabular"),
  });
  expect(applied.rootValues["--choice-card-radius"]).toBe("20px");
  expect(applied.rootAttributes).toEqual({ "data-choice-field-weight": "500" });
  expect(applied.scopeAttributes).toEqual({
    "data-choice-card-surface": "fill",
    "data-choice-field-font": "inherit",
  });
  expect(applied.scopeStyle).toEqual({
    fontFamily: expect.stringContaining("var(--font-pretendard-catalog)"),
    fontVariantNumeric: "tabular-nums",
    "--font-geist-mono": expect.stringContaining("var(--font-pretendard-catalog)"),
  });
  expect(applied.toasterLook).toBe("bar");
});

const allOptions = rows.flatMap(({ id, facets }) => facets.flatMap(({ candidates }, index) =>
  candidates.map((candidate) => [id, index, candidate.id, candidate] as const)));

it.each(allOptions)("resolves %s/%i/%s alone to the candidate's effective values", (row, index, id, candidate) => {
  const { rootValues, rootAttributes, scopeStyle, scopeAttributes, toasterLook } =
    resolveDemoPicks(rows, choose(row, index, id));
  const expected: Record<string, string> = { ...candidate.values, ...candidate.attributes };
  for (const variable of ["--ring", "--v3-text-muted"]) {
    if (variable in candidate.values) {
      for (const { name, today } of CHOICE_SETTINGS) {
        if (today.includes(`var(${variable})`)) delete expected[name];
      }
    }
  }
  const { fontFamily, fontVariantNumeric, ...scopeValues } = scopeStyle;
  expect({
    ...rootValues, ...rootAttributes, ...scopeValues, ...scopeAttributes,
    ...(fontFamily === undefined ? {} : { "font-family": fontFamily }),
    ...(fontVariantNumeric === undefined ? {} : { "font-variant-numeric": fontVariantNumeric }),
  }).toEqual(expected);
  expect(toasterLook).toBe(candidate.toasterLook ?? null);
});

it("replaces a page row's previous facet pick and removes a facet key on today", () => {
  const first = applyPick(rows, choose("C1", 0, "radius-16"), "C6", 0, "size-13-medium");
  const next = applyPick(rows, first, "C6", 1, "touch-16");
  expect(first).toEqual({ "C1/0": "radius-16", "C6/0": "size-13-medium" });
  expect(next).toEqual({ "C1/0": "radius-16", "C6/1": "touch-16" });
  expect(applyPick(rows, next, "C6", 1, "today")).toEqual({ "C1/0": "radius-16" });
  expect(applyPick(rows, next, "C6", 0, "today")).toEqual({ "C1/0": "radius-16" });
});

it("lets root defaults resolve muted-color dependencies without overwriting an explicit button color", () => {
  const muted = choose("C16", 0, "muted-gray");
  const alone = resolveDemoPicks(rows, muted).rootValues;
  expect(alone).toEqual({ "--v3-text-muted": "214 10% 45%" });
  const combined = resolveDemoPicks(rows, { ...choose("C10", 2, "outline-mobile"), ...muted }).rootValues;
  expect(combined["--choice-button-outline-fg"]).toBe("hsl(220 20% 10%)");
});

it("floors the already-chosen 12px badge text sizes when C14 is selected", () => {
  const { rootValues } = resolveDemoPicks(rows, {
    ...choose("C14", 0, "minimum-11"),
    ...choose("C3", 0, "size-12"),
  });
  const sizes = CHOICE_SETTINGS.filter(({ row, name }) => row === "C3" && name.endsWith("-text-size"));
  expect(sizes).toHaveLength(3);
  for (const { name } of sizes) {
    expect(rootValues[name]).toBe("max(12px, calc(min(12px, 11px) / var(--glint-ui-text-scale, 1)))");
  }
});

it.each([["second", "first second"], ["first", "first"]])(
  "combines a cell row's attributes in facet order without repeating a %s value",
  (second, expected) => {
    const row: ChoiceRowSpec = {
      id: "C1",
      title: "Synthetic",
      scope: "cell",
      facets: ["first", second].map((value) => ({
        title: value,
        candidates: [{ id: "chosen", label: value, values: {}, attributes: { "data-choice-demo": value } }],
      })),
    };
    const { scopeAttributes } = resolveDemoPicks([row], { "C1/1": "chosen", "C1/0": "chosen" });
    expect(scopeAttributes).toEqual({ "data-choice-demo": expected });
  },
);

it("uses the later row when two rows write the same value", () => {
  const syntheticRows: ChoiceRowSpec[] = (["C1", "C2"] as const).map((id) => ({
    id,
    title: id,
    scope: "cell",
    facets: [{ title: id, candidates: [{ id: "chosen", label: id, values: { "--choice-demo": id } }] }],
  }));
  expect(resolveDemoPicks(syntheticRows, { "C2/0": "chosen", "C1/0": "chosen" }).rootValues)
    .toEqual({ "--choice-demo": "C2" });
});

it.each([
  ["size-10", "minimum-11", "12px"],
  ["size-10", "minimum-12", "12px"],
  ["size-11", "minimum-11", "14px"],
  ["size-11", "minimum-12", "14px"],
  ["size-12", "minimum-11", "14.666666666666666px"],
  ["size-12", "minimum-12", "16px"],
])("sets the drawn badge line-height floor for %s and %s only when combined", (size, minimum, floor) => {
  const c3 = choose("C3", 0, size);
  const c14 = choose("C14", 0, minimum);
  const property = "--catalog-badge-line-height-floor";
  expect(resolveDemoPicks(rows, { ...c3, ...c14 }).rootValues[property]).toBe(floor);
  expect(resolveDemoPicks(rows, c3).rootValues).not.toHaveProperty(property);
  expect(resolveDemoPicks(rows, c14).rootValues).not.toHaveProperty(property);
});
