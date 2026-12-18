export type ChoiceRowId = `C${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16}`;

export interface ChoiceSetting {
  name: `--choice-${string}`;
  row: ChoiceRowId;
  today: string;
  consumers: readonly string[];
}

const buttonFile = "frontend/src/components/ui/button.tsx";
const inputFile = "frontend/src/components/ui/input.tsx";
const selectFile = "frontend/src/components/ui/select.tsx";
const textareaFile = "frontend/src/components/ui/textarea.tsx";
const checkboxFile = "frontend/src/components/ui/checkbox.tsx";
const switchFile = "frontend/src/components/ui/switch.tsx";
const badgeFile = "frontend/src/components/ui/badge.tsx";
const cardFile = "frontend/src/components/ui/card.tsx";
const appSurfaceFile = "frontend/src/components/ui/app-surface.tsx";
const surfaceCardFile = "frontend/src/components/ui/surface-card.tsx";
const alertFile = "frontend/src/components/ui/alert.tsx";
const formSectionFile = "frontend/src/components/app/ui/form-section.tsx";
const statusBadgeFile = "frontend/src/components/app/ui/status-badge.tsx";
const tagPillFile = "frontend/src/components/app/ui/tag-pill.tsx";
const infoCardFile = "frontend/src/components/app/v3/InfoCard.tsx";
const statMiniFile = "frontend/src/components/app/v3/StatMini.tsx";
const quickActionButtonFile = "frontend/src/components/app/v3/QuickActionButton.tsx";
const toasterFile = "frontend/src/components/ui/toaster.tsx";

