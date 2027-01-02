import { readFileSync } from "node:fs";
import { join } from "node:path";

const IOS_SUPPORTS = /^@supports\s+\(\s*-webkit-touch-callout\s*:\s*none\s*\)$/;

type CssBlock = {
  header: string;
  depth: number;
  children: CssBlock[];
  statements: string[];
};

function findIosSupportsBlocks(source: string): CssBlock[] {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const scopes: CssBlock[] = [];
  const supportsBlocks: CssBlock[] = [];
  let statementStart = 0;

  // Track block nesting; quoted content must not introduce CSS delimiters.
  for (const token of css.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]/g)) {
    const delimiter = token[0];
    if (delimiter !== "{" && delimiter !== "}" && delimiter !== ";") continue;
    const statement = css.slice(statementStart, token.index).trim();
    const scope = scopes[scopes.length - 1];

    if (delimiter === "{") {
      const block: CssBlock = {
        header: statement,
        depth: scopes.length,
        children: [],
        statements: [],
      };
      scope?.children.push(block);
      scopes.push(block);
      if (IOS_SUPPORTS.test(statement)) supportsBlocks.push(block);
    } else {
      if (statement) scope?.statements.push(statement);
      if (delimiter === "}") scopes.pop();
    }
    statementStart = token.index + 1;
  }

  return supportsBlocks;
}

describe("globals.css iOS text control zoom guard", () => {
  it("sets eligible text controls to 16px in one top-level supports block", () => {
    const css = readFileSync(join(__dirname, "..", "globals.css"), "utf8");
    const supportsBlocks = findIosSupportsBlocks(css);
    expect(supportsBlocks).toHaveLength(1);

    const [supportsBlock] = supportsBlocks;
    expect(supportsBlock.depth).toBe(0);
    expect(supportsBlock.statements).toEqual([]);
    expect(supportsBlock.children).toHaveLength(1);

    const [rule] = supportsBlock.children;
    expect(rule.children).toEqual([]);
    expect(rule.statements.map((declaration) => declaration.replace(/\s/g, ""))).toEqual([
      "font-size:16px!important",
    ]);

    const selector =
      /^:is\(\s*input:not\(([^()]*)\)\s*,\s*textarea\s*,\s*select\s*\):not\(([^()]*)\)$/;
    const match = rule.header.match(selector);
    expect(match).not.toBeNull();
    const [, excludedTypes, excludedSizes] = match!;

    expect(excludedTypes.split(",").map((attribute) => attribute.trim())).toEqual([
      '[type="checkbox"]',
      '[type="radio"]',
      '[type="range"]',
      '[type="button"]',
      '[type="submit"]',
      '[type="reset"]',
      '[type="file"]',
      '[type="color"]',
      '[type="image"]',
      '[type="hidden"]',
    ]);
    expect(excludedSizes.split(",").map((attribute) => attribute.trim())).toEqual([
      '[class*="text-lg"]',
      '[class*="text-xl"]',
      '[class*="text-2xl"]',
      '[class*="text-3xl"]',
      '[class*="text-4xl"]',
    ]);
  });

  it("reports a supports block inside the base layer as nested", () => {
    const css = "@layer base { @supports (-webkit-touch-callout: none) { input { font-size: 16px !important; } } }";
    const supportsBlocks = findIosSupportsBlocks(css);
    expect(supportsBlocks).toHaveLength(1);
    expect(supportsBlocks[0].depth).toBe(1);
  });
});
