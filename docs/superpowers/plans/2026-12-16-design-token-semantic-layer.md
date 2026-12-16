# Design Token Semantic Layer (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give both apps and the design-system docs a single set of role-based design tokens, with docs values that match the app, without changing how any current screen renders (except the one bug fix in Task 1).

**Architecture:** One shared CSS file, `packages/shared/src/tokens/roles.css`, defines role tokens (radius, typography, elevation, control height) in Tailwind v4 `@theme static`, and both apps' `globals.css` import it. The desktop app scales the size roles inside its existing `.glint-ui-scale-scope`. `cn()` learns the new class names through `extendTailwindMerge`. The docs mirror the role tokens and stop using the Tailwind scale names (`--radius-md`, `--text-sm`, …) for role styling. A new gate, `design-token-parity-gate.mjs`, keeps shared, docs and both apps in step and fails on undefined `var(--…)` references.

**Tech Stack:** Tailwind CSS v4 (`@theme static`, `--text-*--line-height`/`--font-weight` sub-tokens), tailwind-merge ^3.4 (`extendTailwindMerge` `theme` keys `text`/`radius`/`shadow`), Node `node:test` gates in `packages/shared/scripts`, jest in `packages/shared`.

**Spec:** Codex diagnosis "UI CSS 토큰 통일 방안 검토" (https://chatgpt.com/s/cx_6b221084b5948191a6bb35b134539fad), Phase 1 "Design Token 정본 확립 — 문서와 두 앱의 토큰 정의 일치". Operator decisions 2026-12-16: semantic layer, not a rename of the Tailwind scale; run through direct subagents (codex-worker + reviewer).

## Global Constraints

- Branch `feat/design-tokens-semantic-layer` from `origin/dev` (f53b4ad77); PR targets `dev`.
- No change to rendered pixels on any existing screen, except the `--v3-bg` bug fix in Task 1. No component or page is migrated to role tokens in this phase (Phase 3).
- Do not redefine or remove any existing token: `--radius-sm|md|lg|xl|2xl|3xl|pill`, `--text-*` Tailwind defaults, `--shadow-v3*`, all `--v3-*` colors, the `.glint-ui-scale-scope` block's existing lines.
- Do not rename the `--v3-` color prefix (the rename was reverted three times: af05d4608, 4db9ff426, 720fbc8be).
- No new dependencies; no `package.json` dependency changes. Adding an `exports` entry to `packages/shared/package.json` is allowed.
- Do not edit any `page.tsx` (keeps `ui-debt-baseline.json` anchors stable).
- Role token names and values are exactly the tables below, in shared and docs alike. `--radius-pill` is the one row that is not a role token (see the table).
- Pixel values are written in px in every role and docs scale definition (docs `typography.css` switches from rem to px).

### Role token tables (canonical)

Radius (`@theme static`, not scaled anywhere):

| Token | Value | Utility | Replaces docs scale | Today's app reference |
|---|---|---|---|---|
| `--radius-checkbox` | 4px | `rounded-checkbox` | `--radius-xs` | — |
| `--radius-chip` | 8px | `rounded-chip` | `--radius-sm` | desktop Toaster (8px) |
| `--radius-control` | 12px | `rounded-control` | `--radius-md` | Input/Textarea/Select `rounded-[12px]` (both apps) |
| `--radius-card` | 16px | `rounded-card` | `--radius-lg` | InfoCard/AppContentCard/Card `rounded-[16px]` (desktop) |
| `--radius-card-elevated` | 20px | `rounded-card-elevated` | `--radius-xl` | — |
| `--radius-modal` | 24px | `rounded-modal` | `--radius-2xl` | Dialog renders 28px today (both apps) — Phase 3 decides |
| `--radius-pill` | 50px — **existing scale token, NOT declared in either `roles.css`**; stays in each app's `@theme inline` and in docs `tokens/spacing.css` (999px → 50px), checked by gate check 6 | `rounded-pill` | — | StatusBadge `rounded-[50px]` |

Typography (`@theme static`; size / `--line-height` / `--font-weight`):

| Token | Size | Line height | Weight | Replaces docs scale |
|---|---|---|---|---|
| `--text-badge` | 10px | 12px | 600 | `--text-2xs` |
| `--text-caption` | 11px | 16px | 400 | `--text-xs` |
| `--text-label` | 12px | 16px | 600 | `--text-sm` |
| `--text-body-sm` | 13px | 20px | 400 | `--text-md` |
| `--text-body` | 14px | 20px | 400 | `--text-base` |
| `--text-title-panel` | 18px | 26px | 700 | `--text-lg` |
| `--text-title-detail` | 20px | 28px | 700 | `--text-xl` |
| `--text-stat` | 24px | 32px | 700 | `--text-2xl` |
| `--text-title-page` | 28px | 36px | 700 | `--text-3xl` |
| `--text-input-touch` | 16px | 24px | 400 | (new: mobile inputs, iOS zoom floor) |

Elevation (`@theme static`; values copied from `docs/design-system/tokens/spacing.css`):
`--shadow-card: 0 4px 24px hsla(214, 50%, 20%, 0.06)`, `--shadow-hover: 0 12px 48px hsla(214, 50%, 20%, 0.12)`, `--shadow-float: 0 20px 60px hsla(214, 50%, 20%, 0.15)`, `--shadow-popover: 0 12px 36px hsla(214, 50%, 20%, 0.12)`, `--shadow-thumb: 0 1px 3px rgba(0, 0, 0, 0.2)`, `--shadow-content: 0 1px 8px rgba(31, 42, 61, 0.06)`.

Control height (plain `:root`, not `@theme`; use as `h-(--control-height-md)`): `--control-height-sm: 36px`, `--control-height-md: 40px`, `--control-height-touch: 44px`.

Desktop scaling: inside `frontend/src/app/globals.css` `.glint-ui-scale-scope`, every `--text-<role>`, `--text-<role>--line-height`, `--control-height-sm` and `--control-height-md` is overridden as `calc(<base> * var(--glint-ui-scope-scale))`. Radius, shadow, font-weight and `--control-height-touch` are not scaled. (Matches today: components scale text and heights, not radii.)

None of the 22 role class names is used anywhere in `frontend/src`, `mobile/src` or `packages` today (checked with `git grep` on f53b4ad77), so defining them cannot change current output.

## Review Focus

1. **Dark mode for `--v3-bg`.** An alias `--v3-bg: var(--v3-dim-white)` on `:root` would freeze the light value for `.dark` descendants. Expect literal triples in both `:root` (`220 20% 97%`) and `.dark` (`220 15% 15%`), in both apps. Pinned by Task 3's gate check "`--v3-bg` defined in :root and .dark".
2. **`cn()` misreading role sizes as colors.** Without the tailwind-merge config, `cn("text-body", "text-v3-dark")` drops `text-body`. Expect both kept; `cn("text-sm", "text-body")` keeps only `text-body`. Pinned by Task 1 jest tests.
3. **Scope override reaching utilities.** Role tokens must be emitted as `var(--text-body)` (non-inline `@theme`), or the glint scope override is silently ignored (this is today's bug for `rounded-md` under `@theme inline`). Pinned by Task 1 Step "compiled CSS check".
4. **Docs render drift.** Docs scale→role swap must be value-identical, so no docs card changes size, except `--radius-pill` (999px→50px; identical for elements ≤50px tall). Pinned by Task 2's mapping check and Task 3's "docs use no scale names" check.
5. **Undefined-variable false positives.** Variables set at runtime (`style={{"--x": …}}`, `setProperty("--x")`, next/font `variable: "--x"`), Radix (`--radix-*`) and Tailwind internals (`--tw-*`), or referenced with a fallback (`var(--x, …)`), are not undefined. Pinned by Task 3 tests.

---

### Task 1: Shared role tokens, app wiring, `cn()` config, `--v3-bg` fix

**Files:**
- Create: `packages/shared/src/tokens/roles.css`
- Create: `packages/shared/src/tokens/roles.ts`
- Modify: `packages/shared/package.json` (`exports`: add `"./tokens/roles.css": "./src/tokens/roles.css"` and `"./tokens/roles": "./src/tokens/roles.ts"`)
- Modify: `packages/shared/src/utils/index.ts` (`cn`)
- Modify: `frontend/src/app/globals.css` (import after line 2; `--v3-bg` in `:root` and `.dark`; scaled overrides appended inside `.glint-ui-scale-scope`)
- Modify: `mobile/src/app/globals.css` (import after line 2; `--v3-bg` in `:root` and `.dark`)
- Test: `packages/shared/src/utils/__tests__/cn-role-tokens.test.ts` (follow the existing jest layout in `packages/shared`; adjust the folder if jest roots differ)

**Interfaces:**
- Produces: CSS custom properties and utilities in the role tables above; `roles.ts` exports
  `export const ROLE_TEXT = ["badge","caption","label","body-sm","body","title-panel","title-detail","stat","title-page","input-touch"] as const;`
  `export const ROLE_RADIUS = ["checkbox","chip","control","card","card-elevated","modal"] as const;`
  `export const ROLE_SHADOW = ["card","hover","float","popover","thumb","content"] as const;`
  `export const ROLE_CONTROL_HEIGHT = ["sm","md","touch"] as const;`
- `cn(...inputs: ClassValue[]): string` keeps its signature; built with `extendTailwindMerge({ extend: { theme: { text: [...ROLE_TEXT], radius: [...ROLE_RADIUS], shadow: [...ROLE_SHADOW] } } })`. Do not add `pill` or `v3*` (would change merging of existing classes).

- [ ] **Step 1: Write failing jest tests** in `cn-role-tokens.test.ts`:
  - `cn("text-sm", "text-body")` → `"text-body"`
  - `cn("text-body", "text-v3-dark")` → `"text-body text-v3-dark"`
  - `cn("rounded-md", "rounded-control")` → `"rounded-control"`
  - `cn("shadow-md", "shadow-card")` → `"shadow-card"`
  - `cn("rounded-[12px]", "rounded-pill")` equals the output of plain `twMerge("rounded-[12px]", "rounded-pill")` (unchanged behavior)
- [ ] **Step 2: Run** `pnpm --filter @babyjamjam/shared exec jest cn-role-tokens` → FAIL (first two assertions).
- [ ] **Step 3: Create `roles.ts`, update `cn`.**
- [ ] **Step 4: Create `roles.css`** with one `@theme static { … }` block holding every radius, text (with `--line-height` and `--font-weight` sub-tokens) and shadow role, and a `:root { … }` block with the three control heights. Header comment: what roles are, "do not use Tailwind scale names for role styling", pointer to this plan.
- [ ] **Step 5: Wire both apps.** `@import "@babyjamjam/shared/tokens/roles.css";` directly after the skeleton import in each `globals.css`. Add `--v3-bg: 220 20% 97%;` next to `--v3-dim-white` in `:root` and `--v3-bg: 220 15% 15%;` next to it in `.dark`, in both apps. Append to the frontend `.glint-ui-scale-scope` block the scaled overrides listed under "Desktop scaling" (20 text lines + 2 control heights).
- [ ] **Step 6: Run tests** `pnpm --filter @babyjamjam/shared test` → PASS.
- [ ] **Step 7: Compiled CSS check with a throwaway fixture.** No component uses the role classes yet, so Tailwind would not emit their utilities. Create an uncommitted file in each app (`frontend/src/__design_token_fixture__.tsx`, `mobile/src/__design_token_fixture__.tsx`) whose JSX uses `text-body`, `text-label`, `rounded-control`, `rounded-card`, `shadow-card` and `h-(--control-height-md)`. Run each app's `build`. In the emitted CSS under `.next/static/**/*.css`, grep and paste the lines proving:
  - declarations: `--radius-control:12px`, `--text-body:14px`, `--text-body--line-height:20px`, `--shadow-card:`, `--control-height-touch:44px`, `--v3-bg:`
  - utilities are non-inline (therefore scope-scalable): `.text-body{font-size:var(--text-body)` with a `line-height` that reads `var(--text-body--line-height)`, `.rounded-control{border-radius:var(--radius-control)}`, `.shadow-card{` referencing `--shadow-card` (Tailwind may wrap it in `--tw-shadow`), and the `h-(--control-height-md)` rule using `var(--control-height-md)`
  - frontend only: the `.glint-ui-scale-scope` rule matches `grep -E -- '--text-body:calc\(14px ?\* ?var\(--glint-ui-scope-scale\)\)'` (today's build keeps the spaces)

  Then delete both fixture files and confirm `git status` shows them gone.
- [ ] **Step 8: Lint/type gates.** `pnpm --filter @babyjamjam/shared run type-check`, `pnpm lint:ui-architecture --platform frontend`, `pnpm lint:ui-architecture --platform mobile` → no new violations.
- [ ] **Step 9: Commit** `feat(design-tokens): add shared role token layer and define --v3-bg`.

### Task 2: Docs mirror role tokens; scale names stop carrying roles

**Files:**
- Create: `docs/design-system/tokens/roles.css` (plain CSS: one `:root` block with every role token from the tables, same names and values, including `--text-*--line-height`/`--font-weight` sub-tokens and control heights; header comment "mirror of packages/shared/src/tokens/roles.css — design-token-parity-gate enforces equality")
- Modify: `docs/design-system/styles.css` (import `./tokens/roles.css` after `colors.css`)
- Modify: `docs/design-system/tokens/typography.css`, `docs/design-system/tokens/spacing.css` (scale values become the app's values; remove `--text-2xs` and `--text-md`; `--radius-pill: 50px`; **move the six `--shadow-card|hover|float|popover|thumb|content` declarations out of `spacing.css`** — they live only in docs `roles.css` from now on, so each role has one effective declaration)
- Modify (scale→role reference swap): `docs/design-system/_ds_bundle.js`, `docs/design-system/docs/index.html`, `docs/design-system/ui_kits/admin/index.html`, `docs/design-system/tokens/base.css`, `docs/design-system/tokens/mobile.css`, `docs/design-system/guidelines/*.html`
- Modify: `docs/design-system/guidelines/radius.html`, `docs/design-system/guidelines/type-scale.html` (show the role ladder; add a small "Tailwind scale (app) — not for role styling" table with the app values)
- Modify: `docs/design-system/AGENT_UI_RULES.md` (one short section: use role utilities `rounded-control|card|modal…`, `text-body|label|caption…`, `shadow-card|popover…`, `h-(--control-height-*)`; never `rounded-[Npx]`/`text-[Npx]` for a role)
- Modify: `docs/design-system/tokens/colors.css` only where a value differs from the app value it was derived from (see Step 4)

**Interfaces:**
- Consumes: Task 1 role names/values (tables above).
- Produces: docs files that reference only role tokens for radius/typography roles; docs scale values equal to app values. Docs color mapping table (Step 4) handed to Task 3 as `DOC_COLOR_TO_APP`.

Scale→role mapping (exact, value-preserving):
`--radius-xs→--radius-checkbox`, `--radius-sm→--radius-chip`, `--radius-md→--radius-control`, `--radius-lg→--radius-card`, `--radius-xl→--radius-card-elevated`, `--radius-2xl→--radius-modal`, `--text-2xs→--text-badge`, `--text-xs→--text-caption`, `--text-sm→--text-label`, `--text-md→--text-body-sm`, `--text-base→--text-body`, `--text-lg→--text-title-panel`, `--text-xl→--text-title-detail`, `--text-2xl→--text-stat`, `--text-3xl→--text-title-page`.

App scale values for the docs scale definitions: radius `xs 2px` (docs has 4px today — change it), `sm 4px, md 6px, lg 8px, xl 24px, 2xl 28px, 3xl 32px, pill 50px`; text `xs 12px, sm 14px, base 16px, lg 18px, xl 20px, 2xl 24px, 3xl 30px`.

- [ ] **Step 1: Record a docs baseline.** Serve `docs/design-system` over HTTP (`python3 -m http.server --bind 127.0.0.1 <port> --directory docs/design-system`), open `docs/index.html`, `ui_kits/admin/index.html`, `guidelines/radius.html`, `guidelines/type-scale.html`, `guidelines/shadows.html`, `guidelines/colors-dark.html` in a browser, in light and in dark (add class `dark` on `<html>` where the page supports it), and save screenshots to a scratch folder (not committed).
- [ ] **Step 2: Swap references** with the mapping above across the listed files, rewriting `var(--x)` references (not the definitions in `typography.css`/`spacing.css`) and bare prose/spec mentions too (e.g. `docs/index.html` CardHeader spec `"--text-lg / 700"`, `"--text-sm / 500"`; `guidelines/brand-logo.html` "--radius-lg clip"). Afterwards both `grep -rEn "var\(--(radius-(xs|sm|md|lg|xl|2xl)|text-(2xs|xs|sm|md|base|lg|xl|2xl|3xl))\)" docs/design-system` and `grep -rEn -- "--(radius|text)-(2xs|xs|sm|md|base|lg|xl|2xl|3xl)\b" docs/design-system` return nothing outside `tokens/typography.css`, `tokens/spacing.css` and the new "Tailwind scale (app)" tables.
- [ ] **Step 3: Add `roles.css`, update scale definitions and guideline pages** as listed.
- [ ] **Step 4: Color values.** Build `DOC_COLOR_TO_APP = { root: {…}, dark: {…} }`, keyed by block, because a docs token's light and dark values can come from different app tokens (light `--border`/`--input` → app `--v3-border`; dark `--border` → app `.dark --border`, dark `--input` → app `.dark --input`). `root`: every docs `:root` color → its app source (`--surface→--v3-dim-white`, `--dark→--v3-dark`, `--green→--v3-green`, `--status-neutral-bg→--status-neutral`, `--status-neutral-border→--status-neutral-line`, …; use the "was --…" comments). `dark`: only docs `.dark` tokens whose app source has an explicit declaration in the app's `.dark` block. Docs `.dark` tokens whose app source has no `.dark` declaration (about 33: `--dark`, `--text*`, `--*-light`, all `--status-*`, …) go in `DOCS_ONLY_DARK_COLORS` with the reason "app has no dark value; docs value is a design proposal" and are **not changed** in Phase 1. Docs light tokens with no app source go in `DOCS_ONLY_COLORS` with a reason. Where a mapped docs value differs from `frontend/src/app/globals.css`, change the docs value, and list every changed token (a changed `--border`/`--input` restyles every bordered docs element, not only swatches). Put all structures in the Task 2 report.
- [ ] **Step 5: Re-screenshot** the same pages in both modes. They must match Step 1 except these allowed, listed differences: the new role and "Tailwind scale (app)" tables on `radius.html`/`type-scale.html`; every surface, swatch or border drawn with a color changed in Step 4 (name the tokens and the elements); pill-shaped elements taller than 50px. Anything else that differs is a defect to fix before committing.
- [ ] **Step 6: Commit** `docs(design-system): mirror role tokens and align scale values with the app`.

### Task 3: `design-token-parity-gate` and CI wiring

**Files:**
- Create: `packages/shared/scripts/design-token-parity-gate.mjs`
- Create: `packages/shared/scripts/design-token-parity-gate.test.mjs`
- Modify: `package.json` (script `"lint:design-tokens": "node packages/shared/scripts/design-token-parity-gate.mjs"`)
- Modify: `.github/workflows/shared-contracts-ci.yml` (add `'docs/design-system/**'` to both `paths` lists; add a step `pnpm lint:design-tokens` after the shared test step)
- Modify: `scripts/ci/aggregate-gate.mjs` (add `'docs/design-system/**'` to its own copy of the Shared Contracts CI paths, so the two lists don't drift; run `node --test scripts/ci/aggregate-gate.test.mjs`)

**Interfaces:**
- Consumes: Task 1 `roles.css`, Task 2 `roles.css` and `DOC_COLOR_TO_APP`/`DOCS_ONLY_COLORS`.
- Produces (same shape as `frontend-mobile-parity-gate.mjs`):
  `export function readRepositorySources(repoRoot?: string): Map<string, string>` (repo-relative path → text; covers `packages/shared/src/tokens/roles.css`, both `globals.css`, all `docs/design-system/**/*.{css,html,js}`, all `frontend/src` and `mobile/src` `*.{ts,tsx,css}`, `packages/shared/src/**/*.css`, `packages/service-record-ui/src/**/*.css`, and Tailwind's `theme.css` resolved from `frontend/package.json` via `createRequire`)
  `export function validateDesignTokens({ sources }): string[]` (empty = pass)
  `export function runDesignTokenGate(repoRoot?: string): number` (prints errors, returns exit code)
  Exported allowlists, each entry `{ name, reason }`: `APP_DIVERGENCE_ALLOWLIST`, `UNDEFINED_VAR_ALLOWLIST`, plus `DOC_COLOR_TO_APP`, `DOCS_ONLY_COLORS`.

Checks (each error message names the check, the token and the file):
1. **shared↔docs roles:** every role token in `packages/shared/src/tokens/roles.css` exists in `docs/design-system/tokens/roles.css` with an identical value (whitespace-normalized), and the reverse.
2. **frontend↔mobile parity:** custom properties in `:root`, `.dark` and `@theme inline` of the two `globals.css` match by name and value, except `APP_DIVERGENCE_ALLOWLIST`, initially: `--ring` (desktop `214 100% 75%`, mobile `217 71% 24%`; focus-ring color, decide in Phase 3), `--v3-selectable-border` and `--color-v3-selectable-border` (desktop-only consumer), `--duration-*`/`--ease-*` (mobile-only motion tokens), `--animate-glow`, `--animate-spin-slow`, `--animate-v3-float` (desktop-only), and the desktop glint block (`--glint-ui-*`, scoped `--spacing`/`--text-*`/`--radius-*`).
3. **desktop scope completeness:** for every text role (size and `--line-height`) and `--control-height-sm|md`, the frontend `.glint-ui-scale-scope` holds `calc(<base> * var(--glint-ui-scope-scale))` with `<base>` equal to the shared value.
4. **`--v3-bg` defined** in `:root` and `.dark` of both apps.
5. **docs use no scale names:** no `var(--radius-(xs|sm|md|lg|xl|2xl))` or `var(--text-(2xs|xs|sm|md|base|lg|xl|2xl|3xl))` in `docs/design-system` outside `tokens/typography.css` and `tokens/spacing.css` definitions.
6. **docs scale = app scale, derived from live sources:** compute the app scale from the sources, not from a hard-coded list — radius from each app's `@theme inline` (`--radius-sm|md|lg|xl|2xl|3xl|pill`, resolving `var(--radius)` from the app `:root` and simple `calc(a - b)`; rem at 16px) plus `--radius-xs` from Tailwind `theme.css`, text `--text-xs…3xl` from Tailwind `theme.css`. Docs scale definitions must equal those (in px). Both apps must agree (else report which).
9. **one declaration per docs role:** no role token from shared `roles.css` is declared in any docs stylesheet other than `docs/design-system/tokens/roles.css`.
10. **role stylesheet imports present:** both app `globals.css` files contain `@import "@babyjamjam/shared/tokens/roles.css"`, and `docs/design-system/styles.css` imports `./tokens/roles.css`.
7. **docs colors = app colors:** every `DOC_COLOR_TO_APP.root` pair equals the app `:root` value, and every `DOC_COLOR_TO_APP.dark` pair equals the app's explicit `.dark` value (normalize `hsl(H S% L%)`/`hsla(…)` vs app triple `H S% L%`, and the app's `@theme` alpha such as `/ 0.2`); every docs `:root` color is in `root` or `DOCS_ONLY_COLORS`, every docs `.dark` color is in `dark` or `DOCS_ONLY_DARK_COLORS`.
8. **no undefined variables, per app:** in each app's `src` (`.ts`, `.tsx`, `.css`), every reference — `var(--x)` and the Tailwind v4 shorthand `(--x)` as in `h-(--control-height-md)` — without a fallback (`var(--x, …)` / `(--x, …)`) resolves against **that app's own** definitions only: its `src` CSS declarations, `style` keys `"--x":`, `setProperty("--x"`, next/font `variable: "--x"`, plus `packages/shared/src/**/*.css`, `packages/service-record-ui/src/**/*.css` and Tailwind `theme.css`. Docs files and the other app are never definitions. Names match `--[A-Za-z0-9_-]+`; template interpolations (`--${`) are skipped. Exempt: `--tw-*`, `--radix-*`, and `UNDEFINED_VAR_ALLOWLIST`, initially: `--font-geist-sans`, `--font-geist-mono` (font stack fix is a visual change; follow-up), `--v3-ui-scale` (frontend has no setter; Phase 2), each with that reason.

- [ ] **Step 1: Write failing tests** (pattern: load real sources once, mutate one file per test, as in `frontend-mobile-parity-gate.test.mjs`):
  - `accepts the current repository` → `validateDesignTokens({ sources })` deep-equals `[]`
  - `rejects a shared role value that differs from docs` (change `--radius-control` to `13px` in shared) → an error containing `--radius-control`
  - `rejects a role missing from docs` (delete `--text-stat` from docs roles)
  - `rejects a new frontend-only :root token` (append `--foo: 1px;` to frontend `:root`)
  - `rejects a missing desktop scope override` (remove the scope's `--text-body--line-height` line)
  - `rejects --v3-bg defined only in :root` (remove the `.dark` line in mobile)
  - `rejects a docs scale reference` (append `.x{border-radius:var(--radius-md)}` to `docs/design-system/tokens/base.css`)
  - `rejects a docs color that drifts from the app` (change docs `--surface`)
  - `rejects an undefined var` (append `const c = "bg-[hsl(var(--v3-nope))]";` to a frontend tsx file)
  - `accepts runtime-set and fallback vars` (append `style={{ "--x-run": 1 }}` + `"w-[var(--x-run)]"`, and `"w-[var(--y-free,4px)]"`)
  - `rejects a docs-only token used in an app` (append `"bg-[hsl(var(--surface))]"` to a frontend tsx file)
  - `rejects a token defined only in the other app` (append `"border-[hsl(var(--v3-selectable-border))]"` to a mobile tsx file)
  - `rejects an undefined Tailwind shorthand reference` (append `"h-(--control-height-lg)"` to a frontend tsx file)
  - `rejects a docs dark color that drifts from an explicit app dark value` (change docs `.dark --border`)
  - `rejects stale docs scale when both apps change --radius` (change `--radius: 0.5rem` to `0.75rem` in both app `globals.css`; expect a docs-scale error for `--radius-md`)
  - `rejects a duplicate role declaration in another docs stylesheet` (append `--shadow-card: none;` inside `:root` of docs `tokens/spacing.css`)
  - `rejects a missing roles.css import` (three tests: remove the import from frontend `globals.css`, from mobile `globals.css`, from docs `styles.css`)
- [ ] **Step 2: Run** `node --test packages/shared/scripts/design-token-parity-gate.test.mjs` → FAIL (module missing). Register the root script `"lint:design-tokens"` in `package.json` now, so Step 4 can run it.
- [ ] **Step 3: Implement the gate** (regex/line parsing is fine; no CSS parser dependency).
- [ ] **Step 4: Run** the test file → PASS; `pnpm lint:design-tokens` → exit 0; `pnpm --filter @babyjamjam/shared test` → PASS.
- [ ] **Step 5: Wire CI** (workflow paths and step, `scripts/ci/aggregate-gate.mjs`).
- [ ] **Step 6: Commit** `ci(design-tokens): add design-token parity gate`.

### Task 4 (orchestrator): review, verify, PR

- [ ] Per-unit review of each task's diff by the opposite-family reviewer (codex-built → `claude-reviewer`).
- [ ] Phase audit over the integrated branch: both reviewer lanes split by scope (CSS/Tailwind/runtime vs gate/docs/CI).
- [ ] Verification on the integrated branch: `pnpm --filter @babyjamjam/shared test`, `pnpm lint:design-tokens`, `pnpm lint:ui-architecture --platform frontend|mobile`, both app builds, frontend and mobile `lint` and `test` (`jest` paths containing `(protected)` must be escaped).
- [ ] Visual check on the local QA servers (`pnpm dev:be`, `pnpm qa:fe`, `pnpm qa:mobile -- --port <port>`), before (dev base) and after, light and dark:
  - no-change screens: a desktop list+detail screen and a mobile list screen must be identical.
  - the seven `--v3-bg` states, each captured in the state that shows it: desktop `SectionNav` resting-inactive item, hovered inactive item, disabled item (`frontend/src/components/app/v3/SectionNav.tsx:64,95,98`); desktop settings profile summary (`frontend/src/app/(protected)/settings/page.tsx:182`); mobile `SectionNav` inactive items (`mobile/src/components/app/v3/SectionNav.tsx:36,61`); mobile `primitives.tsx:629` enabled-unselected tile/filter pill next to its disabled sibling (`:628`). Expected: these surfaces gain the `--v3-dim-white` tint (light `220 20% 97%`, dark `220 15% 15%`); enabled vs disabled tiles still differ by text color/opacity. Only these surfaces may differ.
- [ ] Security review (`security-review` skill), then open the PR to `dev`; merge after reviewer PASS and green CI (plan-backed non-production merge).
- [ ] After merge, before asking the operator about a DesignSync push: confirm the claude.ai/design project still exists, then `list_files` it. If it holds component sources (`components/*.jsx`) that reference `--text-2xs`, `--text-md` or scale radius/text names, propose pushing only `tokens/roles.css`, `styles.css`, the swapped bundle and docs pages, and holding the `typography.css`/`spacing.css` scale-value changes until those sources are migrated. Push only on the operator's yes.

## Out of scope (later phases)

Phase 2: one glint scale mechanism (`--glint-ui-scale` vs `--glint-ui-scope-scale`), `@theme inline` radii ignoring the scope, portal content outside the scope, mobile's inert `--glint-ui-scale`/`--v3-ui-scale`, `--font-geist-*`. Phase 3: migrating components to role tokens with a comparison catalog, deciding modal radius (24 vs 28) and `--ring`, consolidating the typography ladder.

## Phase 1 audit — deferred items

- Audit #6: the `docsOnlyDark` proposals are checked only by name. Re-validate one when its app source gains a `.dark` value.
- `--text-input-touch` is scaled in the desktop scope, so it renders about 12–16px at 768–1584px, which defeats the iOS 16px floor. Decide in Phase 3 before first use.
- Role text classes set `font-weight` via `var(--tw-font-weight, <role weight>)`, and `--tw-font-weight` does not inherit. A `text-body` inside `font-bold` renders at 400. Phase 3 migration must check bold contexts.
- `--v3-text-muted` on `--v3-bg` measures 3.22:1 in light and 4.49:1 in dark, so it is below AA in both modes for 14px text. The light value was already below AA before this change; the muted color itself is pre-existing. Decide in Phase 3 together with the color audit.
- `UNDEFINED_VAR_ALLOWLIST` `--v3-ui-scale` is unused because every use has a fallback. Remove or narrow it in Phase 2.
- Parser limits: unquoted `url(a{b)`, and a nested `@keyframes` inside `@theme`.
