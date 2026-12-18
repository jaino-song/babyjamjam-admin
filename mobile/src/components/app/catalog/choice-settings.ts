export type ChoiceRowId = `C${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16}`;

export interface ChoiceSetting {
  name: `--choice-${string}`;
  row: ChoiceRowId;
  today: string;
  consumers: readonly string[];
}

const infoCardFile = "mobile/src/components/app/v3/InfoCard.tsx";
const cardFile = "mobile/src/components/ui/card.tsx";
const statMiniFile = "mobile/src/components/app/v3/StatMini.tsx";
const quickActionButtonFile = "mobile/src/components/app/v3/QuickActionButton.tsx";
const alertFile = "mobile/src/components/ui/alert.tsx";
const redesignFile = "mobile/src/components/app/mobile-redesign/redesign.css";
const badgeFile = "mobile/src/components/ui/badge.tsx";
const statusBadgeFile = "mobile/src/components/app/ui/status-badge.tsx";
const tagPillFile = "mobile/src/components/app/ui/tag-pill.tsx";
const buttonFile = "mobile/src/components/ui/button.tsx";
const inputFile = "mobile/src/components/ui/input.tsx";
const formSectionFile = "mobile/src/components/app/ui/form-section.tsx";
const selectFile = "mobile/src/components/ui/select.tsx";
const textareaFile = "mobile/src/components/ui/textarea.tsx";
const checkboxFile = "mobile/src/components/ui/checkbox.tsx";
const switchFile = "mobile/src/components/ui/switch.tsx";
const inputFieldFile = "mobile/src/components/app/v3/InputField.tsx";
const dialogFile = "mobile/src/components/ui/dialog.tsx";
const twoButtonModalLookFile = "mobile/src/components/app/ui/two-button-modal-look.ts";
const toasterFile = "mobile/src/components/ui/toaster.tsx";

