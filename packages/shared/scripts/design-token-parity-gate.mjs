import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = path.resolve(path.dirname(scriptPath), "../../..");
const APPS = ["frontend", "mobile"];
const DOCS_ROOT = "docs/design-system";
const SHARED_CSS_ROOTS = ["packages/shared/src", "packages/service-record-ui/src"];
const SHARED_ROLES = "packages/shared/src/tokens/roles.css";
const DOCS_ROLES = DOCS_ROOT + "/tokens/roles.css";
const DOCS_COLORS = DOCS_ROOT + "/tokens/colors.css";
const DOCS_SPACING = DOCS_ROOT + "/tokens/spacing.css";
const DOCS_TYPOGRAPHY = DOCS_ROOT + "/tokens/typography.css";
const DOCS_COLOR_SOURCES = DOCS_ROOT + "/tokens/color-sources.json";
const TAILWIND_THEME = "tailwindcss/theme.css";
const APP_ROLE_IMPORT = "@babyjamjam/shared/tokens/roles.css";
const COLOR_BLOCKS = [":root", ".dark"];
const THEME_BLOCK = "@theme inline";
const GLINT_SCOPE = ".glint-ui-scale-scope";

const scopedGlintDivergences = ["--spacing", "--text-*", "--radius-*"].map((name) => ({
  name,
  reason: "Desktop-only sizing override in .glint-ui-scale-scope.",
}));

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
  ...scopedGlintDivergences,
];

export const UNDEFINED_VAR_ALLOWLIST = [
  { name: "--font-geist-sans", reason: "Fixing the font stack is a visual change reserved for a follow-up." },
  { name: "--font-geist-mono", reason: "Fixing the font stack is a visual change reserved for a follow-up." },
  { name: "--v3-ui-scale", reason: "Frontend has no setter. Address in Phase 2." },
];

const { root, dark, docsOnly: DOCS_ONLY_COLORS, docsOnlyDark: DOCS_ONLY_DARK_COLORS } = JSON.parse(
  readFileSync(path.join(defaultRepoRoot, DOCS_COLOR_SOURCES), "utf8"),
);
export const DOC_COLOR_TO_APP = { root, dark };
export { DOCS_ONLY_COLORS, DOCS_ONLY_DARK_COLORS };

const UNSCOPED_DIVERGENCES = APP_DIVERGENCE_ALLOWLIST.filter((entry) =>
  !scopedGlintDivergences.includes(entry),
);
const UNDEFINED_VAR_NAMES = new Set(UNDEFINED_VAR_ALLOWLIST.map(({ name }) => name));
const APP_RADIUS_SIZES = ["sm", "md", "lg", "xl", "2xl", "3xl", "pill"];
const TEXT_SIZES = ["xs", "sm", "base", "lg", "xl", "2xl", "3xl"];
const CSS_DECLARATION = /(?:^|(?<=[;{}]))\s*(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+)/g;
const CSS_NUMBER = /[+-]?(?:\d*\.\d+|\d+)/.source;
const LENGTH = new RegExp(`^(${CSS_NUMBER})(px|rem)$`);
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
    collectSources(path.join(repoRoot, app, "src"), repoRoot, /\.(?:ts|tsx|css)$/, sources);
  }
  collectSources(path.join(repoRoot, DOCS_ROOT), repoRoot, /\.(?:css|html|js)$/, sources);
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
    break;
  }
  return sources;
}

function withoutComments(source = "") {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ");
}

function normalize(value) {
  return value.trim().replace(/\s+/g, " ").replace(/\s*,\s*/g, ",").replace(/\(\s*/g, "(").replace(/\s*\)/g, ")");
}

function declarations(css) {
  const matches = css.matchAll(CSS_DECLARATION);
  return new Map([...matches].map(([, name, value]) => [name, normalize(value)]));
}

function tokenBlocks(css) {
  const blocks = new Map();
  // These selectors own flat declarations. A stylesheet can repeat a selector.
  const pattern = /(?:^|(?<=[;{}]))\s*(:root|\.dark|@theme\s+inline|\.glint-ui-scale-scope)\s*\{([^{}]*)\}/g;
  for (const [, selector, body] of css.matchAll(pattern)) {
    const name = normalize(selector);
    blocks.set(name, new Map([...(blocks.get(name) ?? []), ...declarations(body)]));
  }
  return blocks;
}

