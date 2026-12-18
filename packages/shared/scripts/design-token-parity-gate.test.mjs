import assert from "node:assert/strict";
import { test } from "node:test";

import { readRepositorySources, validateDesignTokens } from "./design-token-parity-gate.mjs";

const sharedRoles = "packages/shared/src/tokens/roles.css";
const roleNames = "packages/shared/src/tokens/roles.ts";
const docsRoles = "docs/design-system/tokens/roles.css";
const docsColors = "docs/design-system/tokens/colors.css";
const docsColorSources = "docs/design-system/tokens/color-sources.json";
const docsSpacing = "docs/design-system/tokens/spacing.css";
const docsTypography = "docs/design-system/tokens/typography.css";
const docsStyles = "docs/design-system/styles.css";
const radiusGuideline = "docs/design-system/guidelines/radius.html";
const frontendGlobals = "frontend/src/app/globals.css";
const mobileGlobals = "mobile/src/app/globals.css";
const frontendLayout = "frontend/src/app/layout.tsx";
const mobileLayout = "mobile/src/app/(shell)/layout.tsx";
const desktopScale = "html:has(main[data-glint-ui-scale-root])";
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

test("rejects a docs-only role", () => {
  const changed = withSource(docsRoles, (source) =>
    source.replace(":root {", ":root {\n  --radius-audit: 4px;"),
  );
  rejects(changed, 1, "--radius-audit", docsRoles);
});

test("rejects a role absent from the roles.ts array", () => {
  const changed = withSource(roleNames, (source) => source.replace('    "stat",\n', ""));
  rejects(changed, 1, "--text-stat", roleNames);
});

test("rejects a control-height role absent from the roles.ts array", () => {
  const changed = withSource(roleNames, (source) => source.replace(', "touch"', ""));
  rejects(changed, 1, "--control-height-touch", roleNames);
});

test("rejects a missing roles.ts source", () => {
  const changed = new Map(sources);
  assert.ok(changed.delete(roleNames));
  rejects(changed, 1, "missing", roleNames);
});

test("rejects an unparsable roles.ts array", () => {
  const changed = withSource(roleNames, (source) => source.replace('["sm", "md", "touch"]', "names"));
  rejects(changed, 1, "ROLE_CONTROL_HEIGHT", roleNames);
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

test("accepts a catalog choice declared only in frontend :root", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(":root {", ":root {\n  --choice-x: 1px;"),
  );
  const errors = validateDesignTokens({ sources: changed });
  assert.deepEqual(errors.filter((error) => error.startsWith("Check 2:")), []);
});

test("rejects a mobile-only :root token", () => {
  const changed = withSource(mobileGlobals, (source) =>
    source.replace(":root {", ":root {\n  --audit-mobile: 1px;"),
  );
  rejects(changed, 2, "--audit-mobile", mobileGlobals);
});

test("rejects a frontend-only @theme inline token", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("@theme inline {", "@theme inline {\n  --audit-theme: 1px;"),
  );
  rejects(changed, 2, "--audit-theme", frontendGlobals);
});

test("rejects a mobile .dark override in a selector list", () => {
  const changed = withSource(mobileGlobals, (source) =>
    `${source}\n.dark, [data-theme="dark"] { --border: 0 70% 40%; }\n`,
  );
  rejects(changed, 2, "--border", mobileGlobals);
});

test("rejects a new frontend-only .dark token", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(".dark {", ".dark {\n  --dark-only: 1px;"),
  );
  rejects(changed, 2, "--dark-only", frontendGlobals);
});

test("rejects a missing desktop scale token", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("  --text-body--line-height: calc(20px * var(--glint-ui-text-scale));\n", ""),
  );
  rejects(changed, 3, "--text-body--line-height", frontendGlobals);
});

test("rejects a desktop scale token with the wrong source value", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("--text-body: calc(14px *", "--text-body: calc(15px *"),
  );
  rejects(changed, 3, "--text-body", frontendGlobals);
});

test("rejects a desktop scale block that is no longer top-level", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(`${desktopScale} {`, `@layer theme { ${desktopScale} {`)
      .replace(`${desktopScale} body {`, `}\n${desktopScale} body {`),
  );
  rejects(changed, 3, "Expected one top-level", frontendGlobals);
});

test("rejects a duplicate desktop scale declaration", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("--spacing: calc(0.25rem * var(--glint-ui-scale));", "$&\n  $&"),
  );
  rejects(changed, 3, "Duplicate --spacing", frontendGlobals);
});

test("rejects a missing desktop scale source value", () => {
  const path = "frontend/node_modules/tailwindcss/theme.css";
  const changed = withSource(path, (source) => source.replace("  --container-7xl: 80rem;\n", ""));
  rejects(changed, 3, "Missing source value for --container-7xl", frontendGlobals);
});

test("rejects a changed desktop first-paint scale fallback", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("--glint-ui-scale: var(--glint-ui-viewport-scale, 1);", "--glint-ui-scale: 1;"),
  );
  rejects(changed, 3, "--glint-ui-viewport-scale", frontendGlobals);
});

