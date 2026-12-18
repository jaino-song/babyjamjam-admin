import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { CHOICE_SETTINGS } from "../choice-settings";

const repository = resolve(__dirname, "../../../../../..");
const readSource = (file: string) => readFileSync(resolve(repository, file), "utf8");
const declaration = /(--choice-[\w-]+)\s*:\s*([^;]+);/g;

function readDeclarations(css: string) {
  return Array.from(css.matchAll(declaration), ([, name, value]) => [name, value.trim()]);
}

describe("mobile catalog choice settings", () => {
  it("declares each setting once in the catalog root block with its exact default", () => {
    const css = readSource("mobile/src/app/globals.css");
    const roots = Array.from(css.matchAll(/^:root \{([^{}]*)\}/gm), ([, body]) => body);
    const blocks = roots.filter((body) => body.includes("/* Phase 3 catalog choices; stage 2 removes */"));
    expect(blocks).toHaveLength(1);

    const inRegistry = CHOICE_SETTINGS.map(({ name, today }) => [name, today]).sort();
    expect(inRegistry.length).toBeGreaterThan(0);
    expect(new Set(inRegistry.map(([name]) => name)).size).toBe(inRegistry.length);
    expect(readDeclarations(blocks[0]).sort()).toEqual(inRegistry);
    expect(readDeclarations(css).sort()).toEqual(inRegistry);
  });

  it("assigns every setting to its choice row and lists the consumers that read it", () => {
    for (const { name, row, consumers } of CHOICE_SETTINGS) {
      expect(row).toMatch(/^C(?:[1-9]|1[0-3])$/);
      expect(consumers.length).toBeGreaterThan(0);
      for (const file of consumers) {
        expect(readSource(file)).toMatch(new RegExp(`[:(]${name}\\)`));
      }
    }
  });
});