function describe(value) {
  return value === undefined ? "missing" : JSON.stringify(value);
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

function intentionallyDiverges(name) {
  return UNSCOPED_DIVERGENCES.some(({ name: allowed }) =>
    allowed.endsWith("*") ? name.startsWith(allowed.slice(0, -1)) : name === allowed,
  );
}

function compareApps([frontend, mobile], errors) {
  for (const selector of [...COLOR_BLOCKS, THEME_BLOCK]) {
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

function checkDesktopScope(frontend, shared, errors) {
  const scope = frontend.blocks.get(GLINT_SCOPE);
  for (const [name, base] of shared) {
    const isTextSize = name.startsWith("--text-") && !name.endsWith("--font-weight");
    if (!isTextSize && name !== "--control-height-sm" && name !== "--control-height-md") continue;

    const expected = `calc(${base} * var(--glint-ui-scope-scale))`;
    const actual = scope?.get(name)?.replace(/\s*\*\s*/g, " * ");
    if (actual !== expected) {
      errors.push(`Check 3: ${name} in ${GLINT_SCOPE} of ${frontend.file} must be ${expected}.`);
    }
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

function checkDocsScaleReferences(docsSources, errors) {
  const scaleReference = /\bvar\(\s*(--(?:radius-(?:xs|sm|md|lg|xl|2xl)|text-(?:2xs|xs|sm|md|base|lg|xl|2xl|3xl)))\s*[,)]/g;
  for (const [file, source] of docsSources) {
    const uses = file === DOCS_SPACING || file === DOCS_TYPOGRAPHY
      ? source.replace(CSS_DECLARATION, "")
      : source;
    for (const [, name] of uses.matchAll(scaleReference)) {
      errors.push(`Check 5: ${name} in ${file} references a scale token. Use a role token.`);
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

function checkScale(apps, sources, tailwind, errors) {
  const spacing = declarations(withoutComments(sources.get(DOCS_SPACING)));
  const typography = declarations(withoutComments(sources.get(DOCS_TYPOGRAPHY)));
  for (const { file, blocks } of apps) {
    const radius = blocks.get(":root")?.get("--radius");
    const theme = blocks.get(THEME_BLOCK);
    for (const size of APP_RADIUS_SIZES) {
      const name = "--radius-" + size;
      compareScale(name, spacing.get(name), DOCS_SPACING, appRadiusInPixels(theme?.get(name), radius), file, errors);
    }
  }

  if (!tailwind) {
    errors.push(
      `Check 6: --radius-xs and --text-xs…--text-3xl require ${TAILWIND_THEME}, which could not be resolved ` +
      "from frontend/package.json or mobile/package.json.",
    );
    return;
  }

  const theme = declarations(tailwind.source);
  compareScale("--radius-xs", spacing.get("--radius-xs"), DOCS_SPACING, lengthInPixels(theme.get("--radius-xs")), tailwind.file, errors);
  for (const size of TEXT_SIZES) {
    const name = "--text-" + size;
    compareScale(name, typography.get(name), DOCS_TYPOGRAPHY, lengthInPixels(theme.get(name)), tailwind.file, errors);
  }
}

function normalizeHsl(value) {
  if (value === undefined) return undefined;
  const components = value.replace(/^hsla?\((.*)\)$/, "$1").replace(/\s*[,/]\s*/g, " ").trim();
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

function checkColors(frontend, source, errors) {
  const docs = tokenBlocks(source);
  for (const [selector, mapping, docsOnlyColors] of [
    [":root", DOC_COLOR_TO_APP.root, DOCS_ONLY_COLORS],
    [".dark", DOC_COLOR_TO_APP.dark, DOCS_ONLY_DARK_COLORS],
  ]) {
    const docsPalette = docs.get(selector) ?? new Map();
    const appPalette = frontend.blocks.get(selector) ?? new Map();
    for (const [name, appName] of Object.entries(mapping)) {
      const actual = docsPalette.get(name);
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

function runtimeDefinitions(source) {
  const pattern = /(["'])(--[A-Za-z0-9_-]+)\1\s*:|(?:\bsetProperty\s*\(\s*|\bvariable\s*:\s*)(["'])(--[A-Za-z0-9_-]+)\3/g;
  return [...source.matchAll(pattern)].map((match) => match[2] ?? match[4]);
}

function checkUndefinedVariables(sources, tailwind, errors) {
  const sharedDefinitions = new Set(declarations(tailwind?.source ?? "").keys());
  for (const [file, source] of sources) {
    if (file.endsWith(".css") && SHARED_CSS_ROOTS.some((directory) => file.startsWith(directory + "/"))) {
      for (const name of declarations(withoutComments(source)).keys()) sharedDefinitions.add(name);
    }
  }

  for (const app of APPS) {
    const definitions = new Set(sharedDefinitions);
    const appSources = [];
    for (const [file, source] of sources) {
      if (!file.startsWith(app + "/src/") || !/\.(?:ts|tsx|css)$/.test(file)) continue;
      const css = file.endsWith(".css");
      const text = withoutComments(source);
      appSources.push([file, text]);
      const names = css ? declarations(text).keys() : runtimeDefinitions(text);
      for (const name of names) definitions.add(name);
    }

    for (const [file, source] of appSources) {
      // Both var(--name) and the Tailwind shorthand end at the closing parenthesis.
      // A comma (fallback) or template interpolation does not match.
      for (const [, name] of source.matchAll(/\(\s*(--[A-Za-z0-9_-]+)\s*\)/g)) {
        if (!definitions.has(name) && !UNDEFINED_VAR_NAMES.has(name) && !/^--(?:tw|radix)-/.test(name)) {
          errors.push(`Check 8: ${name} in ${file} has no definition available to ${app}.`);
        }
      }
    }
  }
}

function checkDuplicateDocsRoles(docsSources, shared, errors) {
  for (const [file, css] of docsSources) {
    if (!file.endsWith(".css") || file === DOCS_ROLES) continue;
    for (const name of declarations(css).keys()) {
      if (shared.has(name)) {
        errors.push(`Check 9: ${name} in ${file} duplicates a role owned by ${DOCS_ROLES}.`);
      }
    }
  }
}

function checkImports(apps, sources, errors) {
  const docsStyles = DOCS_ROOT + "/styles.css";
  for (const [file, css, importPath] of [
    ...apps.map(({ file, css }) => [file, css, APP_ROLE_IMPORT]),
    [docsStyles, withoutComments(sources.get(docsStyles)), "./tokens/roles.css"],
  ]) {
    const imports = [...css.matchAll(/(?:^|(?<=;))\s*@import\s+(["'])([^"']+)\1\s*;/g)];
    if (!imports.some(([, , value]) => value === importPath)) {
      errors.push(`Check 10: ${file} must import ${importPath}.`);
    }
  }
}

export function validateDesignTokens({ sources }) {
  const errors = [];
  const apps = APPS.map((app) => {
    const file = app + "/src/app/globals.css";
    const css = withoutComments(sources.get(file));
    return { file, css, blocks: tokenBlocks(css) };
  });
  const docsSources = [...sources]
    .filter(([file]) => file.startsWith(DOCS_ROOT + "/") && /\.(?:css|html|js)$/.test(file))
    .map(([file, source]) => [file, withoutComments(source)]);
  const tailwindFile = APPS.map(tailwindSourcePath).find((file) => sources.has(file));
  const tailwind = tailwindFile && { file: tailwindFile, source: withoutComments(sources.get(tailwindFile)) };
  const shared = declarations(withoutComments(sources.get(SHARED_ROLES)));
  const docs = declarations(withoutComments(sources.get(DOCS_ROLES)));

  compareRoles(shared, docs, errors);
  compareApps(apps, errors);
  checkDesktopScope(apps[0], shared, errors);
  checkBackground(apps, errors);
  checkDocsScaleReferences(docsSources, errors);
  checkScale(apps, sources, tailwind, errors);
  checkColors(apps[0], withoutComments(sources.get(DOCS_COLORS)), errors);
  checkUndefinedVariables(sources, tailwind, errors);
  checkDuplicateDocsRoles(docsSources, shared, errors);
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
