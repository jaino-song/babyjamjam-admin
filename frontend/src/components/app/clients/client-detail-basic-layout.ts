// Opt-in geometry for a detail frame that must not move while its values arrive (the dashboard
// shows the same frame pending, failed and resolved). The default /clients panel never uses it.
//
// The basic-info tab is one column below `md`, so a long label never squeezes its value to nothing;
// from `md` the service card sits beside the stacked client/employee cards. There `contain: size`
// takes it out of track sizing, so it fills the area the left column already defines, and its body
// scrolls instead of growing. Every row in the frame is one fixed-height line and each value scrolls
// sideways, so no value (a wrapping address, a stacked price) can change a row, a track or the card.
// Every explicit placement is `md:`-scoped together, so the compact grid never grows a second column.
export const STABLE_BASIC_GRID_CLASS_NAME = "grid-cols-1 md:grid-cols-2";
// The card is itself a grid whose implicit track would be as wide as its widest unwrapped value;
// minmax(0,1fr) and min-w-0 keep that track at the card's width so the head, body and rows never
// grow, and a long value scrolls inside its own one-line box instead.
// Applied to every info card in a stable frame, whether the basic tab shows one column or two.
export const STABLE_INFO_CARD_TRACK_CLASS_NAME = "min-w-0 grid-cols-[minmax(0,1fr)]";
export const STABLE_CLIENT_CARD_CLASS_NAME = "md:col-start-1 md:row-start-1 md:row-end-3";
export const STABLE_EMPLOYEE_CARD_CLASS_NAME = "md:col-start-1 md:row-start-3 md:row-end-5";
export const SERVICE_CARD_PINNED_CLASS_NAME =
  "md:col-start-2 md:row-start-1 md:row-end-5 md:min-h-0 md:[contain:size] md:grid-rows-[auto_minmax(0,1fr)]";
export const SERVICE_CARD_PINNED_BODY_CLASS_NAME = "block md:min-h-0 md:overflow-y-auto";
export const STABLE_INFO_ROW_CLASS_NAME = "h-[calc(44px*var(--glint-ui-scale,1))] items-center";
// Resolved and pending values share one line box (the 14px value at the page's 1.5 line height), so
// a row's value is the same size and place whether it shows text or its skeleton.
export const STABLE_INFO_VALUE_LINE_CLASS_NAME =
  "h-[calc(21px*var(--glint-ui-scale,1))] leading-[calc(21px*var(--glint-ui-scale,1))]";
export const STABLE_INFO_VALUE_CLASS_NAME =
  `block min-w-0 overflow-x-auto overflow-y-hidden scrollbar-on-scroll ${STABLE_INFO_VALUE_LINE_CLASS_NAME}`;
export const STABLE_INFO_PENDING_VALUE_CLASS_NAME =
  `flex w-full items-center justify-end overflow-hidden ${STABLE_INFO_VALUE_LINE_CLASS_NAME}`;
// min-w-full keeps a short value right-aligned while a long one starts at the left edge and scrolls.
export const STABLE_INFO_VALUE_INNER_CLASS_NAME = "inline-block min-w-full whitespace-nowrap text-right";
// The reserved width and height (the `sm` Button's h-9) of the "예약 확정" action, empty when the
// client has nothing to confirm, so the header row is the same height pending and resolved.
export const BOOKING_ACTION_SLOT_CLASS_NAME =
  "flex h-9 w-[calc(132px*var(--glint-ui-scale,1))] shrink-0 items-center justify-end";

// A label or tab text is as wide as its glyphs, and the first frame paints before the page font is
// active, so an intrinsic width moves every value and tab when the font swaps. The stable frame
// reserves a width in `em` (the element's own font size, never font metrics) from an upper bound per
// character: a full-width Hangul/CJK glyph is 1em, a space 0.5em, any other glyph 0.75em.
const reservedTextEm = (text: string, slackEm: number): number => {
  let em = slackEm;
  for (const char of text) {
    em += /\s/.test(char) ? 0.5 : /[\u1100-\u11ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(char) ? 1 : 0.75;
  }
  return Math.ceil(em * 10) / 10;
};
// Wide enough for its text, but capped at under half the row so a long translation (an English
// "Secondary provider phone" in a 375px panel) scrolls inside the label box and always leaves the
// value a usable share of the row; the value scrolls on its own axis too.
export const STABLE_INFO_LABEL_CLASS_NAME =
  "box-border max-w-[48%] overflow-x-auto overflow-y-hidden whitespace-nowrap scrollbar-on-scroll";
export const stableInfoLabelStyle = (label: string) => ({ width: `${reservedTextEm(label, 0.2)}em` });
// A tab button's content box is its reserved text width; DetailTabs' own horizontal padding adds to
// it, and the button keeps that width instead of shrinking when the row overflows. The slack covers
// the active tab's heavier weight.
export const STABLE_TAB_BUTTON_CLASS_NAME = "box-content shrink-0 whitespace-nowrap focus-visible:-outline-offset-2";
export const stableTabStyle = (label: string) => ({ width: `${reservedTextEm(label, 0.4)}em` });
// Reserved tab widths can add up to more than a narrow panel (375px), and the panel clips what
// overflows it. The tablist scrolls on its own axis so every tab stays reachable (focus scrolls the
// focused tab into view); the scrollbar is hidden so it never adds height, and a panel wide enough
// for all tabs does not scroll, so its geometry is unchanged.
export const STABLE_TABLIST_CLASS_NAME = "max-w-full overflow-x-auto overflow-y-hidden scrollbar-hide";
