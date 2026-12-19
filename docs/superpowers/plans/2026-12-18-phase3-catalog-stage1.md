# Phase 3 stage 1: the comparison catalog — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development (route D10: one dispatch unit per task). Read the spec first. Today's values are in the census: `~/.local/state/dev-guru-briefs/design-tokens-phase3/census-desktop.md` and `census-mobile.md`. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Each app gets a `/catalog` page, served only by `next dev`. It shows the real buttons, inputs, cards, badges and toasts in every variant and state (part 2), and previews each open choice C1–C16 on those components (part 1). Every other screen computes exactly the styles it computes today.

**Architecture:**
- **Inventory first.** Part 2 lands before any shared component changes. A style recorder outside the repo records the computed styles of the inventory and of real screens, for the base and the candidate of every unit, back to back.
- **Settings.** Each fixed value that a part-1 row changes and today's classes already set becomes a `--choice-*` custom property in the app's `globals.css` `:root`, holding today's unscaled value. The component reads it. The recorder proves every screen still computes the same.
- **Cells.** A part-1 cell overrides settings for its subtree with inline custom properties. A look no setting can reach is drawn by the catalog's own CSS under a `data-choice-*` attribute on the cell ("Drawn looks", D3). Rows that reach portaled parts use a page-level switcher, which puts the same values and attributes on `<html>`.
- **Toasts.** Each `Toaster` learns the other app's look behind a small look store. Today's look stays the default.
- **Demo pages.** Under `/catalog/demo`, a few realistic screens built from the real components this work touches, with static content. A choice bar applies any row's candidates to them, so a pick can be judged in context (D11).

**Tech stack:** Next.js 16 app router (client components, `notFound()`, `next/font/local`), Tailwind CSS 4.2.1 (arbitrary values, `(--var)` syntax, type hints such as `length:`), tailwind-merge 3.5 through `cn()`, React 19 `useSyncExternalStore`, jest/jsdom, Node gate scripts, Playwright Chromium for the recorder.

**Spec:** `docs/superpowers/specs/2026-12-18-phase3-atomic-components-catalog-design.md`, approved by the operator on 2026-12-18. This plan is stage 1. Stage 2 is planned after the operator's picks.

## Decisions this plan asks you to approve

| # | Decision | Effect you will see |
|---|---|---|
| D1 | Order: recorder (T0) → inventory (U1 desktop, U2 mobile) → the recorder's catalog self-test (R1) → settings (U3 desktop, U4 mobile) → toaster looks (U5) → part 1 (U6 desktop, U7 mobile) → demo pages (U8 desktop, U9 mobile). | Part 2 appears first, then part 1, and the demo pages last. Every unit is checked against its base, recorded right before it. |
| D2 | One setting per component kind and property, split wherever today's values differ (see "Settings" below). Its default is exactly what today's class emits, read from the built CSS. | Nothing changes on any screen until a cell or the switcher overrides a setting. |
| D3 | **Shared code gains no class and no CSS declaration.** A setting only replaces a value that today's class or redesign rule already sets, in the state where it sets it. One exception: desktop's outline and neutral buttons get their own border-width class reading their setting, because their 2px comes from the shared base `border-2`. The catalog's own CSS draws everything else a candidate needs, under a `data-choice-*` attribute ("Drawn looks" lists each one): <ul><li>a property a kind doesn't set today, such as a border on mobile's InfoCard or medium weight on desktop inputs;</li><li>a state look a kind lacks, such as a disabled or error fill;</li><li>a media query (C6 touch text) and C8's focus looks.</li></ul> Where most kinds in a facet can't take a setting, the facet is drawn whole: C2's surface, C6's weight and C8. **This narrows the spec's Settings section**, which has every changed property read a setting. The reason: a new base, `disabled:`, `aria-invalid:` or `focus-visible:` class would override call-site and error styles on screens the recorder doesn't visit. Stage 2 builds a picked drawn look into the components as a deliberate visible change. The catalog CSS is only a preview. | Real screens can't change through a new class. Each cell's label says which of its looks the catalog draws. |
| D4 | C5 (field and dropdown corners), C6 (field text), C12 (modal corners) and C13 (toasts) are page-level rows, because each reaches a part that renders in a portal: dropdowns, select rows, dialogs, toasts. The switcher applies one candidate of a row to the whole catalog page, part 2 included, until you pick "today" again or leave the page. Cell rows don't reach portaled parts. A dropdown opened from a C14, C15 or C16 cell shows today's look, and those cells say so. | The switcher always shows which candidate is active. |
| D5 | C7's disabled opacity covers text fields, selects, textareas, checkboxes and switches. Its gray fill covers text fields, selects and textareas. Its error looks cover the fields with an error state today: inputs (the `error` prop), desktop form text inputs, select boxes (`aria-invalid`) and mobile's InputField. Buttons keep 50% disabled opacity in every candidate. | Buttons don't change in the C7 cells. Checkboxes and switches change only their disabled opacity. |
| D6 | C4: icon buttons keep 32px with the 44px touch area in every candidate. | Icon buttons look the same in all C4 cells. |
| D7 | C15 adds a catalog-only instance of the bundled `Pretendard.woff2`: preload off, its full weight range `45 930`, exposed as `--font-pretendard-catalog`. The five `font-[Pretendard]` fields inside atoms (`input.tsx` ×2, `textarea.tsx`, `form-section.tsx` ×2) keep their class, and C15's body candidates are a drawn look ("Drawn looks"). tailwind-merge files `font-[Pretendard]` under font weight, so a later `font-normal` or `font-medium` in the same `cn()` drops it at some call sites (select triggers, both autocompletes, `FormTextInput`, `FormNativeSelect`), and a setting-backed `font-(family-name:…)` class would survive there and change their font (U3 review, 2026-12-18). The other three (the template variable editor ×2 and the client registration page) wait for stage 2. The range is read from the font's `fvar` table: `node ~/.local/state/dev-guru-briefs/design-tokens-phase3/fvar-read.cjs <font>` prints `wght min 45 default 400 max 930` for both apps' copies, which are byte-identical. | Only the font cells change. No other page loads the second instance, apart from the demo pages (D11). |
| D8 | C14 cells apply "stop shrinking at min(design size, F)" to the whole text ladder inside the cell: Tailwind `--text-*`, the role text tokens with their px line heights, and every text setting except a line height held as a ratio, such as `calc(1 / 0.75)`, which follows the floored size already. The cells hold only atoms whose text sizes all come from that ladder; an atom with a fixed size, such as StatusBadge `lg`, waits for stage 2. | Resizing the window shows text in those cells stop at F. |
| D9 | The zero-change proof is a recorder outside the repo, written and run by Main. For each unit it records the base and the candidate back to back and compares computed styles at rest, on hover, on keyboard focus and with a touch pointer, with no cap on elements. A screen is recorded only once it shows it has loaded, so two error or loading screens can't pass as identical. <ul><li>Desktop at 1280 and 1600, and at 1280 with a touch pointer: `/catalog` part 2, the clients list, a client detail panel, settings, messages, the notifications dialog and `/forgot-password`.</li><li>Mobile at 390: `/catalog` part 2, the clients list, a client detail sheet and the employees list (redesign cards).</li><li>Toasts are recorded from part 2's buttons, which fire the real global `Toaster`. Select dropdowns and dialogs are recorded open, from part 2's openers.</li></ul> | Each unit comes with a diff report. "Identical" is the pass. |
| D10 | Route: direct subagents, as in Phases 1–2. One `codex-worker` per unit plus a `claude-reviewer` review, then a two-lane phase audit. Units merge into the PR #1119 branch, and nothing merges to `dev`. The alternative is dev-guru. | — |
| D11 | **Demo pages** (operator request, 2026-12-18: "create multi pages of demo with real components that will change because this design system refactoring"; shape confirmed the same day). Each app gets four pages under `/catalog/demo`, with the same production 404 as `/catalog`: a list, a detail panel (a sheet on mobile), a form, and dialogs with toasts. They are built from the real components U3, U4 and U5 changed, with static invented content and no API calls. A choice bar offers every row's candidates, not only the page rows the operator confirmed: <ul><li>settings go on `<html>`, so they reach the whole window: the sidebar and header, dialogs, dropdowns and toasts;</li><li>a cell row's drawn look and C15's font apply inside the page content only, as in a cell (D4); C6's drawn weight and touch looks, like every page row, go on `<html>`;</li><li>a page row takes one candidate at a time, as in part 1; cell rows combine, with the rules in Task U8;</li><li>picks hold while moving between demo pages and reset on leaving them or reloading.</li></ul> The bar says all of this. | You open `/catalog/demo/list`, pick candidates in the bar, and see them on whole screens. No other screen changes. |

## Global Constraints

- **From the spec:** `AGENT_UI_RULES.md` and the manifest, the desktop scale rules and `pnpm lint:design-tokens`. The UI-architecture baseline never rises. Off limits: `package.json` dependencies, lockfiles, `tsconfig.json`, `.env*`, Prisma and auth code. QA runs on local servers only, read-only, in `개발QA점`.
- **Branches.** Each unit runs in its own worktree from the integration tip of `feat/design-tokens-semantic-layer` (run `env-bootstrap` after creating it), merges back after reviewer PASS, and is pushed. Same-repo Codex units run one at a time. PR #1119 stays a draft, and nothing merges to `dev` or `main`.
- **Only U3, U4 and U5 edit shared code,** and only so that a value their classes already set reads a setting (D3; U5 also adds the other toast look).
  - A changed class keeps its variant and property; only the value becomes a setting. No class, redesign declaration or state is added, apart from D3's one exception. A `text-<token>` class sets two values, the size and the line height, so it becomes two classes (below); that pair is the changed class, not an added one. Outside the changed classes, class strings, DOM, `data-*` attributes and props stay as they are.
  - Existing tests that assert a changed class are updated to the new class, never deleted.
- **Writing setting-backed classes.**
  - Desktop scales a length exactly where today's class scales, e.g. `rounded-[calc(var(--choice-card-radius)*var(--glint-ui-scale,1))]`. `--spacing` utilities (`h-9`, `px-4`, `-translate-y-1`) and today's `calc(…*var(--glint-ui-scale,1))` values scale. Border, ring and outline widths, shadows and fixed translates such as `-translate-y-[2px]` don't (Phase 2 D5). Text sizes and px line heights use `--glint-ui-text-scale`; hit areas use `--glint-ui-touch-scale`. Theme-token classes scale too. The desktop scale block (`globals.css:699`) redefines `--radius-xs` to `--radius-4xl`, `--radius-pill` and the named radii with `--glint-ui-scale`, and the `--text-*` sizes with `--glint-ui-text-scale`, so `rounded-lg`, `rounded-pill`, `text-xs` and the role text classes scale today. `rounded-full` (`calc(infinity * 1px)`) and ratio line heights don't.
  - Mobile reads settings directly, e.g. `rounded-(--choice-card-radius)`.
  - Add type hints where Tailwind can't infer the type: `text-[length:…]`, `border-[length:…]`, `ring-[length:…]`, `ring-(color:--…)`, `border-(color:--…)`, `font-(family-name:--…)`. Confirm the emitted CSS in the build.
  - Shadows are `shadow-(--choice-…)` and `hover:shadow-(--choice-…)`. tailwind-merge reads `shadow-[var(…)]` as a shadow color, so it wouldn't merge with a call site's `shadow-none` (checked with tailwind-merge 3.5 and Tailwind 4.2.1). A hover lift is `hover:translate-y-(--choice-…)`, holding a negative length.
  - A `text-<token>` class sets the size and the line height. It becomes `text-[length:…]` reading a size setting plus `leading-(…)` reading a line-height setting that holds the token's line height, the `leading-` class right after the size class in the same class string. tailwind-merge drops a line-height class when a font-size class follows it in the same `cn()` call (checked with tailwind-merge 3.5), so the pair merges as the token did: where a later variant's, size's or caller's font-size class overrides the token today, it drops both classes and the line height stays inherited, as today. Anywhere else breaks. In an earlier string, the size class that follows drops the `leading-` class. At the end of the `cn()` call, it lands on variants whose own text class overrides the token today, such as desktop Input's `v3` and `v3-pill`, which have no line height. Callers' own unprefixed `text-*` and `leading-*` classes win as they do today. A caller's prefixed token class, such as `md:text-base`, would take the setting's line height instead of its own; no caller passes one to a split component today.