export const CHOICE_SETTINGS: readonly ChoiceSetting[] = [
  { name: "--choice-info-card-radius", row: "C1", today: "28px", consumers: [infoCardFile] },
  { name: "--choice-card-radius", row: "C1", today: "28px", consumers: [cardFile] },
  { name: "--choice-stat-mini-radius", row: "C1", today: "28px", consumers: [statMiniFile] },
  { name: "--choice-quick-action-radius", row: "C1", today: "28px", consumers: [quickActionButtonFile] },
  { name: "--choice-alert-radius", row: "C1", today: "28px", consumers: [alertFile] },
  { name: "--choice-stat-mini-compact-radius", row: "C1", today: "16px", consumers: [redesignFile] },
  { name: "--choice-list-card-radius", row: "C1", today: "16px", consumers: [redesignFile] },
  { name: "--choice-sheet-info-card-radius", row: "C1", today: "16px", consumers: [redesignFile] },
  { name: "--choice-badge-padding-x", row: "C3", today: "0.5rem", consumers: [badgeFile] },
  { name: "--choice-badge-padding-y", row: "C3", today: "0.125rem", consumers: [badgeFile] },
  { name: "--choice-badge-text-size", row: "C3", today: "0.75rem", consumers: [badgeFile] },
  { name: "--choice-badge-line-height", row: "C3", today: "calc(1 / 0.75)", consumers: [badgeFile] },
  { name: "--choice-badge-font-weight", row: "C3", today: "500", consumers: [badgeFile] },
  { name: "--choice-badge-v3-padding-x", row: "C3", today: "0.75rem", consumers: [badgeFile] },
  { name: "--choice-badge-v3-padding-y", row: "C3", today: "0.25rem", consumers: [badgeFile] },
  { name: "--choice-status-badge-padding-x", row: "C3", today: "0.75rem", consumers: [statusBadgeFile] },
  { name: "--choice-status-badge-padding-y", row: "C3", today: "0.25rem", consumers: [statusBadgeFile] },
  { name: "--choice-status-badge-text-size", row: "C3", today: ".65rem", consumers: [statusBadgeFile] },
  { name: "--choice-status-badge-font-weight", row: "C3", today: "600", consumers: [statusBadgeFile] },
  { name: "--choice-tag-pill-padding-x", row: "C3", today: "0.625rem", consumers: [tagPillFile] },
  { name: "--choice-tag-pill-padding-y", row: "C3", today: "0.25rem", consumers: [tagPillFile] },
  { name: "--choice-tag-pill-text-size", row: "C3", today: ".68rem", consumers: [tagPillFile] },
  { name: "--choice-tag-pill-font-weight", row: "C3", today: "500", consumers: [tagPillFile] },
  { name: "--choice-button-height", row: "C4", today: "2.5rem", consumers: [buttonFile] },
  { name: "--choice-button-sm-height", row: "C4", today: "2.25rem", consumers: [buttonFile] },
  { name: "--choice-field-height", row: "C4", today: "44px", consumers: [inputFile, formSectionFile] },
  { name: "--choice-select-trigger-height", row: "C4", today: "2.5rem", consumers: [selectFile] },
  { name: "--choice-select-trigger-sm-height", row: "C4", today: "2rem", consumers: [selectFile] },
  { name: "--choice-field-radius", row: "C5", today: "12px", consumers: [inputFile, formSectionFile] },
  { name: "--choice-field-pill-radius", row: "C5", today: "50px", consumers: [inputFile] },
  { name: "--choice-textarea-radius", row: "C5", today: "12px", consumers: [textareaFile] },
  { name: "--choice-select-trigger-radius", row: "C5", today: "28px", consumers: [selectFile] },
  { name: "--choice-select-content-radius", row: "C5", today: "28px", consumers: [selectFile] },
  { name: "--choice-select-item-radius", row: "C5", today: "28px", consumers: [selectFile] },
  { name: "--choice-select-trigger-text-size", row: "C6", today: "0.875rem", consumers: [selectFile] },
  { name: "--choice-select-trigger-line-height", row: "C6", today: "calc(1.25 / 0.875)", consumers: [selectFile] },
  { name: "--choice-select-item-text-size", row: "C6", today: "0.875rem", consumers: [selectFile] },
  { name: "--choice-select-item-line-height", row: "C6", today: "calc(1.25 / 0.875)", consumers: [selectFile] },
  { name: "--choice-input-border-width", row: "C7", today: "1px", consumers: [inputFile] },
  { name: "--choice-field-border-width", row: "C7", today: "1.5px", consumers: [inputFile, formSectionFile] },
  { name: "--choice-select-trigger-border-width", row: "C7", today: "1px", consumers: [selectFile] },
  { name: "--choice-textarea-border-width", row: "C7", today: "1px", consumers: [textareaFile] },
  { name: "--choice-input-disabled-opacity", row: "C7", today: ".5", consumers: [inputFile] },
  { name: "--choice-field-disabled-opacity", row: "C7", today: ".55", consumers: [inputFile, formSectionFile] },
  { name: "--choice-select-trigger-disabled-opacity", row: "C7", today: ".5", consumers: [selectFile] },
  { name: "--choice-textarea-disabled-opacity", row: "C7", today: ".5", consumers: [textareaFile] },
  { name: "--choice-checkbox-disabled-opacity", row: "C7", today: ".5", consumers: [checkboxFile] },
  { name: "--choice-switch-disabled-opacity", row: "C7", today: ".55", consumers: [switchFile] },
  { name: "--choice-field-disabled-bg", row: "C7", today: "#f6f7f9", consumers: [inputFile, formSectionFile] },
  { name: "--choice-input-error-border-color", row: "C7", today: "hsl(var(--destructive))", consumers: [inputFile] },
  { name: "--choice-select-trigger-error-border-color", row: "C7", today: "hsl(var(--destructive))", consumers: [selectFile] },
  { name: "--choice-input-field-error-bg", row: "C7", today: "hsl(var(--v3-burgundy-light))", consumers: [inputFieldFile] },
  { name: "--choice-button-font-weight", row: "C9", today: "500", consumers: [buttonFile] },
  { name: "--choice-button-primary-bg", row: "C10", today: "hsl(var(--primary))", consumers: [buttonFile] },
  { name: "--choice-button-primary-fg", row: "C10", today: "hsl(var(--primary-foreground))", consumers: [buttonFile] },
  { name: "--choice-button-primary-shadow", row: "C10", today: "0 1px 3px 0 #0000001a, 0 1px 2px -1px #0000001a", consumers: [buttonFile] },
  { name: "--choice-button-primary-hover-bg", row: "C10", today: "color-mix(in oklab, hsl(var(--primary)) 90%, transparent)", consumers: [buttonFile] },
  { name: "--choice-button-destructive-bg", row: "C10", today: "hsl(var(--destructive))", consumers: [buttonFile] },
  { name: "--choice-button-destructive-fg", row: "C10", today: "hsl(var(--destructive-foreground))", consumers: [buttonFile] },
  { name: "--choice-button-destructive-shadow", row: "C10", today: "0 1px 3px 0 #0000001a, 0 1px 2px -1px #0000001a", consumers: [buttonFile] },
  { name: "--choice-button-destructive-hover-bg", row: "C10", today: "color-mix(in oklab, hsl(var(--destructive)) 90%, transparent)", consumers: [buttonFile] },
  { name: "--choice-button-outline-border-width", row: "C10", today: "1px", consumers: [buttonFile] },
  { name: "--choice-button-outline-border-color", row: "C10", today: "hsl(var(--input))", consumers: [buttonFile] },
  { name: "--choice-button-outline-bg", row: "C10", today: "hsl(var(--background))", consumers: [buttonFile] },
  { name: "--choice-button-outline-shadow", row: "C10", today: "0 1px 3px 0 #0000001a, 0 1px 2px -1px #0000001a", consumers: [buttonFile] },
  { name: "--choice-button-outline-hover-bg", row: "C10", today: "hsl(var(--accent))", consumers: [buttonFile] },
  { name: "--choice-button-outline-hover-fg", row: "C10", today: "hsl(var(--accent-foreground))", consumers: [buttonFile] },
  { name: "--choice-button-soft-bg", row: "C10", today: "hsl(var(--secondary))", consumers: [buttonFile] },
  { name: "--choice-button-soft-fg", row: "C10", today: "hsl(var(--secondary-foreground))", consumers: [buttonFile] },
  { name: "--choice-button-soft-shadow", row: "C10", today: "0 1px 3px 0 #0000001a, 0 1px 2px -1px #0000001a", consumers: [buttonFile] },
  { name: "--choice-button-soft-hover-bg", row: "C10", today: "color-mix(in oklab, hsl(var(--secondary)) 80%, transparent)", consumers: [buttonFile] },
  { name: "--choice-checkbox-radius", row: "C11", today: "28px", consumers: [checkboxFile] },
  { name: "--choice-modal-radius", row: "C12", today: "28px", consumers: [dialogFile, twoButtonModalLookFile] },
  { name: "--choice-toast-card-radius", row: "C13", today: "0.5rem", consumers: [toasterFile] },
];

export const NARROW_FOCUS_ATOM_SELECTORS: readonly string[] = [
  '[data-slot="button"]',
  '[role="checkbox"]',
  '[data-slot="select-trigger"]',
];
