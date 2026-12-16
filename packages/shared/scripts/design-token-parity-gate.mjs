import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = path.resolve(path.dirname(scriptPath), "../../..");
const APPS = ["frontend", "mobile"];
const DOCS_ROOT = "docs/design-system";
const SHARED_CSS_ROOTS = ["packages/shared/src", "packages/service-record-ui/src"];
const SHARED_ROLES = "packages/shared/src/tokens/roles.css";
const ROLE_NAMES = "packages/shared/src/tokens/roles.ts";
const DOCS_ROLES = DOCS_ROOT + "/tokens/roles.css";
const DOCS_COLORS = DOCS_ROOT + "/tokens/colors.css";
const DOCS_SPACING = DOCS_ROOT + "/tokens/spacing.css";
const DOCS_TYPOGRAPHY = DOCS_ROOT + "/tokens/typography.css";
const DOCS_COLOR_SOURCES = DOCS_ROOT + "/tokens/color-sources.json";
const TAILWIND_THEME = "tailwindcss/theme.css";
const APP_ROLE_IMPORT = "@babyjamjam/shared/tokens/roles.css";
const COLOR_BLOCKS = [":root", ".dark"];
const THEME_BLOCK = "@theme inline";
const THEME_BLOCKS = [THEME_BLOCK, "@theme"];
const DESKTOP_SCALE_SELECTOR = "html:has(main[data-glint-ui-scale-root])";
const DESKTOP_SCALE_VAR = "--glint-ui-scale";
const DESKTOP_VIEWPORT_SCALE_VAR = "--glint-ui-viewport-scale";
const DESKTOP_BODY_SCALE_VAR = "--glint-ui-text-scale";
const DESKTOP_TOUCH_SCALE_VAR = "--glint-ui-touch-scale";
const DESKTOP_TEXT_MIN_SCALE_VAR = "--glint-ui-text-min-scale";
const DESKTOP_VIEWPORT_GUARD = "@supports (scale: calc(100vw / 1600px))";
const DESKTOP_VIEWPORT_MEDIA = "@media (min-width: 768px)";
const DESKTOP_COARSE_MEDIA = "@media (pointer: coarse)";
const DESKTOP_FLOOR_VARS = new Map([
  [DESKTOP_TEXT_MIN_SCALE_VAR, "0.875"],
  [DESKTOP_BODY_SCALE_VAR, `max(var(${DESKTOP_SCALE_VAR}), var(${DESKTOP_TEXT_MIN_SCALE_VAR}))`],
  [DESKTOP_TOUCH_SCALE_VAR, `var(${DESKTOP_SCALE_VAR})`],
]);
const DESKTOP_COARSE_VALUES = new Map([
  [DESKTOP_TOUCH_SCALE_VAR, "1"],
  ["--text-input-touch", "16px"],
  ["--text-input-touch--line-height", "24px"],
]);
const DESKTOP_SCALE_HOOK = "frontend/src/components/app/v3/useGlintUiScale.ts";
const SCRIPT_FILE = /\.(?:ts|tsx|js|mjs)$/;
const APP_SOURCE = /\.(?:css|ts|tsx|js|mjs)$/;
const DOCS_SOURCE = /\.(?:css|html|js|mjs|ts|tsx|json|md|svg)$/;
const ROLE_FAMILIES = ["text", "radius", "shadow", "control-height"];

export const APP_DIVERGENCE_ALLOWLIST = [
  { name: "--ring", reason: "Desktop 214 100% 75%, mobile 217 71% 24%. Decide focus-ring color in Phase 3." },
  { name: "--v3-selectable-border", reason: "Desktop-only consumer." },
  { name: "--color-v3-selectable-border", reason: "Desktop-only consumer." },
  { name: "--duration-*", reason: "Mobile-only motion tokens." },
  { name: "--ease-*", reason: "Mobile-only motion tokens." },
  { name: "--animate-glow", reason: "Desktop-only animation." },
  { name: "--animate-spin-slow", reason: "Desktop-only animation." },
  { name: "--animate-v3-float", reason: "Desktop-only animation." },
  { name: "--glint-ui-*", reason: "Desktop-only Glint UI scaling tokens." },
];

export const UNDEFINED_VAR_ALLOWLIST = [
  { name: "--font-geist-sans", reason: "Phase 3 catalog decides the font stacks" },
  { name: "--font-geist-mono", reason: "Phase 3 catalog decides the font stacks" },
];

const UNDEFINED_VAR_NAMES = new Set(UNDEFINED_VAR_ALLOWLIST.map(({ name }) => name));
const APP_RADIUS_SIZES = ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "pill"];
const TEXT_SIZES = ["xs", "sm", "base", "lg", "xl", "2xl", "3xl"];
const DESKTOP_TAILWIND_TOKENS = [
  "--spacing",
  ...[...TEXT_SIZES, "4xl", "5xl", "6xl", "7xl", "8xl", "9xl"].map((size) => "--text-" + size),
  ...["3xs", "2xs", "xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl"]
    .map((size) => "--container-" + size),
  "--radius-xs",
  "--radius-4xl",
];
const CSS_DECLARATION = /(?:^|(?<=[;{}]))\s*(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]*)/g;
const CSS_QUOTED_OR_ESCAPED = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]/.source;
const DOCS_SCALE_NAME = /--(?:radius-(?:xs|sm|md|lg|xl|2xl)|text-(?:2xs|xs|sm|md|base|lg|xl|2xl|3xl))/.source;
const CSS_NUMBER = /[+-]?(?:\d*\.\d+|\d+)/.source;
const LENGTH = new RegExp(`^(${CSS_NUMBER})(px|rem)$`);
const DESKTOP_BOX_FAMILIES = new Set(`
  w h size min-w min-h max-w max-h basis
  p px py pt pr pb pl ps pe m mx my mt mr mb ml ms me
  gap gap-x gap-y space-x space-y
  inset inset-x inset-y top right bottom left start end
  scroll-m scroll-mx scroll-my scroll-mt scroll-mr scroll-mb scroll-ml
  scroll-p scroll-px scroll-py scroll-pt scroll-pr scroll-pb scroll-pl indent
  rounded rounded-t rounded-r rounded-b rounded-l rounded-s rounded-e
  rounded-tl rounded-tr rounded-br rounded-bl rounded-ss rounded-se rounded-ee rounded-es
`.trim().split(/\s+/));
const DESKTOP_BOX_PROPERTY = /^(?:(?:(?:min|max)-)?(?:width|height)|(?:padding|margin|inset)(?:-[a-z-]+)?|(?:row-|column-)?gap|top|right|bottom|left|border(?:-[a-z-]+)?-radius)$/;
const DESKTOP_CSS_EXEMPTIONS = [
  { selector: /^:root$/, reason: "Root design tokens." },
  { selector: /^\.dark$/, reason: "Dark theme design tokens." },
  { selector: (value) => value.startsWith(DESKTOP_SCALE_SELECTOR), reason: "Pinned desktop scale and first-paint rules." },
  { selector: /^\[data-chat-workspace-controls\]/, reason: "Chat controls retain readable text and 44px hit areas." },
  { selector: /^\.chat-workspace\s+\[data-slot="chat-workspace-(?:agent-message|user-text|assistant-prose)"\]/, reason: "Chat conversation text stays at design size." },
  { selector: /\.markdown-content(?![\w-])/, reason: "Markdown renders only in chat." },
  { selector: /::-webkit-scrollbar(?:-[a-z-]+)?\b/, reason: "Scrollbar geometry stays at design size." },
  { atRule: /^@theme\b/, reason: "Tailwind theme token definitions." },
  { atRule: /^@(?:-webkit-)?keyframes\b/, reason: "Animation keyframes." },
  { atRule: mobileOnlyMedia, reason: "The desktop scale is 1 below 768px." },
];
const HIT_AREA_FAMILY = /(?:min-[hw]|[hw]|size)/.source;
const HIT_AREA_SPACING_UTILITY = new RegExp(`^!?(${HIT_AREA_FAMILY})-11!?[;,)]*$`);
const HSL_COMPONENTS = new RegExp(
  `^(${CSS_NUMBER}) (${CSS_NUMBER})% (${CSS_NUMBER})%(?: (${CSS_NUMBER})(%)?)?$`,
);

