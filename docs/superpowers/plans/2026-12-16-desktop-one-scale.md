# Phase 2: One Desktop Scale (Glint 배율 정리) Implementation Plan

> **For agentic workers:** each task below is one dispatch unit. Read `docs/superpowers/plans/2026-12-16-design-token-semantic-layer.md` (Phase 1) for the token layer this builds on. Steps use checkbox (`- [ ]`) syntax.

**Goal:** On the signed-in desktop app, every size follows one scale value set once on `<html>`. The main page, the detail panel, dialogs, popovers, menus and toasts shrink together. Text and touch targets keep a floor. Apart from the residuals named in D6, no smaller design size renders larger than a bigger one of the same kind (text; box and radius; touch target) at any width or position. The kinds follow different scales on purpose (D3, D4), so sizes are compared within a kind, as design sizes at the same browser font size.

**Architecture:**
- **Where the scale lives.** `--glint-ui-scale` moves from inline styles on `<main>` and the sidebar to `<html>`. `V3MainContent` owns it: zoom-aware JS sets it, and before hydration a CSS `:has()` rule approximates it.
- **Tokens.** One CSS block, keyed on the same condition, scales the Tailwind theme (spacing, text, containers, radius) and the Phase 1 role tokens. Each token's own source value is multiplied, so rem stays rem.
- **Floors.** Text uses a floored text scale. Touch hit areas use a touch scale that is 1 on touch screens.
- **Code.** Arbitrary values, fixed px and rem sizes, fixed radii, icon `size` props and fixed sizes in `globals.css` rules move onto the same variables.
- **Mobile.** The mobile app's scale references, which nothing ever sets, are removed.
- **Enforcement.** The parity gate enforces each of these rules. A browser probe proves the cascade, because jsdom never loads CSS.

**Tech stack:** Tailwind CSS 4.2.1 (`@theme`, `@theme inline`, cascade layers), Next.js 16 app router client components, React 19 effects, jsdom/jest, Node gate scripts (`node --test`), and Playwright Chromium for the cascade probe.