const viewportGuard = `@supports (scale: calc(100vw / 1600px)) {
  @media (min-width: 768px) {
    :root {
      --glint-ui-viewport-scale: clamp(0.765, calc(100vw / 1600px), 0.99);
    }
  }
}`;
const desktopBody = `${desktopScale} body {
  font-size: calc(1rem * var(--glint-ui-text-scale));
}`;
const coarseTouch = `@media (pointer: coarse) {
  ${desktopScale} {
    --glint-ui-touch-scale: 1;
    --text-input-touch: 16px;
    --text-input-touch--line-height: 24px;
  }
}`;

for (const [kind, original, replacement, rule] of [
  ["a missing viewport guard", viewportGuard, "", "@supports (scale: calc(100vw / 1600px))"],
  ["a changed viewport guard width", viewportGuard, viewportGuard.replace("1600px", "1440px"), "@supports (scale: calc(100vw / 1600px))"],
  ["a changed viewport clamp minimum", viewportGuard, viewportGuard.replace("0.765", "0.8"), "@supports (scale: calc(100vw / 1600px))"],
  ["a duplicate viewport guard", viewportGuard, `${viewportGuard}\n${viewportGuard}`, "@supports (scale: calc(100vw / 1600px))"],
  ["a missing viewport scale default", "  --glint-ui-viewport-scale: 1;\n", "", ":root --glint-ui-viewport-scale"],
  ["a missing desktop body rule", desktopBody, "", `${desktopScale} body`],
  ["a changed desktop body multiplier", desktopBody, desktopBody.replace("var(--glint-ui-text-scale)", "var(--glint-ui-scale)"), `${desktopScale} body`],
  ["a duplicate desktop body rule", desktopBody, `${desktopBody}\n${desktopBody}`, `${desktopScale} body`],
  ["an extra desktop body declaration", desktopBody, desktopBody.replace("\n}", "\n  color: red;\n}"), `${desktopScale} body`],
  ["a missing coarse-pointer override", coarseTouch, "", "@media (pointer: coarse)"],
  ["a changed coarse-pointer touch scale", coarseTouch, coarseTouch.replace("--glint-ui-touch-scale: 1", "--glint-ui-touch-scale: 0.875"), "@media (pointer: coarse)"],
  ["a changed coarse-pointer input size", coarseTouch, coarseTouch.replace("16px", "14px"), "@media (pointer: coarse)"],
  ["a changed coarse-pointer input line height", coarseTouch, coarseTouch.replace("24px", "20px"), "@media (pointer: coarse)"],
  ["a duplicate coarse-pointer override", coarseTouch, `${coarseTouch}\n${coarseTouch}`, "@media (pointer: coarse)"],
]) {
  test(`rejects ${kind} in the first-paint CSS`, () => {
    const changed = withSource(frontendGlobals, (source) => source.replace(original, replacement));
    rejects(changed, 3, rule, frontendGlobals);
  });
}

test("rejects the viewport scale fallback after the first-paint guard", () => {
  const fallback = ":root {\n  --glint-ui-viewport-scale: 1;\n}";
  const changed = withSource(frontendGlobals, (source) => {
    assert.ok(source.includes(fallback));
    return source.replace(fallback, "").replace(viewportGuard, `$&\n\n${fallback}`);
  });
  assert.deepEqual(validateDesignTokens({ sources: changed }), [
    `Check 3: The top-level :root --glint-ui-viewport-scale fallback must precede the top-level @supports (scale: calc(100vw / 1600px)) in ${frontendGlobals}.`,
  ]);
});

test("rejects the coarse-pointer override before the desktop scale block", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(coarseTouch, "").replace(`${desktopScale} {\n  --glint-ui-scale:`, `${coarseTouch}\n\n$&`),
  );
  rejects(changed, 3, "@media (pointer: coarse) must follow", frontendGlobals);
});

for (const [name, original, replacement] of [
  ["--glint-ui-text-min-scale", "0.875", "0.8"],
  ["--glint-ui-text-scale", "max(var(--glint-ui-scale), var(--glint-ui-text-min-scale))", "var(--glint-ui-scale)"],
  ["--glint-ui-touch-scale", "var(--glint-ui-scale)", "1"],
]) {
  for (const [kind, value] of [["a changed", `${name}: ${replacement};`], ["a missing", ""]]) {
    test(`rejects ${kind} ${name} in the desktop scale block`, () => {
      const changed = withSource(frontendGlobals, (source) => source.replace(`${name}: ${original};`, value));
      rejects(changed, 3, name, frontendGlobals);
    });
  }
}

for (const [name, length, variable] of [
  ["--text-sm", "0.875rem", "--glint-ui-text-scale"],
  ["--text-body--line-height", "20px", "--glint-ui-text-scale"],
  ["--control-height-touch", "44px", "--glint-ui-touch-scale"],
]) {
  test(`rejects the box multiplier for ${name} in the desktop scale block`, () => {
    const original = `${name}: calc(${length} * var(${variable}));`;
    const changed = withSource(frontendGlobals, (source) =>
      source.replace(original, original.replace(variable, "--glint-ui-scale")),
    );
    rejects(changed, 3, name, frontendGlobals);
  });
}

test("rejects an extra desktop scale token", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(`${desktopScale} {`, `$&\n  --radius: calc(8px * var(--glint-ui-scale));`),
  );
  rejects(changed, 3, "Extra --radius", frontendGlobals);
});