function collectSources(directory, repoRoot, extension, sources) {
  if (!existsSync(directory)) return;

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectSources(file, repoRoot, extension, sources);
    } else if (entry.isFile() && extension.test(entry.name)) {
      sources.set(path.relative(repoRoot, file).split(path.sep).join("/"), readFileSync(file, "utf8"));
    }
  }
}

function tailwindSourcePath(app) {
  return app + "/node_modules/" + TAILWIND_THEME;
}

export function readRepositorySources(repoRoot = defaultRepoRoot) {
  const sources = new Map();
  for (const app of APPS) {
    collectSources(path.join(repoRoot, app, "src"), repoRoot, APP_SOURCE, sources);
  }
  collectSources(path.join(repoRoot, DOCS_ROOT), repoRoot, DOCS_SOURCE, sources);
  const roleNamesFile = path.join(repoRoot, ROLE_NAMES);
  if (existsSync(roleNamesFile)) sources.set(ROLE_NAMES, readFileSync(roleNamesFile, "utf8"));
  for (const directory of SHARED_CSS_ROOTS) {
    collectSources(path.join(repoRoot, directory), repoRoot, /\.css$/, sources);
  }

  for (const app of APPS) {
    const requireFromApp = createRequire(path.resolve(repoRoot, app, "package.json"));
    let themeFile;
    try {
      themeFile = requireFromApp.resolve(TAILWIND_THEME);
    } catch {
      continue;
    }
    sources.set(tailwindSourcePath(app), readFileSync(themeFile, "utf8"));
  }
  return sources;
}