- **Setting values.**
  - Declared once, in one block in the app's `globals.css` `:root` headed `/* Phase 3 catalog choices; stage 2 removes */`.
  - Unscaled, in today's unit: `16px`, or `2.25rem` where today's class is `h-9`.
  - A token class emits its token, such as `var(--radius-lg)`. Its setting holds the token's unscaled value, written out from the built theme: `0.5rem` for `rounded-lg`, `calc(0.5rem - 2px)` for `rounded-md`, `calc(0.5rem - 4px)` for `rounded-sm`, `50px` for `rounded-pill`, `0.75rem` for `text-xs`, `0.875rem` for `text-sm`, and the token's line height as Tailwind writes it, such as `calc(1 / 0.75)` for `text-xs`. Never `var(--radius-lg)` or `var(--text-xs)`: desktop's `:root` resolves those already scaled, so the class's scale factor would apply twice. Mobile writes them out the same way.
  - A setting whose value reads another variable, such as `hsl(var(--v3-text-muted))`, is resolved at the root. A cell that changes that variable sets the setting again (U6/U7 test this).
  - So a setting never reads a variable that a subtree overrides, because it would ignore the override. Today that is `--v3-selectable-border`, set inline by `AnimatedSlotList.tsx:181,228`; the classes that read it stay.
- **Gate.** U3 adds `{ name: "--choice-*", reason: "Phase 3 catalog choice; stage 2 removes" }` to `APP_DIVERGENCE_ALLOWLIST`. Check 3 needs no change: setting-backed classes carry no fixed px or rem (`desktopUtility`, `design-token-parity-gate.mjs:630`), and the recorder catches a missing scale factor.
- **Scale variable names.** Check 3 scans tests too. Desktop code names a `--glint-ui-*` variable only inside `var(…)` or in a literal `getPropertyValue("--glint-ui-…")`. Mobile files never contain `--glint-ui-` or `--v3-ui-scale`, comments and tests included.
- **Catalog code** lives in `components/app/catalog/` of each app and is imported only by the `/catalog` routes, `/catalog/demo/*` included (U1/U2 add a test). Tests that read a catalog registry live in the catalog's `__tests__/`.
  - `data-component` values start with `desktop_catalog_` or `mobile_catalog_`.
  - Manifest entries, one per component file (`.tsx` outside `__tests__/`), use `"layer": "organism"` and a `note` that starts "Catalog-only."
- **Sample content:** static Korean text from one file per app (`catalog-sample-content.ts`), and `catalog/demo/demo-content.ts` for the demo pages. Invented names only, no API calls, and no contact values: the demo pages show the placeholder `010-0000-0000` wherever a phone number appears, and no other phone-shaped value or e-mail address.
- **UI protocol:** each unit follows the start and finish report protocol in `AGENT_UI_RULES.md`.
- **Recorder runs.** Workers and reviewers can't log in to the local servers. For every unit, Main records the base and the candidate (T0, "How each unit is checked") and gives the diff report and both recordings to the reviewer.

## Review Focus

1. **Same value, every path.** A setting must compute today's value wherever the old class did:
   - on scaled shell routes, and on an unscaled screen such as `/forgot-password`, where the `,1` fallback applies;
   - on hover, on keyboard focus, when disabled, and with a touch pointer.

   Expected: the recorder's resting, hover, focus and touch passes are identical. Owner: T0 builds the passes; every unit is run through them.
2. **Call-site overrides.** `<InfoCard className="rounded-xl">`, `<Button className="h-8">` and the like must still win through `cn()`. Expected: only the override's value remains. Owner: U3/U4 tailwind-merge tests, one per setting-backed class family.
3. **Derived variables in cells.** A cell that sets `--ring` or `--v3-text-muted` must also reach settings whose default reads them, such as desktop's outline-button text, which reads `--v3-text-muted`. Expected: the cell's components show the candidate color. Owner: the U6/U7 derived-setting test and QA.
4. **Mobile's global focus rule.** After the split, with no `data-choice-focus` attribute anywhere, every element outlines exactly as before, 28px corners included. In narrowed cells, buttons, checkboxes and select boxes show the row's ring, while links, list rows and switches keep the outline without the 28px corners (switches lose it only in the field-focus ring cell, where they get the ring). Owner: U4 (rule and selector test), U7 (cells), and the recorder's focus pass on mobile real screens.
5. **Toaster default and hydration.** With no catalog mounted, `useToasterLook()` returns the app's default on the server and the client, and the default look renders today's markup apart from the card radius class. Owner: U5 tests and the recorder's toast targets.

---

## Settings (shared interface)

U3, U4 and U5 create the settings, and U6 and U7 set them in cells.

Names follow `--choice-<kind>[-<variant>][-<state>]-<property>`:
- properties: `radius`, `bg`, `fg`, `border-width`, `border-color`, `shadow`, `height`, `min-height`, `text-size`, `font-weight`, `line-height`, `padding-x`, `padding-y`, `opacity`, `lift`;
- states: `hover`, `disabled`, `error`;
- examples: `--choice-content-card-muted-radius`, `--choice-button-outline-hover-bg`, `--choice-field-disabled-opacity`.

Each app has a registry at `components/app/catalog/choice-settings.ts`:

```ts
export type ChoiceRowId = `C${1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16}`;
export interface ChoiceSetting {
  name: `--choice-${string}`;
  row: ChoiceRowId;
  today: string;                // the :root value, character for character
  consumers: readonly string[]; // repo-relative files that read the setting
}
export const CHOICE_SETTINGS: readonly ChoiceSetting[];
```

Kinds and properties per row. "D" is desktop and "M" mobile. A kind is split further wherever today's values differ. Each listed kind sets each listed property today, in the state named; what no setting can reach is in "Drawn looks" below (D3).