test("accepts a numerically equivalent nested desktop radius calculation", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(
      "calc((var(--radius) - 2px) * var(--glint-ui-scale))",
      "calc(calc(var(--radius) - (1px + 3px) / 2) * var(--glint-ui-scale))",
    ),
  );
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const [kind, value] of [
  ["a rem source replaced by px", "calc(4px * var(--glint-ui-scale))"],
  ["a hard-coded factor that matches only the first probe", "calc(0.125rem + 0rem * var(--glint-ui-scale))"],
  ["two scale references", "calc(0.125rem * var(--glint-ui-scale) + 0.125rem * var(--glint-ui-scale))"],
  ["an unrelated variable", "calc(0.25rem * var(--glint-ui-scale) + 0 * var(--radius))"],
]) {
  test(`rejects ${kind} in the desktop scale block`, () => {
    const changed = withSource(frontendGlobals, (source) =>
      source.replace("calc(0.25rem * var(--glint-ui-scale))", value),
    );
    rejects(changed, 3, "--spacing", frontendGlobals);
  });
}

test("rejects a reintroduced desktop scale scope class", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst scope = <div className="glint-ui-scale-scope" />;\n`,
  );
  rejects(changed, 3, "glint-ui-scale-scope", frontendLayout);
});

for (const [kind, file, writer] of [
  ["setter", frontendLayout, `document.body.style.setProperty('--glint-ui-scale', '0.5');`],
  ["style object", frontendLayout, `const style = { "--glint-ui-scale": 0.5 };`],
  ["arbitrary property", mobileLayout, `const classes = "[--glint-ui-scale:0.5]";`],
  ["CSS declaration", frontendGlobals, `body { --glint-ui-scale: 0.5; }`],
]) {
  test(`rejects a stray desktop scale ${kind}`, () => {
    const changed = withSource(file, (source) => `${source}\n${writer}\n`);
    rejects(changed, 3, "written outside", file);
  });
}

for (const [kind, file, writer] of [
  ["@apply arbitrary property", frontendGlobals, ".x { @apply [--glint-ui-scale:0.5]; }"],
  ["computed key with a cast", frontendLayout, 'const style = { ["--glint-ui-scale" as string]: 0.5 };'],
  ["computed template key", frontendLayout, "const style = { [`--glint-ui-scale`]: 0.5 };"],
  ["cssText assignment", frontendLayout, 'el.style.cssText = "--glint-ui-scale: 0.5";'],
  ["nested desktop scale declaration", frontendGlobals, `@media (pointer: coarse) { ${desktopScale} { --glint-ui-scale: 1; } }`],
]) {
  test(`rejects a desktop scale write via ${kind}`, () => {
    const changed = withSource(file, (source) => `${source}\n${writer}\n`);
    rejects(changed, 3, "--glint-ui-scale written outside", file);
  });
}

test("rejects a second write in the top-level desktop scale block", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace("--glint-ui-scale: var(--glint-ui-viewport-scale, 1);", "$&\n  $&"),
  );
  rejects(changed, 3, "--glint-ui-scale written outside", frontendGlobals);
});

test("accepts desktop scale reads, comments, and longer variable names", () => {
  const changed = withSource(frontendLayout, (source) => `${source}
// el.style.setProperty("--glint-ui-scale", "0.5");
const scale = getComputedStyle(el).getPropertyValue("--glint-ui-scale");
const classes = "p-[calc(4px*var(--glint-ui-scale,1))] [--glint-ui-scale-extra:0.5] [--glint-ui-scaled:0.5]";
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const [file, name, reference] of [
  [mobileLayout, "--glint-ui-scale", 'const scale = getComputedStyle(el).getPropertyValue("--glint-ui-scale");'],
  [mobileGlobals, "--glint-ui-text-scale", ".scale-fixture { font-size: calc(14px * var(--glint-ui-text-scale,1)); }"],
  [mobileLayout, "--v3-ui-scale", 'const classes = "h-[calc(20px*var(--v3-ui-scale,1))]";'],
  [mobileGlobals, "--glint-ui-example", "/* --glint-ui-example */"],
  [mobileLayout, "--v3-ui-scale", "// --v3-ui-scale"],
]) {
  test(`rejects mobile scale text ${reference}`, () => {
    const changed = withSource(file, (source) => `${source}\n${reference}\n`);
    rejects(changed, 3, `${name} is forbidden in mobile source`, file);
  });
}

for (const [kind, file, mutation] of [
  ["an unguarded 768px media rule", frontendGlobals, (source) =>
    `${source}\n@media (min-width: 768px) { :root { --glint-ui-viewport-scale: 0.5; } }\n`],
  ["a setProperty call", frontendLayout, (source) =>
    `${source}\ndocument.documentElement.style.setProperty("--glint-ui-viewport-scale", "0.5");\n`],
  ["a second top-level default", frontendGlobals, (source) =>
    source.replace("--glint-ui-viewport-scale: 1;", "$&\n  $&")],
  ["a selector list in place of the default", frontendGlobals, (source) =>
    source.replace(":root {\n  --glint-ui-viewport-scale: 1;", ":root, .other {\n  --glint-ui-viewport-scale: 1;")],
  ["a getPropertyValue call", frontendLayout, (source) =>
    `${source}\nconst scale = getComputedStyle(el).getPropertyValue("--glint-ui-viewport-scale");\n`],
]) {
  test(`rejects viewport-scale usage via ${kind}`, () => {
    rejects(withSource(file, mutation), 3, "--glint-ui-viewport-scale written outside", file);
  });
}