function withoutComments(source = "", file = "") {
  if (SCRIPT_FILE.test(file)) {
    const scriptText = /("(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|`(?:\\[\s\S]|[^`\\])*`|https?:\/\/[^\s"'<>\x60]+)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
    return source.replace(scriptText, (match, literal) => literal ?? match.replace(/[^\r\n]/g, " "));
  }
  if (/\.(?:html|md|svg)$/.test(file)) source = source.replace(/<!--[\s\S]*?-->/g, " ");
  return source.replace(/\/\*[\s\S]*?\*\//g, " ");
}

function normalize(value) {
  return value.trim().replace(/\s+/g, " ").replace(/\s*,\s*/g, ",").replace(/\(\s*/g, "(").replace(/\s*\)/g, ")");
}

function declarations(css) {
  const matches = css.matchAll(CSS_DECLARATION);
  return new Map([...matches].map(([, name, value]) => [name, normalize(value)]));
}

function* topLevelCss(css) {
  const pattern = new RegExp(`${CSS_QUOTED_OR_ESCAPED}|[{};()]`, "g");
  let start = 0;
  let bodyStart;
  let nested;
  let depth = 0;
  let parentheses = 0;
  for (const { 0: token, index } of css.matchAll(pattern)) {
    if (token === "(") parentheses++;
    if (token === ")") parentheses--;
    if (token === "{") {
      if (depth === 0) {
        bodyStart = index + 1;
        nested = false;
      } else {
        nested = true;
      }
      depth++;
    } else if (token === "}" && depth > 0) {
      depth--;
      if (depth === 0) {
        yield { header: css.slice(start, bodyStart - 1).trim(), bodyStart, end: index, nested };
        start = index + 1;
      }
    } else if (token === ";" && depth === 0 && parentheses === 0) {
      yield { header: css.slice(start, index).trim(), start };
      start = index + 1;
    }
  }
}

function* selectors(header) {
  const pattern = new RegExp(`${CSS_QUOTED_OR_ESCAPED}|[,()[\\]]`, "g");
  let start = 0;
  let depth = 0;
  for (const { 0: token, index } of header.matchAll(pattern)) {
    if (token === "(" || token === "[") depth++;
    if (token === ")" || token === "]") depth--;
    if (token === "," && depth === 0) {
      yield header.slice(start, index).trim();
      start = index + 1;
    }
  }
  yield header.slice(start).trim();
}

function tokenBlocks(css) {
  const blocks = new Map();
  for (const { header, bodyStart, end, nested } of topLevelCss(css)) {
    if (bodyStart === undefined || nested) continue;
    const name = normalize(header);
    const names = THEME_BLOCKS.includes(name)
      ? [name]
      : [...selectors(header)].filter((selector) => COLOR_BLOCKS.includes(selector));
    for (const selector of names) {
      blocks.set(selector, new Map([...(blocks.get(selector) ?? []), ...declarations(css.slice(bodyStart, end))]));
    }
  }
  return blocks;
}

function describe(value) {
  return value === undefined ? "missing" : JSON.stringify(value);
}

function readRoles(sources, file, errors) {
  const roles = declarations(withoutComments(sources.get(file)));
  if (roles.size === 0) {
    const reason = sources.has(file) ? "contains no role declarations" : "is missing from sources";
    errors.push(`Check 1: Role stylesheet ${file} ${reason}.`);
  }
  return roles;
}

function compareRoles(shared, docs, errors) {
  for (const name of new Set([...shared.keys(), ...docs.keys()])) {
    if (shared.get(name) !== docs.get(name)) {
      errors.push(
        `Check 1: ${name} in ${DOCS_ROLES} is ${describe(docs.get(name))}; ` +
        `${SHARED_ROLES} has ${describe(shared.get(name))}.`,
      );
    }
  }
}

function checkRoleNames(sources, shared, errors) {
  if (!sources.has(ROLE_NAMES)) {
    errors.push(`Check 1: ${ROLE_NAMES} is missing from sources.`);
    return;
  }
  const source = withoutComments(sources.get(ROLE_NAMES), ROLE_NAMES);
  for (const family of ROLE_FAMILIES) {
    const arrayName = "ROLE_" + family.toUpperCase().replaceAll("-", "_");
    const arrayPattern = new RegExp(String.raw`\bexport\s+const\s+${arrayName}\s*=\s*\[([^\]]*)\]\s+as\s+const\b`);
    const items = source.match(arrayPattern)?.[1].trim().replace(/,$/, "").split(",");
    const names = items?.map((item) => item.trim().match(/^(['"])([a-z0-9-]+)\1$/)?.[2]);
    if (!names || names.includes(undefined)) {
      errors.push(`Check 1: ${arrayName} in ${ROLE_NAMES} must be a literal array of role names.`);
      continue;
    }
    const prefix = "--" + family + "-";
    const cssNames = new Set([...shared.keys()].filter((name) =>
      name.startsWith(prefix) && !name.slice(prefix.length).includes("--"),
    ));
    const tsNames = new Set(names.map((name) => prefix + name));
    for (const name of new Set([...cssNames, ...tsNames])) {
      if (cssNames.has(name) !== tsNames.has(name)) {
        errors.push(`Check 1: ${name} must appear in both ${arrayName} in ${ROLE_NAMES} and ${SHARED_ROLES}.`);
      }
    }
  }
}

function intentionallyDiverges(name) {
  return APP_DIVERGENCE_ALLOWLIST.some(({ name: allowed }) =>
    allowed.endsWith("*") ? name.startsWith(allowed.slice(0, -1)) : name === allowed,
  );
}

function compareApps([frontend, mobile], errors) {
  for (const selector of [...COLOR_BLOCKS, ...THEME_BLOCKS]) {
    const desktop = frontend.blocks.get(selector) ?? new Map();
    const phone = mobile.blocks.get(selector) ?? new Map();
    for (const name of new Set([...desktop.keys(), ...phone.keys()])) {
      if (desktop.get(name) !== phone.get(name) && !intentionallyDiverges(name)) {
        errors.push(
          `Check 2: ${name} in ${selector} of ${frontend.file} is ${describe(desktop.get(name))}; ` +
          `${mobile.file} has ${describe(phone.get(name))}.`,
        );
      }
    }
  }
}

function isDesktopScopeRole(name) {
  return /^--text-(?:(?!--)[\w-])+(?:--line-height)?$/.test(name) ||
    name.startsWith("--radius-") ||
    /^--control-height-(?:sm|md|touch)$/.test(name);
}

function desktopScaleBlocks(css) {
  return [...topLevelCss(css)].filter(({ header, bodyStart, nested }) =>
    header === DESKTOP_SCALE_SELECTOR && bodyStart !== undefined && !nested,
  );
}

function cssBlocks(css, selector, parent = { bodyStart: 0, end: css.length }) {
  const blocks = [];
  for (const { header, bodyStart, end, nested } of topLevelCss(css.slice(parent.bodyStart, parent.end))) {
    if (bodyStart === undefined || normalizeFirstPaintCss(header) !== normalizeFirstPaintCss(selector)) continue;
    blocks.push({ bodyStart: parent.bodyStart + bodyStart, end: parent.bodyStart + end, nested });
  }
  return blocks;
}

function* nestedCssDeclarations(css) {
  const pattern = new RegExp(`${CSS_QUOTED_OR_ESCAPED}|[{};()[\\]]`, "g");
  const blocks = [];
  let start = 0;
  let depth = 0;
  for (const { 0: token, index } of css.matchAll(pattern)) {
    if (token === "(" || token === "[") depth++;
    if (token === ")" || token === "]") depth--;
    if (depth !== 0) continue;

    if (token === "{") {
      blocks.push(css.slice(start, index).trim());
    } else if (token === ";" || token === "}") {
      const declaration = css.slice(start, index).trim().match(/^([a-z][a-z-]*)\s*:\s*([\s\S]+)$/i);
      if (declaration && blocks.some((header) => !header.startsWith("@"))) {
        const [, property, value] = declaration;
        yield { context: [...blocks], property: property.toLowerCase(), value };
      }
      if (token === "}") blocks.pop();
    } else {
      continue;
    }
    start = index + 1;
  }
}

function desktopCoarseScaleBlocks(css) {
  return cssBlocks(css, DESKTOP_COARSE_MEDIA).flatMap((media) =>
    cssBlocks(css, DESKTOP_SCALE_SELECTOR, media).filter(({ nested }) => !nested),
  );
}

// CSS lengths retain separate coefficients so equal values at 16px/rem cannot hide unit drift.
function multiply(value, factor) {
  return typeof value === "number" ? value * factor : value.map((term) => term * factor);
}

function calculate(left, operator, right) {
  const leftIsNumber = typeof left === "number";
  const rightIsNumber = typeof right === "number";
  switch (operator) {
    case "*":
      if (leftIsNumber) return multiply(right, left);
      if (rightIsNumber) return multiply(left, right);
      break;
    case "/":
      if (rightIsNumber && right !== 0) return multiply(left, 1 / right);
      break;
    case "+":
    case "-": {
      const sign = operator === "+" ? 1 : -1;
      if (leftIsNumber && rightIsNumber) return left + sign * right;
      if (!leftIsNumber && !rightIsNumber) return left.map((term, index) => term + sign * right[index]);
      break;
    }
  }
  return undefined;
}

const CALC_TOKEN = new RegExp(String.raw`\s+[+-]\s+|\s*(calc\(|[()*/]|${CSS_NUMBER}(?:px|rem)?)`, "y");
const CALC_PRECEDENCE = { "+": 1, "-": 1, "*": 2, "/": 2 };

function evaluateLength(expression) {
  const tokens = [];
  CALC_TOKEN.lastIndex = 0;
  while (CALC_TOKEN.lastIndex < expression.length) {
    const token = CALC_TOKEN.exec(expression);
    if (!token) return undefined;
    tokens.push(token[0].trim());
  }

  let cursor = 0;
  function term() {
    const token = tokens[cursor++];
    if (token === "(" || token === "calc(") {
      const value = sum();
      return tokens[cursor++] === ")" ? value : undefined;
    }
    const length = token?.match(LENGTH);
    if (length) return length[2] === "px" ? [Number(length[1]), 0] : [0, Number(length[1])];
    return token === undefined || !Number.isFinite(Number(token)) ? undefined : Number(token);
  }

  function sum(minimumPrecedence = 1) {
    let left = term();
    while (left !== undefined) {
      const operator = tokens[cursor];
      const precedence = CALC_PRECEDENCE[operator] ?? 0;
      if (precedence < minimumPrecedence) break;
      cursor++;
      const right = sum(precedence + 1);
      left = right === undefined ? undefined : calculate(left, operator, right);
    }
    return left;
  }

  const result = sum();
  return cursor === tokens.length && Array.isArray(result) && result.every(Number.isFinite) ? result : undefined;
}

function isScaledLength(value, base, radius, scaleVar) {
  const scale = `var(${scaleVar})`;
  const radiusVar = "var(--radius)";
  const vars = [...value.matchAll(/\bvar\([^()]*\)/g)].map(([reference]) => reference);
  if (vars.filter((reference) => reference === scale).length !== 1) return false;
  if (vars.some((reference) => reference !== scale && !(reference === radiusVar && base.includes(radiusVar)))) {
    return false;
  }

  const resolveRadius = (expression) => expression.replaceAll(radiusVar, () => radius ?? "");
  const expected = evaluateLength(resolveRadius(base));
  return expected !== undefined && [0.5, 0.75].every((factor) => {
    const actual = evaluateLength(resolveRadius(value.replace(scale, String(factor))));
    return actual?.every((term, index) => Math.abs(term - expected[index] * factor) < 1e-10);
  });
}

function checkDesktopScope(frontend, shared, errors) {
  const location = `${DESKTOP_SCALE_SELECTOR} of ${frontend.file}`;
  const scaleBlocks = desktopScaleBlocks(frontend.css);
  if (scaleBlocks.length !== 1) {
    errors.push(`Check 3: Expected one top-level ${location}; found ${scaleBlocks.length}.`);
    return;
  }
  const [{ bodyStart, end }] = scaleBlocks;
  const scope = new Map();
  for (const [, name, value] of frontend.css.slice(bodyStart, end).matchAll(CSS_DECLARATION)) {
    if (scope.has(name)) errors.push(`Check 3: Duplicate ${name} in ${location}.`);
    scope.set(name, normalize(value));
  }
  const fallback = `var(${DESKTOP_VIEWPORT_SCALE_VAR},1)`;
  if (scope.get(DESKTOP_SCALE_VAR) !== fallback) {
    errors.push(`Check 3: ${DESKTOP_SCALE_VAR} in ${location} must be ${fallback}.`);
  }
  for (const [name, value] of DESKTOP_FLOOR_VARS) {
    if (scope.get(name) !== normalize(value)) {
      errors.push(`Check 3: ${name} in ${location} must be ${value}.`);
    }
  }

  const tailwind = declarations(frontend.tailwind ?? "");
  const appTheme = frontend.blocks.get("@theme");
  const expected = new Map(DESKTOP_TAILWIND_TOKENS.map((name) => [name, tailwind.get(name)]));
  for (const size of APP_RADIUS_SIZES.filter((size) => size !== "xs")) {
    const name = "--radius-" + size;
    expected.set(name, appTheme?.get(name));
  }
  for (const [name, base] of shared) {
    if (isDesktopScopeRole(name)) expected.set(name, base);
  }

  const radius = frontend.blocks.get(":root")?.get("--radius");
  for (const [name, base] of expected) {
    const actual = scope.get(name);
    const scaleVar = name.startsWith("--text-") ? DESKTOP_BODY_SCALE_VAR
      : name === "--control-height-touch" ? DESKTOP_TOUCH_SCALE_VAR
      : DESKTOP_SCALE_VAR;
    if (actual === undefined) {
      errors.push(`Check 3: Missing ${name} in ${location}.`);
    } else if (base === undefined) {
      errors.push(`Check 3: Missing source value for ${name} in ${location}.`);
    } else if (!isScaledLength(actual, base, radius, scaleVar)) {
      errors.push(`Check 3: ${name} in ${location} is ${describe(actual)}; it must scale ${base} by ${scaleVar} without changing units.`);
    }
  }
  for (const name of scope.keys()) {
    if (name !== DESKTOP_SCALE_VAR && !DESKTOP_FLOOR_VARS.has(name) && !expected.has(name)) {
      errors.push(`Check 3: Extra ${name} in ${location}.`);
    }
  }
}

function normalizeFirstPaintCss(css) {
  return normalize(css).replace(/\s*([{}:;])\s*/g, "$1").replace(/;(?=}|$)/g, "");
}

function checkDesktopFirstPaint(frontend, errors) {
  const { css, file } = frontend;
  const root = cssBlocks(css, ":root").find((block) =>
    !block.nested && cssDeclarationIndex(css, block, DESKTOP_VIEWPORT_SCALE_VAR) !== -1,
  );
  if (!root || declarations(css.slice(root.bodyStart, root.end)).get(DESKTOP_VIEWPORT_SCALE_VAR) !== "1") {
    errors.push(`Check 3: :root ${DESKTOP_VIEWPORT_SCALE_VAR} in ${file} must be 1.`);
  }

  const [scaleBlock] = desktopScaleBlocks(css);
  const coarseValues = [...DESKTOP_COARSE_VALUES].map(([name, value]) => `${name}: ${value};`).join(" ");
  for (const [header, body] of [
    [
      DESKTOP_VIEWPORT_GUARD,
      `${DESKTOP_VIEWPORT_MEDIA} { :root { ${DESKTOP_VIEWPORT_SCALE_VAR}: clamp(0.765, calc(100vw / 1600px), 0.99); } }`,
    ],
    [
      `${DESKTOP_SCALE_SELECTOR} body`,
      `font-size: calc(1rem * var(${DESKTOP_BODY_SCALE_VAR}));`,
    ],
    [
      DESKTOP_COARSE_MEDIA,
      `${DESKTOP_SCALE_SELECTOR} { ${coarseValues} }`,
    ],
  ]) {
    const matches = cssBlocks(css, header);
    const [match] = matches;
    const actual = match ? css.slice(match.bodyStart, match.end) : "";
    if (matches.length !== 1 || normalizeFirstPaintCss(actual) !== normalizeFirstPaintCss(body)) {
      errors.push(`Check 3: Expected one top-level ${header} in ${file} with only ${body}`);
    } else if (header === DESKTOP_VIEWPORT_GUARD && root && root.bodyStart > match.bodyStart) {
      errors.push(`Check 3: The top-level :root ${DESKTOP_VIEWPORT_SCALE_VAR} fallback must precede the top-level ${header} in ${file}.`);
    } else if (header === DESKTOP_COARSE_MEDIA && scaleBlock && match.bodyStart <= scaleBlock.end) {
      errors.push(`Check 3: ${header} must follow the top-level ${DESKTOP_SCALE_SELECTOR} in ${file}.`);
    }
  }
}

function cssDeclarationIndex(css, block, variable) {
  if (!block) return -1;

  const body = css.slice(block.bodyStart, block.end);
  const declaration = new RegExp(String.raw`^${variable}\s*:`);
  // Include a final declaration even when it omits the optional semicolon.
  for (const { header, start, bodyStart } of topLevelCss(body + ";")) {
    if (bodyStart === undefined && declaration.test(header)) {
      return block.bodyStart + body.indexOf(variable, start);
    }
  }
  return -1;
}

function scaleUsage(variable, allowStyleRead = false) {
  const styleRead = allowStyleRead
    ? String.raw`(?<![\w$])getPropertyValue\s*\(\s*(["'\x60])${variable}\1\s*(?:,\s*)?\)|`
    : "";
  return new RegExp(
    String.raw`(?<![\w-])var\(\s*${variable}(?=\s*[,)])|` + styleRead +
    String.raw`(?<other>${variable})(?![-\w\p{L}])`,
    "gu",
  );
}

function checkScaleWriters(frontend, sources, errors) {
  const { css } = frontend;
  const [scaleBlock] = desktopScaleBlocks(css);
  const [coarseScaleBlock] = desktopCoarseScaleBlocks(css);
  const viewportDefault = cssBlocks(css, ":root")
    .filter(({ nested }) => !nested)
    .map((block) => cssDeclarationIndex(css, block, DESKTOP_VIEWPORT_SCALE_VAR))
    .find((index) => index !== -1);
  const viewportOverride = cssBlocks(css, DESKTOP_VIEWPORT_GUARD)
    .flatMap((guard) => cssBlocks(css, DESKTOP_VIEWPORT_MEDIA, guard))
    .flatMap((media) => cssBlocks(css, ":root", media))
    .find(({ nested }) => !nested);
  const rules = [
    {
      variable: DESKTOP_SCALE_VAR,
      usage: scaleUsage(DESKTOP_SCALE_VAR, true),
      indices: [cssDeclarationIndex(css, scaleBlock, DESKTOP_SCALE_VAR)],
      location: "its root hook or desktop scale block",
    },
    {
      variable: DESKTOP_VIEWPORT_SCALE_VAR,
      usage: scaleUsage(DESKTOP_VIEWPORT_SCALE_VAR),
      indices: [viewportDefault, cssDeclarationIndex(css, viewportOverride, DESKTOP_VIEWPORT_SCALE_VAR)],
      location: "its :root default or viewport guard",
    },
  ];
  for (const variable of DESKTOP_FLOOR_VARS.keys()) {
    const indices = [cssDeclarationIndex(css, scaleBlock, variable)];
    const touchScale = variable === DESKTOP_TOUCH_SCALE_VAR;
    if (touchScale) indices.push(cssDeclarationIndex(css, coarseScaleBlock, variable));
    rules.push({
      variable,
      usage: scaleUsage(variable, true),
      indices,
      location: touchScale ? `the desktop scale block or ${DESKTOP_COARSE_MEDIA} rule` : "the desktop scale block",
    });
  }
  for (const [file, source] of sources) {
    const appSource = APPS.some((app) => file.startsWith(app + "/src/"));
    const sharedCss = file.endsWith(".css") && SHARED_CSS_ROOTS.some((root) => file.startsWith(root + "/"));
    if (!appSource && !sharedCss) continue;
    if (file.startsWith("mobile/src/")) {
      const scaleReference = source.match(/--(?:glint-ui-[\w-]*|v3-ui-scale)/);
      if (scaleReference) {
        errors.push(`Check 3: ${scaleReference[0]} is forbidden in mobile source ${file}.`);
      }
    }
    if (source.includes("glint-ui-scale-scope")) {
      errors.push(`Check 3: Retired glint-ui-scale-scope found in ${file}.`);
    }
    if (!rules.some(({ variable }) => source.includes(variable))) continue;

    const text = file === frontend.file ? css : withoutComments(source, file);
    for (const { variable, usage, indices, location } of rules) {
      if (variable === DESKTOP_SCALE_VAR && file === DESKTOP_SCALE_HOOK) continue;
      for (const { groups, index } of text.matchAll(usage)) {
        if (!groups.other || (file === frontend.file && indices.includes(index))) continue;
        errors.push(`Check 3: ${variable} written outside ${location} in ${file}.`);
        break;
      }
    }
  }
}

function desktopUtility(token) {
  let utilityStart = 0;
  let modifierStart;
  let pseudoElement = false;
  let depth = 0;
  const delimiters = new RegExp(String.raw`${CSS_QUOTED_OR_ESCAPED}|[[\]():/]`, "g");
  for (const { 0: character, index } of token.matchAll(delimiters)) {
    if (character === "[" || character === "(") depth++;
    if ((character === "]" || character === ")") && depth > 0) depth--;
    if (depth !== 0) continue;
    if (character === "/") modifierStart ??= index;
    if (character !== ":") continue;
    const variant = token.slice(utilityStart, index);
    if (variant === "before" || variant === "after") pseudoElement = true;
    utilityStart = index + 1;
    modifierStart = undefined;
  }
  if (depth !== 0) return undefined;

  const base = token.slice(utilityStart, modifierStart);
  const modifier = modifierStart === undefined ? undefined : token.slice(modifierStart).match(/^\/\[([\s\S]+)\]!?[;,)]*$/)?.[1];
  const arbitrary = base.match(/^!?-?([\w-]+)-\[(.+)\]!?[;,)]*$/);
  if (arbitrary) return { family: arbitrary[1], value: arbitrary[2], modifier, pseudoElement };
  if (modifier !== undefined && /^!?text-(?:[\w-]+|\(.+\))$/.test(base)) {
    return { family: "text", value: "", modifier, pseudoElement };
  }

  const spacing = token.slice(utilityStart).match(HIT_AREA_SPACING_UTILITY);
  if (pseudoElement && spacing) {
    // Tailwind spacing step 11 is 2.75rem (44px at the default root size).
    return { family: spacing[1], value: "2.75rem", pseudoElement };
  }
}

function* desktopUtilityLists(source, file, script) {
  if (file.endsWith(".css")) {
    for (const [, list] of source.matchAll(/@apply\s+([^;{}]+)/g)) yield list;
    for (const [literal] of source.matchAll(new RegExp(CSS_QUOTED_OR_ESCAPED, "g"))) {
      if (!literal.startsWith("\\")) yield literal.slice(1, -1);
    }
    return;
  }

  function visit(node) {
    if (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) lists.push(node.text);
    ts.forEachChild(node, visit);
  }
  const lists = [];
  visit(script);
  yield* lists;
}

function checkDesktopIconSizes(script, file, errors) {
  function visit(node) {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === "size" &&
        node.initializer && ts.isJsxExpression(node.initializer)) {
      let expression = node.initializer.expression;
      while (expression && ts.isParenthesizedExpression(expression)) expression = expression.expression;
      if (expression && ts.isNumericLiteral(expression)) {
        errors.push(`Check 3: Fixed ${node.getText(script)} in ${file} must use a class with ${DESKTOP_SCALE_VAR}.`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(script);
}

function checkDesktopUtilities(sources, errors) {
  const textFamilies = new Set(["text", "leading", "tracking"]);
  const sizeFamilies = new Set(["h", "w", "size", "min-h", "min-w"]);
  const wrongTextScale = /--glint-ui-(?:touch-)?scale(?![-\w])/;
  const wrongBoxScale = /--glint-ui-(?:text|touch)-scale(?![-\w])/;
  const retiredScale = /--v3-ui-scale(?![-\w])/;
  const hitLength = /(?<![a-z\d.])(?:0*44(?:\.0+)?px|0*2\.750*rem)(?![a-z\d.])/i;
  const scaledHitLength = /^calc\((?:44px|2\.75rem)\*var\(--glint-ui-touch-scale,1\)\)$/;
  const typeHint = /[a-z-]+:/.source;
  const leadingTypeHint = new RegExp(`^${typeHint}`, "i");
  const fixedLengthCandidate = `(?:${typeHint})?${CSS_NUMBER}(?:px|rem)\\]`;
  const slashLength = String.raw`(?:${typeHint})?((?:\s*(?:calc)?\()*)\s*${CSS_NUMBER}(?:e[+-]?\d+)?(?:px|rem)((?:\s*\))*)\s*`;
  const fixedSlashLength = new RegExp(`^${slashLength}$`, "i");
  // Keep whitespace inside a fixed slash modifier with its utility token.
  const utilityTokens = new RegExp(String.raw`\S*?/\[${slashLength}\]\S*|\S+`, "gi");
  const scaleCandidate = String.raw`[^\]\r\n]*--glint-ui-(?:(?:text|touch)-)?scale(?![-\w])`;
  const candidate = new RegExp(
    `(?:${[...textFamilies, ...DESKTOP_BOX_FAMILIES].join("|")})-\\[(?:${fixedLengthCandidate}|${scaleCandidate})|` +
    `/\\[(?:${slashLength}\\]|${scaleCandidate})|` +
    `${HIT_AREA_FAMILY}-\\[[^\\]\\r\\n]*${hitLength.source}|:!?${HIT_AREA_FAMILY}-11(?![\\w.-])`,
    "i",
  );
  for (const [file, source] of sources) {
    if (!file.startsWith("frontend/src/") || /(?:^|\/)__tests__\/|\.(?:test|spec)\.[^.]+$/.test(file)) continue;
    if (retiredScale.test(source) && retiredScale.test(withoutComments(source, file))) {
      errors.push(`Check 3: --v3-ui-scale is retired in ${file}.`);
    }
    const css = file.endsWith(".css");
    const hasUtility = candidate.test(source);
    const hasJsxSize = /\.(?:jsx|tsx)$/.test(file) && /\bsize\s*=\s*\{/.test(source);
    if (!hasUtility && !hasJsxSize) continue;
    const script = css ? undefined : ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    if (hasJsxSize) checkDesktopIconSizes(script, file, errors);
    if (!hasUtility) continue;
    for (const list of desktopUtilityLists(css ? withoutComments(source) : source, file, script)) {
      for (const [token] of list.matchAll(utilityTokens)) {
        if (!candidate.test(token)) continue;
        const utility = desktopUtility(token);
        if (!utility) continue;
        const { family, value, modifier = "", pseudoElement } = utility;
        const unhinted = value.replace(leadingTypeHint, "");
        if (textFamilies.has(family)) {
          if (wrongTextScale.test(value) || wrongTextScale.test(modifier)) {
            errors.push(`Check 3: ${token} in ${file} must use ${DESKTOP_BODY_SCALE_VAR} for text.`);
          }
          const slash = family === "text" && modifier.match(fixedSlashLength);
          const fixedLineHeight = slash && slash[1].split("(").length === slash[2].split(")").length;
          if ((family !== "tracking" && LENGTH.test(unhinted)) || fixedLineHeight) {
            errors.push(`Check 3: Fixed ${token} in ${file} must use ${DESKTOP_BODY_SCALE_VAR}.`);
          }
        }
        if (pseudoElement && sizeFamilies.has(family)) {
          const length = value.replace(/_/g, "");
          if (hitLength.test(length)) {
            if (!scaledHitLength.test(length)) {
              errors.push(`Check 3: 44px hit area ${token} in ${file} must use ${DESKTOP_TOUCH_SCALE_VAR}.`);
            }
            continue;
          }
        }
        if (!DESKTOP_BOX_FAMILIES.has(family)) continue;
        if (wrongBoxScale.test(value)) {
          errors.push(`Check 3: ${token} in ${file} must use ${DESKTOP_SCALE_VAR} for box dimensions.`);
        }
        if (Math.abs(lengthInPixels(unhinted.toLowerCase())) >= 3) {
          errors.push(`Check 3: Fixed ${token} in ${file} must use ${DESKTOP_SCALE_VAR}.`);
        }
      }
    }
  }
}

function mobileOnlyMedia(header) {
  if (!/^@media\s/i.test(header)) return false;
  return [...selectors(header.replace(/^@media\s+/i, ""))].every((query) => {
    if (/^not\b|\bor\b/i.test(query)) return false;
    return query.split(/\s+and\s+/i).some((term) => {
      const limit = term.match(/^\(\s*max-width\s*:\s*([^()\s]+)\s*\)$/i)?.[1];
      return lengthInPixels(limit?.toLowerCase()) < 768;
    });
  });
}

function matchesCssExemption(pattern, value) {
  return typeof pattern === "function" ? pattern(value) : pattern.test(value);
}

function* cssValueTerms(value) {
  const pattern = new RegExp(`${CSS_QUOTED_OR_ESCAPED}|[()\\s/]`, "g");
  let start = 0;
  let parentheses = 0;
  for (const { 0: token, index } of value.matchAll(pattern)) {
    if (token === "(") parentheses++;
    if (token === ")") parentheses--;
    if (parentheses === 0 && /^[\s/]$/.test(token)) {
      if (start < index) yield value.slice(start, index);
      start = index + 1;
    }
  }
  if (start < value.length) yield value.slice(start);
}

function checkDesktopCssLengths({ css, file }, errors) {
  for (const { context, property, value } of nestedCssDeclarations(css)) {
    const plainValue = value.replace(/\s*!\s*important\s*$/i, "").trim().toLowerCase();
    const text = property === "font-size" || property === "line-height";
    const fixed = text ? LENGTH.test(plainValue) :
      DESKTOP_BOX_PROPERTY.test(property) && [...cssValueTerms(plainValue)].some((term) =>
        Math.abs(lengthInPixels(term)) >= 3,
      );
    if (!fixed) continue;

    const exempt = context.some((header) => header.startsWith("@")
      ? DESKTOP_CSS_EXEMPTIONS.some(({ atRule }) => atRule && matchesCssExemption(atRule, header))
      : [...selectors(header)].every((selector) => DESKTOP_CSS_EXEMPTIONS.some((entry) =>
        entry.selector && matchesCssExemption(entry.selector, selector),
      )),
    );
    if (exempt) continue;

    const scale = text ? DESKTOP_BODY_SCALE_VAR : DESKTOP_SCALE_VAR;
    const location = context.map((header) => header.replace(/\s+/g, " ")).join(" > ");
    errors.push(`Check 3: Fixed ${property}: ${value} in ${location} in ${file} must use ${scale}.`);
  }
}

function checkBackground(apps, errors) {
  for (const { file, blocks } of apps) {
    for (const [selector, expected] of [[":root", "220 20% 97%"], [".dark", "220 15% 15%"]]) {
      if (blocks.get(selector)?.get("--v3-bg") !== expected) {
        errors.push(`Check 4: --v3-bg in ${selector} of ${file} must be ${expected}.`);
      }
    }
  }
}

function checkDocsReferences(docsSources, errors) {
  const definitions = new Set(docsSources
    .filter(([file]) => path.posix.dirname(file) === DOCS_ROOT + "/tokens" && file.endsWith(".css"))
    .flatMap(([, css]) => [...declarations(css).keys()]));
  const scaleName = new RegExp(`^${DOCS_SCALE_NAME}$`);
  const roleOrScale = new RegExp(String.raw`\bvar\(\s*(--(?:${ROLE_FAMILIES.join("|")})-[A-Za-z0-9_-]+)\s*([,)])`, "g");
  for (const [file, source] of docsSources) {
    const uses = file === DOCS_SPACING || file === DOCS_TYPOGRAPHY
      ? source.replace(CSS_DECLARATION, (declaration, name) => scaleName.test(name) ? "" : declaration)
      : source;
    for (const [, name, end] of uses.matchAll(roleOrScale)) {
      if (scaleName.test(name)) {
        errors.push(`Check 5: ${name} in ${file} references a scale token. Use a role token.`);
      }
      if (end === ")" && !definitions.has(name)) {
        errors.push(`Check 5: ${name} in ${file} references an undefined docs role or scale token without a fallback.`);
      }
    }
  }
}

function lengthInPixels(value) {
  const parts = value?.match(LENGTH);
  if (!parts) return undefined;
  return Number(parts[1]) * (parts[2] === "rem" ? 16 : 1);
}

function appRadiusInPixels(value, rootRadius) {
  const resolved = value?.replace(/\bvar\(--radius\)/g, rootRadius ?? "");
  const difference = resolved?.match(/^calc\((.+?)\s+-\s+(.+)\)$/);
  if (!difference) return lengthInPixels(resolved);

  const left = lengthInPixels(difference[1]);
  const right = lengthInPixels(difference[2]);
  return left === undefined || right === undefined ? undefined : left - right;
}

function compareScale(name, docsValue, docsFile, appPixels, appFile, errors) {
  if (!Number.isFinite(appPixels)) {
    errors.push(`Check 6: ${name} in ${appFile} could not be resolved to px.`);
  } else if (!docsValue?.endsWith("px") || lengthInPixels(docsValue) !== appPixels) {
    errors.push(
      `Check 6: ${name} in ${docsFile} is ${describe(docsValue)}; ${appFile} resolves to ${appPixels}px.`,
    );
  }
}

function checkScale(apps, sources, errors) {
  const spacing = declarations(withoutComments(sources.get(DOCS_SPACING)));
  const typography = declarations(withoutComments(sources.get(DOCS_TYPOGRAPHY)));
  for (const { file, blocks, css, tailwind } of apps) {
    if (!tailwind) {
      errors.push(
        `Check 6: --radius-xs and --text-xs…--text-3xl require ${TAILWIND_THEME}, which could not be resolved for ${file}.`,
      );
      continue;
    }
    const radius = blocks.get(":root")?.get("--radius");
    const theme = declarations(tailwind);
    for (const { header, bodyStart, end, nested } of topLevelCss(css)) {
      if (bodyStart === undefined || nested || !/^@theme(?:\s|$)/.test(header)) continue;
      for (const [name, value] of declarations(css.slice(bodyStart, end))) theme.set(name, value);
    }
    for (const size of APP_RADIUS_SIZES) {
      const name = "--radius-" + size;
      compareScale(name, spacing.get(name), DOCS_SPACING, appRadiusInPixels(theme.get(name), radius), file, errors);
    }
    for (const size of TEXT_SIZES) {
      const name = "--text-" + size;
      compareScale(name, typography.get(name), DOCS_TYPOGRAPHY, lengthInPixels(theme.get(name)), file, errors);
    }
  }
}

function normalizeHsl(value) {
  if (value === undefined) return undefined;
  const components = value.replace(/^hsla?\((.*)\)$/i, "$1").replace(/\s*[,/]\s*/g, " ").trim();
  const parts = components.match(HSL_COMPONENTS);
  if (!parts) return undefined;
  const [, hue, saturation, lightness, alpha = "1", percent] = parts;
  return [Number(hue), Number(saturation), Number(lightness), Number(alpha) / (percent ? 100 : 1)].join(" ");
}

function appColor(name, palette, theme) {
  if (!name.startsWith("--color-")) return palette.get(name);
  const alias = theme?.get(name)?.match(/^hsl\(var\((--[A-Za-z0-9_-]+)\)\s*(?:\/\s*([^()]+))?\)$/);
  const base = alias && palette.get(alias[1]);
  return base ? base + " / " + (alias[2] ?? "1").trim() : undefined;
}

function checkColors(frontend, sources, errors) {
  const source = sources.get(DOCS_COLOR_SOURCES);
  if (source === undefined) {
    errors.push(`Check 7: ${DOCS_COLOR_SOURCES} is missing from sources.`);
    return;
  }

  let colorSources;
  try {
    colorSources = JSON.parse(source);
  } catch {
    errors.push(`Check 7: ${DOCS_COLOR_SOURCES} contains invalid JSON.`);
    return;
  }
  const { root, dark, docsOnly, docsOnlyDark } = colorSources ?? {};
  const hasMappings = [root, dark].every((mapping) =>
    mapping && typeof mapping === "object" && !Array.isArray(mapping) &&
    Object.values(mapping).every((name) => typeof name === "string"),
  );
  const hasProposals = [docsOnly, docsOnlyDark].every((list) =>
    Array.isArray(list) && list.every((entry) => typeof entry?.name === "string"),
  );
  if (!hasMappings || !hasProposals) {
    errors.push(`Check 7: ${DOCS_COLOR_SOURCES} requires root and dark mappings and docsOnly and docsOnlyDark lists.`);
    return;
  }

  const docs = tokenBlocks(withoutComments(sources.get(DOCS_COLORS)));
  for (const [selector, mapping, docsOnlyColors] of [
    [":root", root, docsOnly],
    [".dark", dark, docsOnlyDark],
  ]) {
    const docsPalette = docs.get(selector) ?? new Map();
    const appPalette = frontend.blocks.get(selector) ?? new Map();
    for (const [name, appName] of Object.entries(mapping)) {
      const actual = docsPalette.get(name);
      if (actual !== undefined && !/^hsla?\(/i.test(actual.trim())) {
        errors.push(`Check 7: ${name} in ${selector} of ${DOCS_COLORS} must use hsl() or hsla(); found ${describe(actual)}.`);
        continue;
      }
      const expected = appColor(appName, appPalette, frontend.blocks.get(THEME_BLOCK));
      const normalized = normalizeHsl(actual);
      if (normalized === undefined || normalized !== normalizeHsl(expected)) {
        errors.push(
          `Check 7: ${name} in ${selector} of ${DOCS_COLORS} is ${describe(actual)}; ` +
          `${appName} in ${frontend.file} resolves to ${describe(expected)}.`,
        );
      }
    }
    const proposals = new Set(docsOnlyColors.map(({ name }) => name));
    for (const name of docsPalette.keys()) {
      if (!Object.hasOwn(mapping, name) && !proposals.has(name)) {
        errors.push(`Check 7: ${name} in ${selector} of ${DOCS_COLORS} has no entry in ${DOCS_COLOR_SOURCES}.`);
      }
    }
  }
}

function isCssProperties(type) {
  return type && ts.isTypeReferenceNode(type) && /^(?:React\.)?CSSProperties$/.test(type.typeName.getText());
}

function isStyleObject(object) {
  let expression = object;
  while (ts.isParenthesizedExpression(expression.parent)) expression = expression.parent;
  const { parent } = expression;
  return (ts.isAsExpression(parent) && isCssProperties(parent.type)) ||
    (ts.isVariableDeclaration(parent) && isCssProperties(parent.type)) ||
    (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent) && parent.parent.name.getText() === "style");
}

function runtimeDefinitions(source, file) {
  const names = new Set();
  if (!/["']--/.test(source)) return names;

  // Parse script syntax so data keys and type members cannot stand in for CSS setters.
  const script = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const fonts = new Set();
  for (const statement of script.statements) {
    if (!ts.isImportDeclaration(statement) || !/^next\/font\/(?:local|google)$/.test(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) fonts.add(clause.name.text);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const binding of clause.namedBindings.elements) {
        if (!binding.isTypeOnly) fonts.add(binding.name.text);
      }
    }
  }

  function record(node) {
    if (node && ts.isStringLiteral(node) && /^--[A-Za-z0-9_-]+$/.test(node.text)) names.add(node.text);
  }

  function visit(node) {
    if (ts.isObjectLiteralExpression(node) && isStyleObject(node)) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) record(property.name);
      }
    }
    if (ts.isCallExpression(node)) {
      const { expression, arguments: [first] } = node;
      const callee = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
      if (ts.isIdentifier(callee) && callee.text === "setProperty") record(first);
      if (ts.isIdentifier(expression) && fonts.has(expression.text) && first && ts.isObjectLiteralExpression(first)) {
        for (const property of first.properties) {
          if (ts.isPropertyAssignment(property) && property.name.getText().replace(/^['"]|['"]$/g, "") === "variable") {
            record(property.initializer);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(script);
  return names;
}

function checkUndefinedVariables(sources, apps, errors) {
  const sharedDefinitions = new Set();
  for (const [file, source] of sources) {
    if (file.endsWith(".css") && SHARED_CSS_ROOTS.some((directory) => file.startsWith(directory + "/"))) {
      for (const name of declarations(withoutComments(source)).keys()) sharedDefinitions.add(name);
    }
  }

  for (const { app, tailwind } of apps) {
    const definitions = new Set([...sharedDefinitions, ...declarations(tailwind ?? "").keys()]);
    const appSources = [];
    for (const [file, source] of sources) {
      if (!file.startsWith(app + "/src/") || !APP_SOURCE.test(file)) continue;
      const css = file.endsWith(".css");
      const text = withoutComments(source, file);
      appSources.push([file, text]);
      const names = css ? declarations(text).keys() : runtimeDefinitions(source, file);
      for (const name of names) definitions.add(name);
    }

    for (const [file, source] of appSources) {
      // Both var(--name) and the Tailwind shorthand end at the closing parenthesis.
      // A comma (fallback) or template interpolation does not match.
      for (const [, name] of source.matchAll(/\(\s*(?:[A-Za-z][A-Za-z0-9-]*:\s*)?(--[A-Za-z0-9_-]+)\s*\)/g)) {
        if (!definitions.has(name) && !UNDEFINED_VAR_NAMES.has(name) && !/^--(?:tw|radix)-/.test(name)) {
          errors.push(`Check 8: ${name} in ${file} has no definition available to ${app}.`);
        }
      }
    }
  }
}

function checkDuplicateRoles(docsSources, apps, sources, shared, errors) {
  for (const [file, source] of docsSources) {
    if (file === DOCS_ROLES) continue;
    const inlineStyles = Array.from(source.matchAll(/\bstyle\s*=\s*(["'])(.*?)\1/gs), (match) => match[2]);
    for (const css of [source, ...inlineStyles]) {
      for (const name of declarations(css).keys()) {
        if (shared.has(name)) errors.push(`Check 9: ${name} in ${file} duplicates a role owned by ${DOCS_ROLES}.`);
      }
    }
  }

  const desktopFile = apps[0].file;
  for (const [file, source] of sources) {
    if (!file.endsWith(".css") || !APPS.some((app) => file.startsWith(app + "/src/"))) continue;
    const css = withoutComments(source);
    const desktopScopes = file === desktopFile ? desktopScaleBlocks(css).slice(0, 1) : [];
    const coarseScopes = file === desktopFile ? desktopCoarseScaleBlocks(css).slice(0, 1) : [];
    for (const { 1: name, index } of css.matchAll(CSS_DECLARATION)) {
      if (!shared.has(name)) continue;
      const scopes = DESKTOP_COARSE_VALUES.has(name) ? [...desktopScopes, ...coarseScopes] : desktopScopes;
      if (isDesktopScopeRole(name) && scopes.some(({ bodyStart, end }) => index >= bodyStart && index < end)) continue;
      errors.push(
        `Check 9: ${name} in ${file} duplicates a role owned by ${SHARED_ROLES}; only Check 3 desktop scale overrides may redeclare roles.`,
      );
    }
  }
}

function hasLegalImport(css, importPath) {
  for (const { header, bodyStart } of topLevelCss(css)) {
    if (bodyStart !== undefined || !/^@(?:charset|layer|import)\s/i.test(header)) return false;
    const url = header.match(/^@import\s+(?:"([^"]+)"|'([^']+)'|url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\))(?:\s|$)/i);
    if (url?.slice(1).includes(importPath)) return true;
  }
  return false;
}

function checkImports(apps, sources, errors) {
  const docsStyles = DOCS_ROOT + "/styles.css";
  for (const [file, css, importPath] of [
    ...apps.map(({ file, css }) => [file, css, APP_ROLE_IMPORT]),
    [docsStyles, withoutComments(sources.get(docsStyles)), "./tokens/roles.css"],
  ]) {
    if (!hasLegalImport(css, importPath)) {
      errors.push(`Check 10: ${file} must import ${importPath} in the legal import region before style rules and block at-rules.`);
    }
  }
}

export function validateDesignTokens({ sources }) {
  const errors = [];
  const apps = APPS.map((app) => {
    const file = app + "/src/app/globals.css";
    const css = withoutComments(sources.get(file));
    const tailwindSource = sources.get(tailwindSourcePath(app));
    const tailwind = tailwindSource === undefined ? undefined : withoutComments(tailwindSource);
    return { app, file, css, blocks: tokenBlocks(css), tailwind };
  });
  const docsSources = [...sources]
    .filter(([file]) => file.startsWith(DOCS_ROOT + "/") && DOCS_SOURCE.test(file))
    .map(([file, source]) => [file, withoutComments(source, file)]);
  const shared = readRoles(sources, SHARED_ROLES, errors);
  const docs = readRoles(sources, DOCS_ROLES, errors);

  compareRoles(shared, docs, errors);
  checkRoleNames(sources, shared, errors);
  compareApps(apps, errors);
  checkDesktopScope(apps[0], shared, errors);
  checkDesktopFirstPaint(apps[0], errors);
  checkScaleWriters(apps[0], sources, errors);
  checkDesktopUtilities(sources, errors);
  checkDesktopCssLengths(apps[0], errors);
  checkBackground(apps, errors);
  checkDocsReferences(docsSources, errors);
  checkScale(apps, sources, errors);
  checkColors(apps[0], sources, errors);
  checkUndefinedVariables(sources, apps, errors);
  checkDuplicateRoles(docsSources, apps, sources, shared, errors);
  checkImports(apps, sources, errors);
  return [...new Set(errors)];
}

export function runDesignTokenGate(repoRoot = defaultRepoRoot) {
  const errors = validateDesignTokens({ sources: readRepositorySources(repoRoot) });
  if (errors.length > 0) {
    console.error("Design token parity gate failed:\n- " + errors.join("\n- "));
    return 1;
  }
  console.log("Design token parity gate passed.");
  return 0;
}

if (path.resolve(process.argv[1] ?? "") === scriptPath) {
  process.exitCode = runDesignTokenGate();
}
