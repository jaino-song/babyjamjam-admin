"use client";

import type { ComponentProps, ReactNode } from "react";
import { Check, X } from "lucide-react";

import styles from "@/app/(shell)/employees/new/page.module.css";
import { cn } from "@/lib/utils";

/** Icon-only exit button in the employee wizard navbar (32px face, 44px hit area). */
export function EmployeeWizardIconButton(props: Omit<ComponentProps<"button">, "className" | "type">) {
  return <button className={styles.navbarIconButton} type="button" data-slot="navbar-icon-button" {...props} />;
}

/** Text input of the employee wizard; `invalid` applies the error outline. */
export function EmployeeWizardTextInput({
  invalid = false,
  ...props
}: Omit<ComponentProps<"input">, "className"> & { invalid?: boolean }) {
  return <input className={cn(styles.formInput, invalid && styles.formInputError)} data-slot="form-input" {...props} />;
}

/** One grade choice chip (name plus star rating). */
export function EmployeeGradeChip({
  grade,
  stars,
  selected,
  onSelect,
}: {
  grade: string;
  stars: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      className={cn(styles.gradeChip, selected && styles.selected)}
      data-slot="grade-chip"
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
    >
      <span className={styles.gradeName} data-slot="grade-name">{grade}</span>
      <span className={styles.gradeSub} data-slot="grade-sub">{stars}</span>
    </button>
  );
}

/** One work-area toggle chip. */
export function EmployeeAreaChip({
  selected,
  onToggle,
  children,
}: {
  selected: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(styles.areaChip, selected && styles.selected)}
      data-slot="area-chip"
      aria-pressed={selected}
    >
      {children}
    </button>
  );
}

/** One "open to next work" choice chip with its check/cross icon. */
export function EmployeeOpenChip({
  selected,
  tone,
  available,
  label,
  onSelect,
}: {
  selected: boolean;
  tone: "ok" | "no";
  /** Whether this chip stands for the "available" choice (check icon) or not (cross icon). */
  available: boolean;
  label: string;
  onSelect: () => void;
}) {
  return (
    <button
      className={cn(
        styles.openChip,
        selected && styles.selected,
        selected && styles[tone]
      )}
      data-slot="open-chip"
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
    >
      <span className={styles.openIcon} data-slot="open-icon">
        {available ? (
          <Check aria-hidden="true" size={16} strokeWidth={2.8} />
        ) : (
          <X aria-hidden="true" size={16} strokeWidth={2.8} />
        )}
      </span>
      <span className={styles.openLabel} data-slot="open-label">{label}</span>
    </button>
  );
}

/** Previous/next action of the employee wizard footer. */
export function EmployeeWizardActionButton({
  tone,
  busy = false,
  ...props
}: Omit<ComponentProps<"button">, "className" | "type"> & { tone: "primary" | "secondary"; busy?: boolean }) {
  return (
    <button
      className={cn(tone === "primary" && busy && "relative", styles.actionButton, tone === "primary" ? styles.primary : styles.secondary)}
      data-slot="action-button"
      type="button"
      {...props}
    />
  );
}