for (const [kind, file, variable, writer] of [
  ["a later media rule", frontendGlobals, "--glint-ui-text-min-scale",
    `@media (min-width: 0px) { ${desktopScale} { --glint-ui-text-min-scale: 0.5; } }`],
  ["an arbitrary property", frontendLayout, "--glint-ui-text-scale",
    'const floorFixture = <div className="[--glint-ui-text-scale:1]" />;'],
  ["a setProperty call", frontendLayout, "--glint-ui-touch-scale",
    'el.style.setProperty("--glint-ui-touch-scale", "1");'],
  ["a fine-pointer media rule", frontendGlobals, "--glint-ui-touch-scale",
    `@media (pointer: fine) { ${desktopScale} { --glint-ui-touch-scale: 1; } }`],
]) {
  test(`rejects a write to ${variable} via ${kind}`, () => {
    const changed = withSource(file, (source) => `${source}\n${writer}\n`);
    rejects(changed, 3, `${variable} written outside`, file);
  });
}

test("accepts a getPropertyValue read of --glint-ui-text-scale", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst textScale = getComputedStyle(el).getPropertyValue("--glint-ui-text-scale");\n`,
  );
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const [kind, utility, message] of [
  ["text on the box scale", "text-[calc(14px*var(--glint-ui-scale,1))]", "--glint-ui-text-scale"],
  ["leading on the box scale", "leading-[calc(20px*var(--glint-ui-scale,1))]", "--glint-ui-text-scale"],
  ["tracking on the box scale", "tracking-[calc(-1px*var(--glint-ui-scale,1))]", "--glint-ui-text-scale"],
  ["fixed px text", "min-[900px]:text-[14px]", "Fixed min-[900px]:text-[14px]"],
  ["fixed rem leading", "data-[state=open]:leading-[1.25rem]", "Fixed data-[state=open]:leading-[1.25rem]"],
  ["fixed px text with a type hint", "text-[length:13px]", "Fixed text-[length:13px]"],
  ["fixed rem leading with a type hint", "leading-[length:1.25rem]", "Fixed leading-[length:1.25rem]"],
  ["fixed typography after a quoted variant", "[&_[data-component='heading']]:!text-[1.72rem]", "must use --glint-ui-text-scale"],
  ["fixed text with a bracketed line-height modifier", "text-[14px]/[1.2]", "Fixed text-[14px]/[1.2]"],
  ["radius on the text scale", "rounded-[calc(22px*var(--glint-ui-text-scale,1))]", "must use --glint-ui-scale"],
  ["text on the touch scale", "text-[calc(13px*var(--glint-ui-touch-scale,1))]", "must use --glint-ui-text-scale"],
  ["a fixed px slash line height", "text-sm/[20px]", "Fixed text-sm/[20px]"],
  ["a fixed rem slash line height after an arbitrary text size", "md:text-[1em]/[1.25rem]!", "Fixed md:text-[1em]/[1.25rem]!"],
  ["a slash line height on the box scale", "text-sm/[calc(20px*var(--glint-ui-scale,1))]", "must use --glint-ui-text-scale"],
  ["padding on the touch scale", "p-[calc(44px*var(--glint-ui-touch-scale,1))]", "must use --glint-ui-scale"],
  ["a fixed box length at the 3px cutoff", "basis-[3px]", "Fixed basis-[3px]"],
  ["a fixed rem width after a breakpoint variant", "min-[900px]:min-w-[8rem]", "Fixed min-[900px]:min-w-[8rem]"],
  ["a fixed negative offset with a type hint", "data-[state=open]:top-[length:-.25rem]", "Fixed data-[state=open]:top-[length:-.25rem]"],
  ["a fixed negative margin utility", "-scroll-mt-[6px]", "Fixed -scroll-mt-[6px]"],
  ["a fixed logical corner radius", "rounded-es-[20px]", "Fixed rounded-es-[20px]"],
  ["the retired scale", "px-[calc(12px*var(--v3-ui-scale,1))]", "--v3-ui-scale is retired"],
  ["a 44px hit area on the box scale", "data-[state=open]:before:min-w-[calc(44px*var(--glint-ui-scale,1))]", "--glint-ui-touch-scale"],
  ["an unscaled 44px hit area", "after:size-[44px]", "--glint-ui-touch-scale"],
  ["an after hit area using spacing 11", "after:size-11", "44px hit area after:size-11"],
  ["a before hit area using spacing 11", "before:min-h-11", "44px hit area before:min-h-11"],
  ["an unscaled 2.75rem hit area", "after:h-[2.75rem]", "44px hit area after:h-[2.75rem]"],
  ["a 2.75rem hit area on the box scale", "after:w-[calc(2.75rem*var(--glint-ui-scale,1))]", "44px hit area after:w-[calc(2.75rem*var(--glint-ui-scale,1))]"],
  ["a touch-scaled hit area without a fallback", "after:w-[calc(44px*var(--glint-ui-touch-scale))]", "44px hit area after:w-[calc(44px*var(--glint-ui-touch-scale))]"],
]) {
  test(`rejects ${kind} in desktop utilities`, () => {
    const changed = withSource(frontendLayout, (source) =>
      `${source}\nconst scaleFixture = <div className="${utility}" />;\n`,
    );
    rejects(changed, 3, message, frontendLayout);
  });
}

for (const [kind, utilities] of [
  ["type-hinted text on the text scale", "text-[length:calc(13px*var(--glint-ui-text-scale,1))]"],
  ["radius on the box scale", "rounded-[calc(22px*var(--glint-ui-scale,1))]"],
  ["text on the text scale", "text-[calc(13px*var(--glint-ui-text-scale,1))]"],
  ["a slash line height on the text scale", "text-sm/[calc(20px*var(--glint-ui-text-scale,1))]"],
  ["a touch-scaled 44px hit area", "after:h-[calc(44px*var(--glint-ui-touch-scale,1))]"],
  ["a touch-scaled 2.75rem hit area", "after:w-[calc(2.75rem*var(--glint-ui-touch-scale,1))]"],
  ["spacing 11 without a pseudo-element", "size-11"],
  ["pseudo-element spacing values longer than 11", "after:size-110 before:min-h-11.5"],
]) {
  test(`accepts ${kind} in desktop utilities`, () => {
    const changed = withSource(frontendLayout, (source) =>
      `${source}\nconst scaleFixture = <div className="${utilities}" />;\n`,
    );
    assert.deepEqual(validateDesignTokens({ sources: changed }), []);
  });
}

test("accepts variant brackets, relative typography and touch-scaled pseudo-elements", () => {
  const changed = withSource(frontendLayout, (source) => `${source}
const classes = "group-[.text-[12px]]:text-[1em] group-[.tracking-[var(--glint-ui-scale)]]:leading-[1.4] text-[25%] w-[calc(44px*var(--glint-ui-scale,1))] after:w-[calc(144px*var(--glint-ui-scale,1))] md:after:h-[calc(44px*var(--glint-ui-touch-scale,1))]";
const viewport = "p-[calc(4px*var(--glint-ui-viewport-scale,1))]";
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

const statMini = "frontend/src/components/app/v3/StatMini.tsx";

function withStatMiniUtility(utility) {
  return withSource(statMini, (source) => source.replace(
    /(<p data-slot="stat-mini-label" className=)"([^"]*)"/,
    (_, attribute, classes) => `${attribute}{${JSON.stringify(`${classes} ${utility}`)}}`,
  ));
}

