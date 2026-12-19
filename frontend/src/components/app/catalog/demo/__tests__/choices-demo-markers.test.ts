/** @jest-environment node */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const baseHash = "39685fd5b4765ac3c9946045c72511e6044b7b49b97c5414a628633ee2b09b5c";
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

it("adds one equivalent demo selector to each of the eleven affected rules only", () => {
  let changed = 0;
  for (const [list] of css.matchAll(ruleSelectors)) {
    const selectors = splitSelectors(list).map((selector) => selector.trim());
    const catalog = selectors.find((selector) => !selector.includes("data-demo-kind"))!;
    const demo = selectors.filter((selector) => selector.includes("data-demo-kind"));
    let equivalent: string | undefined;
    if (catalog.startsWith(".cell[data-choice-card-surface")) {
      equivalent = catalog.replace('[data-choice-kind="content-card"]', '[data-demo-kind="content-card"]');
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
  expect(changed).toBe(11);
  expect(css.match(/\.cell[^{}]*data-demo-kind/g)).toHaveLength(11);
});