| Row | Kinds | Properties |
|---|---|---|
| C1 | D: `info-card`, `card`, `content-card`, `content-card-muted`, `content-card-outlined` (FormCard follows it), `body-card` (`APP_CONTENT_BODY_CARD_*`), `surface-card`, `card-shell`, `stat-mini`, `quick-action`, `alert`. M: `info-card`, `card`, `stat-mini`, `stat-mini-compact` (`.mini-stat`), `quick-action`, `alert`, `list-card` (`.list-card`), `sheet-info-card` (`.info-card`) | `radius` |
| C3 | `status-badge` and `tag-pill` (each the base class and the `sm` and `default` sizes, which hold the same values; `lg` untouched), and `badge`, in both apps | `text-size`, `font-weight`, `padding-x`, `padding-y`. Also `line-height` on `badge`, which its `text-xs` sets. StatusBadge and TagPill set no line height today: `cn()` drops their base `leading-none`, because each size adds a text class after it, so they take the parent's. Their C3 line height is drawn (below) |
| C4 | D: `button` (default, md, lg), `button-sm`, `field` (v3 and search inputs, form fields, native select, select trigger), `field-sm` (select `sm`), `input` (plain). M: `button` (default, md, lg), `button-sm`, `select-trigger`, `field` (text fields, native select) | `height`. Also `min-height` on D `field`, set today by its `min-h-` classes: `V3_INPUT_CONTROL_HEIGHT_CLASS_NAME` (the v3 input; select triggers take it too), `APP_FORM_CONTROL_CLASS_NAME` and the native select |
| C5 | D: `field`, `input`, `textarea`, `select-content`, `select-item`. M: `field`, `textarea`, `select-trigger`, `select-content`, `select-item` | `radius` |
| C6 | D: `field`, `form-field`, `textarea`, `select-item`, `field-sm`, `input`. M: `select-trigger`, `select-item` | `text-size`, and line heights where a token class is replaced |
| C7 | Fields. D: `field` (v3 and search inputs, native select, select trigger), `form-field`, `input`, `textarea`. M: `field` (v3 input, native select), `input`, `textarea`, `select-trigger` | `border-width` |
| C7 | The fields above, plus `checkbox` and `switch`, in both apps | `disabled-opacity` |
| C7 | M `field`: the v3 input and the native select, the only fields with a disabled fill today | `disabled-bg` |
| C7 | Fields whose error border isn't burgundy today. D: `input` (the `error` prop's class), `select-trigger` (`aria-invalid:`). M: `input`, `select-trigger` | `error-border-color` |
| C7 | M `input-field` (InputField's error class) | `error-bg` |
| C9 | `button` | `font-weight` |
| C10 | `button-primary`, `button-soft`, `button-outline`, `button-destructive`. D: positive/default, secondary/subtle, outline/neutral, destructive/negative. M: default, secondary, outline, destructive | Where the two apps' looks differ, each of these that the variant's classes set: `bg`, `fg`, `border-color`, `shadow`, `hover-bg`, `hover-fg`, `hover-shadow`, `hover-lift`. Also `border-width` on `button-outline` (desktop 2px from the base `border-2`, mobile 1px) |
| C11 | `checkbox` | `radius` |
| C12 | `modal`. D: `APP_DIALOG_SURFACE_CLASS_NAME`. M: dialog content and `two-button-modal-look` | `radius` |
| C13 | `toast-card` (created in U5) | `radius` |
| C15 | none: a drawn look (D7) | — |

- **C2, C8, C14 and C16 add no setting.** C2 and C8 are drawn (below). C8 cells also set `--ring`, which buttons, checkboxes and mobile's select boxes already read. C14 cells rewrite existing text tokens and text settings (D8). C16 cells set `--v3-text-muted`.
- **Values from the other app** (C10, C13) are that app's computed values, written as literals, since a variable such as `--secondary` holds different colors in the two apps.
- **Today's small select renders at 38px, not the spec's 32.** Its `h-8` sits on the base's `min-h-[calc(38px*…)]`, which `cn()` keeps (`select.tsx:59`). So each C4 candidate also sets `field`'s min-height, to its small height: larger fields keep their own height, and the small select comes down to it. The today cell shows the 38px.

### Drawn looks

The catalog draws these looks itself (D3), in two files:
- `choices.module.css` for cell rows. Every selector starts with the cell's local class. Global class names such as `.list-card` are written `:global(.list-card)`, or the module renames them.
- `page-choices.css` (desktop only) for C6, a page row. Select rows render outside every cell, so no selector that starts from a local class reaches them. It is a global stylesheet imported by `PageChoiceSwitcher`, and every selector starts with an `html[data-choice-…]` attribute that only the switcher sets.

Both are unlayered, so a rule beats every utility on its element, in every state. A rule therefore never sets a property in a state where the kind styles that property itself:
- a hover rule sits inside `@media (hover: hover)`, as Tailwind 4 writes `hover:`;
- a resting rule for a property the kind changes on hover applies always without `(hover: hover)`, and only on `:not(:hover)` with it;
- disabled and focus rules use `:disabled` and `:focus-visible`.

| Row and facet | Attribute and values | Where | What the CSS sets |
|---|---|---|---|
| C2 surface (whole) | `data-choice-card-surface`: `border-gray`, `border-light`, `shadow`, `fill` | Content-card roots: the child of a sample body with `data-choice-kind="content-card"`, and every `.list-card` and `.info-card` in the cell, with no sample id in the selector (mobile) | white, or `--v3-dim-white` for `fill`; a 1px border in `#818b98` or `--v3-border`, or none; box shadow `--shadow-card`, or none |
| C3 badge line height | `data-choice-badge-line-height`: `12`, `14`, `16` | The StatusBadge and TagPill roots in the cell, selected by sample id: `[data-catalog-sample^="badge/app-ui-status-badge/"] > [data-catalog-sample-body] > *`, and likewise for `badge/app-ui-tag-pill/`. Mobile's StatusBadge renders no `data-slot`, and part 2's DOM stays as it is | line height: that many px on mobile, `calc(<n>px * var(--glint-ui-text-scale, 1))` on desktop. The cell's `badge` gets its line height from its setting |
| C6 weight (whole, desktop) | `data-choice-field-weight`: `400`, `500`, on `<html>` | `input`, `textarea`, `select`, `[data-slot=select-trigger]`, `[data-slot=select-item]` | font weight. An empty native select (`:has(> option[value=""]:checked)`) and a select trigger showing its placeholder (`[data-placeholder]`) keep regular weight, and placeholders keep their own class |
| C6 touch (desktop) | `data-choice-touch-text="16"`, on `<html>` | `html`, inside `@media (pointer: coarse)` | each C6 text-size setting, to `calc(16px / var(--glint-ui-text-scale, 1))`. The declarations are `!important`, so the demo pages' inline C14 values on `<html>` don't hide them (U8); cells still override what they inherit |
| C7 disabled fill | `data-choice-disabled-fill="gray"` | disabled `input`, `textarea`, `select` and `[data-slot=select-trigger]` | background `hsl(220 20% 97%)`, which mobile's `field` already has through its `disabled-bg` setting |
| C7 error fill | `data-choice-error-fill="light"` | `input`, `textarea`, `select` and `[data-slot=select-trigger]` in samples whose id ends in `/error` | background `--v3-burgundy-light`, which InputField already has through its `error-bg` setting |
| C8 chips (desktop) | `data-choice-ring`: `navy`, `primary`, `light-blue` | a focused `[data-slot=form-chip]` | ring color `--ring` |
| C8 field focus (whole) | `data-choice-field-focus`: `glow-10`, `glow-25`, `ring` | focused `input`, `textarea`, `select`, `[data-slot=select-trigger]` and `[data-slot=switch]` (the spec puts switches with fields) | primary border, plus a 3px inset glow at 10% or 25%, or a 2px `--ring` ring outside a 2px white gap. A switch has no border, so it shows only the glow or the ring. On mobile, a switch in the `ring` cell also gets `outline: none`, because it now has a ring of its own |
| C8 narrowing (mobile) | `data-choice-focus="narrow"`, on every non-today C8 cell | read by mobile's `globals.css` (U4), not by the catalog CSS | the global outline leaves buttons, checkboxes and select boxes, and the 28px focus corners leave everything in the cell. Switches keep the outline: their own mark is a faint 10% glow |
| C10 desktop look (mobile) | `data-choice-button-look`: `primary`, `destructive`, `outline`, matched with `~=`, because the demo scope can carry several at once (U9) | the cell's `[data-slot=button]` with the matching `data-variant`: `default` for `primary`, `destructive`, or `outline` | primary and destructive: on hover, `translate: 0 -2px`, and `--tw-shadow` set to desktop's hover shadow for that variant (setting `box-shadow` itself would hide the focus ring). Outline: resting text `--v3-text-muted` |
| C15 field font | `data-choice-field-font="inherit"`, on the C15 body cells | `input`, `textarea`, `select` and `[data-slot=select-trigger]` in the cell | `font-family: inherit`, so the five `font-[Pretendard]` fields follow the cell's candidate `font-family` (D7) |

---

### Task T0: Style recorder (Main)

**Files (outside the repo):** `~/.local/state/dev-guru-briefs/design-tokens-phase3/style-record/`: `record.cjs`, `diff.cjs`, `targets.cjs`, `README.md`, `auth/` (saved login state, mode 0600, never copied into the repo or a report), and one directory per recording.

**Interfaces:**
- Produces:
  - `node record.cjs --app desktop|mobile --base-url <url> --set real|catalog --now <iso> --out <dir> [--mutate <selector> | --mutate-hover <selector> | --mutate-focus <selector>] [--page <row>:<candidate>]` writes one JSON file per target, width and pointer. `--mutate` sets the element's inline `border-radius` to `3px`. `--mutate-hover` and `--mutate-focus` inject `<selector>:hover` or `<selector>:focus-visible` `{ border-radius: 3px !important }`. `--page` (catalog only) first chooses that candidate in the page switcher, through its `data-page-choice-row` and `data-page-choice-option` attributes (U6/U7), and adds the leave-and-return check below.
  - `node diff.cjs <dirA> <dirB> [--part <name>] [--report]` prints the differences grouped by key and property, each with the states it appears in. It exits 1 if there is a difference (a key in only one recording is one), if the two recordings hold different targets, widths or pointers, if the two `notHovered` lists differ, or if either recording skipped an element (failed to record it). With `--report` it always exits 0; Main reads that report for page candidates.
  - `node diff.cjs <dirA> <dirB> --expect <key> --in rest|hover|focus` is the self-test check. It exits 0 only if every difference is a corner radius of `<key>`, and:
    - `rest`: the differences include `rest`. A mutated element also differs in every hover, focus and open state that records it.
    - `hover`: they are all in `hover:` states, and include `hover:<key>`.
    - `focus`: they are all in `focus:<key>`.
  - `node diff.cjs --twins <dir>` compares, within one recording, each sample in a `[data-choice-cell="today"]` with the part-2 sample of the same id. It also fails if a today-cell sample has no part-2 twin, unless its family is `cell-only` (U6).
  - `node diff.cjs --cells <dir>` prints, within one recording, each non-today cell's differences from the today cell of the same row and facet, sample by sample. It is a report for QA and never fails.
  - Record shape: `{ target, width, pointer, coarse, ready, page, skipped, notHovered: { [key]: reason }, states: { [state]: { [key]: { [property]: value } } } }`, where `ready` is the marker the ready check found, `page` is the `--page` choice or null, and a state is `rest`, `hover:<key>`, `focus:<key>` or `open:<key>`.
  - Keys:
    - on the catalog: the `data-catalog-part`, `data-choice-row`, `data-choice-facet`, `data-choice-cell` and `data-catalog-sample` values above the element, then its path inside its sample. Portaled parts and toasts are keyed under the sample that opened them;
    - on real screens: the target, then the path from `body`;
    - a path step is the tag and nth-of-type. `::before`, `::after` and `::placeholder` are keys of their own. Attributes are not recorded.

- [ ] **Write the recorder.**
  - **Browser:** Playwright Chromium (1.58) from `frontend/package.json`, through `createRequire`. Each app's context reuses `auth/<app>.json` and logs in again only when sent to the login page (the local auto-login allows 5 logins per 15 minutes).
  - **Page setup:** `page.clock.setFixedTime(--now)`; inject `*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}`; wait for `document.fonts.ready` and for the target's ready condition (below). The run fails if that condition doesn't hold within 20 s.
  - **Properties:** font family, size, weight, line height and letter spacing; color, background color and image, opacity; each side's border width, style, color and radius; box shadow; outline width, style, color and offset; padding; width, height, min-height and gap; transform, translate, scale and rotate.
  - **States,** with no cap on elements:
    - at rest;
    - hover over every `button`, `a[href]`, `input`, `textarea`, `[role=checkbox]`, `[role=switch]`, `[role=radio]`, `[role=tab]` and `[data-slot=select-trigger]`, and on the catalog every sample root, that can take the pointer: visible, not `:disabled`, computed `pointer-events` not `none`, and, once scrolled into view, hit by `elementFromPoint` at its centre (itself or a descendant). The run fails unless a hovered element then matches `:hover`. The rest go into `notHovered` with the reason; their resting styles are still recorded. Disabled and loading buttons (`disabled:pointer-events-none`) land here;
    - keyboard focus on every enabled, visible element with `tabIndex >= 0`: press Shift, call `focus()`, and fail the run unless the element matches `:focus-visible` (Shift then `focus()` matches in this Chromium, even after a click);
    - while a modal is open (`[aria-modal=true]`, such as the notifications dialog), hover and focus run only inside it, because the page behind it is inert; rest still records the whole page;
    - after each hover or focus, record the element's sample on the catalog, or the element's own subtree on real screens;
    - openers: click each `[data-catalog-opener]` and record the portaled `[role=dialog]`, `[role=listbox]` or `[role=menu]` subtree, with hover and focus inside it as above, then press Escape;
    - each toast button: record the toaster subtree, hover and focus the toast, then close it. Toasts close themselves after 3 s on mobile and 4 s on desktop, and `setFixedTime` keeps timers running, so the run fails if a toast is gone before its recording ends;
    - page runs (`--page`): before choosing the candidate, fire part 2's first toast button, keep its toaster subtree as a reference, and close it. After recording, click the app's navigation link to the clients list (a client-side navigation), and fail unless `<html>` then carries no `data-choice-*` attribute and no inline `--choice-*` property. Then go back, fire the same toast button, and fail unless its toaster subtree computes the same as the reference.
  - **Touch:** a context with `hasTouch: true`. Each record stores `matchMedia("(pointer: coarse)").matches`, and a touch run fails if it is false. The touch context records rest and focus only: Tailwind 4 applies `hover:` classes only under `(hover: hover)`, which a touch context doesn't match.
  - **Normalize before comparing:** drop shadow layers whose offsets, blur and spread are all zero, and round lengths to 0.01px.
- [ ] **Write the targets.** The recorder only navigates and opens dialogs, sheets and menus. It never submits.
  - **Desktop real screens** at 1280 and 1600, and at 1280 with touch: the clients list; the detail panel of the test client (dev id 523, 개발QA점); settings; messages; the notifications dialog, opened; `/forgot-password`. It replaces `/select-branch`, which picks the test account's only branch at once and moves to `/dashboard` (`select-branch/page.tsx`, the auto-select for one branch and a non-owner). Like `/select-branch`, `/forgot-password` sits outside the scaled shell, so every scaled class takes its `,1` fallback, and it has a v3 field and a button.
  - **Mobile real screens** at 390: the clients list, the test client's detail sheet, and the employees list.
  - **Catalog:** desktop `/catalog` at 1280 and 1600, and at 1280 with touch; mobile `/catalog` at 390.
  - **Ready conditions,** one per target, so an error page, the login page or a half-loaded list is never recorded:
    - the URL path is the target's;
    - real screens: the target's marker is visible, and no `[aria-busy="true"]` or skeleton element is left (T0 notes each target's skeleton markup from its loading state). Markers: the test client's row on the clients list, which also places the session in 개발QA점; the test client's name in the detail panel or sheet; the test provider's row (dev id 187) on the employees list; the page heading on settings and messages; `[aria-modal=true]` for the notifications dialog; the `비밀번호 찾기` heading on `/forgot-password`;
    - the catalog: `[data-catalog-part="inventory"]`, and `[data-catalog-part="choices"]` once U6 or U7 has landed.