for (const [kind, utility, message] of [
  ["radius on the text scale after a quoted opening parenthesis", "[&_[data-label='(draft']]:rounded-[calc(22px*var(--glint-ui-text-scale,1))]", "must use --glint-ui-scale for box dimensions"],
  ["fixed radius after a quoted opening parenthesis", "[&_[data-label='(draft']]:rounded-[22px]", "must use --glint-ui-scale."],
  ["fixed radius after a double-quoted closing parenthesis", '[&_[data-label="a)b"]]:rounded-[22px]', "must use --glint-ui-scale."],
  ["fixed padding after a quoted aria-label parenthesis", "[&[aria-label^='(']]:p-[12px]", "must use --glint-ui-scale."],
  ["fixed padding after a quoted bracket", "[&[aria-label^='[']]:p-[12px]", "must use --glint-ui-scale."],
  ["fixed padding after an escaped quote and quoted delimiters", String.raw`[&[data-label='it\'s(:/']]:p-[12px]`, "must use --glint-ui-scale."],
]) {
  test(`rejects ${kind} in a quoted desktop variant`, () => {
    rejects(withStatMiniUtility(utility), 3, `${utility} in ${statMini} ${message}`, statMini);
  });
}

test("accepts radius on the box scale in a quoted desktop variant", () => {
  const changed = withStatMiniUtility("[&_[data-label='(draft']]:rounded-[calc(22px*var(--glint-ui-scale,1))]");
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const [kind, utility] of [
  ["calc", "text-sm/[calc(20px)]"],
  ["an exponent", "text-sm/[2e1px]"],
  ["calc with whitespace", "text-xs/[calc( 1.25rem )]"],
  ["nested parentheses", "md:text-sm/[calc((20px))]!"],
  ["plain parentheses and an uppercase exponent with a sign", "text-sm/[(2E+1px)]"],
  ["a fractional mantissa", "text-sm/[.2e2px]"],
  ["a leading plus sign inside calc", "text-sm/[calc(+20px)]"],
  ["a leading underscore space before pixels", "text-sm/[_20px]"],
  ["a leading underscore space before rems", "text-sm/[_1.25rem]"],
  ["underscore spaces inside calc with rems", "text-xs/[calc(_1.25rem_)]"],
  ["underscore spaces inside calc with pixels", "text-sm/[calc(_20px_)]"],
  ["a length hint and an underscore space", "text-sm/[length:_20px]"],
  ["an extra closing parenthesis", "text-sm/[calc(20px))]"],
]) {
  test(`rejects a constant desktop slash line height with ${kind}`, () => {
    rejects(withStatMiniUtility(utility), 3, `Fixed ${utility} in ${statMini} must use --glint-ui-text-scale.`, statMini);
  });
}

test("accepts scaled and relative desktop slash line heights", () => {
  const changed = withStatMiniUtility("text-sm/[calc(20px*var(--glint-ui-text-scale,1))] text-sm/[1.5] text-sm/[calc(125%)] text-sm/[_1.5] text-sm/[calc(_125%_)]");
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

test("accepts length brackets in variants, sub-3px lengths and out-of-scope utility families", () => {
  const changed = withSource(frontendLayout, (source) => `${source}
const classes = "min-[900px]:w-4 max-[1100px]:h-4 @min-[900px]:w-4 group-[.w-[20px]]:w-4 peer-[.p-[8px]]:p-0 data-[width=20px]:h-4 aria-[width=20px]:h-4 supports-[width:20px]:w-4 w-[2.99px] gap-[0.18rem] top-[-2px] inset-[20%] indent-[2em] h-[90vh] max-h-[calc(100dvh-11rem)] border-[4px] ring-[4px] -translate-x-[6px] grid-cols-[320px_1fr]";
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

test("rejects a fixed box utility in a CSS apply list", () => {
  const changed = withSource(frontendGlobals, (source) => `${source}\n.gate-fixture { @apply gap-x-[4px]; }\n`);
  rejects(changed, 3, "Fixed gap-x-[4px]", frontendGlobals);
});

test("rejects a numeric JSX size prop without a fixed class in the same file", () => {
  const file = "frontend/src/components/app/v3/SidebarNotifications.tsx";
  const changed = withSource(file, (source) =>
    source.replace('<Bell className="size-[calc(20px*var(--glint-ui-scale,1))]" />', "<Bell size={20} />"),
  );
  rejects(changed, 3, "Fixed size={20}", file);
});

test("accepts JSX size variants, expressions and numeric size examples outside JSX", () => {
  const changed = withSource(frontendLayout, (source) => `${source}
const example = "<Bell size={20} />";
const icon = <Bell size={iconSize} />;
const button = <Button size="icon" />;
// <Bell size={20} />
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

test("allows old desktop utility examples in test sources", () => {
  const file = "frontend/src/components/ui/app-surface.test.tsx";
  const changed = withSource(file, (source) => `${source}
const snapshot = "text-[14px] leading-[var(--glint-ui-scale)] after:size-[44px] p-[var(--v3-ui-scale,1px)] w-[20px]";
const icon = <Bell size={20} />;
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const [kind, rule, declaration, context] of [
  ["font-size", ".gate-fixture { font-size: 2px; }", "font-size: 2px", ".gate-fixture"],
  ["line-height", "@media (min-width: 1024px) { .gate-fixture { line-height: 1.25rem } }", "line-height: 1.25rem", "@media (min-width: 1024px) > .gate-fixture"],
  ["box length in a nested style rule", "@layer utilities { @supports (display: grid) { .gate-fixture { & > .item { width: 4rem } } } }", "width: 4rem", "@layer utilities > @supports (display: grid) > .gate-fixture > & > .item"],
  ["mixed shorthand with a negative margin", ".gate-fixture { margin: 1px -4px auto 0; }", "margin: 1px -4px auto 0", ".gate-fixture"],
  ["radius shorthand with an elliptical corner", ".gate-fixture { border-radius: 0 2px / 4px 0 !important; }", "border-radius: 0 2px / 4px 0 !important", ".gate-fixture"],
  ["logical radius longhand", ".gate-fixture { border-start-start-radius: 4px; }", "border-start-start-radius: 4px", ".gate-fixture"],
  ["box length in an at-rule nested inside a style rule",
    '@media (max-width: 1279px) { .gate-fixture[data-name="};"] { @media (min-width: 900px) { padding-top: 16px } } }',
    "padding-top: 16px", '@media (max-width: 1279px) > .gate-fixture[data-name="};"] > @media (min-width: 900px)'],
  ["box length in a media list that also matches desktop",
    "@media (max-width: 767px), (max-width: 1279px) and (max-height: 600px) { .gate-fixture { padding-top: 16px; } }",
    "padding-top: 16px", "@media (max-width: 767px), (max-width: 1279px) and (max-height: 600px) > .gate-fixture"],
]) {
  test(`rejects a fixed globals.css ${kind}`, () => {
    const changed = withSource(frontendGlobals, (source) => `${source}\n${rule}\n`);
    rejects(changed, 3, `Fixed ${declaration} in ${context}`, frontendGlobals);
  });
}

test("accepts globals.css exemptions, scaled functions and box lengths under 3px", () => {
  const changed = withSource(frontendGlobals, (source) => `${source}
.gate-fixture { font-size: calc(14px * var(--glint-ui-text-scale, 1)); line-height: 1.4; }
.gate-fixture { padding: calc(4px * var(--glint-ui-scale, 1)) 2px 0.15rem; max-width: var(--gate-width, 16rem); }
.gate-fixture { border: 4px solid; outline: 4px solid; box-shadow: 0 4px 10px; transform: translateX(16px); }
@media (max-width: 1279px) {
  .gate-fixture {
    padding-top: calc(16px * var(--glint-ui-scale, 1));
    @media (max-width: 640px), screen and (max-width: 767px) { padding-top: 80px; }
  }
}
[data-layout="mobile"] .gate-fixture { font-size: calc(13px * var(--glint-ui-text-scale, 1)); }
.gate-fixture::-webkit-scrollbar { width: 16px; }
.markdown-content .gate-fixture { margin-top: 12px; }
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const selector of [
  '.x:not([data-layout="mobile"])',
  '.x:has([data-layout="mobile"])',
  '.x:has(:where(.y, [data-slot=")"]), [data-layout="mobile"])',
  ':is([data-layout="mobile"], .x)',
  `[data-label='[data-layout="mobile"]'] .x`,
  '[data-slot="y"][data-layout="mobile"] .x',
  ':is(:where([data-layout="mobile"]), [data-layout="mobile"].y) .x',
  '.x:not(:is(.y, .z))[data-layout="mobile"]',
]) {
  test(`rejects fixed globals.css padding for ${selector}`, () => {
    const changed = withSource(frontendGlobals, (source) => `${source}\n${selector} { padding: 12px; }\n`);
    rejects(changed, 3, `Fixed padding: 12px in ${selector}`, frontendGlobals);
  });
}

test("rejects a fixed InfoRow font size in the embedded mobile layout", () => {
  const selector = '[data-slot="client-detail-presentation"][data-layout="mobile"] [data-source-component="InfoRow"] > span';
  const rule = `${selector} { font-size: calc(.78rem * var(--glint-ui-text-scale, 1));`;
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(rule, `${selector} { font-size: .78rem;`),
  );
  rejects(changed, 3, `Fixed font-size: .78rem in ${selector}`, frontendGlobals);
});

test("accepts a fixed mobile-layout length below 768px", () => {
  const changed = withSource(frontendGlobals, (source) => `${source}
@media (max-width: 767px) { [data-layout="mobile"] .gate-fixture { padding: 12px; } }
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

test("rejects a radius mismatch in the apps' plain @theme blocks", () => {
  const changed = withSource(mobileGlobals, (source) =>
    source.replace("  --radius-xl: 24px;", "  --radius-xl: 25px;"),
  );
  rejects(changed, 2, "--radius-xl in @theme ", mobileGlobals);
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

for (const [kind, value] of [["alias", "var(--v3-bg-light)"], ["wrong literal", "220 15% 16%"]]) {
  test(`rejects a .dark --v3-bg ${kind}`, () => {
    const changed = withSource(mobileGlobals, (source) =>
      source.replace("--v3-bg: 220 15% 15%;", `--v3-bg: ${value};`),
    );
    rejects(changed, 4, "--v3-bg", mobileGlobals);
  });
}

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

test("rejects an undefined docs role reference", () => {
  const changed = withSource(radiusGuideline, (source) =>
    source.replace("var(--radius-control)", "var(--radius-field)"),
  );
  rejects(changed, 5, "--radius-field", radiusGuideline);
});

test("accepts an undefined docs role reference with a fallback", () => {
  const changed = withSource(radiusGuideline, (source) =>
    source.replace("var(--radius-control)", "var(--radius-field, var(--radius-control))"),
  );
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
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

test("rejects the undefined retired scale in a frontend test source", () => {
  const file = "frontend/src/components/ui/app-surface.test.tsx";
  const changed = withSource(file, (source) =>
    `${source}\nconst classes = "p-[var(--v3-ui-scale)]";\n`,
  );
  rejects(changed, 8, `--v3-ui-scale in ${file} has no definition available to frontend`, file);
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

test("rejects an undefined typed Tailwind shorthand reference", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst c = <div className="text-(length:--audit-missing)" />;\n`,
  );
  rejects(changed, 8, "--audit-missing", frontendLayout);
});

test("accepts typed Tailwind shorthand with a fallback", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst c = <div className="text-(length:--audit-missing,14px)" />;\n`,
  );
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const [kind, definition] of [
  ["a line comment", '// "--audit-missing": 1'],
  ["an unrelated object key", 'const x = { "--audit-missing": 1 };'],
  ["a TypeScript type member", 'type X = { "--audit-missing": string; };'],
  ["an unrelated variable option", 'const x = { variable: "--audit-missing" };'],
]) {
  test(`rejects a var defined only by ${kind}`, () => {
    const changed = withSource(frontendLayout, (source) =>
      `${source}\n${definition}\nconst c = "w-[var(--audit-missing)]";\n`,
    );
    rejects(changed, 8, "--audit-missing", frontendLayout);
  });
}

test("ignores undefined var references in script line comments", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\n// w-[var(--audit-missing)]\n`,
  );
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

test("accepts variables defined by CSSProperties annotations and casts", () => {
  const changed = withSource(frontendLayout, (source) => `${source}
const annotated: CSSProperties = { "--audit-annotation": 1 };
const cast = { "--audit-cast": 1 } as React.CSSProperties;
const classes = "w-(--audit-annotation) h-(--audit-cast)";
`);
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

test("rejects undefined vars inside strings containing URLs", () => {
  const changed = withSource(frontendLayout, (source) =>
    `${source}\nconst c = "https://example.test w-[var(--audit-missing)]";\n`,
  );
  rejects(changed, 8, "--audit-missing", frontendLayout);
});

test("rejects a docs dark color that drifts from an explicit app dark value", () => {
  const changed = withSource(docsColors, (source) =>
    source.replace("--border: hsl(217 32% 18%);", "--border: hsl(217 32% 19%);"),
  );
  rejects(changed, 7, "--border", docsColors);
});

test("rejects a bare HSL triple in docs dark colors", () => {
  const changed = withSource(docsColors, (source) =>
    source.replace("--border: hsl(217 32% 18%);", "--border: 217 32% 18%;"),
  );
  rejects(changed, 7, "--border", docsColors);
  rejects(changed, 7, "hsl() or hsla()", docsColors);
});

test("rejects a docs .dark override in a selector list", () => {
  const changed = withSource(docsColors, (source) =>
    `${source}\n.dark, [data-theme="dark"] { --border: hsl(0 70% 40%); }\n`,
  );
  rejects(changed, 7, "--border", docsColors);
});

test("rejects stale docs scale when both apps change --radius", () => {
  const changeRadius = (source) => source.replace("--radius: 0.5rem;", "--radius: 0.75rem;");
  const changed = withSource(mobileGlobals, changeRadius, withSource(frontendGlobals, changeRadius));
  rejects(changed, 6, "--radius-md", docsSpacing);
});

test("rejects stale docs scale when only mobile changes --radius", () => {
  const changed = withSource(mobileGlobals, (source) =>
    source.replace("--radius: 0.5rem;", "--radius: 0.75rem;"),
  );
  rejects(changed, 6, "--radius-md", mobileGlobals);
});

test("rejects a text scale override shared by both apps", () => {
  const override = (source) => source.replace("@theme inline {", "@theme inline {\n  --text-sm: 19px;");
  const changed = withSource(mobileGlobals, override, withSource(frontendGlobals, override));
  rejects(changed, 6, "--text-sm", docsTypography);
});

test("rejects a duplicate role declaration in another docs stylesheet", () => {
  const changed = withSource(docsSpacing, (source) =>
    source.replace(":root {", ":root {\n  --shadow-card: none;"),
  );
  rejects(changed, 9, "--shadow-card", docsSpacing);
});

for (const file of [frontendGlobals, mobileGlobals]) {
  test(`rejects a role redeclared in ${file}`, () => {
    const changed = withSource(file, (source) =>
      source.replace(":root {", ":root {\n  --radius-control: 25px;"),
    );
    rejects(changed, 9, "--radius-control", file);
  });
}

test("rejects a font-weight role in the desktop scale block", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(`${desktopScale} {`, `$&\n  --text-body--font-weight: 700;`),
  );
  rejects(changed, 9, "--text-body--font-weight", frontendGlobals);
});

for (const [kind, snippet, role] of [
  ["outside desktop media", `${desktopScale} { --text-input-touch: 16px; }`, "--text-input-touch"],
  ["under a different pointer type", coarseTouch.replace("pointer: coarse", "pointer: fine"), "--text-input-touch--line-height"],
  ["under a different scope selector", coarseTouch.replace(desktopScale, ":root"), "--text-input-touch"],
  ["under a nested coarse-pointer rule", `@layer utilities { ${coarseTouch} }`, "--text-input-touch"],
]) {
  test(`rejects a touch role redeclared ${kind}`, () => {
    const changed = withSource(frontendGlobals, (source) => `${source}\n${snippet}\n`);
    rejects(changed, 9, role, frontendGlobals);
  });
}

test("rejects another shared role in the desktop coarse-pointer override", () => {
  const changed = withSource(frontendGlobals, (source) =>
    source.replace(coarseTouch, coarseTouch.replace("--text-input-touch: 16px;", "--text-input-touch: 16px;\n    --text-body: 14px;")),
  );
  rejects(changed, 9, "--text-body", frontendGlobals);
});

test("rejects a role declaration in an inline docs stylesheet", () => {
  const changed = withSource(radiusGuideline, (source) =>
    source.replace("<style>", "<style>\n:root { --radius-control: 25px; }"),
  );
  rejects(changed, 9, "--radius-control", radiusGuideline);
});

test("rejects a roles.css import following a style rule", () => {
  const changed = withSource(docsStyles, (source) => `.audit-probe { display: block; }\n${source}`);
  rejects(changed, 10, "./tokens/roles.css", docsStyles);
});

test("accepts charset, layer statements, comments and imports before roles.css", () => {
  const changed = withSource(docsStyles, (source) =>
    `@charset "UTF-8";\n/* Imports */\n@layer reset, tokens;\n@import url(data:text/css;charset=utf-8,);\n${source}`,
  );
  assert.deepEqual(validateDesignTokens({ sources: changed }), []);
});

for (const [file, importPath] of [
  [frontendGlobals, "@babyjamjam/shared/tokens/roles.css"],
  [mobileGlobals, "@babyjamjam/shared/tokens/roles.css"],
  [docsStyles, "./tokens/roles.css"],
]) {
  test(`rejects a missing roles.css import in ${file}`, () => {
    const changed = withSource(file, (source) => source.replace(`@import "${importPath}";\n`, ""));
    rejects(changed, 10, importPath, file);
  });
}
