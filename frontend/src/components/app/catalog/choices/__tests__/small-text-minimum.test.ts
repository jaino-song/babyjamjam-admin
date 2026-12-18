import { smallTextMinimumValues } from "../small-text-minimum";

it("floors Tailwind sizes, text settings and role line heights with their respective scale formulas", () => {
  const values = smallTextMinimumValues(12);
  expect(values["--text-xs"]).toBe("max(calc(0.75rem * var(--glint-ui-text-scale, 1)), min(0.75rem, 12px))");
  expect(values["--choice-status-badge-text-size"])
    .toBe("max(10.4px, calc(min(10.4px, 12px) / var(--glint-ui-text-scale, 1)))");
  expect(values["--text-label--line-height"]).toBe("max(calc(16px * var(--glint-ui-text-scale, 1)), 16px)");
  expect(values["--text-xs--line-height"]).toBeUndefined();
  expect(values["--choice-badge-line-height"]).toBeUndefined();
  expect(values["--choice-input-line-height"]).toBeUndefined();
  expect(values["--text-input-touch"]).toBeUndefined();
  expect(values["--text-input-touch--line-height"]).toBeUndefined();
});

it("uses a supplied base setting and falls back to today's other settings", () => {
  const values = smallTextMinimumValues(12, { "--choice-status-badge-text-size": "12px" });
  expect(values["--choice-status-badge-text-size"])
    .toBe("max(12px, calc(min(12px, 12px) / var(--glint-ui-text-scale, 1)))");
  expect(values["--choice-tag-pill-text-size"]).toBe(smallTextMinimumValues(12)["--choice-tag-pill-text-size"]);
});