export const CHOICE_SETTINGS: readonly ChoiceSetting[] = [
  { name: "--choice-info-card-radius", row: "C1", today: "16px", consumers: [infoCardFile] },
  { name: "--choice-card-radius", row: "C1", today: "16px", consumers: [cardFile] },
  { name: "--choice-surface-card-radius", row: "C1", today: "16px", consumers: [surfaceCardFile] },
  { name: "--choice-stat-mini-radius", row: "C1", today: "20px", consumers: [statMiniFile] },
  { name: "--choice-quick-action-radius", row: "C1", today: "20px", consumers: [quickActionButtonFile] },
  { name: "--choice-alert-radius", row: "C1", today: "0.5rem", consumers: [alertFile] },
  { name: "--choice-content-card-radius", row: "C1", today: "16px", consumers: [appSurfaceFile] },
  { name: "--choice-content-card-muted-radius", row: "C1", today: "18px", consumers: [appSurfaceFile] },
  { name: "--choice-content-card-outlined-radius", row: "C1", today: "16px", consumers: [appSurfaceFile] },
  { name: "--choice-body-card-radius", row: "C1", today: "18px", consumers: [appSurfaceFile] },
  { name: "--choice-card-shell-radius", row: "C1", today: "28px", consumers: [appSurfaceFile] },
  { name: "--choice-badge-text-size", row: "C3", today: "0.75rem", consumers: [badgeFile] },
  { name: "--choice-badge-line-height", row: "C3", today: "calc(1 / 0.75)", consumers: [badgeFile] },
  { name: "--choice-badge-font-weight", row: "C3", today: "500", consumers: [badgeFile] },
  { name: "--choice-status-badge-font-weight", row: "C3", today: "600", consumers: [statusBadgeFile] },
  { name: "--choice-tag-pill-font-weight", row: "C3", today: "500", consumers: [tagPillFile] },
  { name: "--choice-badge-padding-x", row: "C3", today: "0.5rem", consumers: [badgeFile] },
  { name: "--choice-badge-padding-y", row: "C3", today: "0.125rem", consumers: [badgeFile] },
  { name: "--choice-badge-v3-padding-x", row: "C3", today: "0.75rem", consumers: [badgeFile] },
  { name: "--choice-badge-v3-padding-y", row: "C3", today: "0.25rem", consumers: [badgeFile] },
  { name: "--choice-status-badge-padding-x", row: "C3", today: "12px", consumers: [statusBadgeFile] },
  { name: "--choice-status-badge-padding-y", row: "C3", today: "4px", consumers: [statusBadgeFile] },
  { name: "--choice-tag-pill-padding-x", row: "C3", today: "0.625rem", consumers: [tagPillFile] },
  { name: "--choice-tag-pill-padding-y", row: "C3", today: "0.25rem", consumers: [tagPillFile] },
  { name: "--choice-status-badge-text-size", row: "C3", today: "10.4px", consumers: [statusBadgeFile] },
  { name: "--choice-tag-pill-text-size", row: "C3", today: "0.68rem", consumers: [tagPillFile] },
  { name: "--choice-button-height", row: "C4", today: "40px", consumers: [buttonFile] },
  { name: "--choice-button-sm-height", row: "C4", today: "2.25rem", consumers: [buttonFile] },
  { name: "--choice-input-height", row: "C4", today: "2.5rem", consumers: [inputFile] },
  { name: "--choice-field-height", row: "C4", today: "38px", consumers: [inputFile, formSectionFile] },
  { name: "--choice-field-min-height", row: "C4", today: "38px", consumers: [inputFile, formSectionFile] },
  { name: "--choice-field-sm-height", row: "C4", today: "2rem", consumers: [selectFile] },
  { name: "--choice-field-radius", row: "C5", today: "12px", consumers: [inputFile, formSectionFile] },
  { name: "--choice-field-pill-radius", row: "C5", today: "50px", consumers: [inputFile] },
  { name: "--choice-input-radius", row: "C5", today: "calc(0.5rem - 2px)", consumers: [inputFile] },
  { name: "--choice-textarea-radius", row: "C5", today: "12px", consumers: [textareaFile] },
  { name: "--choice-select-content-radius", row: "C5", today: "22px", consumers: [selectFile] },
  { name: "--choice-select-item-radius", row: "C5", today: "16px", consumers: [selectFile] },
  { name: "--choice-input-text-size", row: "C6", today: "0.875rem", consumers: [inputFile] },
  { name: "--choice-input-line-height", row: "C6", today: "calc(1.25 / 0.875)", consumers: [inputFile] },
  { name: "--choice-field-text-size", row: "C6", today: "12px", consumers: [inputFile] },
  { name: "--choice-form-field-text-size", row: "C6", today: "12px", consumers: [formSectionFile] },
  { name: "--choice-textarea-text-size", row: "C6", today: "0.8rem", consumers: [textareaFile] },
  { name: "--choice-select-item-text-size", row: "C6", today: "0.85rem", consumers: [selectFile] },
  { name: "--choice-field-sm-text-size", row: "C6", today: "0.76rem", consumers: [selectFile] },
  { name: "--choice-input-border-width", row: "C7", today: "1px", consumers: [inputFile] },
  { name: "--choice-field-border-width", row: "C7", today: "1.35px", consumers: [inputFile, formSectionFile] },
  { name: "--choice-form-field-border-width", row: "C7", today: "1.35px", consumers: [formSectionFile] },
  { name: "--choice-textarea-border-width", row: "C7", today: "1.35px", consumers: [textareaFile] },
  { name: "--choice-input-disabled-opacity", row: "C7", today: ".5", consumers: [inputFile] },
  { name: "--choice-field-disabled-opacity", row: "C7", today: ".5", consumers: [selectFile] },
  { name: "--choice-textarea-disabled-opacity", row: "C7", today: ".5", consumers: [textareaFile] },
  { name: "--choice-form-field-disabled-opacity", row: "C7", today: ".55", consumers: [formSectionFile] },
  { name: "--choice-checkbox-disabled-opacity", row: "C7", today: ".5", consumers: [checkboxFile] },
  { name: "--choice-switch-disabled-opacity", row: "C7", today: ".55", consumers: [switchFile] },
  { name: "--choice-input-error-border-color", row: "C7", today: "hsl(var(--destructive))", consumers: [inputFile] },
  { name: "--choice-select-trigger-error-border-color", row: "C7", today: "hsl(var(--destructive))", consumers: [selectFile] },
  { name: "--choice-button-font-weight", row: "C9", today: "600", consumers: [buttonFile] },
  { name: "--choice-button-primary-bg", row: "C10", today: "#004bad", consumers: [buttonFile] },
  { name: "--choice-button-primary-fg", row: "C10", today: "var(--color-white)", consumers: [buttonFile] },
  { name: "--choice-button-primary-shadow", row: "C10", today: "0 4px 24px #19304d0f", consumers: [buttonFile] },
  { name: "--choice-button-primary-hover-lift", row: "C10", today: "-2px", consumers: [buttonFile] },
  { name: "--choice-button-primary-hover-bg", row: "C10", today: "#004299", consumers: [buttonFile] },
  { name: "--choice-button-primary-hover-shadow", row: "C10", today: "0 12px 48px #19304d1f", consumers: [buttonFile] },
  { name: "--choice-button-destructive-bg", row: "C10", today: "hsl(var(--v3-burgundy))", consumers: [buttonFile] },
  { name: "--choice-button-destructive-fg", row: "C10", today: "var(--color-white)", consumers: [buttonFile] },
  { name: "--choice-button-destructive-shadow", row: "C10", today: "0 4px 24px #56252f14", consumers: [buttonFile] },
  { name: "--choice-button-destructive-hover-lift", row: "C10", today: "-2px", consumers: [buttonFile] },
  { name: "--choice-button-destructive-hover-bg", row: "C10", today: "#892439", consumers: [buttonFile] },
  { name: "--choice-button-destructive-hover-shadow", row: "C10", today: "0 12px 48px #56252f29", consumers: [buttonFile] },
  { name: "--choice-button-outline-border-color", row: "C10", today: "hsl(var(--v3-border))", consumers: [buttonFile] },
  { name: "--choice-button-outline-bg", row: "C10", today: "var(--color-white)", consumers: [buttonFile] },
  { name: "--choice-button-outline-fg", row: "C10", today: "hsl(var(--v3-text-muted))", consumers: [buttonFile] },
  { name: "--choice-button-outline-shadow", row: "C10", today: "0 0 #0000", consumers: [buttonFile] },
  { name: "--choice-button-outline-hover-bg", row: "C10", today: "hsl(var(--v3-dim-white))", consumers: [buttonFile] },
  { name: "--choice-button-outline-hover-fg", row: "C10", today: "hsl(var(--v3-dark))", consumers: [buttonFile] },
  { name: "--choice-button-soft-bg", row: "C10", today: "#e8f1fc", consumers: [buttonFile] },
  { name: "--choice-button-soft-fg", row: "C10", today: "#004bad", consumers: [buttonFile] },
  { name: "--choice-button-soft-shadow", row: "C10", today: "0 0 #0000", consumers: [buttonFile] },
  { name: "--choice-button-soft-hover-bg", row: "C10", today: "#d4e3f7", consumers: [buttonFile] },
  { name: "--choice-button-outline-border-width", row: "C10", today: "2px", consumers: [buttonFile] },
  { name: "--choice-checkbox-radius", row: "C11", today: "calc(0.5rem - 4px)", consumers: [checkboxFile] },
  { name: "--choice-modal-radius", row: "C12", today: "28px", consumers: [appSurfaceFile] },
  { name: "--choice-toast-card-radius", row: "C13", today: "0.5rem", consumers: [toasterFile] },
];