- [ ] **Self-test on real screens,** at the integration tip:
  - two recordings give `diff.cjs` exit 0;
  - three mutated recordings, each against a plain one, pass `--expect`: `--mutate` on a card (`--in rest`), `--mutate-hover` on a button (`--in hover`), and `--mutate-focus` on a link (`--in focus`);
  - with `pnpm dev:be` stopped, a real-screen recording fails its ready check;
  - the touch records show `coarse: true`.

  Note the tip as `BASE0`, the real-screen base for the phase-close comparison.

**How each unit is checked (Main).** Start `pnpm dev:be` once. Record the base, with `pnpm qa:fe` and `pnpm qa:mobile -- --port <port>` started from this worktree at the integration tip, then the candidate, with the servers started from the unit worktree. Record both back to back with the same `--now`, and compare them with `diff.cjs`. A difference that the data explains, such as a row added between the two recordings, is re-recorded, not waived. A recording from an earlier session is never reused.

### Task U1: Desktop catalog page and part 2

**Files:**
- Create:
  - `frontend/src/app/(protected)/catalog/page.tsx` and `page.test.tsx`;
  - `frontend/src/components/app/catalog/`: `DesktopCatalog.tsx`, `CatalogReadout.tsx`, `CatalogSection.tsx` (with `CatalogSample`), `catalog-sample-content.ts`, `catalog.module.css` (layout only);
  - `catalog/inventory/`: `InventoryButtons.tsx`, `InventoryInputs.tsx`, `InventoryCards.tsx`, `InventoryBadges.tsx`, `InventoryToasts.tsx`, `inventory-checklist.ts`;
  - `catalog/__tests__/`: `catalog-isolation.test.ts`, `CatalogReadout.test.tsx`, `inventory.test.tsx`.
- Modify: `docs/design-system/component-manifest.json`.

**Interfaces:**
- Produces:
  - `export default function CatalogPage()`: calls `notFound()` unless `process.env.NODE_ENV === "development"`, otherwise renders `<DesktopCatalog />`.
  - `DesktopCatalog()` (client): the readout, then part 2 under `data-catalog-part="inventory"`. U6 inserts part 1 between them. Its root is `h-full min-h-0 overflow-y-auto`, the page's only scroll container, because desktop `<main>` and its body wrapper are `overflow-hidden` (`V3MainContent.tsx:41,51`).
  - `CatalogSample({ sampleId, label, importPath, frame, choiceKind, children })`:
    - It renders `<div data-catalog-sample={sampleId}>`, holding `<div data-catalog-sample-body data-choice-kind={choiceKind}>{children}</div>` and then its label and import path. Part 1's CSS finds content cards through `choiceKind` (U6).
    - `frame: "inline" | "card"`. A card frame has a fixed width: `calc(320px*var(--glint-ui-scale,1))` on desktop, `320px` on mobile. It is the same in part 2 and in cells, so twins match.
    - A sample's ancestors (sections, rows, cells) set no inherited text style: font, size, weight, line height, color or letter spacing. Labels style themselves, so a sample inherits the same text in part 2 and in a cell.
  - Sample ids follow `<family>/<component>/<variant>/<size>/<state>`, e.g. `button/ui-button/positive/sm/disabled`. The last segment is the state: `rest`, `disabled`, `error`, `loading`, `selected`, `checked`, or another the source checklist names. Another variant dimension, or a combined state, joins its segment after a `.` (`positive.full`, `checked.disabled`), and underscores in prop values become hyphens. The family `cell-only` is reserved for part 1 (U6).
  - `export const INVENTORY_SAMPLE_IDS: readonly string[]` in `inventory/inventory-checklist.ts`: the source checklist below, each id with a comment citing its source line.

