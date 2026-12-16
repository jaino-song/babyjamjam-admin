import assert from "node:assert/strict";
import { test } from "node:test";

import { readRepositorySources, validateDesignTokens } from "./design-token-parity-gate.mjs";

const sharedRoles = "packages/shared/src/tokens/roles.css";
const docsRoles = "docs/design-system/tokens/roles.css";
const docsColors = "docs/design-system/tokens/colors.css";
const docsColorSources = "docs/design-system/tokens/color-sources.json";
const docsSpacing = "docs/design-system/tokens/spacing.css";
const docsTypography = "docs/design-system/tokens/typography.css";
const frontendGlobals = "frontend/src/app/globals.css";
const mobileGlobals = "mobile/src/app/globals.css";
const frontendLayout = "frontend/src/app/layout.tsx";
const mobileLayout = "mobile/src/app/(shell)/layout.tsx";
const sources = readRepositorySources();

function withSource(file, mutate, original = sources) {
  const source = original.get(file);
  assert.equal(typeof source, "string", `fixture source is missing: ${file}`);
  const changed = mutate(source);
  assert.notEqual(changed, source, `fixture mutation did not change: ${file}`);
  return new Map(original).set(file, changed);
}

function rejects(mutatedSources, check, token, file) {
  const errors = validateDesignTokens({ sources: mutatedSources });
  assert.ok(
    errors.some((error) =>
      error.startsWith(`Check ${check}:`) && error.includes(token) && error.includes(file),
    ),
    `Expected check ${check} to report ${token} in ${file}. Received:\n${errors.join("\n")}`,
  );
}

test("accepts the current repository", () => {
  assert.deepEqual(validateDesignTokens({ sources }), []);
});

test("rejects a shared role value that differs from docs", () => {
  const changed = withSource(sharedRoles, (source) =>
    source.replace("--radius-control: 12px;", "--radius-control: 13px;"),
  );
  rejects(changed, 1, "--radius-control", docsRoles);
});

test("rejects a role missing from docs", () => {
  const changed = withSource(docsRoles, (source) => source.replace("  --text-stat: 24px;\n", ""));
  rejects(changed, 1, "--text-stat", docsRoles);
});

test("rejects both roles files when they contain no declarations", () => {
  const empty = () => "/* No role declarations. */\n";
  const changed = withSource(docsRoles, empty, withSource(sharedRoles, empty));
  rejects(changed, 1, "contains no role declarations", sharedRoles);
  rejects(changed, 1, "contains no role declarations", docsRoles);
});

test("rejects both roles files when they are missing from sources", () => {
  const changed = new Map(sources);
  assert.ok(changed.delete(sharedRoles));
  assert.ok(changed.delete(docsRoles));
  rejects(changed, 1, "is missing from sources", sharedRoles);
  rejects(changed, 1, "is missing from sources", docsRoles);
});

test("rejects a new frontend-only :root token", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(":root {", ":root {\n  --foo: 1px;"),
  );
  rejects(changed, 2, "--foo", frontendGlobals);
});

test("rejects a new frontend-only .dark token", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(".dark {", ".dark {\n  --dark-only: 1px;"),
  );
  rejects(changed, 2, "--dark-only", frontendGlobals);
});

test("rejects a missing desktop scope override", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("  --text-body--line-height: calc(20px * var(--glint-ui-scope-scale));\n", ""),
  );
  rejects(changed, 3, "--text-body--line-height", frontendGlobals);
});

test("rejects a desktop scope check with zero scoped roles", () => {
  const unscopedRole = () => ":root { --radius-control: 12px; }\n";
  const changed = withSource(docsRoles, unscopedRole, withSource(sharedRoles, unscopedRole));
  rejects(changed, 3, ".glint-ui-scale-scope", frontendGlobals);
});

test("rejects --v3-bg defined only in :root", () => {
  const changed = withSource(mobileGlobals, (source) =>
    source.replace("  --v3-bg: 220 15% 15%;\n", ""),
  );
  rejects(changed, 4, "--v3-bg", mobileGlobals);
});

test("rejects frontend .dark without --v3-bg", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("  --v3-bg: 220 15% 15%;\n", ""),
  );
  rejects(changed, 4, ".dark", frontendGlobals);
  rejects(changed, 4, "--v3-bg", frontendGlobals);
});

test("rejects frontend :root when --v3-bg is defined only inside @media", () => {
  const changed = withSource(frontendGlobals, (source) => {
    const withoutTopLevel = source.replace("  --v3-bg: 220 20% 97%;\n", "");
    assert.notEqual(withoutTopLevel, source);
    return `${withoutTopLevel}\n@media (min-width: 800px) { :root { --v3-bg: 220 20% 97%; } }\n`;
  });
  rejects(changed, 4, "--v3-bg", frontendGlobals);
});

test("rejects a nested frontend :root even after a quoted closing brace", () => {
  const changed = withSource(frontendGlobals, (source) => {
    const withoutTopLevel = source.replace("  --v3-bg: 220 20% 97%;\n", "");
    assert.notEqual(withoutTopLevel, source);
    return `${withoutTopLevel}\n:root { content: "}"; }\n@media (min-width: 800px) { :root { --v3-bg: 220 20% 97%; } }\n`;
  });
  rejects(changed, 4, "--v3-bg", frontendGlobals);
});

test("rejects a docs scale reference", () => {
  const file = "docs/design-system/tokens/base.css";
  const changed = withSource(file, (source) => `${source}\n.x{border-radius:var(--radius-md)}\n`);
  rejects(changed, 5, "--radius-md", file);
});

