/** @jest-environment node */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const baseHash = "27a56e4a954385a119e3222cf470827c867cdf9255accfc490b2b0f597b263e5";
const css = readFileSync(join(process.cwd(), "src/components/app/catalog/choices/choices.module.css"), "utf8");
const ruleSelectors = /^[ \t]*\.cell[^{}]*?(?= \{)/gm;

function splitSelectors(list: string): string[] {
  const selectors: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let index = 0; index < list.length; index++) {
    const char = list[index];
    if (char === "\\") {
      index++;
    } else if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(" || char === "[") {
      depth++;
    } else if (char === ")" || char === "]") {
      depth--;
    } else if (char === "," && depth === 0) {
      selectors.push(list.slice(start, index));
      start = index + 1;
    }
  }
  return [...selectors, list.slice(start)];
}

it("recovers the exact base stylesheet by removing the demo selectors and their separators", () => {
  const original = css.replace(ruleSelectors, (list) =>
    splitSelectors(list).filter((selector) => !selector.includes("data-demo-kind")).join(","));
  expect(createHash("sha256").update(original).digest("hex")).toBe(baseHash);
});

it("adds one equivalent demo selector to each of the nine affected rules only", () => {
  let changed = 0;
  for (const [list] of css.matchAll(ruleSelectors)) {
    const selectors = splitSelectors(list).map((selector) => selector.trim());
    const catalog = selectors.find((selector) => !selector.includes("data-demo-kind"))!;
    const demo = selectors.filter((selector) => selector.includes("data-demo-kind"));
    let equivalent: string | undefined;
    if (catalog.startsWith(".cell[data-choice-card-surface")) {
      const [prefix] = catalog.split(" :is(");
      equivalent = `${prefix} [data-demo-kind="content-card"] > *`;
    } else if (catalog.startsWith(".cell[data-choice-badge-line-height")) {
      const [prefix] = catalog.split(" :is(");
      equivalent = `${prefix} :is([data-demo-kind="status-badge"], [data-demo-kind="tag-pill"]) > *`;
    } else if (catalog.startsWith(".cell[data-choice-error-fill")) {
      equivalent = catalog.replace('[data-catalog-sample$="/error"]', '[data-demo-kind="error-field"]');
    }
    if (equivalent) {
      expect(demo).toEqual([equivalent]);
      changed++;
    } else {
      expect(demo).toEqual([]);
    }
  }
  expect(changed).toBe(9);
  expect(css.match(/data-demo-kind/g)).toHaveLength(12);
});
