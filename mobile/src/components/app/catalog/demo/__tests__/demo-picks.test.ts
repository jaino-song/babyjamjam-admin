import { CHOICE_SETTINGS, type ChoiceRowId } from "../../choice-settings";
import { MOBILE_CHOICE_ROWS as rows, type ChoiceFacet, type ChoiceRowSpec } from "../../choices/choice-candidates";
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
    ...choose("C6", 0, "size-16"),
    ...choose("C13", 0, "card-12"),
    ...choose("C15", 0, "bundled-pretendard"),
    ...choose("C15", 1, "pretendard-tabular"),
  });
  expect(applied.rootValues["--choice-card-radius"]).toBe("20px");
  expect(applied.rootValues["--choice-select-trigger-text-size"]).toBe("16px");
  expect(applied.rootAttributes).toEqual({});
  expect(applied.scopeAttributes).toEqual({
    "data-choice-keep-card-corners": "true",
    "data-choice-card-surface": "fill",
    "data-choice-field-font": "inherit",
  });
  expect(applied.scopeStyle).toEqual({
    fontFamily: expect.stringContaining("var(--font-pretendard-catalog)"),
    fontVariantNumeric: "tabular-nums",
    "--font-geist-mono": expect.stringContaining("var(--font-pretendard-catalog)"),
  });
  expect(applied.toasterLook).toBe("card");
});

const allOptions = rows.flatMap(({ id, facets }) => facets.flatMap(({ candidates }, index) =>
  candidates.map((candidate) => [id, index, candidate.id, candidate] as const)));

it.each(allOptions)("resolves %s/%i/%s alone to the candidate's effective values", (row, index, id, candidate) => {
  const { rootValues, rootAttributes, scopeStyle, scopeAttributes, toasterLook } =
    resolveDemoPicks(rows, choose(row, index, id));
  expect(rootAttributes).toEqual(rows.find(({ id }) => id === row)?.scope === "page" ? candidate.attributes ?? {} : {});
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

it("replaces a page row's previous facet pick and removes its key on today", () => {
  const pageRow: ChoiceRowSpec = {
    id: "C6",
    title: "Synthetic page row",
    scope: "page",
    facets: ["first", "second"].map((id): ChoiceFacet => ({
      title: id,
      candidates: [
        { id: "today", label: "Today", values: {} },
        { id, label: id, values: { "--choice-demo": id } },
      ],
    })),
  };
  const pageRows = rows.map((row) => row.id === pageRow.id ? pageRow : row);
  const first = applyPick(pageRows, choose("C1", 0, "radius-16"), "C6", 0, "first");
  const next = applyPick(pageRows, first, "C6", 1, "second");

  expect(first).toEqual({ "C1/0": "radius-16", "C6/0": "first" });
  expect(next).toEqual({ "C1/0": "radius-16", "C6/1": "second" });
  expect(applyPick(pageRows, next, "C6", 1, "today")).toEqual({ "C1/0": "radius-16" });
  expect(applyPick(pageRows, next, "C6", 0, "today")).toEqual({ "C1/0": "radius-16" });
});

it("lets root defaults resolve muted-color dependencies", () => {
  expect(resolveDemoPicks(rows, choose("C16", 0, "muted-gray")).rootValues)
    .toEqual({ "--v3-text-muted": "214 10% 45%" });
});

it("deduplicates the narrow focus marker across the ring and field-focus facets", () => {
  const ring = applyPick(rows, {}, "C8", 0, "navy");
  expect(resolveDemoPicks(rows, ring).scopeAttributes).toEqual({ "data-choice-focus": "narrow" });

  const both = applyPick(rows, ring, "C8", 1, "glow-10");
  expect(resolveDemoPicks(rows, both).scopeAttributes).toEqual({
    "data-choice-focus": "narrow",
    "data-choice-field-focus": "glow-10",
  });
  const remaining = applyPick(rows, both, "C8", 0, "today");
  expect(resolveDemoPicks(rows, remaining).scopeAttributes["data-choice-focus"]).toBe("narrow");
  expect(resolveDemoPicks(rows, applyPick(rows, remaining, "C8", 1, "today")).scopeAttributes)
    .toEqual({});
});

it("combines the desktop looks in facet order", () => {
  const applied = resolveDemoPicks(rows, {
    ...choose("C10", 2, "outline-desktop"),
    ...choose("C10", 0, "primary-desktop"),
  });
  expect(applied.scopeAttributes).toEqual({ "data-choice-button-look": "primary outline" });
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

it("puts select and modal markers on the root and card and checkbox markers on the demo scope", () => {
  const applied = resolveDemoPicks(rows, {
    ...choose("C1", 0, "radius-20"),
    ...choose("C5", 0, "fields-12-dropdowns-16-rows-12"),
    ...choose("C11", 0, "square"),
    ...choose("C12", 0, "radius-24"),
  });
  expect(applied.rootAttributes).toEqual({
    "data-choice-keep-select-corners": "true",
    "data-choice-keep-modal-corners": "true",
  });
  expect(applied.scopeAttributes).toEqual({
    "data-choice-keep-card-corners": "true",
    "data-choice-keep-checkbox-corners": "true",
  });
});