- [ ] **Write the source checklist.** For each component in the build table below, list from its source every `cva` variant value and every prop that changes its classes, such as `size`, `density`, `colorIndex`, `disabled`, `isLoading`, `error`, `checked`, `selected` and `interactive`. Part 2 shows each variant value and each state at least once, besides what the table asks. The table misses some, such as StatMini's loading state (both apps), desktop StatMini's `interactive` and `disabled`, and its four `colorIndex` colors. The reviewer checks the checklist against the source.
- [ ] **Write the failing tests.**
  - `page.test.tsx`, with `next/navigation`'s `notFound` mocked to throw: it is called when `NODE_ENV` is `production` and when it is `test`. With `development`, the page renders `DesktopCatalog` (mocked).
  - `catalog-isolation.test.ts`, which scans `frontend/src`:
    - no file outside `components/app/catalog/` and `app/(protected)/catalog/` imports `components/app/catalog`;
    - no source outside them contains a route literal matching `/["'`]\/catalog(?=["'`/?#])/`. (`@/features/system-templates/catalog` must not match.)
  - `CatalogReadout.test.tsx`:
    - The readout reads the scales only through the literal calls `getPropertyValue("--glint-ui-scale")` and `getPropertyValue("--glint-ui-text-scale")`. A value that isn't a plain number is resolved by a hidden probe element whose width is the literal `calc(var(--glint-ui-scale) * 1000px)` or `calc(var(--glint-ui-text-scale) * 1000px)`, read back through `getComputedStyle(probe).width` and divided by 1000. On `<html>` at 1280 the scale reads `0.8`, because the root hook writes it inline, but the text scale reads the unresolved `max(0.8, .875)` (checked 2026-12-18).
    - The test stubs `CSSStyleDeclaration.prototype.getPropertyValue` to answer by `name.endsWith("-text-scale")` (0.875) and `name.endsWith("-ui-scale")` (0.8), so the test never writes a scale variable's name. It sets `innerWidth` 1280 and makes `matchMedia("(pointer: coarse)")` false. The readout shows `1280`, `0.8`, `0.875` and `fine`.
    - A second case answers the text scale with `max(0.8, .875)` and stubs the probe's computed width as `875px`. The readout still shows `0.875`.
    - It re-reads the width and pointer type on `resize`, and both scales whenever `useGlintUiScaleValue()` changes: the root hook writes the new scale in the animation frame after a resize and only then publishes it (`useGlintUiScale.ts:96-104`), so a read during the resize event shows the previous scale. After the mocked hook value changes from 0.8 to 0.99 with new stubbed reads, it shows the new values.
  - `inventory.test.tsx`: every family section renders; inside `[data-catalog-part="inventory"]`, every id in `INVENTORY_SAMPLE_IDS` is present once, and no other sample is; each sample shows its import path.
- [ ] **Run them.** `pnpm --filter babyjamjam-admin test -- catalog` fails: the modules don't exist.
- [ ] **Build the page, readout and part 2.** Use the real components and the props real screens use:

  | Section | Components (import path) | Shown |
  |---|---|---|
  | Buttons | `ui/button` Button | every variant × default, md, sm, lg, icon; at rest, disabled, loading |
  | Inputs | `ui/input` Input (each variant), `ui/textarea`, `ui/select` (default and `sm`), `app/ui/form-section` (FormTextInput, FormNativeSelect, FormChip, FormSwitchRow), `ui/checkbox`, `ui/switch`, plus the census's other text-input molecules | empty, filled, disabled, error where the component has one, checked or selected |
  | Cards | `ui/card`, `ui/card-shell`, `ui/surface-card`, `ui/app-surface` (AppContentCard default, muted, outlined, and the body-card constants), `app/v3/InfoCard`, `app/v3/FormCard`, `app/v3/StatMini` (both densities), `app/v3/QuickActionButton`, `ui/alert` (each variant) | at rest, and each state the source checklist names, such as StatMini loading; hover is shown by pointing |
  | Badges and pills | `app/ui/status-badge` (StatusBadge each tone, `sm` and `lg`; StatusPill), `app/v3/StatusBadge` (deprecated wrapper), `app/ui/tag-pill`, `ui/badge` (each variant) | each tone |
  | Toasts | buttons that call `toast()` from `@/hooks/use-toast` | default, success and destructive, each with a title only, a title and a description, and a description only; a long title |
  | Overlays (for C5 and C12) | a `ui/dialog` Dialog opened by a button | open, through its opener |

  Duplicates sit next to each other. Every enabled button that opens a portaled part (the dialog's trigger, and each enabled Select trigger) carries `data-catalog-opener`. A disabled trigger carries none, because the recorder would click it and find nothing open. Nothing renders open on load: an open overlay blocks pointer events and traps focus for the whole page.
- [ ] **Register the catalog organisms in the manifest** (see Global Constraints).
- [ ] **Verify.**
  - Frontend `test`, `tsc --noEmit`, `lint` and `build` pass.
  - `pnpm lint:design-tokens` passes, and `lint:ui-architecture --platform frontend` shows no rise.
  - On `pnpm qa:fe` at 1280, `/catalog` renders and the readout shows 0.8 and 0.875; at 1600 it shows 0.99 and 0.99, also after resizing from 1280; the wheel scrolls the page to its last sample.
  - Main's recorder: desktop `real`, base against candidate, is identical.
- [ ] **Commit:** `feat(catalog): desktop /catalog page with the component inventory`

### Task U2: Mobile catalog page and part 2

**Files:** the same set under `mobile/src/app/(shell)/catalog/` and `mobile/src/components/app/catalog/`, with `MobileCatalog.tsx` in place of `DesktopCatalog.tsx`, plus the manifest.

**Interfaces:** as U1, with `MobileCatalog()`. The readout shows the width and pointer type, and "no scale". Card frames are 320px wide, as in cells. The shell root and app shell are `overflow-hidden` (`(shell)/layout.tsx:64,69`), so `MobileCatalog`'s root is its own scroll container: `flex h-[calc(100dvh-176px)] min-h-0 flex-col`, with a `min-h-0 flex-1 overflow-y-auto` region inside. On this route `<main>` is `min-h-[100dvh] flex flex-col p-4 pb-24 pt-20` (`V3MainContent.tsx:44-50`), a minimum height, so `h-full` wouldn't bound the root; 176px is main's top and bottom padding.

- [ ] **Write the failing tests and run them**, as in U1, without the scale stubs (`pnpm --filter babyjamjam-admin-mobile test -- catalog`).
- [ ] **Build the page and part 2:**
  - U1's sections with the mobile components, including the Button variants `v3`, `v3-soft`, `v3-outline` and `neutral`;
  - `app/v3/Input`, `app/v3/InputField`, and StatMini in both densities (the compact one renders `.mini-stat`);
  - a toast with `ToastAction`;
  - overlays: a `ui/dialog` Dialog and a `MobileTwoButtonModal`, each opened by a button with `data-catalog-opener`. The modal is controlled, so its opener sets local `open`, with `onOpenChange={setOpen}`, and `onCancel` and `onConfirm` close it;
  - redesign samples, rendered with the real components and importing `redesign.css` as those pages do: `ListCard` (`mobile-redesign/primitives`) inside a bare `div.shell-content` with no `data-slot`, since the employees page's `data-slot="employees-content"` switches on page-wide `body:has()` rules; and the detail sheet's `InfoCard` with `InfoRow`, plain, `padded` and loading.
- [ ] **Register the catalog organisms in the manifest.**
- [ ] **Verify** as in U1, for mobile, on `pnpm qa:mobile -- --port <port>` at 390.
- [ ] **Commit:** `feat(catalog): mobile /catalog page with the component inventory`

### Task R1: The recorder's catalog self-test (Main)

- [ ] After U1 and U2 merge, for both apps' `--set catalog`:
  - two recordings give `diff.cjs` exit 0;
  - `--mutate` on a card sample (`--in rest`), `--mutate-hover` on a button sample (`--in hover`) and `--mutate-focus` on a field sample (`--in focus`) pass `--expect`, each keyed under its sample;
  - no record reports skipped elements.

  Note the tip as `BASE1`, the catalog base for the phase-close comparison.

### Task U3: Desktop settings

**Files:**
- Modify:
  - `frontend/src/app/globals.css` (the settings block);
  - `frontend/src/components/ui/`: `button`, `input`, `select`, `textarea`, `checkbox`, `switch`, `badge`, `card`, `app-surface`, `surface-card`, `alert`;
  - `frontend/src/components/app/ui/`: `form-section`, `status-badge`, `tag-pill`;
  - `frontend/src/components/app/v3/`: `InfoCard`, `StatMini`, `QuickActionButton`;
  - `packages/shared/scripts/design-token-parity-gate.mjs` and `.test.mjs`;
  - existing tests that assert changed classes.
- Create: `frontend/src/components/app/catalog/choice-settings.ts`, and in `catalog/__tests__/`: `choice-settings.test.ts` and `choice-settings-merge.test.ts`.

**Interfaces:**
- Consumes: "Settings" above.
- Produces: desktop `CHOICE_SETTINGS`, and every desktop setting in rows C1–C12, declared and consumed.

- [ ] **Write the failing tests.**
  - `choice-settings.test.ts` reads `src/app/globals.css` and checks that:
    - the `--choice-*` declarations in `:root` are exactly the registry's names, each with its `today` value;
    - no `--choice-*` is declared anywhere else in the file;
    - each consumer file contains its setting's name;
    - every row is in C1–C13.
  - `choice-settings-merge.test.ts`: for each setting-backed family, `cn(<the class the component now uses>, <override>)` returns the override alone. Families and overrides:

    | Family | Override |
    |---|---|
    | radius | `rounded-xl` |
    | height | `h-8` |
    | min height | `min-h-0` |
    | background, hover background | `bg-white`, `hover:bg-white` |
    | text color, hover text color | `text-v3-dark`, `hover:text-v3-dark` |
    | border width | `border-2` |
    | border color | `border-v3-border` |
    | shadow, hover shadow | `shadow-none`, `hover:shadow-none` |
    | hover lift | `hover:translate-y-0` |
    | text size | `text-sm` |
    | line height | `leading-5` |
    | font weight | `font-bold` |
    | padding | `px-2`, `py-1` |
    | disabled opacity | `disabled:opacity-40` |
    | error border color | `border-v3-border`; `aria-invalid:border-v3-border` on select triggers |
    | disabled background, error background (mobile) | `disabled:bg-white`, `bg-white` |
    | font family | `font-sans` |

    It also checks two internal overrides: SurfaceCard's radius class beats CardShell's, and the outline button's border-width setting beats the base `border-2`. And each component whose text token became two classes holds the `leading-` class in its rendered class list in every variant and size whose list held the token before, and no `leading-(--choice-` class in the others, such as desktop Input's `v3` and `v3-pill`.
- [ ] **Run them.** `pnpm --filter babyjamjam-admin test -- choice-settings` fails.
- [ ] **Declare the settings and the registry,** with values taken from the current tip's built CSS.
- [ ] **Rewrite each property's class to read its setting** (Global Constraints). Update the class assertions in existing tests.
- [ ] **Add the gate allowlist entry,** with a test: a `--choice-x` defined only in frontend `:root` passes Check 2.
- [ ] **Verify.**
  - Frontend `test`, `tsc`, `lint` and `build` pass, and so do the shared tests and `lint:design-tokens`.
  - Run `lint:ui-architecture --platform frontend`. Re-anchor with `--update` if class strings moved; the counts don't rise.
  - The reviewer reads the diff line by line: each changed class keeps its variant and property and only reads a setting, and no new state class appears (D3).
  - Main's recorder: desktop `real` and `catalog`, base against candidate, are identical. Main also runs the Phase 2 cascade probe (`~/.local/state/dev-guru-briefs/design-tokens-phase2/cascade-probe/`) on the candidate's `globals.css`.
- [ ] **Commit:** `refactor(design-tokens): desktop components read catalog choice settings`

### Task U4: Mobile settings

**Files:**
- Modify:
  - `mobile/src/app/globals.css`: the settings block, and the global focus rule at :845–849;
  - `mobile/src/components/ui/`: `button`, `input`, `select`, `textarea`, `checkbox`, `switch`, `badge`, `card`, `alert`, `dialog`;
  - `mobile/src/components/app/ui/`: `form-section`, `status-badge`, `tag-pill`, `two-button-modal-look.ts`;
  - `mobile/src/components/app/v3/`: `InfoCard`, `StatMini`, `QuickActionButton`, `InputField` (`app/v3/Input` has no classes of its own);
  - `mobile/src/components/app/mobile-redesign/redesign.css`: `.list-card` (:591), `.info-card` (:1967) and `.mini-stat` (about :381) read their settings.
- Create: the mobile registry and the two tests as in U3, and `mobile/src/components/app/catalog/__tests__/globals-focus-rule.test.ts`.

**Interfaces:**
- Produces:
  - mobile `CHOICE_SETTINGS`, rows C1–C12;
  - `export const NARROW_FOCUS_ATOM_SELECTORS: readonly string[]` in the registry file;
  - the focus rule, split in place into two rules:
    ```css
    *:focus-visible:not(input):not(select):not(textarea):not(:where([data-choice-focus="narrow"] :is(<ATOMS>))) { outline: 2px solid hsl(var(--primary)); outline-offset: 2px; }
    *:focus-visible:not(input):not(select):not(textarea):not(:where([data-choice-focus="narrow"] *)) { border-radius: 28px; }
    ```
    `<ATOMS>` is `NARROW_FOCUS_ATOM_SELECTORS` joined. It lists C8's atoms that have a visible focus ring of their own: `[data-slot="button"]`, `[role="checkbox"]` and `[data-slot="select-trigger"]`. The switch is left out: its own mark is a faint 10% inset glow, so it keeps the outline (Drawn looks). Mobile has no chip in C8's scope. Both rules keep specificity (0,1,3), stay unlayered and stay where the old rule was.

- [ ] **Write the failing tests:** U3's two tests for mobile (rows in C1–C13), and `globals-focus-rule.test.ts`, which reads `src/app/globals.css` and checks:
  - the two selectors are exactly as above, with `<ATOMS>` equal to the exported list;
  - the old combined rule is gone, and nothing else in the file changed position;
  - rendering each listed atom gives a `className` with its focus ring class: `focus-visible:ring-2` on the button and the checkbox, `focus-visible:ring-[3px]` on the select trigger.
- [ ] **Run them** (`pnpm --filter babyjamjam-admin-mobile test -- choice-settings focus-rule`). They fail.
- [ ] **Declare the settings, rewrite the classes and the redesign rules, and split the focus rule.**
- [ ] **Verify** as in U3, for mobile, with the recorder's mobile `real` and `catalog` sets and without the cascade probe. The focus pass on mobile real screens must show the same outlines and 28px corners.
- [ ] **Commit:** `refactor(design-tokens): mobile components read catalog choice settings`

### Task U5: Toaster looks in both apps

**Files:**
- Create: `frontend/src/components/ui/toaster-look.ts` and `mobile/src/components/ui/toaster-look.ts`, with tests.
- Modify:
  - both `ui/toaster.tsx` files and their tests;
  - both `globals.css` (`--choice-toast-card-radius: 0.5rem`) and both registries;
  - the manifest.

**Interfaces:**
- Produces, in each app:
  ```ts
  export type ToasterLook = "card" | "bar";
  export const DEFAULT_TOASTER_LOOK: ToasterLook; // desktop "card", mobile "bar"
  export function setToasterLook(look: ToasterLook | null): void; // null restores the default
  export function useToasterLook(): ToasterLook; // useSyncExternalStore; server snapshot = default
  ```
- **Desktop bar look:** mobile's dark bar, written with desktop scaling:
  - icon discs for success and destructive, white text (14.5px title, 13px body), the corner close disc;
  - `data-variant` on each toast;
  - desktop's position and `{toast.action}` as today.
- **Mobile card look:** desktop's card, unscaled:
  - tone surfaces from mobile's `app/ui/status-surface.ts`, a 1px border, `shadow-lg`, `rounded-(--choice-toast-card-radius)`;
  - 14px title and body, and the close button inside the top right, shown on hover and focus;
  - `ToastAction` text in primary blue (`text-primary`), still dismissing;
  - mobile's position.

- [ ] **Write the failing tests.**
  - **Store:** the default first; `setToasterLook("bar")` re-renders subscribers with `"bar"`; `null` restores the default; `renderToString` gives the default.
  - **Default look:** for default, success and destructive toasts, each once with a title and a description and once with a description only, with `closeSize` `"touch"` and `"compact"`, and on mobile for a toast with a `ToastAction` (desktop has none), each element's `className` equals today's string, pasted into the test as literals, except desktop's radius class. The compact close button renders on the service-record pages, which the recorder doesn't visit, so this test is its only guard.
  - **Other look:**
    - desktop bar: `bg-v3-dark`, a disc on success and destructive, the close button labelled "알림 닫기";
    - mobile card: the tone surface classes, the radius setting class, and `ToastAction` with `text-primary` still dismissing;
    - in both, a toast with a description only renders its description and no title element. Most real toasts pass no title.
- [ ] **Run them.** They fail.
- [ ] **Implement both looks and the stores.**
- [ ] **Verify.**
  - Both apps' `test`, `tsc`, `lint` and `build` pass, and so does `lint:design-tokens`.
  - Main's recorder: both apps' `real` and `catalog` (toasts included), base against candidate, are identical.
- [ ] **Commit:** `feat(toaster): each app's toaster can show the other app's look`

### Task U6: Desktop part 1

**Files:**
- Create, under `frontend/src/components/app/catalog/choices/`:
  - `CatalogChoices.tsx`, `ChoiceRow.tsx`, `ChoiceCell.tsx`, `PageChoiceSwitcher.tsx`;
  - `choice-candidates.ts`, `small-text-minimum.ts`, `catalog-fonts.ts`, `choices.module.css`, `page-choices.css`;
  - `__tests__/`.
- Modify: `DesktopCatalog.tsx` (part 1 goes above part 2), and the manifest.

**Interfaces:**
- Consumes: `CHOICE_SETTINGS`, `setToasterLook`, `CatalogSample`.
- Produces:
  ```ts
  export interface ChoiceCandidate { id: string; label: string; values: Readonly<Record<string, string>>;
    attributes?: Readonly<Record<`data-choice-${string}`, string>>; toasterLook?: ToasterLook }
  export interface ChoiceFacet { title: string; candidates: readonly ChoiceCandidate[] } // [0] is { id: "today", values: {} }
  export interface ChoiceRowSpec { id: ChoiceRowId; title: string; scope: "cell" | "page"; facets: readonly ChoiceFacet[] }
  export const DESKTOP_CHOICE_ROWS: readonly ChoiceRowSpec[];
  export function smallTextMinimumValues(minPx: 11 | 12, base?: Readonly<Record<string, string>>): Record<string, string>;
  ```
- `smallTextMinimumValues` floors each text setting from `base[name]` where `base` gives one, and from the registry's `today` otherwise. The demo pages pass the text sizes other picks set (U8).
- `choices.module.css` exports `cell`, the class `ChoiceCell` carries. `.cell` has no declarations of its own (the cell's layout lives in `catalog.module.css`), and every "Drawn looks" rule for a cell row starts with `.cell`. `catalog-fonts.ts` exports the `localFont` result as `catalogPretendard`.
- `CatalogChoices` renders part 1 under `data-catalog-part="choices"`.
- `ChoiceRow` renders `<section data-choice-row={id}>`, and each facet `<div data-choice-facet={index}>`. The recorder keys samples by both (T0).
- A cell sample that part 2 doesn't hold uses the family `cell-only`: the C8 link and list row, the C14 text ladder, the C15 text and the C16 labels and captions. Every other cell sample has the id of its part-2 twin.
- `ChoiceCell` renders `<div data-choice-cell={id} style={…} {...attributes}>`, with its label listing every value and attribute it sets. Custom-property keys pass to `style` as they are. The two plain properties a candidate may set, `font-family` and `font-variant-numeric`, become `fontFamily` and `fontVariantNumeric`, because React warns on other dashed keys.
- `PageChoiceSwitcher` writes a page row's values with `document.documentElement.style.setProperty`, sets its attributes on `<html>`, and calls `setToasterLook`. It imports `page-choices.css`. Choosing another candidate first removes what the previous one set. Choosing "today", or unmounting, removes everything it set and calls `setToasterLook(null)`. Each page row's option group carries `data-page-choice-row={id}`, and each option `data-page-choice-option={candidate id}`, for the recorder's `--page` runs.

Facets and candidates, after "today". A candidate that equals this app's today for every kind is left out (desktop: C9 600, C10 desktop looks, C11 square, C12 28px). Exact padding and corner values are the builder's, within the spec, and each cell labels them.

| Row | Facets and candidates |
|---|---|
| C1 | corners: 16px, 20px, 28px |
| C2 | surface: white + `#818b98` border; white + `--v3-border` border; white + `--shadow-card`; gray fill (`data-choice-card-surface`) |
| C3 | size, all semibold, pill, about 20px tall: 10px, 11px, 12px |
| C4 | heights: everything 40 and small 36; everything 36 and small 32. Each also sets `field`'s min-height to its small height (Settings) |
| C5 (page) | fields 12, dropdowns 16, rows 12; fields 12, dropdowns 22, rows 16 |
| C6 (page) | size and weight: 12, 13 and 14px, each regular and medium (six options, with `data-choice-field-weight`); touch screens: 16px (`data-choice-touch-text="16"`) |
| C7 | border: 1px, 1.5px; disabled: 50% (no fill), 55% + gray fill (`data-choice-disabled-fill="gray"`); error: burgundy border (no fill), burgundy border + light fill (`data-choice-error-fill="light"`). Every candidate keeps today's error focus ring |
| C8 | ring color for buttons, checkboxes and chips: navy, primary blue, light blue (`--ring`, plus `data-choice-ring` for chips); field focus, for fields and switches: primary border + 10% glow, + 25% glow, 2px ring as buttons (`data-choice-field-focus="glow-10" \| "glow-25" \| "ring"`) |
| C9 | weight: 600, 500 |
| C10 | primary, soft, outline, destructive, each: desktop look, mobile look |
| C11 | shape: square with 4px corners, circle |
| C12 (page) | 24px |
| C13 (page) | light card 12px, light card 16px, dark bar |
| C14 | minimum: 11px, 12px |
| C15 | body: bundled Pretendard first, plus a cell "without Pretendard installed" (today's stack minus the Pretendard names); mono: Pretendard with tabular figures, the system monospace stack |
| C16 | muted gray `214 10% 45%` (4.6:1 on `--v3-bg`, 4.9:1 on white) |

Row contents:
- C1 and C2 cells show every kind in the spec's three groups (content cards, contrast surfaces, tiles and alerts). The content-card samples pass `choiceKind="content-card"`; C2's candidates change only those.
- C3 cells show each `badge` variant and the `sm` and `default` StatusBadge and TagPill samples. No setting reaches `lg`, so it stays out.
- C7 cells show each field at rest, disabled and in its error state, as part 2 does (`/disabled` and `/error` samples).
- C8 cells hold a button, a text field, a select trigger, a switch, a checkbox, a FormChip, a plain link (`next/link`, `href="#c8"`) and a list row.
- C14 cells show the role text ladder, and the part-2 atoms whose text sizes all come from a Tailwind text token, a role text token or a text setting, such as the fields, select boxes and C3 badges. Atoms with a fixed text size, such as StatusBadge `lg` and FormSection's labels, stay out (D8), and the label says which atoms the cell holds.
- C16 cells show labels, captions and an outline button, on white and on the page background.
- C14, C15 and C16 cells say that a dropdown opened from them shows today's look (D4).

- [ ] **Write the failing tests.**
  - `choice-candidates.test.ts`:
    - rows C1–C16 appear once each, in order; C5, C6, C12 and C13 have `scope: "page"`;
    - each facet's first candidate is `today` and sets nothing, and each facet's candidate ids match the table after the left-out rule;
    - every value name is a registry setting, or one of `--ring`, `--v3-text-muted`, `--font-geist-mono`, `font-family`, `font-variant-numeric`, or a text token from `small-text-minimum.ts`; every attribute and value is one the "Drawn looks" table gives this app;
    - **derived settings:** every candidate that sets `--ring` or `--v3-text-muted` also sets each registry setting whose `today` contains `var(--ring)` or `var(--v3-text-muted)`;
    - every label contains each value its candidate sets.
  - `small-text-minimum.test.ts`, with F = 12:
    - `--text-xs` becomes `max(calc(0.75rem * var(--glint-ui-text-scale, 1)), min(0.75rem, 12px))`;
    - a 10.4px text setting becomes `max(10.4px, calc(min(10.4px, 12px) / var(--glint-ui-text-scale, 1)))`;
    - a role token designed at 12px with a 16px line height gets the line height `max(calc(16px * var(--glint-ui-text-scale, 1)), 16px)`, i.e. the factor `max(s, min(1, F / D))` with `min(1, F / D)` computed in TS.
    - a line-height setting held as a ratio, such as `calc(1 / 0.75)`, is not in the result;
    - with `base` giving a text setting `12px`, that setting becomes `max(12px, calc(min(12px, 12px) / var(--glint-ui-text-scale, 1)))`, and a setting `base` doesn't name is floored from its `today`.
  - `ChoiceCell.test.tsx`: a candidate with `--choice-card-radius: 20px` and `font-family: X` renders a cell whose `style` holds `--choice-card-radius` and `fontFamily`, with no console warning.
  - `PageChoiceSwitcher.test.tsx`:
    - C12 "24px" sets `--choice-modal-radius: 24px` on `document.documentElement.style`;
    - C13 "dark bar" calls `setToasterLook("bar")`;
    - C6 "13px medium" sets the C6 text-size settings and `data-choice-field-weight="500"` on `<html>`; switching from it to "touch screens: 16px" leaves only `data-choice-touch-text="16"`;
    - "today" and unmount both leave `document.documentElement`'s style and attributes as they started and call `setToasterLook(null)`;
    - each page row's options carry `data-page-choice-row` and `data-page-choice-option`.
  - `CatalogChoices.test.tsx`:
    - in the rendered C14 row, no element's `className` holds a numeric arbitrary text size (`/(^|[\s:!])text-\[(length:)?(calc\()?[0-9.]/`);
    - every cell sample's id is in `INVENTORY_SAMPLE_IDS` or has the family `cell-only`.
- [ ] **Run them.** They fail.
- [ ] **Build the rows.**
  - `catalog-fonts.ts`: `localFont({ src: "../../../../app/fonts/Pretendard.woff2", weight: "45 930", display: "swap", preload: false, variable: "--font-pretendard-catalog" })`. Its class goes on the C15 row only.
  - `choices.module.css` and `page-choices.css`: the rules in "Drawn looks", each limited to the state it draws.
- [ ] **Verify.**
  - Frontend `test`, `tsc`, `lint` and `build` pass, and so do `lint:design-tokens` and `lint:ui-architecture`.
  - Main's recorder: desktop `real`, and `catalog --part inventory`, base against candidate, are identical. `--twins` on the candidate passes, and with one today-cell sample mutated (`--mutate`) it reports differences only in that sample's corner radius.
  - Main reads the candidate's `--cells` report against the labels at 1280, where text renders at 87.5%: each C4 field takes its candidate height, and no C14 text is smaller than min(design size, F), with line heights as `small-text-minimum.ts` computes them.
  - Main records each page candidate with `--page`: its leave-and-return check passes, and its `--report` against a plain recording shows the label's values in part 2, its openers and its toasts.
- [ ] **Commit:** `feat(catalog): desktop open-choice previews`

### Task U7: Mobile part 1

**Files:** U6's set under `mobile/src/components/app/catalog/choices/`, with `MOBILE_CHOICE_ROWS`. The font `src` points at `mobile/src/app/fonts/Pretendard.woff2`.

**Interfaces:** as U6, without C14 and `smallTextMinimumValues`.

Differences from U6's table:
- C4: everything 44; fields 44 and buttons 40.
- C6 (page): select boxes and rows 16px, through settings alone. There is no weight or touch facet, and no `page-choices.css`.
- Left out as equal to mobile's today: C9 500, C10 mobile looks, C11 circle, C12 28px, C13 dark bar. C8 navy stays, because its cell narrows the global outline.
- C8: every non-today cell also carries `data-choice-focus="narrow"`. Its cells hold U6's set without the FormChip; mobile has no chip in C8's scope, so its cells carry no `data-choice-ring`.
- C10: the desktop-look cells of primary, destructive and outline carry `data-choice-button-look`.
- Cells stack at 390px wide.

- [ ] **Write the failing tests and run them:** U6's tests for mobile, plus one that checks every C8 non-today cell carries `data-choice-focus="narrow"` and today's does not.
- [ ] **Build the rows.**
- [ ] **Verify** as in U6, for mobile.
- [ ] **Commit:** `feat(catalog): mobile open-choice previews`

### Task U8: Desktop demo pages

**Files:**
- Create:
  - under `frontend/src/app/(protected)/catalog/demo/`: `layout.tsx`, `page.tsx`, `list/page.tsx`, `detail/page.tsx`, `form/page.tsx`, `feedback/page.tsx`, and `pages.test.tsx`;
  - under `frontend/src/components/app/catalog/demo/`: `DesktopDemoShell.tsx`, `DemoChoiceBar.tsx`, `DemoMark.tsx`, `demo-picks.ts`, `demo-content.ts`, `DemoListScreen.tsx`, `DemoDetailScreen.tsx`, `DemoFormScreen.tsx`, `DemoFeedbackScreen.tsx`, `demo.module.css` (layout only), `__tests__/`.
- Modify: `choices/choices.module.css` (demo-marker selectors, below) and the manifest. `DesktopCatalog.tsx` stays as it is: a link there would add recorder keys to `/catalog`. The demo pages are reached by URL, and the shell links back to `/catalog`.

**Interfaces:**
- Consumes: `DESKTOP_CHOICE_ROWS`, `ChoiceRowSpec`, `ChoiceCandidate`, `smallTextMinimumValues`, `CHOICE_SETTINGS`, `choices.module.css`'s `cell`, `catalogPretendard`, `page-choices.css`, `setToasterLook`, and the real components.
- Produces:
  ```ts
  type DemoPageId = "list" | "detail" | "form" | "feedback";
  type DemoPicks = Readonly<Record<string, string>>; // `${rowId}/${facetIndex}` → candidate id; no key means "today"
  interface DemoApplied {
    rootValues: Record<string, string>;      // custom properties, for document.documentElement.style
    rootAttributes: Record<string, string>;  // page rows' data-choice-* attributes, for <html>
    scopeStyle: Record<string, string>;      // C15's values: `fontFamily`, `fontVariantNumeric` and its custom properties
    scopeAttributes: Record<string, string>; // cell rows' data-choice-* attributes, for the scope element
    toasterLook: ToasterLook | null;
  }
  export function applyPick(rows: readonly ChoiceRowSpec[], picks: DemoPicks, rowId: ChoiceRowId, facetIndex: number, candidateId: string): DemoPicks;
  export function resolveDemoPicks(rows: readonly ChoiceRowSpec[], picks: DemoPicks): DemoApplied;
  ```
- `applyPick` sets one pick; "today" removes the key. In a page row it also clears the row's other facets, so a page row holds one candidate at a time, as the part-1 switcher does (D4).
- `resolveDemoPicks` walks rows and facets in table order, with these rules:
  - **Where a value goes.** A custom property goes to `rootValues`. C15's values all go to `scopeStyle`, its custom properties included, with `font-family` and `font-variant-numeric` written as `fontFamily` and `fontVariantNumeric`, as `ChoiceCell` does: the catalog font's variable exists only on the scope. A page row's attributes go to `rootAttributes`, a cell row's to `scopeAttributes`.
  - **Derived settings.** From a candidate that sets `--ring` or `--v3-text-muted`, leave out each registry setting whose `today` reads that variable. On `<html>` the `:root` declaration re-resolves it, and the copy would overwrite another pick for that setting, such as C10's outline text color.
  - **C14 last.** C14's values are `smallTextMinimumValues(minPx, base)`, with `base` holding every text-size setting the other picks resolved, so a C3 or C6 size is floored, not replaced.
  - **Same attribute.** When picked facets of one cell row set the same attribute, the scope carries their distinct values, in table order, joined by a space. A value that two facets share appears once.
  - **Same name otherwise.** A later candidate's value replaces an earlier one's.
- Each `page.tsx` calls `notFound()` unless `process.env.NODE_ENV === "development"`, then renders one screen organism. `demo/page.tsx` redirects to `/catalog/demo/list` after the same check. `layout.tsx` does the same check and renders `<DesktopDemoShell>{children}</DesktopDemoShell>`.
- `DesktopDemoShell` (client) holds the picks in state, so they survive moving between the four pages and reset on leaving `/catalog/demo` or reloading. It renders:
  - links to the four pages and back to `/catalog`;
  - `DemoChoiceBar`: one control per facet of every row in `DESKTOP_CHOICE_ROWS`, "today" first, each option labelled with its part-1 title (the label up to its first value, attribute or "drawn" segment; different for every option of a facet) and carrying the whole label as its `title`, with a mark on each cell-row candidate that sets an attribute and on each C15 candidate, and a "reset all" button. It says: "Settings apply to the whole window, sidebar and header included. Marked looks apply only to the page content, not to dialogs, dropdowns or toasts. C14 stops only text sizes that come from the text scale.";
  - the scope: `<div data-demo-scope style={scopeStyle} {...scopeAttributes}>{children}</div>`, with the classes `cell` and `catalogPretendard.variable`, so every "Drawn looks" rule for a cell row applies in the scope and C15's font resolves.
  - Its root is the page's only scroll container, as `DesktopCatalog`'s is.
- An effect applies `rootValues` and `rootAttributes` to `document.documentElement` and calls `setToasterLook`. A changed pick first removes what the previous picks set. Unmounting, or "reset all", removes everything and calls `setToasterLook(null)`. The shell imports `page-choices.css`.
- `DemoMark({ kind, children })` renders `<div data-demo-kind={kind} style={{ display: "contents" }}>`, with `kind`: `"content-card" | "status-badge" | "tag-pill" | "error-field"`. Three drawn looks find their targets through catalog-only structure in a cell. In `choices.module.css` as U6 merged it they span 11 rules. U8 adds one selector to each of those rules, which keeps the rule's `.cell[data-choice-…]` prefix, and changes no declaration:
  - C2 surface, 5 rules (the shared reset and one per value): the rule's selector with `[data-choice-kind="content-card"] > *` replaced by `[data-demo-kind="content-card"] > *`. Content cards are the components part 2 samples with `choiceKind="content-card"`: `Card`, `CardShell`, `SurfaceCard`, the default `AppContentCard` and `InfoCard`;
  - C3 badge line height, 3 rules (one per value): `:is([data-demo-kind="status-badge"], [data-demo-kind="tag-pill"]) > *`. These marks wrap only `sm` and `default` badges, the sizes C3 reaches;
  - C7 error fill, 3 rules (fields, and the select trigger under each hover media query): the rule's selector with `[data-catalog-sample$="/error"]` replaced by `[data-demo-kind="error-field"]`.

Screens. Each is one organism built from the real components, with the props real screens use. All text comes from `demo-content.ts`.

| Page | Modelled on | Holds |
|---|---|---|
| `list` | the clients list | a title row with primary, soft, outline and destructive buttons and an icon button; a search `Input`, a `v3-pill` `Input`, and a filter `Select` in its default and `sm` sizes; a `StatMini` row; about eight rows on content cards with a `Checkbox`, a `StatusBadge`, a `TagPill`, a `ui/badge` (its variants, `v3` included) and row buttons; paging buttons |
| `detail` | the client detail panel | the list beside an open panel built on `AppContentCard` (default, muted and outlined), a `FormCard`, the body-card class constants and a `CardShell`: `InfoCard`s, `StatMini`, `QuickActionButton`s, badges and pills, an `Alert`, one reference number in a `font-mono` span (C15's mono candidates reach nothing else), and the panel's button row |
| `form` | the client and employee forms, and the wizard's step card | a `SurfaceCard` and a `Card` holding `FormSection`s with `FormTextInput`, `FormNativeSelect`, `Select`, `Textarea`, `Input` (each variant), `Checkbox`, `Switch` and `FormChip`; an `Input`, a `Select` (`aria-invalid`) and a `FormTextInput` in their error states; a `FormTextInput`, a `Switch` and an `Input` disabled, so each C7 disabled candidate changes something; submit and cancel buttons |
| `feedback` | dialogs and toasts across the app | buttons that open a `Dialog` whose `DialogContent` carries the app's dialog surface (holding a field, a `Select` and its button row) and a `TwoButtonModal`; buttons that call `toast()` for default, success and destructive, each with and without a title; each `Alert` variant |

Content cards, `sm` and `default` status badges and tag pills, and each error field sit inside a `DemoMark`. The coverage test below decides what else a screen must hold; add it where a real screen would show it.

- [ ] **Write the failing tests.**
  - `pages.test.tsx`, with `notFound` and `redirect` mocked to throw: each of the six route files calls `notFound()` when `NODE_ENV` is `production` and when it is `test`; with `development`, each page renders its screen (mocked), `demo/page.tsx` redirects to `/catalog/demo/list`, and the layout renders the shell.
  - `demo-picks.test.ts`:
    - no picks gives five empty results and `toasterLook: null`;
    - a C1 candidate puts its custom properties in `rootValues`; a C2 candidate puts `data-choice-card-surface` in `scopeAttributes`; a C6 weight candidate puts `data-choice-field-weight` in `rootAttributes`; a C15 body candidate puts `fontFamily` and every custom property it sets in `scopeStyle`, and `data-choice-field-font` in `scopeAttributes`; C13 "dark bar" gives `toasterLook: "bar"`;
    - for every candidate of every row, alone: the union of the five results holds exactly the candidate's values, minus the settings the derived-settings rule leaves out, plus its attributes and toaster look;
    - **page rows:** `applyPick` of C6 "touch screens: 16px" after "13px medium" leaves only the touch pick;
    - **derived settings:** C10 outline "mobile look" with C16 keeps C10's outline text color in `rootValues`, and C16 alone has `--v3-text-muted` and no setting whose `today` reads it;
    - **C14:** C3 "12px" with C14 "11px" gives each C3 badge text setting floored from 12px, not from today's value;
    - **same attribute:** two facets of one row setting the same attribute to different values give both, joined by a space, and to the same value give it once (a synthetic row; desktop has no such pair);
    - two candidates of different rows that set the same custom property: the later row's value wins.
  - `DesktopDemoShell.test.tsx`:
    - picking a C1 candidate sets its values on `document.documentElement.style`; picking C2 "gray fill" sets the attribute on `[data-demo-scope]` and not on `<html>`;
    - the scope carries `cell` and `catalogPretendard.variable`;
    - re-rendering the shell with different children keeps the picks;
    - "reset all" and unmount both leave `document.documentElement`'s `style` and attributes exactly as they started (compare `getAttribute("style")` and the attribute names) and call `setToasterLook(null)`;
    - the bar has one control per facet of every row, each control's first option is "today", and the bar shows the notice above.
  - `demo-coverage.test.tsx`: it renders the four screens, opens the `Dialog` and the `TwoButtonModal` with user events, and collects every `className` under `document.body`. Every `CHOICE_SETTINGS` name appears as a whole token (`/--choice-x(?![\w-])/`) in some class. The exemptions are a literal list: `--choice-toast-card-radius` (the toaster's own tests cover it), and the select content and item settings, which render in a portal jsdom can't open reliably (checked in QA).
  - `demo-content.test.ts`: every string in `demo-content.ts` that matches `/\d{2,3}-\d{3,4}-\d{4}/` is `010-0000-0000`, and none contains `@`. No other file under `catalog/demo/` contains a Hangul string literal.
  - `demo-no-api.test.tsx`: files under `catalog/demo/` import only from `react`, `next/link`, `next/navigation`, `lucide-react`, `@/lib/utils`, `@/hooks/use-toast`, `@/components/ui/*`, `@/components/app/ui/*`, `@/components/app/v3/*` and the catalog folder. Each screen renders with `global.fetch` and `XMLHttpRequest.prototype.open` replaced by throwing mocks and with no `QueryClientProvider`, and neither mock is called.
  - `choices-demo-markers.test.ts`: it removes every selector that holds `data-demo-kind` from each selector list of `choices.module.css` (splitting at top-level commas only) and checks that the SHA-256 of the result equals the hash of the file at U8's base, a literal Main gives in the brief. Each of the 11 rules holds exactly one demo selector, equal to its catalog selector with the one part replaced, and no other rule holds `data-demo-kind`.
- [ ] **Run them.** They fail.
- [ ] **Build the routes, the shell, the bar and the four screens.** `page.tsx` files hold no local component and no visual class. Register the new organisms in the manifest.
- [ ] **Verify.**
  - Frontend `test`, `tsc`, `lint` and `build` pass, and so do `lint:design-tokens` and `lint:ui-architecture` with no rise.
  - Main's recorder: desktop `real`, and the whole catalog, base against candidate, are identical; `--twins` on the candidate passes.
  - Main, on `pnpm qa:fe` at 1280: each page renders with no API call; for every candidate of every facet of every row, picking it changes the computed value its label names on a component of some demo page (C6's touch candidate with a touch pointer); a setting-backed candidate also shows in the feedback dialog, an open `Select` dropdown or a toast wherever its kinds appear there; picks hold across the four pages; after "reset all", and after leaving for `/clients`, `<html>` has no `data-choice-*` attribute and none of the inline properties the shell set.
- [ ] **Commit:** `feat(catalog): desktop demo pages`

### Task U9: Mobile demo pages

**Files:** U8's set under `mobile/src/app/(shell)/catalog/demo/` and `mobile/src/components/app/catalog/demo/`, with `MobileDemoShell.tsx`. The layout imports `@/components/app/mobile-redesign/redesign.css`, as the catalog page does. `MobileCatalog.tsx` stays as it is.

**Interfaces:** as U8, with `MOBILE_CHOICE_ROWS`. Mobile has no `page-choices.css`, so `rootAttributes` stays empty, and no C14.

Differences from U8:
- `MobileDemoShell`'s root is `flex h-[calc(100dvh-176px)] min-h-0 flex-col`, as `MobileCatalog`'s is, because mobile's shell doesn't scroll: the bar on top, then a `min-h-0 flex-1 overflow-y-auto` region holding the links and the scope.
- The bar is a collapsible panel, closed at first, and it shows how many picks are set. The pressed candidate's whole label is printed under its group, since a phone has no hover.
- Demo markers: mobile's `choices.module.css` as U7 merged it spans 9 rules for the three marked looks. U9 adds one selector to each: C2's 5 rules get `[data-demo-kind="content-card"] > *` under the rule's own `.cell[…]` prefix (their `:is(…)` already reaches `.list-card` and `.info-card`); C3's 3 rules get `:is([data-demo-kind="status-badge"], [data-demo-kind="tag-pill"]) > *`; C7's one error-fill rule gets its selector with `[data-catalog-sample$="/error"]` replaced by `[data-demo-kind="error-field"]`. Marked content cards are `Card` and the v3 `InfoCard`.
- A picked C8 candidate puts `data-choice-focus="narrow"` on the scope, since U7's cells carry it as an attribute.
- C10's three desktop-look facets set the same attribute, so with several picked the scope carries `data-choice-button-look="primary outline"` and the like ("Same attribute", U8). The drawn rules match with `~=` and by `data-variant` ("Drawn looks"), so each look reaches only its own variant's buttons.
- Screens, each 390px wide:

  | Page | Modelled on | Holds |
  |---|---|---|
  | `list` | the clients list | a title row with a `default`, a `secondary` (the soft look), an `outline`, a `destructive` and a `neutral` button (C10's looks and C16's gray each need theirs); an `InputField` search; a `.mini-stat` row; one redesign `ListCard` with about eight `ClientLikeRow`s, inside a bare `div.shell-content` with no `data-slot`, as part 2 does (`redesign.css` styles `.shell-content .list-card`). Each row's badge is the `sm` `StatusPill` that `ClientLikeRow` renders itself; it can't be marked, so C3's drawn line height doesn't reach it, and the page says so. In the `ListCard`'s `beforeScroll` slot: a `sm` and a `default` `StatusBadge` and a `TagPill`, each in a `DemoMark`, and each `ui/badge` variant |
  | `detail` | the client detail sheet | the list under an open sheet holding the redesign `InfoCard` (`.info-card`), the v3 `InfoCard`, `StatMini`, `QuickActionButton`s, badges, an `Alert` and one reference number in a `font-mono` span (C15's mono candidates reach nothing else). The sheet is rendered inline in the scope with `MobileDetailStack` at a fixed height, not in a portal, and the page says so (`MobileDetailSheet`'s negative margins assume it is `<main>`'s child) |
  | `form` | the client form | `InputField`s (one in its error state, one disabled), `Input` (each variant; a `default` one disabled and a `default` one with `error`), a `Select` with `aria-invalid`, `Select` in its default and `sm` sizes, `FormNativeSelect`, `Textarea`, `Checkbox`, `Switch` (one disabled, so each C7 disabled candidate changes something), in a `Card`; submit and cancel buttons |
  | `feedback` | dialogs and toasts | buttons that open a `Dialog` and a `MobileTwoButtonModal`; buttons that call `toast()` for each tone, with and without a title, and one with a `ToastAction`; each `Alert` variant |

- The import allowlist adds `@/components/app/mobile-redesign/primitives` and `@/components/app/mobile-redesign/detail-sheet`.
- The coverage test's exemptions are the toast radius, the select content and item settings, and the three redesign settings, which `redesign.css` reads: for those it finds a `.list-card`, an `.info-card` and a `.mini-stat` element on the screens instead.
- `--choice-modal-radius` reaches the two-button modal through `two-button-modal-look.ts`, which `MobileTwoButtonModal` imports.
- No mobile file contains `--glint-ui-` or `--v3-ui-scale`.

- [ ] **Write the failing tests and run them:** U8's tests for mobile, without the C14 case. Where a U8 case names a candidate mobile doesn't have: `rootAttributes` stays empty for every candidate; the page-row case uses a synthetic two-facet page row; C13 "light card 12px" gives `toasterLook: "card"`; C16 alone puts only `--v3-text-muted` in `rootValues`, and there is no C10-with-C16 case. The bar's notice leaves out "sidebar and header included" and the C14 sentence. The import allowlist covers `components/app/catalog/demo/` only; the route `layout.tsx` may import `redesign.css`. Plus:
  - a picked C8 candidate puts `data-choice-focus="narrow"` on the scope, and "today" removes it; a "ring color" candidate with a "field focus" candidate gives `data-choice-focus` exactly `narrow`, because mobile's focus rule matches that exact value;
  - C10 "primary: desktop look" with "outline: desktop look" gives `data-choice-button-look` holding both `primary` and `outline`.
- [ ] **Build the routes, the shell, the bar and the four screens.**
- [ ] **Verify** as in U8, for mobile at 390.
- [ ] **Commit:** `feat(catalog): mobile demo pages`

### Phase close

- [ ] **Final recorder runs on the tip,** with every page row at "today". Main starts the bases from temporary worktrees at `BASE0` and `BASE1` (`env-bootstrap` first) and removes them afterwards. All three must pass:
  - `real`: `BASE0` against the tip;
  - `catalog --part inventory`: `BASE1` against the tip;
  - `--twins` on the tip.

  Main also makes the tip's `--cells` report and a `--page` recording and report for every page candidate, and runs the Phase 2 cascade probe on the integrated `frontend/src/app/globals.css`.
- [ ] **Two-lane phase audit** of that tip, over the range from the commit before U1, given the recordings and reports above:
  - `claude-reviewer`: the zero-change proof. It re-runs `diff.cjs` on those recordings, and checks each rewritten class against the built CSS and against D3.
  - `codex-reviewer`: part 1 against the spec. Every candidate is present with its values; the derived-setting rule holds; the page switcher resets; C8, C14 and C15 work as described.

  Fix confirmed findings in one follow-up unit if needed. Main then repeats the step above on the new tip, and the audit reviews that tip with its own recordings.
- [ ] **QA by Main** on the local servers, read-only. Desktop at 1024, 1280, 1440, 1600 and 1920, and at 1280 with a touch pointer; mobile at 390. Check:
  - every row and cell renders;
  - **the demo pages:** all four render in each app at each width; for every facet of every row, a picked candidate shows what its label says on the demo screens, and a setting-backed one also in the feedback dialog, an open `Select` dropdown or a toast wherever its kinds appear there; "reset all", a reload and leaving the demo pages each leave `<html>` with no `data-choice-*` attribute and none of the inline properties the shell set; no demo page makes an API call;
  - **each cell and page candidate shows what its label says.** Main reads the tip's `--cells` and `--page` reports against the labels: every kind the row names takes the candidate's values, unless it already had them, and nothing outside the row's properties changes apart from the layout they cause;
  - page rows switch, and reset when leaving the page (every `--page` run's leave-and-return check passed);
  - both toast looks work in each app;
  - C6's touch option is 16px only with the touch pointer;
  - a C8 Tab walk shows each cell's look on buttons, checkboxes, chips, fields and switches; on mobile, the link, the list row and the switch keep the outline without 28px corners, except the switch in the field-focus ring cell;
  - C14 text stops at F;
  - C15: the bundled cell's computed `font-family` starts with the catalog font's family and the page loaded its `.woff2` from `/_next/static/media/`; the "without Pretendard installed" cell renders a system font.
- [ ] **Delete the recorder's `auth/`.**
- [ ] **Final verification:**
  - the shared tests and `lint:design-tokens`;
  - `lint:ui-architecture` for both apps;
  - `tsc`, `lint`, `test` and `build` for both apps;
  - `node --test scripts/ci/*.test.mjs`.
- [ ] **Run `security-review`,** then update the PR #1119 body with Phase 3 stage 1. The PR stays a draft.
- [ ] **Hand over for the operator's picks.** Start the servers in Terminal-panel tabs and give both `/catalog` URLs and both `/catalog/demo/list` URLs. Say that the demo bar offers every row's candidates, not only the page rows, and what its notice says. A variation the operator asks for is added as a candidate before they pick. Stage 2 is planned from the picks.

## Out of scope (stage 2)

- Applying the picks through role tokens; removing every `--choice-*`, the allowlist entry and the toaster look stores that no pick needs; a gate that refuses leftover settings.
- Merging the StatusBadge duplicate and removing the `lg` badge size.
- The three non-atom `font-[Pretendard]` sites, `.list-card` context rules, call-site overrides of picked properties, the small-text minimum for all desktop text, and the docs and DesignSync updates.
