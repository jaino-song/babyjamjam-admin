import fs from "node:fs";
import path from "node:path";

const css = fs.readFileSync(path.join(__dirname, "page.module.css"), "utf8");
const source = fs.readFileSync(require.resolve("./page"), "utf8");
const rule = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};

type CssRule = {
  selector: string;
  selectors: string[];
  depth: number;
  declarations: { name: string; value: string }[];
};

function scanRules(stylesheet: string): CssRule[] {
  const rules: CssRule[] = [];
  const blocks: (CssRule | undefined)[] = [];
  const groupEnds: string[] = [];
  let text = "";
  let selector = "";
  let selectorCommas: number[] = [];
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
        const selectors = [...selectorCommas, selector.length].map((end, index) =>
          selector.slice(index === 0 ? 0 : selectorCommas[index - 1] + 1, end).trim());
        const block = selector.startsWith("@") ? undefined : { selector, selectors, depth: blocks.length, declarations: [] };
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
      selectorCommas = [];
      colon = -1;
      continue;
    }

    append(character);
    if (character === "," && groupEnds.length === 0) selectorCommas.push(selector.length - 1);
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
    expect(source).toContain("styles.navbarIconButton");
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
    expect(source).toContain("styles.wizardButton");
    const secondaryAt = source.indexOf("styles.secondaryButton)");
    expect(secondaryAt).toBeGreaterThanOrEqual(0);
    expect(source.indexOf("styles.primaryButton)")).toBeGreaterThan(secondaryAt);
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
  expect(source).toContain("styles.formLabel");
  expect(rule(".formLabel")).toContain("font-size: 12px;");
  expect(rule(".formLabel")).toContain("text-transform: none;");
});

it("uses exact grid tracks for padded wizard actions", () => {
  expect(rule(".wizardActions")).toContain("display: grid;");
  expect(rule(".wizardActions")).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);");
  expect(rule(".wizardActions > :only-child")).toContain("grid-column: 1 / -1;");
});

describe("contract waiting controls", () => {
  const rules = scanRules(css);
  const declarationsFor = (selector: string) => rules
    .filter((entry) => entry.selectors.includes(selector))
    .flatMap((entry) => entry.declarations);
  const busyInput = 'input[aria-busy="true"]';
  const formRow = '.pageRoot [data-slot="form-row"]';
  const textSpinner = `${formRow}:has(> ${busyInput})::after`;
  const priceSpinner = `.pageRoot .priceInput:has(> ${busyInput})::after`;
  const pickerSpinner = `.pageRoot [data-slot="autocomplete"] > div:has(> ${busyInput})::after`;

  it.each([textSpinner, priceSpinner, pickerSpinner, ".loadingSelect::after"])(
    "draws a non-interactive spinner on %s",
    (selector) => {
      expect(declarationsFor(selector)).toEqual(expect.arrayContaining([
        { name: "animation", value: "selectSpin 0.7s linear infinite" },
        { name: "pointer-events", value: "none" },
      ]));
    },
  );

  it("centers the text spinner in the input's own grid cell without a row bottom offset", () => {
    const rowSpinnerRules = rules.filter(({ selector }) => selector.includes('[data-slot="form-row"]')
      && selector.includes('aria-busy="true"') && selector.includes("::after"));
    expect(rowSpinnerRules.flatMap(({ declarations }) => declarations).map(({ name }) => name)).not.toContain("bottom");
    expect(declarationsFor(`${formRow}:has(> ${busyInput})`)).toContainEqual({ name: "display", value: "grid" });
    expect(declarationsFor(`${formRow} > ${busyInput}`)).toContainEqual({ name: "grid-area", value: "2 / 1" });
    expect(declarationsFor(textSpinner)).toEqual(expect.arrayContaining([
      { name: "grid-area", value: "2 / 1" },
      { name: "place-self", value: "center end" },
    ]));
    expect(declarationsFor(textSpinner)).toContainEqual({ name: "z-index", value: "1" });
  });

  it("reserves 8px on both sides of the 14px price spinner, outside the unit and input text", () => {
    expect(declarationsFor(".pageRoot")).toContainEqual({ name: "--wait-spinner-size", value: "14px" });
    expect(declarationsFor(".priceInput")).toEqual(expect.arrayContaining([
      { name: "position", value: "relative" },
      { name: "--price-unit-right", value: "14px" },
      { name: "--price-unit-width", value: "1rem" },
      { name: "--price-spinner-right", value: "calc(var(--price-unit-right) + var(--price-unit-width) + 8px)" },
    ]));
    expect(declarationsFor(".priceInput span")).toEqual(expect.arrayContaining([
      { name: "right", value: "var(--price-unit-right)" },
      { name: "width", value: "var(--price-unit-width)" },
    ]));
    // At a 16px root font size, the unit ends 30px from the right, the spinner starts
    // 38px from the right and its 14px box ends at 52px. The text padding starts at 60px.
    expect(declarationsFor(priceSpinner).filter(({ name }) => name === "right")).toEqual([
      { name: "right", value: "14px" },
      { name: "right", value: "var(--price-spinner-right)" },
    ]);
    expect(declarationsFor(priceSpinner)).toEqual(expect.arrayContaining([
      { name: "box-sizing", value: "border-box" },
      { name: "width", value: "var(--wait-spinner-size)" },
      { name: "top", value: "50%" },
      { name: "margin-top", value: "calc(var(--wait-spinner-size) / -2)" },
    ]));
    expect(declarationsFor(`.pageRoot .priceInput > ${busyInput}`)).toContainEqual({
      name: "padding-right", value: "calc(var(--price-spinner-right) + var(--wait-spinner-size) + 8px)",
    });
  });

  it("keeps the contract select disabled-looking without changing the price lookup look", () => {
    expect(declarationsFor('.pageRoot .loadingSelect > select[aria-busy="true"]:disabled')).toEqual(expect.arrayContaining([
      { name: "display", value: "block" },
      { name: "background-color", value: "hsl(220 20% 97%)" },
      { name: "opacity", value: "0.55" },
    ]));
    expect(declarationsFor(".loadingSelect select:disabled")).toEqual([
      { name: "cursor", value: "progress" },
      { name: "background", value: "transparent" },
      { name: "opacity", value: "1" },
    ]);
    expect(source).toContain('wrapClassName={isFieldWaiting("type") ? styles.loadingSelect : undefined}');
  });

  it("does not style by component identity or override the wizard font size", () => {
    const busyControls = rules.filter(({ selector }) => selector.includes('aria-busy="true"'));
    expect(busyControls.length).toBeGreaterThan(0);
    expect(busyControls.every(({ selector, declarations }) => !selector.includes("data-component")
      && declarations.every(({ name }) => !["font", "font-size"].includes(name)))).toBe(true);
    expect(source).toContain("<ButtonLoadingContent loading={isPrimaryLoading}");
  });
});
