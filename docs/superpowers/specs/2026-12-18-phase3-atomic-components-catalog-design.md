# Phase 3: atomic components and the comparison catalog — design

Date: 2026-12-18. Branch: `feat/design-tokens-semantic-layer` (draft PR #1119), at `2d3e54f20`.
Roadmap: Codex plan "UI CSS 토큰 통일 방안 검토", Phase 3 "Atomic Component 통일 — 버튼·입력·카드·배지 기준 확정".
Earlier phases: `docs/superpowers/plans/2026-12-16-design-token-semantic-layer.md` (Phase 1), `docs/superpowers/plans/2026-12-16-desktop-one-scale.md` (Phase 2).
Census of today's values, read from source at `2d3e54f20` (not rendered; counts approximate): `~/.local/state/dev-guru-briefs/design-tokens-phase3/census-desktop.md` and `census-mobile.md`.

**Status:** draft for the operator's approval. Nothing is built before approval. "Calls made without asking" at the end are part of what gets approved.

## Why

The same kind of part looks different depending on the app, and on which copy a screen imports:

- **Cards:** desktop cards are mostly white with 16px corners. Mobile's main card is gray with 28px corners, on a background of the same gray.
- **Badges:** badge text comes in three sizes: 10.4, 10.9 and 12px.
- **Controls:**
  - Desktop text fields are 38px tall next to 40px buttons.
  - Mobile select boxes have 28px corners next to 12px text fields.
- **Colors:**
  - The focus ring is light blue on desktop and dark navy on mobile.
  - Destructive buttons are burgundy on desktop and bright red on mobile.

Phases 1–2 built the shared role tokens (`packages/shared/src/tokens/roles.css`) and one desktop scale. No component reads the role tokens yet.

Phase 3 settles one look per part and moves the parts onto the tokens. The roadmap's method is to lay the parts out on one comparison page and decide the look there. Pages are then migrated once, not twice.

## Decisions already made (operator, 2026-12-18)

| # | Decision | Operator's words |
|---|---|---|
| O1 | The catalog stays as a reference page in each app. It is not only a decision aid. | "Keep it" |
| O2 | The catalog has two parts. Part 1 shows the open choices: today's look next to the candidates, with the operator picking in chat. Part 2 is an inventory of every variant and state, with duplicates side by side until they are merged. Scope: buttons, inputs, cards, badges, plus toasts. | "Looks right" |
| O3 | Preview first, then switch, in two plans. Nothing on screen changes until the operator has picked. | "Preview first" |
| O4 | `dev` is merged into the PR branch after Phase 3. | "After Phase 3" |
| O5 | PR #1119 stays a draft. Nothing merges to `dev` until Phase 3 is done (standing since Phase 1). | "Not dev. We need more works to be done" |

## Goals

1. **Stage 1 (first plan): one `/catalog` page in each app.**
   - It shows the real buttons, inputs, cards, badges and toasts, every variant and state, at the live desktop scale or the real mobile size.
   - Part 1 previews each open choice on the real components.
   - No other screen changes.
2. **Operator picks:** the operator QAs both catalogs on the local servers and picks each open choice in chat. If they ask for a variation, it is added to the catalog before they pick.
3. **Stage 2 (second plan, written after the picks):**
   - The parts read the shared role tokens with the picked values.
   - The StatusBadge duplicate merges into one copy.
   - The catalog's part 1 becomes a record of the picks.

## Non-goals

- **Layout parts (Phase 4):**
  - PageHeader, PanelTitleGroup, InfoRow, ListPanel, DetailPanel, SplitLayout, FormSection/FormField (including field labels), the Dialog/Sheet/Popover layout, DataTable, Tabs and FilterChips (including mobile's filter pills).
  - The modal corner radius is the exception: it is a single token and is decided here.
- **Two duplicates go with Phase 4:** the `InfoRow` and `Tabs` duplicates, and the `DetailTabs` mid-word breaks (BJJ-713).
- **Later phases:** page migration and the 707 baselined UI-lint violations (Phase 5); token checks for components and CSS modules (Phase 6).
- **New packages:** no Storybook and no other new package.
- **Chat:** the chat conversation keeps its deliberate sizes (Phase 2 exemption).
- **Dark mode:** both apps are light-only (the settings page's theme picker disables dark). Nothing is previewed or checked in dark mode.

## Anti-goals

Any of these makes the work a failure, even if it technically works:

- Stage 1 changes how any screen other than `/catalog` looks.
- The catalog draws copies or mockups instead of the real components.
- The catalog can be reached in a production build, or is linked from navigation.
- Stage 2 changes a value the operator did not pick, or the builder decides a look.

## Constraints

- **UI rules:** `docs/design-system/AGENT_UI_RULES.md` and `component-manifest.json`.
  - `page.tsx` only composes: no local components, no visual Tailwind, no raw controls.
  - New components go into a design-system or domain layer and into the manifest.
  - `data-component` names follow `{platform}_{page}_{organism}_{component}`.
- **Desktop scale:**
  - Fixed sizes are written as `calc(<px>*var(--glint-ui-scale,1))`.
  - Text uses `--glint-ui-text-scale`; hit areas use `--glint-ui-touch-scale`.
  - The mobile app has no scale.
- **Token gate (`pnpm lint:design-tokens`):**
  - Frontend and mobile must define the same custom properties with the same values in `:root`, `.dark` and `@theme`. Entries in `APP_DIVERGENCE_ALLOWLIST` are exempt.
  - Check 3 refuses unscaled fixed sizes in desktop code.
- **UI-architecture baseline:** `pnpm lint:ui-architecture` must not rise.
- **Off limits:** `package.json` dependencies, lockfiles, `tsconfig.json`, `.env*`, Prisma and auth code.
- **Branch:** units run in their own worktrees and merge into `feat/design-tokens-semantic-layer`. Nothing merges to `dev` or `main`.
- **QA:** local servers only (`pnpm dev:be`, `pnpm qa:fe`, `pnpm qa:mobile -- --port <port>`). The catalog reads no data. Real-screen checks are read-only, in `개발QA점`.

## Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| **Preview first, then switch.** Stage 1 gives each property under decision a setting that starts at today's value; the catalog changes the setting locally to preview each candidate. Stage 2 applies the picks. | Nothing changes before the operator chooses, and each screen changes once. Costs a second plan and temporary per-app settings. | **Picked (O3).** |
| **Switch first, tune after.** The parts move onto the role tokens at the roadmap values; picks become token edits. | One plan, the fastest, with previews just as real. But screens change before the operator chooses, and twice wherever a pick differs. | Rejected. |
| **Decide from swatches.** The catalog shows today's parts; new values appear as colored boxes. | The least work, but new values are judged on boxes instead of real parts. | Dropped: contradicts O1. |
| **Storybook, or an HTML mockup.** | New packages, or copies that drift from the code. | Out. |

## Design

### The catalog page

- **Routes:**
  - Desktop: `frontend/src/app/(protected)/catalog/page.tsx`, inside the signed-in shell, so `V3MainContent` applies the live desktop scale.
  - Mobile: `mobile/src/app/(shell)/catalog/page.tsx`.
- **Not in production:** the page calls `notFound()` unless `process.env.NODE_ENV === "development"`.
  - The local QA servers (`next dev`) show it.
  - Production builds and Vercel previews return 404. The route's code is still compiled, but never served.
  - There is no env variable and no navigation entry.
- **Content:** static Korean sample content, as on the real screens. No API calls.
- **Components:** `page.tsx` only composes catalog organisms from `components/app/catalog/` in each app. They are registered in the manifest as catalog-only.
- **Readout:** a header shows the window width, the live `--glint-ui-scale` and text scale, and the pointer type (fine or coarse). It tells the operator what a given window width is showing.
- **Part 1, open choices:** one row per choice (C1–C16 below).
  - Each row shows the same real components in several cells: "today" first, then each candidate, each labeled with its values.
  - A cell is a wrapper that sets that row's settings for its subtree.
  - Where a row covers several component kinds with different values today, the "today" cell shows each kind with its own value; a candidate cell sets them all to the candidate.
  - On mobile, the cells stack or scroll sideways.
- **Portaled parts:** dialogs, select dropdowns and toasts render in a portal, outside any cell, so they can't inherit a cell's settings. Their rows use a page-level switcher instead: choosing a candidate applies its settings to the whole catalog page, and the operator opens the real part.
- **Focus rows:** each cell has a focusable button, field and checkbox, and the operator tabs through them.
- **Part 2, inventory:** Buttons, Inputs (including checkboxes and switches), Cards, Badges and pills, and Toasts.
  - It shows every variant, size and static state: resting, disabled, error, loading, selected.
  - Duplicates sit side by side, labeled with their import path.
  - Interactive states (hover, focus) are shown by interacting.
  - On mobile it also shows the redesign card classes (`.list-card` and the detail sheet's `.info-card`), since those are what most mobile lists use.
- **After stage 2:** part 1 becomes a record of each choice, with the pick and the date. Part 2 shows the canonical components only.

### Settings (stage 1)

- **One setting per property:** each property a part-1 row changes gets a CSS custom property per app, named `--choice-<part>-<property>` (for example `--choice-card-radius`).
  - It is declared in the app's `globals.css` `:root`, with today's value.
  - The affected component, or redesign CSS rule, reads the setting instead of its fixed value. Rendering must not change.
- **Settings hold the unscaled design value**, in today's unit (`16px`, or `2.25rem` where today's class is rem). The component does the scaling, for example `rounded-[calc(var(--choice-card-radius)*var(--glint-ui-scale,1))]` on desktop and `rounded-(--choice-card-radius)` on mobile.
  - **Why:** a custom property declared on `:root` is computed once, at the root. If it held the scaled expression, a cell's override of an input value would not reach it.
  - **Same rule for derived tokens:** where a utility reads a token derived at the root (for example `--color-ring` from `--ring`), the candidate cell redeclares the derived token too.
- **Allowlist:** settings whose defaults differ between the apps go into `APP_DIVERGENCE_ALLOWLIST` as `--choice-*`, with the reason "Phase 3 catalog choice; stage 2 removes". If Check 3 does not accept setting-backed classes, it is extended in stage 1.
- **Call-site overrides keep winning:** a call site that overrides a setting-backed class (for example `className="rounded-xl"` on an InfoCard) must still win through `cn()` (tailwind-merge 3.5).
- **Temporary:** every `--choice-*` and its allowlist entry is removed in stage 2. After that, the gate refuses any that remain.

### The open choices (part 1 rows)

A pick applies to both apps unless the row is marked per app. Every candidate keeps today's tone colors, unless the row is about color. The cells label each candidate's exact values.

#### Cards

C1 and C2 apply to three groups of surfaces. Every candidate cell shows each kind in all three groups, so the operator sees what follows before picking. During QA the operator can move a kind to another group.

| Group | Members | Takes |
|---|---|---|
| Content cards | Desktop: InfoCard, AppContentCard default (so the FormSection cards that render it follow too), Card, CardShell, SurfaceCard. Mobile: v3 InfoCard, Card, `.list-card`, the detail sheet's `.info-card`. | C1 and C2 |
| Contrast surfaces | AppContentCard `muted` (a gray well that holds white rows, as on the messages page) and `outlined`, the `APP_CONTENT_BODY_CARD_*` body cards, FormCard's transparent card | C1 only; they keep their surface |
| Tiles and alerts | StatMini (both sizes), QuickActionButton tiles and `Alert`, in both apps (alerts are 8px on desktop and 28px on mobile today) | C1 only; they keep their surface |

**C1. Card corners**
- Today, desktop:
  - 16px on InfoCard, Card, AppContentCard and SurfaceCard;
  - 18px on the AppContentCard `muted` variant;
  - 28px on CardShell.
- Today, mobile:
  - 28px on v3 InfoCard (16 files), Card and StatMini;
  - 16px on the redesign list cards (`.list-card`, 52 uses) and the detail sheet's info cards.
- Candidates: 16px (role `--radius-card`), 20px (`--radius-card-elevated`), 28px.

**C2. Card surface**
- Today, desktop:
  - InfoCard (66 uses): white, 1px `#818b98` border, no shadow.
  - AppContentCard: white with the soft content shadow. Its `muted` variant is gray and its `outlined` variant has a light border.
  - Card, CardShell and SurfaceCard: white with `shadow-v3`.
- Today, mobile:
  - v3 InfoCard: gray fill (`--v3-dim-white`), no border. It sits on the same gray, so only its padding shows.
  - Redesign list cards: white with a soft shadow.
  - Detail-sheet info cards: transparent with the `#818b98` border.
  - Card: white, with a border and a small shadow.
- Candidates:
  - white with a 1px border (`#818b98` as today, or the lighter `--v3-border`);
  - white with a soft shadow (role `--shadow-card`);
  - gray fill.

#### Badges

**C3. Badge size**
- Today: three text sizes, the same in both apps.

  | Component | Text | Padding | Note |
  |---|---|---|---|
  | StatusBadge/StatusPill | 10.4px semibold | 12×4px | |
  | TagPill | 10.88px medium | 10×4px | bordered on desktop |
  | Badge | 12px medium | 8×2px | |

  Desktop text scales with the window: at 1280px these render at 9.1, 9.5 and 10.5px. Nothing uses the `lg` size.
- Candidates: one size for all three, all semibold, with pill corners and today's tone colors:
  - 10px (role `text-badge`);
  - 11px;
  - 12px (role `text-label`).

  The padding keeps badges about 20px tall, as today.

#### Buttons and fields

**C4. Control heights (per app)**
- Today, desktop:
  - Buttons are 40px; small 36, icon 32 with a 44px area on touch screens.
  - Text fields, form fields and select boxes are 38px; the small select is 32.
  - About 30 plain `Input`s (default variant) are 40px.
  - Everything scales with the window (40px renders at 32px at 1280px).
- Today, mobile:
  - Buttons and select boxes are 40px; small 36 and 32; icon 32 with a 44px tap area.
  - Text fields and native selects are 44px.
- Candidates, desktop:
  - today;
  - everything 40, small 36 (role `--control-height-md` and `-sm`);
  - everything 36, small 32 (adds a 32px size).
- Candidates, mobile:
  - today;
  - everything 44 (role `--control-height-touch`);
  - fields 44, buttons 40.

**C5. Field and dropdown corners**
- Today, desktop:
  - 12px on v3 text fields, form fields, select boxes and textareas;
  - 6px on plain `Input`s;
  - select dropdowns are 22px with 16px rows.
- Today, mobile:
  - 12px on text fields, textareas and native selects;
  - 28px on select boxes, their dropdowns and rows.
- Candidates:
  - today;
  - fields 12px (role `--radius-control`), dropdowns 16px, rows 12px;
  - fields 12px, dropdowns 22px, rows 16px (desktop's dropdown today).

**C6. Field text (per app)**
- Today, desktop:
  - 12px in most fields: v3 inputs regular, form fields medium;
  - 12.8px in textareas, 13.6px in select rows, 14px in plain `Input`s.
  - All scale with the window (12px renders at 10.5px at 1280px), on touch screens too.
  - Role `text-input-touch` is 16px on touch screens, but no field reads it yet. The Phase 1 audit left that decision to Phase 3.
- Today, mobile:
  - 16px in text fields, textareas and native selects (keeps iOS from zooming in);
  - 14px in select boxes and their rows.
- Candidates, desktop:
  - 12, 13 (role `text-body-sm`) or 14px (`text-body`), each in regular or medium weight;
  - on touch screens, either the scaled size or 16px (`text-input-touch`). The operator previews this with a coarse pointer.
- Candidates, mobile: today, or 16px in select boxes and rows too.

**C7. Field borders, disabled and error states**
- Today, border width:
  - 1.35px on desktop v3 fields and form fields;
  - 1.5px on mobile v3 inputs and native selects;
  - 1px on plain inputs in both apps, and on mobile textareas and select boxes.
- Today, disabled: 50% opacity on most parts. Form fields and switches use 55%; mobile v3 inputs also turn gray.
- Today, error:
  - plain inputs get a red (`--destructive`) border and ring;
  - form fields get a burgundy border;
  - mobile `InputField` gets a burgundy border with a light burgundy fill.
- Candidates:
  - border 1px or 1.5px;
  - disabled at 50% opacity, or at 55% with a gray fill;
  - error as a burgundy border, or a burgundy border with a light fill.

**C8. Focus ring**
- Today, desktop:
  - Buttons and checkboxes get a 2px ring outside a 2px white gap, in `--ring` light blue. That is about 2.1:1 against white, below the 3:1 WCAG asks of focus indicators.
  - v3 fields, form fields and switches turn their border primary blue and add a barely visible 3px inner glow at 10%.
  - Plain inputs only turn the border blue.
  - Form chips get a 2px primary ring.
- Today, mobile:
  - Buttons, checkboxes, plain inputs and textareas get the 2px ring in `--ring` navy.
  - Select boxes get a 3px ring at 50%.
  - v3 inputs and native selects only turn the border blue.
  - On top of that, an unlayered global rule (`mobile/src/app/globals.css:845-849`) puts a 2px primary outline on every focused element except text fields, and sets its corners to 28px. Whether it shows over the ring is not yet verified.
- Candidates:
  - Ring color for buttons, checkboxes and chips: navy (mobile today), primary blue, or light blue (desktop today).
  - Field focus: the border turns primary plus today's 10% glow, a stronger 25% glow, or the same 2px ring as buttons.
  - Every candidate except "today" narrows mobile's global outline rule instead of deleting it. The atoms in scope use the row's ring. The rule keeps marking everything without a focus style of its own: list rows, links and menu items. Only about seven selectors in `redesign.css` have one. The rule's 28px corner override goes. No element loses its focus mark.
  - The C8 cells include a plain link and a list row, so this effect shows.

**C9. Button text weight**
- Today: semibold (600) on desktop, medium (500) on mobile.
- Candidates: 600 or 500.

**C10. Button colors**
- Today:
  - **Primary:** the same blue in both apps. Desktop lifts on hover with a soft shadow; mobile's default variant dims instead (mobile's `v3` variant matches desktop).
  - **Destructive:** burgundy (`--v3-burgundy`) on desktop, bright red (`--destructive`) on mobile. Both apps' destructive badges and error borders also use the bright red.
  - **Outline** (desktop 103 uses, mobile 63): desktop is white with gray text and a light border. Mobile is near-white with dark text, a darker border, a small shadow and a bright blue hover fill. Mobile's `neutral` variant matches desktop's outline.
  - **Soft:** desktop `secondary` matches mobile `v3-soft`; mobile `secondary` is a different gray-blue with navy text.
- Candidates: for each of primary, soft, outline and destructive, desktop's look or mobile's look.

**C11. Checkbox shape**
- Today: desktop is a 16px square with 4px corners (role `--radius-checkbox`). Mobile is a 16px circle (its 28px corners round the whole box).
- Candidates: square with 4px corners, or circle.

#### Shared surfaces and text

**C12. Modal corners**
- Today: 28px in both apps (the desktop dialog surface, and mobile's dialog and two-button modal). The design docs and role `--radius-modal` say 24px.
- Candidates: 24px or 28px.

**C13. Toasts**
- Today, desktop: a white card at the bottom right, with tone fills for success and error, 8px corners, a 1px border, a large shadow and 14px text. The close button appears on hover.
- Today, mobile: a dark bar (`--v3-dark`) at the bottom center, above the tab bar, with 14px corners, white text (14.5px title, 13px body) and colored icon discs.
- Candidates:
  - today;
  - the light card in both apps (12 or 16px corners);
  - the dark bar in both apps.
- Each candidate is one app's whole toast look. These move together:
  - how tones show: a tinted card, or icon discs on the dark bar;
  - the close button's shape and place;
  - the text sizes;
  - the action text color.

  On the light card, action text uses primary blue, since mobile's `#9cc3ff` is about 1.8:1 on white. Each app keeps its own position.
- **Stage 1:** each toaster learns to show the other app's look, with today's look as the default.

**C14. Small-text minimum (desktop only)**
- Today: Phase 2 lets text shrink to 87.5% of its design size below 1400px wide. At 1280px, 12px labels render at 10.5px and 10px badges at 8.75px. There is no absolute minimum.
- Candidates: none, 11px, or 12px.
- How a minimum F works: scaled text never renders below min(design size, F).
  - Text designed at or below F stops shrinking.
  - Larger text shrinks no further than F.
- **Preview:** the cell applies it to the role text ladder and to the atoms. The operator resizes the window to see the effect.

**C15. Fonts**
- Today, body text:
  - Both apps bundle the variable Pretendard font (2.06 MB, weight axis included) but never apply it. `next/font` exposes it only through `--font-pretendard`, and body text doesn't read that variable.
  - Body text asks for an installed "Pretendard Variable" or "Pretendard", and otherwise falls back to system fonts. Devices without Pretendard installed show Apple SD Gothic Neo, Malgun Gothic and the like (BJJ-717).
  - Eight desktop fields set `font-[Pretendard]`, which also needs the installed font.
- Today, `font-sans` and `font-mono`: both point at undefined Geist variables, so they fall through to the surrounding font. About 30 desktop `font-mono` spots show Pretendard or the system font.
- Candidates, body:
  - today;
  - the bundled Pretendard first, with its full weight range, so every device renders Pretendard.

  An extra cell shows today's look on a device without Pretendard installed.
- Candidates, `font-mono`:
  - today (the surrounding font);
  - Pretendard with fixed-width digits;
  - the system monospace stack.

**C16. Muted gray text**
- Today: `--v3-text-muted` (214 10% 55%) is about 3.5:1 against white and 3.2:1 against the page background (`--v3-bg`), below the 4.5:1 WCAG asks of body text. It carries labels, captions and outline-button text in both apps.
- Candidates: today, or the lightest gray in the same hue that reaches 4.5:1 on the page and card backgrounds.

### Stage 2 (second plan, after the picks)

- **Apply each pick:**
  - Where a pick differs from the role value, the role token changes, in `roles.css` and the docs mirror.
  - The parts switch from `--choice-*` to role utilities, such as `rounded-card`, `text-badge`, `h-(--control-height-md)` and `rounded-modal`.
  - Desktop classes keep their scale factor.
  - Mobile redesign CSS card rules read the same tokens.
  - Every `--choice-*` and its allowlist entry is removed.
- **No unpicked changes:**
  - A property whose value today already equals a role value moves onto the role utility, with no visual change. Every other visible change traces to a pick.
  - Call sites that override a picked property are listed. An override that only restates the old default is removed. Overrides that do something else stay for Phase 5 and are reported.
- **Duplicates:**
  - Desktop's four v3 `StatusBadge` importers move to `app/ui/status-badge`, and the deprecated wrapper is deleted. Mobile's wrapper has no non-test importers and is deleted.
  - The card components keep their APIs and share the picked look through the tokens.
  - The unused `lg` badge size is removed.
- **Shared values:**
  - Muted gray: `--v3-text-muted`.
  - Focus ring: `--ring` (its allowlist entry goes). If a non-today candidate is picked, mobile's global outline rule is narrowed as C8 describes.
  - Fonts: `--font-sans` and `--font-mono`, with the bundled Pretendard wired in through `--font-pretendard` and its weight range declared (BJJ-717). The `--font-geist-*` allowlist entries go.
  - Small-text minimum: applied to all scaled desktop text at once, in both the tokens and the fixed text classes, with a gate update. A partial minimum would let one design size render at two sizes again.
- **Deferred items that land here:**
  - role text classes inside bold contexts (Phase 1 audit);
  - the toaster's JS offsets (Phase 2 D6, inside a part in scope);
  - `leading-<n>` inside these parts.
- **Docs:** `AGENT_UI_RULES.md` (which components are migrated), `component-manifest.json`, `component-inventory.md`, and the `docs/design-system` token mirror. The DesignSync push to claude.ai/design happens only on the operator's yes.
- **Stays for Phases 4–5:** `COMPACT_PANEL_GAP`, popover offsets, chart props, and multi-term `calc()` values outside these parts.

### Verification

- **Stage 1 changes nothing outside `/catalog`.**
  - **Inventory first:** stage 1 builds the part-2 inventory before any component changes, and records the computed styles of every inventory cell at 1280px and 1600px (desktop) and 390px (mobile). After the settings land, the same record must come out identical.
  - **Real screens:** the same before/after comparison runs on:
    - desktop: the clients list and detail panel, settings, the messages page (its gray wells), a dialog and a toast;
    - mobile: the clients list, a detail sheet, a redesign list and a toast.

    The Phase 2 cascade probe covers the desktop scale states.
- **"Today" cells:** each computes the same values as the live component outside the catalog.
- **Production:** a test proves the page calls `notFound()` when `NODE_ENV` is not `development`.
- **Gates:**
  - the token gate and the UI-architecture baseline;
  - `tsc`, `lint`, `test` and `build` for both apps;
  - the shared tests, and `node --test scripts/ci/*.test.mjs`.
- **Operator QA** on the local servers: desktop at five widths and with a coarse pointer, mobile at 390px.
- **Stage 2:** a before/after computed-style diff, generated from the picks, shows exactly the picked changes. Nothing else moves.

## Left to the builder

- The catalog component structure, and the setting names after the `--choice-` prefix.
- How a cell applies its settings: inline custom properties or a data attribute.
- The page-level switcher for portaled parts.
- How each toaster switches looks: settings, or a look variant that defaults to today's look.
- The readout, the sample content, the test layout and the unit split.
- Each candidate's exact padding and corner values within what its row states, labeled in the cell.
- How the zero-change record is built, as long as it covers the cells, widths and screens above.

## Calls made without asking (for the operator to check)

- **Catalog location:** `/catalog` lives in both apps, inside the signed-in shell, with no navigation entry. It is served by `next dev` only; production builds compile it but return 404.
- **Settings:**
  - The `--choice-*` settings are temporary; stage 2 removes them, and the gate refuses leftovers.
  - They hold unscaled design values.
  - Portaled parts (dialogs, dropdowns, toasts) use a page-level switcher instead of side-by-side cells.
- **Rows added after the census** (same families, not in the confirmed outline): C6 field text with its touch-screen option, C7 field borders and states, C9 button weight, C10 button colors, C11 checkbox shape, the body-font part of C15, and the light-border option in C2. Each is a difference that stage 2 could not fix without a pick.
- **Card groups:** content cards take both card picks; contrast surfaces, tiles and alerts take only the corner pick (table above C1). This covers mobile's redesign card classes and both apps' alerts.
- **Toasts:** each candidate is one app's whole look. On the light card, action text uses primary blue.
- **Mobile's global focus outline:** narrowed, never deleted. Its 28px corner override goes.
- **Small-text minimum:**
  - It means "stop shrinking at min(design size, F)", so it never enlarges text designed below F.
  - Stage 2 applies it to all scaled desktop text at once.
- **Moved to Phase 4:** field labels (12px semibold in text-input molecules, 14px medium in the select and textarea molecules), FilterChips and filter pills, sheets, InfoRow, Tabs and `DetailTabs` (BJJ-713).
- **Cleanup:**
  - Stage 2 merges only the StatusBadge duplicate.
  - Card components stay separate but share the look.
  - The unused `lg` badge size goes.
- **Call-site overrides:** overrides of a picked property that only restate the old default are removed in stage 2. The rest wait for Phase 5.
- **Light mode only**, since dark mode can't be turned on.
- **Font candidates** include Pretendard with fixed-width digits. No new font file or package.
- **The catalog stands in for the HTML mockup step** in the frontend rules, since it renders the real components.
