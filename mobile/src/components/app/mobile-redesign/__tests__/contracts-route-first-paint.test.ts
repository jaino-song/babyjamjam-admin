import { readFileSync } from "node:fs";
import { join } from "node:path";

// The contracts page adds its body class in a client effect. A rule keyed only on
// that class changes the screen after the first paint, so each such selector needs
// a twin that already matches the server HTML.
const ROUTE_CLASS = "mobile-contracts-route";
const ROUTE_BODY = `body.${ROUTE_CLASS}`;
const FIRST_PAINT_BODY = 'body:has([data-slot="list-content"])';

// `:has()` cannot be nested, so the `html:has(body...)` form has its own spelling.
const firstPaintTwin = (selector: string) =>
  selector
    .replace(`:has(${ROUTE_BODY})`, ':has(body [data-slot="list-content"])')
    .replace(ROUTE_BODY, FIRST_PAINT_BODY);

/** Splits a selector list at its top-level commas. */
const splitSelectorList = (list: string) => {
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index += 1) {
    if (list[index] === "(") depth += 1;
    else if (list[index] === ")") depth -= 1;
    else if (list[index] === "," && depth === 0) {
      selectors.push(list.slice(start, index).trim());
      start = index + 1;
    }
  }
  selectors.push(list.slice(start).trim());
  return selectors;
};

describe("contracts route first paint", () => {
  it("gives every route-class selector a first-paint twin in the same rule", () => {
    const css = readFileSync(join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");

    let routeSelectorCount = 0;
    const missingTwins: string[] = [];
    for (const [, prelude] of css.matchAll(/([^{}]+)\{/g)) {
      const selectors = splitSelectorList(prelude);
      for (const selector of selectors) {
        if (!selector.includes(ROUTE_BODY)) continue;
        routeSelectorCount += 1;
        if (!selectors.includes(firstPaintTwin(selector))) missingTwins.push(selector);
      }
    }

    // Every mention of the class was read as a selector, so none escaped the check.
    expect(routeSelectorCount).toBeGreaterThan(0);
    expect(routeSelectorCount).toBe(css.split(ROUTE_CLASS).length - 1);
    expect(missingTwins).toEqual([]);
  });
});
