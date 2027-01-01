import fs from "node:fs";
import path from "node:path";

const css = fs.readFileSync(path.join(__dirname, "page.module.css"), "utf8");
const source = fs.readFileSync(require.resolve("./page"), "utf8");
const controls = fs.readFileSync(
  path.join(__dirname, "../../../../components/app/clients/client-wizard-controls.tsx"),
  "utf8",
);
const rule = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};

type CssRule = {
  selector: string;
  depth: number;
  declarations: { name: string; value: string }[];
};

function scanRules(stylesheet: string): CssRule[] {
  const rules: CssRule[] = [];
  const blocks: (CssRule | undefined)[] = [];
  const groupEnds: string[] = [];
  let text = "";
  let selector = "";
  let gap = "";
  let colon = -1;
  let quote = "";

  const append = (character: string) => {
    if (text && gap) {
      text += " ";
      selector += gap;
    }
    gap = "";
    text += character;
    selector += character;
  };

  const finishDeclaration = () => {
    const block = blocks.at(-1);
    if (!block || !text || text.startsWith("@")) return;
    block.declarations.push({
      name: colon < 0 ? text : text.slice(0, colon).trimEnd(),
      value: colon < 0 ? "" : text.slice(colon + 1).trimStart(),
    });
  };

  for (let index = 0; index < stylesheet.length; index++) {
    const character = stylesheet[index];
    if (character === "\\") {
      append(character + (stylesheet[++index] ?? ""));
      continue;
    }
    if (quote) {
      append(character);
      if (character === quote) quote = "";
      continue;
    }
    if (character === "/" && stylesheet[index + 1] === "*") {
      index += 2;
      while (index < stylesheet.length && !(stylesheet[index] === "*" && stylesheet[index + 1] === "/")) index++;
      if (index === stylesheet.length) throw new Error("Unclosed CSS comment");
      index++;
      // Separate declaration tokens without inventing a descendant combinator in selectors.
      gap ||= "/**/";
      continue;
    }
    if (/[\t\n\f\r ]/.test(character)) {
      gap = " ";
      continue;
    }

    if (groupEnds.length === 0 && (character === "{" || character === "}" || character === ";")) {
      if (character === "{") {
        const block = selector.startsWith("@") ? undefined : { selector, depth: blocks.length, declarations: [] };
        if (block) rules.push(block);
        blocks.push(block);
      } else {
        finishDeclaration();
        if (character === "}") {
          if (blocks.length === 0) throw new Error("Unexpected CSS block end");
          blocks.pop();
        }
      }
      text = selector = gap = "";
      colon = -1;
      continue;
    }

    append(character);
    if (character === '"' || character === "'") quote = character;
    if (character === "(" || character === "[") groupEnds.push(character === "(" ? ")" : "]");
    if ((character === ")" || character === "]") && groupEnds.pop() !== character) throw new Error("Unexpected CSS group end");
    if (character === ":" && colon < 0 && groupEnds.length === 0) colon = text.length - 1;
  }

  if (blocks.length || groupEnds.length || quote) throw new Error("Unclosed CSS block, group or string");
  return rules;
}

describe("mobile clients form unified styles", () => {
  it("keeps the navbar class with a 32px face and 44px hit area", () => {
    expect(controls).toContain("styles.navbarIconButton");
    expect(rule(".navbarIconButton")).toContain("width: 32px;");
    expect(rule(".navbarIconButton")).toContain("height: 32px;");
    expect(rule(".navbarIconButton")).toContain("position: relative;");
    expect(rule(".navbarIconButton::after")).toContain("position: absolute;");
    expect(rule(".navbarIconButton::after")).toContain("inset: -6px;");
    expect(rule(".navbarIconButton::after")).toContain('content: "";');
  });

  it("keeps the card class with the shared white surface", () => {
    expect(source).toContain("styles.formCard");
    for (const declaration of ["background: #fff;", "border: 0;", "border-radius: 16px;", "box-shadow: 0 4px 24px rgba(25, 48, 77, 0.06);"]) {
      expect(rule(".formCard")).toContain(declaration);
    }
  });

  it("keeps the action classes with 40px pills and a 1:2 ratio", () => {
    expect(controls).toContain("styles.wizardButton");
    expect(controls).toContain("styles.secondaryButton");
    expect(controls).toContain("styles.primaryButton");
    const secondaryAt = source.indexOf('tone="secondary"');
    expect(secondaryAt).toBeGreaterThanOrEqual(0);
    expect(source.indexOf('tone="primary"')).toBeGreaterThan(secondaryAt);
    for (const declaration of ["border-radius: 9999px;", "height: 40px;", "min-height: 0;", "box-sizing: border-box;", "flex: 1 1 0;", "min-width: 0;"]) {
      expect(rule(".wizardButton")).toContain(declaration);
    }
    expect(rule(".primaryButton")).toContain("flex: 2 1 0;");
  });

  it("sets only the font size to 14px on wizard inputs, including autocomplete, and selects", () => {
    const matches = scanRules(css).filter(({ selector }) => selector === ".pageRoot :is(input, select)");
    expect(matches).toHaveLength(1);
    expect(matches[0].depth).toBe(0);
    expect(matches[0].declarations).toEqual([{ name: "font-size", value: "14px" }]);
  });

  it.each(['.pageRoot [data-slot="autocomplete-input"]'])("keeps %s as a 44px control without overriding the shared wizard font size", (selector) => {
    const matches = scanRules(css).filter(({ selector: ruleSelector }) => ruleSelector === selector);
    expect(matches).toHaveLength(1);
    expect(matches[0].depth).toBe(0);

    const { declarations } = matches[0];
    for (const declaration of [
      { name: "height", value: "44px" },
      { name: "border-radius", value: "12px" },
      { name: "background", value: "white" },
    ]) {
      expect(declarations).toContainEqual(declaration);
    }
    const fontOverrides = declarations.filter(({ name }) => ["font", "font-size"].includes(name.toLowerCase()));
    expect(fontOverrides).toEqual([]);
  });
});