**Spec:** Codex diagnosis "UI CSS 토큰 통일 방안 검토" (Phase 2 row: "Glint 배율 체계 정리 — 화면 크기와 위치에 따른 비율 역전 해소"). Operator decisions of 2026-12-16:
- Phases 2–3 land on `feat/design-tokens-semantic-layer` (PR #1119, draft) before anything goes to `dev`.
- "Scale everything": one scale for the whole signed-in desktop app, dialogs and popovers included. Spacing, text, radius and controls all follow it, with minimum sizes for small text and tap targets.

## Decisions this plan asks you to approve

| # | Decision | Effect you will see |
|---|---|---|
| D1 | One scale on `<html>` for shell routes: everything under the sidebar layout except `/select-branch`, `/admin/*` and auth pages. | Dialogs, popovers, menus, tooltips and toasts shrink with the page. Today they stay at 100%: at 1280px the notifications dialog's icon button is 32px, while the same button on the page is 25.6px. |
| D2 | Every Tailwind size token follows the scale on those routes: spacing, text `xs`–`9xl`, containers `3xs`–`7xl`, radius `xs`–`pill`, and the Phase 1 role tokens. This now includes role radii and `--control-height-touch`; Phase 1 scaled only the role text sizes and the sm/md heights. Each scaled token multiplies its own source value, so rem-based tokens keep following the browser's font-size setting. | The main page area shrinks below 1600px wide. At 1280px, `h-9` goes from 36 to 28.8px and `px-4` from 16 to 12.8px. |
| D3 | Text floor: text shrinks with the page but never below 87.5% of its design size (`--glint-ui-text-min-scale: 0.875`). The floor is relative and applies to all text, headings included. Boxes keep shrinking to 76.5%. No absolute minimum such as 12px is added here; the Phase 3 catalog page decides that. | Below 1400px wide: 14px body text renders at 12.25px, 12px labels at 10.5px, 11px captions at 9.63px and 10px badges at 8.75px (today a 10px design renders at 8px in the main area at 1280px). |
| D4 | Touch floor: on touch screens (`pointer: coarse`), invisible hit areas stay 44px and `text-input-touch` stays 16px. With a mouse they scale. | iPad users get full-size tap targets. Desktop mouse users see no change. |
| D5 | Fixed sizes in desktop code become scaled: <ul><li>px and rem text and line heights (`text-[13px]`, `text-[0.85rem]`);</li><li>box sizes (`w-[320px]`, `min-w-[8rem]`);</li><li>corner radii (`rounded-[20px]`);</li><li>the 20 lucide icon `size={N}` props;</li><li>fixed sizes and radii in `globals.css` rules (sliding detail panes, contract document jobs, search widths, dashboard paddings).</li></ul>Excluded: hairlines (≤ 2px), border/ring/outline widths, shadows, translate, blur, vertical-align, breakpoint variants, `em` and `%` values, scrollbars, and the desktop app's mobile-layout rules. The chat conversation also stays at design size: its deliberate 16px text and 44px targets, plus the markdown rules only chat renders. | These parts shrink with everything else instead of staying fixed next to shrinking neighbours. Today `text-[0.85rem]` (13.6px) renders larger than `text-sm` (14px design) once the scale applies, and `rounded-[20px]` renders larger than `rounded-xl` (24px design). |
| D6 | Left until Phases 3/5: <ul><li>`leading-<n>` utilities (25 uses), which follow the box scale, not the text floor;</li><li>JS layout numbers: `COMPACT_PANEL_GAP` 16, the toaster clearance 8/24/128px, Radix `sideOffset` and arrow sizes, such as the shared `PopoverContent` default of −44 (the two autocompletes already scale their −44 and keep doing so, see U1);</li><li>chart props;</li><li>about 24 multi-term values with a fixed px or rem term (13 px, about 11 rem), such as `h-[calc(100dvh-11rem)]`.</li></ul> | At narrow widths these keep full-size gaps and offsets, and `leading-<n>` line heights sit up to 12.5% tighter around floored text. QA checks them for clipping. |
| D7 | Mobile app: remove the ~330 scale references (33 of them in CSS modules) that nothing sets. | No visual change on mobile. |
| D8 | Font stacks move to Phase 3. Fixing `--font-mono` would turn 30 `font-mono` spots and markdown `code` from Pretendard into a monospace font: stats numbers, template editors and variable chips, the token and error screens, admin feedback. That is a typography choice for the catalog page. | No change in Phase 2. |
| D9 | Route: direct subagents, as in Phase 1. One `codex-worker` per unit plus a `claude-reviewer` review, then a two-lane phase audit. Units merge into the PR #1119 branch. No merge to `dev`. | — |

At 1600px and wider the scale is 0.99 (the existing cap), so parts that were at 100% render about 1% smaller. Nothing else changes there.

## Global Constraints

- **Branches.** Work lands on `feat/design-tokens-semantic-layer`. Each unit runs in its own worktree, branched from the current integration tip, and merges back after reviewer PASS. Push after each merge. No merge to `dev` or `main`.
- **Off limits.** No change to `package.json` dependencies, lockfiles, `tsconfig.json`, `.env*`, Prisma or auth code.
- **Order.** Same-repo Codex units run one at a time.
- **Phase 1 values.** Phase 1 role values at scale 1 are unchanged (`packages/shared/src/tokens/roles.css`).
- **Mobile.** The mobile app never scales. Mobile computed styles must be identical before and after.
- **One writer.** `--glint-ui-scale` is written in exactly two places: the `useGlintUiScaleRoot` hook, and the frontend `globals.css` rule keyed on `main[data-glint-ui-scale-root]`.
- **How scaled values are written.** A scaled value multiplies the length as written, in px or rem: `calc(<length> * <scale var>)`.
  - Text sizes and px/rem line heights use `--glint-ui-text-scale`.
  - Invisible hit areas use `--glint-ui-touch-scale`.
  - Everything else uses `--glint-ui-scale`.
  - Values outside the token block keep the `,1` fallback, for example `calc(14px*var(--glint-ui-text-scale,1))` and `calc(0.85rem*var(--glint-ui-text-scale,1))`.
- **DOM naming.** Follow `docs/design-system/AGENT_UI_RULES.md`. `data-glint-ui-scale-root` is a state attribute and is never a `data-component` value.
- **UI baseline.** Edits to `className` strings re-anchor `docs/design-system/ui-debt-baseline.json` with `node packages/shared/scripts/ui-architecture-gate.mjs --update --platform <app>`. The per-rule violation count must not go up.
- **Codemods.** Codemod scripts are one-off. Save them under the unit's brief folder (`~/.local/state/dev-guru-briefs/design-tokens-phase2/<unit>/`) and do not commit them. Run them over test files as well, so class-string assertions stay in step. Each unit prints a deduplicated before → after list of every changed token for its reviewer.
- **Cascade probe.** `~/.local/state/dev-guru-briefs/design-tokens-phase2/cascade-probe/probe.cjs` compiles a given `globals.css` with Tailwind 4.2.1 and measures probe classes in Playwright Chromium with JavaScript disabled. It measures at 1024, 1280 and 1600px, inside `<main>` and in a body-level portal stand-in, in three states: CSS-only first paint, inline override, and attribute removed. It also measures:
  - a coarse pointer: the hit areas of the real icon `Button` and toast close button (class strings read from the candidate's sources), and `text-input-touch`;
  - a browser without typed `calc()` division, by forcing the `@supports` guard false;
  - a chat fixture built from the real chat selectors, compared with a baseline taken before U1.

  Its README states the pass criteria, separately for U1 and for U2 onward. Unit reviewers and Main run it; workers may run it when their sandbox allows a browser.

## Review Focus

1. **First paint before hydration.** SSR HTML at 1280px must paint at about 0.8, not 1.
   - Expected: with no inline var on `<html>`, the `:has()` rule alone gives resolved sizes equal to `clamp(0.765, 100vw/1600px, 0.99)` times their design value.
   - Browsers without typed `calc()` division fall back to 1 instead of breaking sizes.
   - Owner: U1. Proof is cascade-probe state (a), the probe's no-typed-division states (design sizes with no inline value, the inline value wins once set), and the `@supports` block in the built CSS.
2. **Client navigation in and out of scaled routes.** Going to `/select-branch` or `/admin/...` and back must leave no stale inline var on `<html>`.
   - Expected: excluded routes compute every token at Tailwind's defaults, and shell routes get the JS value.
   - Owner: U1 hook tests (enable, then disable, then enable; unmount), cascade-probe state (c), and a live shell → `/select-branch` → shell navigation in the phase QA.
3. **Portals.** Radix dialog, sheet, popover, select, dropdown-menu, tooltip and hover-card content, plus toasts, sit outside `<main>`.
   - Expected: they compute the same token sizes as the main page at the same width.
   - Owner: the cascade probe (main and portal rows equal) and the phase QA in the app. A jsdom test can only prove that the hook writes the var on `<html>`.
4. **Text floor against tight boxes.** At 1024px the box scale is 0.765 and the text scale 0.875. Text in fixed-height chips, badges, table rows, buttons and `leading-<n>` lines must not clip.
   - Expected: no clipped or overflowing text on the clients list, the detail panel, settings and the stats pages.
   - Owner: phase QA.
5. **Codemod false positives.**
   - Expected: only the utility token's bracket value changes. Variant brackets (`min-[900px]:`, `data-[state=open]:`), strings outside class lists, `em`/`%` values and border/ring widths are untouched.
   - Owner: U2/U3/U4 review, using each unit's before → after token list.
6. **Coarse pointers at desktop widths.** Tablets in landscape and touch laptops are 768px or wider, so they get the desktop scale.
   - Expected: hit areas stay 44×44px, and a tap up to 9px outside a visible 25.6px icon button at 1280 still lands on it. `text-input-touch` is 16px/24px. With a fine pointer, hit areas follow the scale.
   - Owner: the U2 gate (no hit area on the box scale), the probe's coarse-pointer states, and the phase QA in a touch-enabled browser context.

---

### Task U1: One scale on `<html>`

**Files:**
- Modify: `frontend/src/components/app/v3/useGlintUiScale.ts`, `frontend/src/components/app/v3/V3MainContent.tsx`, `frontend/src/components/app/v3/V3Sidebar.tsx`, `frontend/src/components/app/v3/DetailPanel.tsx`, `frontend/src/components/app/clients/ClientAutocomplete.tsx`, `frontend/src/components/app/clients/EmployeeAutocomplete.tsx`
- Modify: `frontend/src/app/globals.css` (replace the `.glint-ui-scale-scope` block at about lines 683–740; move the radius entries out of `@theme inline`), `mobile/src/app/globals.css` (move the radius entries only)
- Modify: `packages/shared/scripts/design-token-parity-gate.mjs` and `.test.mjs`
- Test: `frontend/src/components/app/v3/__tests__/useGlintUiScale.test.ts`, `V3MainContent.test.tsx`, `V3Sidebar.test.tsx`, `__tests__/DetailPanel.test.tsx`, `clients/__tests__/ClientAutocomplete.test.tsx`, `EmployeeAutocomplete.test.tsx`

**Interfaces:**
- Produces:
  - `useGlintUiScaleRoot(enabled: boolean): void`: while enabled and mounted, it sets `--glint-ui-scale` on `document.documentElement.style` to `String(getGlintUiScaleForWindow(window))`. It updates on `resize` and on `visualViewport` `resize` (rAF-throttled, as today). It removes the property on disable and on unmount. Use a layout effect, so client navigations never paint with a stale value.
  - `useGlintUiScaleValue(): number`: the scale the root last wrote, as a number, for JS that has to match CSS.
    - It is backed by a small module store. `useGlintUiScaleRoot` updates the store whenever it writes the property, and publishes `1` when it removes it.
    - Consumers read it with `useSyncExternalStore`, with a server snapshot of `1`. They re-render when the scale changes, including on a resize while a popover is open.
  - Attribute `data-glint-ui-scale-root` (empty string) on `<main>`, present exactly when the scale applies.
  - CSS block with header `html:has(main[data-glint-ui-scale-root])`, the only place theme tokens are scaled.
- Unchanged: `getGlintUiScaleForViewport`, `getUnzoomedViewportWidth`, `getGlintUiScaleForWindow`.
- Removed: `useGlintUiScaleStyle`, `GlintUiScaleStyle`, the `.glint-ui-scale-scope` class and its CSS block, and the inline `style` on `<main>` and on the sidebar `<aside>`.

- [ ] **Step 1: Write the failing hook tests.**
  - `useGlintUiScaleRoot(true)` at `innerWidth 1280` sets `--glint-ui-scale` to `"0.8"` on `document.documentElement`.
  - A `resize` to 1440 updates it to `"0.9"` after the rAF.
  - `rerender(false)` removes the property.
  - `unmount()` removes the property.
  - `useGlintUiScaleValue()` in a separate component returns `1` before the root mounts, `0.8` once the root mounts at 1280, `0.9` after the resize and the rAF, and `1` after the root unmounts.
  - Keep the existing pure-function tests unchanged.
- [ ] **Step 2: Run them and see them fail.** `pnpm --filter babyjamjam-admin test -- useGlintUiScale` gives FAIL (`useGlintUiScaleRoot` is not exported).
- [ ] **Step 3: Implement `useGlintUiScaleRoot` and `useGlintUiScaleValue` in `useGlintUiScale.ts`, then delete `useGlintUiScaleStyle` and its type.**
- [ ] **Step 4: Wire the owner and drop the scope.**
  - `V3MainContent` calls `useGlintUiScaleRoot(shouldApplyGlintUiScale)` and renders `data-glint-ui-scale-root=""` on `<main>` when `shouldApplyGlintUiScale` is true. It drops `style`.
  - `V3Sidebar` drops the hook and its `style`. Its classes read the inherited var.
  - `DetailPanel` drops `glint-ui-scale-scope`.
  - The two autocompletes drop `glint-ui-scale-scope` and compute `popoverSideOffset = -44 * useGlintUiScaleValue()`. They are the only JS consumers of the scale today, and they keep following it. The Radix offsets deferred in D6 are other, unscaled numbers.
  - Autocomplete tests record the `sideOffset` that `PopoverContent` from `@/components/ui/popover` receives:
    - with the root mounted at 1280, it is −35.2 on first open;
    - after a resize to 1440 and the rAF, with the popover still open, it is −39.6.
  - Update the component tests: the `main` attribute is present on shell routes and absent on `/select-branch`; no element carries `glint-ui-scale-scope`.
- [ ] **Step 5: Write the CSS** in `frontend/src/app/globals.css`, replacing the scope block. Keep it unlayered, so it beats Tailwind's `@layer theme` on the same element:
  ```css
  :root { --glint-ui-viewport-scale: 1; }
  @supports (scale: calc(100vw / 1600px)) {
    @media (min-width: 768px) {
      :root { --glint-ui-viewport-scale: clamp(0.765, calc(100vw / 1600px), 0.99); }
    }
  }
  html:has(main[data-glint-ui-scale-root]) {
    --glint-ui-scale: var(--glint-ui-viewport-scale, 1);
    /* the scaled token list below */
  }
  html:has(main[data-glint-ui-scale-root]) body { font-size: calc(1rem * var(--glint-ui-scale)); }
  ```
  - **How each token is written.** `--token: calc(<source value> * var(--glint-ui-scale))`, with the source value copied from where the token is defined. A source that is itself `calc(X)` is written `calc((X) * var(--glint-ui-scale))`.
  - **Where the source values come from.** Tailwind 4.2.1 `theme.css` gives spacing, text, containers, `--radius-xs` and `--radius-4xl`. The app `@theme` gives `--radius-sm`…`--radius-pill`. `roles.css` gives the roles.
  - **Families scaled:**
    - `--spacing`;
    - `--text-xs`…`--text-9xl`. Their unitless `--text-*--line-height` ratios are not scaled; they follow the size;
    - `--container-3xs`…`--container-7xl`;
    - `--radius-xs`…`--radius-4xl` and `--radius-pill`;
    - every role text size and px line height, every role radius, and `--control-height-sm`, `-md` and `-touch`.
  - **Not scaled:** `--radius` itself, role font weights and shadows.
- [ ] **Step 6: Make radius utilities read variables.**
  - In both apps, move `--radius-lg|md|sm|xl|2xl|3xl|pill` from `@theme inline` into a plain `@theme { … }` block with the same values and order.
  - Build each app and grep the emitted CSS: `rounded-xl` must emit `border-radius:var(--radius-xl)` and no longer `24px`.
  - Mobile computed values are unchanged.
- [ ] **Step 7: Update the gate and its tests.**
  - `tokenBlocks` also collects plain `@theme` blocks. Check 2 compares both apps' `@theme` blocks, so radius parity is still checked after the move. Delete `scopedGlintDivergences` and its allowlist entries. The `html:has` block is desktop-only and is not compared.
  - Check 3 validates the `html:has(main[data-glint-ui-scale-root])` block instead of the scope:
    - It widens `isDesktopScopeRole` to role radii and `--control-height-touch`.
    - Every token in the Step 5 families must be present.
    - Each token holds exactly one `var()` of its expected scale variable. The only other `var()` allowed is the source's own `var(--radius)`; any other `var()` is an error.
    - Substitute only that scale variable, with two test numbers other than 1 (0.5 and 0.75). Evaluate both sides as separate px and rem amounts, with `--radius` from the app. The block value must equal the source value times the number, unit by unit, so a rem source stays rem. This needs a small expression evaluator (`+ - * /`, parentheses, nested `calc`). The current `appRadiusInPixels` regex is not enough.
    - It reports missing, extra and wrong-value tokens.
  - Fail on any `glint-ui-scale-scope` in app sources.
  - Fail on any write of `--glint-ui-scale` outside `useGlintUiScale.ts` and that CSS rule: `[--glint-ui-scale:` classes, `setProperty("--glint-ui-scale"` / `setProperty('--glint-ui-scale'`, and style-object keys.
  - Check 6 reads the app radius from `@theme`.
  - Check 9 allows role declarations only inside that block.
  - Each new refusal gets a mutation test against the real sources: drop one token, change a base, re-add the scope class, add a stray setter, and change one app's `@theme` radius.
- [ ] **Step 8: Verify.**
  - `pnpm --filter @babyjamjam/shared test` and `pnpm lint:design-tokens` both pass.
  - `pnpm --filter babyjamjam-admin test` and `exec tsc --noEmit` pass.
  - The frontend and mobile builds pass.
  - The compiled frontend CSS has:
    - the `html:has(` block;
    - the `@supports (scale:` guard;
    - the nested form `--radius-md:calc((` (or the minifier's equivalent, as long as it is still multiplied);
    - no `.glint-ui-scale-scope`.
- [ ] **Step 9: Commit.** `feat(design-tokens): one desktop scale on html and scaled theme tokens`
- **Unit review addition:** the reviewer runs the cascade probe against the candidate's `frontend/src/app/globals.css` with the default classes and `--baseline`, and checks the README's pass criteria for tokens. Expected (the README's U1 column):
  - main and portal match;
  - state (a) is scaled. Text has no floor yet: `text-sm` is 10.71px at 1024 and 11.2px at 1280;
  - state (c) is at Tailwind defaults;
  - with the `@supports` guard forced false, sizes are at design size with no inline value, and the inline value wins once set.

  The literal `text-[0.85rem]` and `rounded-[20px]` probes are controls and always invert. The `calc` probes are checked from U2 and U3 on. The chat fixture matches the baseline.

### Task U2: Text and touch floors

**Files:** `frontend/src/app/globals.css`, every frontend source and test file the codemod touches, `docs/design-system/AGENT_UI_RULES.md`, `docs/design-system/ui-debt-baseline.json`, and the gate files.

**Interfaces:**
- Consumes: the U1 block and `--glint-ui-scale`.
- Produces: `--glint-ui-text-scale`, `--glint-ui-text-min-scale` and `--glint-ui-touch-scale`, all on the U1 block.

- [ ] **Step 1: Add the floors to the U1 block.**
  ```css
  --glint-ui-text-min-scale: 0.875;
  --glint-ui-text-scale: max(var(--glint-ui-scale), var(--glint-ui-text-min-scale));
  --glint-ui-touch-scale: var(--glint-ui-scale);
  ```
  - Every text size and px line height in the block, and the `body` font-size, switch to `--glint-ui-text-scale`.
  - `--control-height-touch` switches to `--glint-ui-touch-scale`.
  - Add a coarse-pointer override:
    ```css
    @media (pointer: coarse) {
      html:has(main[data-glint-ui-scale-root]) {
        --glint-ui-touch-scale: 1;
        --text-input-touch: 16px;
        --text-input-touch--line-height: 24px;
      }
    }
    ```
- [ ] **Step 2: Write and run the codemod** over `frontend/src` (`.ts`, `.tsx`, `.css`, tests included). It applies only to the utility segment after the last `:` of a class token that sits outside brackets. Bracketed variants are never touched. The rules:
  1. In the bracket value of `text-`, `leading-` and `tracking-` utilities: `var(--glint-ui-scale` becomes `var(--glint-ui-text-scale` (222 text and 26 leading values).
  2. A single fixed length in px or rem, `text-[<L>]` or `leading-[<L>]`, becomes `…-[calc(<L>*var(--glint-ui-text-scale,1))]`, with the length kept as written. That is 33 px and 347 rem text values, plus 1 px line height. `em`, `%` and unitless values are left alone, as are `tracking-` values; the codemod reports any px tracking it finds.
  3. `var(--v3-ui-scale` becomes `var(--glint-ui-text-scale` inside `text-`/`leading-`/`tracking-` values, and `var(--glint-ui-scale` everywhere else. That covers 18 references in `NotificationOneButtonModal`, `TwoButtonModal` and `form-section`.
  4. `h-`, `w-`, `size-`, `min-h-` and `min-w-` values under an `after:` or `before:` variant whose value is `calc(44px*var(--glint-ui-scale,1))` switch to `--glint-ui-touch-scale`.
  5. Non-class forms (4 style objects or template strings) are handled by hand. Font sizes get the text scale.

  Expected afterwards: no `--v3-ui-scale` left in frontend, no text/leading/tracking value that references `--glint-ui-scale`, and no fixed single px or rem `text-`/`leading-` value. Report the count of each rule's rewrites.
- [ ] **Step 3: Gate rules and their mutation tests.**
  - Check 3 now expects `--glint-ui-text-scale` for text sizes and px line heights, `--glint-ui-touch-scale` for `--control-height-touch`, and the text scale in the `body` rule. The three floor variables must be in the block with exactly the values from Step 1.
  - Check 9 also allows `--text-input-touch` and its line height inside `@media (pointer: coarse) { html:has(main[data-glint-ui-scale-root]) { … } }`, and nowhere else outside the block.
  - In frontend non-test sources, fail on:
    - a `text-`, `leading-` or `tracking-` value that references `--glint-ui-scale`;
    - a fixed single px or rem `text-[…]` or `leading-[…]`;
    - any `--v3-ui-scale`;
    - an `after:` or `before:` `h-`, `w-`, `size-`, `min-h-` or `min-w-` value of `44px` that is not multiplied by `--glint-ui-touch-scale`. Hit areas are 44px and use the touch scale.
  - Each refusal and each check 3 rule gets a mutation test against the real sources.
- [ ] **Step 4: Write the rules down.** Add a "Desktop scale" section of at most 15 lines to `AGENT_UI_RULES.md`:
  - use a token first;
  - an arbitrary size is written `calc(<length>*var(--glint-ui-scale,1))`;
  - text goes through `--glint-ui-text-scale`, hit areas through `--glint-ui-touch-scale`;
  - no fixed px or rem sizes, except hairlines and border widths;
  - never write `--glint-ui-scale`;
  - mobile never scales.
- [ ] **Step 5: Verify, re-anchor the frontend baseline, and commit.**
  - Run the same commands as U1 Step 8, plus `pnpm lint:ui-architecture --platform frontend`.
  - Re-anchor the frontend baseline. The per-rule counts must not rise.
  - Commit: `feat(design-tokens): text and touch floors for the desktop scale`
- **Unit review addition:** the reviewer runs the cascade probe on the candidate's `globals.css` with `--baseline`. Expected (the README's "U2 onward" section):
  - `text-sm` renders 12.25px at 1024 and 1280;
  - the converted form `text-[calc(0.85rem*var(--glint-ui-text-scale,1))]` stays below it at every width and state (11.9px at 1280);
  - the literal `text-[0.85rem]` probe is a control and still inverts. The gate, not the probe, proves that no literal is left in the sources;
  - coarse pointer at 1280: the icon `Button` and toast close-button hit areas are 44×44px while the visible box is 25.6px, and a point 7px outside the visible box lands on the button. `text-input-touch` is 16px/24px;
  - fine pointer at 1280: the same hit areas are 35.2px, so that point misses. That is how the probe tells the two scales apart.

### Task U3: Fixed sizes follow the scale

**Files:** the frontend sources and tests the codemod touches, the files holding the 20 icon `size` props, `ClientRegistrationWizard.tsx`, `frontend/src/app/globals.css`, the two tests that pin its converted declarations (`SlidingDetailPanel.test.tsx`, `ContractDocumentJobsList.test.tsx`), `ui-debt-baseline.json`, and the gate files.

- [ ] **Step 1: Write and run the class codemod.**
  - **Rule.** A class-token utility with a single fixed length `-[<L>]`, in px or rem and at least 3px (rem counted at 16px), becomes `-[calc(<L>*var(--glint-ui-scale,1))]`. A leading `-` on the utility is kept.
  - **Families:**
    - width and height: `w h size min-w min-h max-w max-h basis`;
    - padding and margin: `p px py pt pr pb pl ps pe m mx my mt mr mb ml ms me`;
    - gaps and spacing: `gap gap-x gap-y space-x space-y`;
    - position: `inset inset-x inset-y top right bottom left start end`;
    - scroll and indent: `scroll-m* scroll-p* indent`;
    - corner radius: `rounded rounded-t rounded-r rounded-b rounded-l rounded-s rounded-e rounded-tl rounded-tr rounded-br rounded-bl rounded-ss rounded-se rounded-ee rounded-es`.
  - **Left alone:**
    - values below 3px;
    - `%`, `em`, viewport and multi-term values;
    - `border* ring* outline* divide* stroke* shadow* translate* blur* backdrop-blur* align*`;
    - every bracket in a variant position.
  - **Expected:** about 190 px box values, 32 rem box values and 242 px radii. Report the before → after list grouped by utility.
- [ ] **Step 2: Convert the remaining fixed sizes by hand.**
  - **Icon props.** Replace the 20 lucide `size={N}` props with a `size-[calc(<N>px*var(--glint-ui-scale,1))]` class, merged into the existing `className`.
  - **Inline styles.** Inline `style` lengths given as numbers or px strings become scaled strings. This covers `WIZARD_MIN_HEIGHT_PX` in `ClientRegistrationWizard`. `SECTION_NAV_RAIL_WIDTH_PX` stays as written in `messages/templates/page.tsx`. Its one consumer, `lg:pl-[calc(var(--message-section-nav-content-offset)*var(--glint-ui-scale,1))]`, already multiplies it by the scale, so it is scaled exactly once.
  - **Plain `globals.css` declarations.** Find them with a `postcss` walk, not with line-based grep. The walk resolves `postcss` through `@tailwindcss/postcss`, because the workspace has no direct dependency. The gate must not import `postcss`. It extends its own CSS reader to descend into at-rule blocks.
    - `font-size` and `line-height` with a fixed px or rem length switch to the text scale.
    - These properties switch to the box scale when they have a fixed length of 3px or more: `width height min-* max-* padding* margin* gap* inset top right bottom left`, plus `border-radius` and its longhands.
    - In a shorthand, convert every length of 3px or more.
    - Values are converted as written. The `.contract-document-jobs-*` 11.2px and 10.4px values are design sizes: commit d18512d4d moved them there from `calc(11.2px*var(--glint-ui-scale,1))` classes.
  - **Excluded:**
    - token blocks;
    - rules for `[data-layout="mobile"]`, and rules inside any `@media (max-width: …)` below 768px (the scale is 1 there);
    - the chat conversation, which stays at design size. That is the `[data-chat-workspace-controls]` rules, the `.chat-workspace` conversation-text rules (both deliberate, see their comments), and the `.markdown-content` rules, which only chat renders (`MarkdownContent`, `AgentPartRegistry`). Scaling the markdown headings would put h3 (15.75px at 1280) below the fixed 16px chat text;
    - `::-webkit-scrollbar` rules;
    - `var()`-driven values;
    - borders, outlines, shadows, transforms, filters and transitions.
  - Report every declaration with its decision.
- [ ] **Step 3: Gate rules and mutation tests.** In frontend non-test sources, fail on:
  - a class utility in the Step 1 families with a single fixed px or rem length of 3px or more;
  - a JSX `size={<number>}` prop;
  - in frontend `globals.css`, outside an exemption list kept in the gate with one reason per entry:
    - a fixed px or rem `font-size` or `line-height`;
    - a fixed box length or `border-radius` length of 3px or more.
- [ ] **Step 4: Verify, re-anchor, and commit.**
  - Run the same verification as U2 Step 5.
  - Commit: `feat(design-tokens): scale fixed sizes on desktop`
- **Unit review addition:** the reviewer runs the cascade probe with the defaults and `--baseline`. Expected:
  - every README criterion passes;
  - `summary.chat.matches` is `true`. The globals.css walk left the chat and markdown rules alone;
  - the converted form `rounded-[calc(20px*var(--glint-ui-scale,1))]` stays below `rounded-xl` at every width (16px against 19.2px at 1280);
  - the literal `rounded-[20px]` probe is a control. The gate proves that no literal radius is left in the sources.

### Task U4: Mobile cleanup

**Files:**
- the `mobile/src` sources and tests that reference `--glint-ui-scale` or `--v3-ui-scale`, including the CSS modules;
- `mobile/src/components/app/mobile-redesign/sliding-card.tsx`;
- the gate files;
- the mobile `ui-debt-baseline.json` entries.

- [ ] **Step 1: Remove the factors.** Nothing in mobile sets `--glint-ui-scale`; confirm that first with `git grep`. Then:
  - Remove every `*var(--glint-ui-scale,1)`, `* var(--glint-ui-scale, 1)` and `*var(--v3-ui-scale,1)` factor.
  - Where the result is `calc(<single length>)`, unwrap it to the length: `h-[calc(46px*var(--glint-ui-scale,1))]` becomes `h-[46px]`.
  - Delete the `[--v3-ui-scale:var(--glint-ui-scale,1)]` classes.
  - In `sliding-card.tsx`, the swipe edge becomes `SWIPE_EDGE_WIDTH_PX` and the computed-style read goes.

  Expected: zero `--glint-ui-` and zero `--v3-ui-scale` in `mobile/src`.
- [ ] **Step 2: Gate rule and mutation test.**
  - Fail on any `--glint-ui-` or `--v3-ui-scale` in `mobile/src`.
  - Remove the `--v3-ui-scale` entry from `UNDEFINED_VAR_ALLOWLIST`.
  - The `--font-geist-*` entries stay, with their reason changed to "Phase 3 catalog decides the font stacks".
- [ ] **Step 3: Verify.**
  - Run the mobile `test`, `tsc`, `lint`, `build` and `lint:ui-architecture --platform mobile` (re-anchor), the shared tests and `lint:design-tokens`.
  - Build the mobile CSS before any edit, and again after. Normalize every before rule by removing the factors and unwrapping single-length `calc()`. Normalize every after rule the same way. On both sides, fold constant `calc()` and expand box shorthands into longhands. Without the `var()`, the minifier folds Tailwind's `calc(14px * -1)` to `-14px` and merges `top`/`right`/`bottom`/`left` into `inset`. Then key each rule by its at-rule context, selector and declarations. The two key sets must be equal, apart from the deleted `[--v3-ui-scale:…]` setter rule.
- [ ] **Step 4: Commit.** `chore(design-tokens): drop unused scale references from mobile`

### Phase close

- [ ] **Phase audit, two lanes split by scope.**
  - `claude-reviewer`: CSS cascade and inheritance, the hook, the gate, and the cascade probe on the integrated CSS.
  - `codex-reviewer`: the completeness and precision of the three codemods and the hand conversions.

  Fix the confirmed findings in one follow-up unit if needed.
- [ ] **QA by Main on local `pnpm dev:be` and `pnpm qa:fe`.** Read only, in branch 개발QA점.
  - **Widths:** 1024, 1280, 1440, 1920 and 767.
  - **Surfaces:**
    - the clients list and the client detail panel;
    - the notifications dialog and the client registration form (opened, not submitted);
    - a contract form autocomplete popover, aligned on first open at 1280 and still aligned after a resize to 1440 while it stays open. The content's top edge sits 44 × scale px above the trigger's bottom edge, ±1px;
    - a Select in `sm` size;
    - the sidebar and settings;
    - the stats overview, funnel, traffic and inquiries pages;
    - the chat workspace with an existing conversation, if there is one; no new messages. Conversation text, markdown and chat controls compute the same font sizes, line heights and minimum sizes as before Phase 2. The probe's chat fixture proves this without a conversation.
  - **Measurements.** Measure resolved lengths, never var strings: button `sm`/`default`/`lg`/`icon` heights, `text-sm`, the body font size, and `rounded-xl`. Passes when all three hold:
    - `sm < default ≤ lg` on every surface;
    - a given token renders the same on every surface at a given width;
    - within each kind (text; box and radius), no smaller design renders larger than a bigger one on the stats pages, the Select `sm` items, or the detail panel. Touch targets are compared only with each other.
  - **Probes:**
    - **Route change at 1280, by the app's own links (client navigation, no reload):**
      1. On the clients list, `<html>` has `--glint-ui-scale` 0.8, `<main>` has the root attribute, and a `default` button is 32px.
      2. On `/select-branch`, the inline value and the attribute are gone, and sizes are at design size.
      3. Back on the shell, both are back, sizes are scaled again, and the notifications dialog opened there is scaled.
    - **Coarse pointer at 1280:** a Playwright Chromium context with touch enabled, on the local app. A real icon `Button` on the clients list has a 44×44px hit area, and a point 7px outside its visible box lands on it. If the page clips the hit area, report the clipping element. The toast close button is covered by the probe and the gate.
    - The cascade probe passes on the integrated `globals.css`. That includes the no-typed-division states (replacing a positive `CSS.supports` check) and chat parity with the baseline.
    - Mobile (`pnpm qa:mobile`): the sliding card and a settings switch compute the same as before.
  - **Clipping (Review Focus 4):** text in chips, badges, table rows and `leading-<n>` lines at 1024px.
  - **Screenshots:** before/after at 1280px for the user. The before set is in `~/.local/state/dev-guru-briefs/design-tokens-phase2/qa-before/`.
- [ ] **Final verification** across the whole range:
  - the shared tests and `lint:design-tokens`;
  - `lint:ui-architecture` for both apps;
  - `tsc`, `lint`, `test` and `build` for both apps;
  - `node --test scripts/ci/*.test.mjs`.
- [ ] **Run `security-review`.** Update the PR #1119 body with Phase 2. The PR stays a draft, and nothing merges to `dev`.

## Out of scope (Phase 3 and later)

- The comparison catalog page, and tuning D3/D4 on it, including whether small text gets an absolute minimum.
- Font stacks (D8): `--font-sans`, `--font-mono`, and what `font-mono` and `code` should look like.
- Unifying the atomic components (Button, Input, Select, Textarea, InfoCard, StatusBadge …) on role tokens. This replaces most `leading-<n>` uses.
- Modal radius 24 vs 28.
- `--ring` divergence between the apps.
- The font-weight inheritance of role text classes.
- `--v3-text-muted` contrast.
- The D6 residuals: JS layout numbers, chart props and multi-term `calc()` values.
- Page migration of the 707 baselined UI-lint violations (Phase 5).