test("rejects a docs scale reference in a non-scale typography declaration", () => {
  const changed = withSource(docsTypography, (source) =>
    source.replace(":root {", ":root {\n  --heading-size: var(--text-lg);"),
  );
  rejects(changed, 5, "--text-lg", docsTypography);
});

test("rejects a missing tailwindcss/theme.css source", () => {
  const changed = new Map(sources);
  const themeFiles = [...changed.keys()].filter((file) => file.endsWith("/tailwindcss/theme.css"));
  assert.ok(themeFiles.length > 0);
  for (const file of themeFiles) assert.ok(changed.delete(file));
  rejects(changed, 6, "--radius-xs", "tailwindcss/theme.css");
});

test("rejects a docs --text-sm scale that differs from Tailwind", () => {
  const changed = withSource(docsTypography, (source) =>
    source.replace("--text-sm: 14px;", "--text-sm: 13px;"),
  );
  rejects(changed, 6, "--text-sm", docsTypography);
});

test("rejects a docs color that drifts from the app", () => {
  const changed = withSource(docsColors, (source) =>
    source.replace("--surface: hsl(220 20% 97%);", "--surface: hsl(220 20% 96%);"),
  );
  rejects(changed, 7, "--surface", docsColors);
});

test("rejects a docs --status-warning-border alpha that drifts from the app", () => {
  const changed = withSource(docsColors, (source) =>
    source.replace("--status-warning-border: hsla(38, 92%, 35%, 0.18);", "--status-warning-border: hsla(38, 92%, 35%, 0.5);"),
  );
  rejects(changed, 7, "--status-warning-border", docsColors);
});

test("rejects a new docs :root color with no mapping entry", () => {
  const changed = withSource(docsColors, (source) =>
    source.replace(":root {", ":root {\n  --unmapped-color: hsl(220 20% 97%);"),
  );
  rejects(changed, 7, "--unmapped-color", docsColors);
  rejects(changed, 7, "has no entry", docsColorSources);
});

test("rejects a docs color after its color-sources.json mapping is removed", () => {
  const changed = withSource(docsColorSources, (source) => {
    const mapping = JSON.parse(source);
    assert.ok(Object.hasOwn(mapping.root, "--surface"));
    delete mapping.root["--surface"];
    return JSON.stringify(mapping);
  });
  rejects(changed, 7, "--surface", docsColors);
});

test("rejects a missing color-sources.json source", () => {
  const changed = new Map(sources);
  assert.ok(changed.delete(docsColorSources));
  rejects(changed, 7, "missing", docsColorSources);
});

test("rejects invalid color-sources.json syntax", () => {
  const changed = withSource(docsColorSources, (source) => `${source}\n{`);
  rejects(changed, 7, "invalid JSON", docsColorSources);
});

test("rejects color-sources.json without the required mapping structure", () => {
  const changed = withSource(docsColorSources, () => "null");
  rejects(changed, 7, "requires root and dark mappings", docsColorSources);
});

test("rejects an undefined var", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst c = "bg-[hsl(var(--v3-nope))]";\n`,
  );
  rejects(changed, 8, "--v3-nope", frontendLayout);
});

test("accepts runtime-set and fallback vars", () => {
  const changed = withSource(frontendLayout, (source) => `${source}
const dynamicFont = localFont({ src: "./fixture.woff2", variable: "--x-font" });
function TokenFixture(element: HTMLElement) {
  element.style.setProperty("--x-set", "1px");
  return <div style={{ "--x-run": 1 }} className="w-[var(--x-run)] h-[var(--y-free,4px)] min-w-(--y-short,4px) min-h-(--x-set) font-(--x-font)" />;
}
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

test("rejects a docs-only token used in an app", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst c = "bg-[hsl(var(--surface))]";\n`,
  );
  rejects(changed, 8, "--surface", frontendLayout);
});

test("rejects a token defined only in the other app", () => {
  const changed = withSource(mobileLayout, (source) =>
    `${source}\nconst c = "border-[hsl(var(--v3-selectable-border))]";\n`,
  );
  rejects(changed, 8, "--v3-selectable-border", mobileLayout);
});

test("rejects an undefined Tailwind shorthand reference", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst c = "h-(--control-height-lg)";\n`,
  );
  rejects(changed, 8, "--control-height-lg", frontendLayout);
});

test("rejects a docs dark color that drifts from an explicit app dark value", () => {
  const changed = withSource(docsColors, (source) =>
    source.replace("--border: hsl(217 32% 18%);", "--border: hsl(217 32% 19%);"),
  );
  rejects(changed, 7, "--border", docsColors);
});

test("rejects stale docs scale when both apps change --radius", () => {
  const changeRadius = (source) => source.replace("--radius: 0.5rem;", "--radius: 0.75rem;");
  const changed = withSource(mobileGlobals, changeRadius, withSource(frontendGlobals, changeRadius));
  rejects(changed, 6, "--radius-md", docsSpacing);
});

test("rejects a duplicate role declaration in another docs stylesheet", () => {
  const changed = withSource(docsSpacing, (source) =>
    source.replace(":root {", ":root {\n  --shadow-card: none;"),
  );
  rejects(changed, 9, "--shadow-card", docsSpacing);
});

for (const [file, importPath] of [
  [frontendGlobals, "@babyjamjam/shared/tokens/roles.css"],
  [mobileGlobals, "@babyjamjam/shared/tokens/roles.css"],
  ["docs/design-system/styles.css", "./tokens/roles.css"],
]) {
  test(`rejects a missing roles.css import in ${file}`, () => {
    const changed = withSource(file, (source) => source.replace(`@import "${importPath}";\n`, ""));
    rejects(changed, 10, importPath, file);
  });
}
