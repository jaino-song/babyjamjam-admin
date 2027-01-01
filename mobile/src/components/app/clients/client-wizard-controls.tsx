"use client";

import type { ComponentProps, ReactNode } from "react";

import styles from "@/app/(shell)/clients/new/page.module.css";
import { cn } from "@/lib/utils";
import type { SlotMessage, SlotTone } from "@/lib/validations/field-message";

const SLOT_TONE_CLASS_NAMES: Readonly<Record<SlotTone, string>> = {
  muted: styles.slot_muted,
  ok: styles.slot_ok,
  err: styles.slot_err,
  pending: styles.slot_pending,
};

export function ClientFormField({
  "data-component": dataComponent,
  label,
  htmlFor,
  messageFor = htmlFor,
  required,
  children,
  slot = null,
  messagePlacement = "above",
  guidance,
  reserved = false,
}: {
  "data-component": string;
  label: ReactNode;
  htmlFor?: string;
  messageFor?: string;
  required?: boolean;
  children: ReactNode;
  /** The field's one error/hint/status message. Wins over `guidance` while it is set. */
  slot?: SlotMessage | null;
  messagePlacement?: "above" | "underneath";
  /** Always-on explanation of the field; shown only while `slot` has nothing to say. */
  guidance?: string;
  /** Keeps the row's exact height and place but hides and disables it: a row that resolved to "not applicable" must not move what follows. */
  reserved?: boolean;
}) {
  const shown: SlotMessage | null = slot ?? (guidance ? { text: guidance, tone: "muted" } : null);
  const message = (
    <span
      id={messageFor ? `${messageFor}-message` : undefined}
      className={cn(messagePlacement === "above" ? styles.formSlot : styles.formSlotUnderneath, SLOT_TONE_CLASS_NAMES[shown?.tone ?? "muted"])}
      aria-live="polite"
      data-component={`${dataComponent}_helper`}
      data-slot={messagePlacement === "above" ? "form-slot" : "form-slot-underneath"}
      data-placement={messagePlacement === "underneath" ? messagePlacement : undefined}
    >
      {shown?.tone === "ok" ? "✓ " : null}
      {shown?.text}
    </span>
  );
  return (
    <div
      className={cn(styles.formRow, reserved && styles.formRowReserved)}
      data-component={dataComponent}
      data-slot="form-row"
      data-source-component="ClientFormField"
      data-reserved={reserved ? "true" : undefined}
      aria-hidden={reserved || undefined}
      inert={reserved ? true : undefined}
      tabIndex={slot?.tone === "err" ? -1 : undefined}
    >
      <div className={styles.formFieldHeader} data-component={`${dataComponent}_header`} data-slot="form-field-header">
        <label className={styles.formLabel} htmlFor={htmlFor} data-slot="form-label">
          {label}
          {required ? <span className={styles.requiredMark}>*</span> : null}
        </label>
        {messagePlacement === "above" ? message : null}
      </div>
      {children}
      {messagePlacement === "underneath" ? message : null}
    </div>
  );
}

/** Icon-only navbar button of the client wizard (32px face, 44px hit area). */
export function ClientWizardIconButton(props: Omit<ComponentProps<"button">, "className" | "type">) {
  return <button type="button" className={styles.navbarIconButton} data-slot="navbar-icon-button" {...props} />;
}

/** On/off chip for one optional service switch of the client wizard. */
export function ClientToggleChip({
  selected,
  ...props
}: Omit<ComponentProps<"button">, "className" | "type"> & { selected: boolean }) {
  return <button type="button" className={cn(styles.toggleChip, selected && styles.selected)} data-slot="toggle-chip" {...props} />;
}

/** Previous/next action of the client wizard footer. */
export function ClientWizardActionButton({
  tone,
  busy = false,
  ...props
}: Omit<ComponentProps<"button">, "className" | "type"> & { tone: "primary" | "secondary"; busy?: boolean }) {
  return (
    <button
      type="button"
      className={cn(tone === "primary" && busy && "relative", styles.wizardButton, tone === "primary" ? styles.primaryButton : styles.secondaryButton)}
      data-slot="wizard-button"
      {...props}
    />
  );
}