it("uses the approved outline for the not-proceeding action", () => {
  for (const declaration of ["background: #fff;", "border: 2px solid #004bad;", "color: #004bad;", "box-shadow: none;"]) {
    expect(rule(".secondaryButton")).toContain(declaration);
  }
});

it("keeps the label class with 12px type and no uppercase transformation", () => {
  expect(controls).toContain("styles.formLabel");
  expect(rule(".formLabel")).toContain("font-size: 12px;");
  expect(rule(".formLabel")).toContain("text-transform: none;");
});

it("uses exact grid tracks for padded wizard actions", () => {
  expect(rule(".wizardActions")).toContain("display: grid;");
  expect(rule(".wizardActions")).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);");
  expect(rule(".wizardActions > :only-child")).toContain("grid-column: 1 / -1;");
});

describe("voucher year load error", () => {
  it("is a slot pinned to the year select's frame instead of adding a block to the row", () => {
    const block = rule(".voucherYearLoadFailure");
    expect(block).toContain("position: absolute");
    expect(block).toContain("inset: 1.5px;");
  });

  it("never grows past the frame: no min-height, no height, so it can not reach the voucher type row", () => {
    const strip = rule(".voucherYearLoadFailure");
    expect(strip).not.toMatch(/(^|[\s;-])(min-|max-)?height:/);
    expect(strip).not.toContain("calc(100%");
    expect(strip).not.toContain("bottom: auto");
  });

  it("keeps the frame itself fixed: it never scrolls, so the saved year can not be scrolled away", () => {
    const strip = rule(".voucherYearLoadFailure");
    expect(strip).toContain("overflow: hidden;");
    expect(strip).not.toContain("overflow-y");
    expect(strip).toContain("display: flex;");
    expect(css).not.toContain(".voucherYearLoadFailure > *");
  });

  it("lets only the notice scroll, inside the frame, with the saved year as a fixed neighbour", () => {
    const notice = rule(".voucherYearLoadError");
    expect(notice).toContain("align-self: stretch;");
    expect(notice).toContain("min-height: 0;");
    expect(notice).toContain("min-width: 0;");
    expect(notice).toContain("overflow-y: auto;");
    expect(notice).toContain("overscroll-behavior: contain;");
    expect(notice).toContain("align-content: flex-start;");
    expect(rule(".voucherYearLoadFailureYear")).toContain("align-self: center;");
  });

  it("caps the retry button to fit the frame at large root font sizes", () => {
    const retry = rule('.voucherYearLoadError [data-slot="retry"]');
    expect(retry).toContain("height: 36px;");
    expect(retry).toContain("max-width: 100%;");
    expect(retry).toContain("padding-inline:");
  });

  it("gives the confirmed year its own content-sized slot instead of a fixed gutter", () => {
    expect(css).not.toContain("5.5rem");
    const year = rule(".voucherYearLoadFailureYear");
    expect(year).toContain("flex: none;");
    expect(year).toContain("white-space: nowrap;");
    expect(year).toContain("font-size: 14px;");
  });

  it("lets the failure message and retry wrap in the remaining space", () => {
    const notice = rule(".voucherYearLoadError");
    expect(notice).toContain("flex: 1 1 0;");
    expect(notice).toContain("min-width: 0;");
    expect(notice).not.toContain("overflow: hidden");
    expect(rule(".voucherYearLoadError > :first-child")).toContain("flex: 1 1 auto;");
    expect(rule(".voucherYearLoadError p")).toContain("overflow-wrap: anywhere;");
    expect(source).not.toMatch(/voucherYearLoadError[^)]*flex-nowrap/);
  });
});
