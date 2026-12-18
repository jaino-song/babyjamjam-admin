"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { AppContentCard } from "@/components/ui/app-surface";
import { SelectableItemFrame } from "@/components/ui/selectable-item";

export const APP_FORM_CONTROL_CLASS_NAME =
  "flex h-[calc(var(--choice-field-height)*var(--glint-ui-scale,1))] min-h-[calc(var(--choice-field-min-height)*var(--glint-ui-scale,1))] w-full rounded-[calc(var(--choice-field-radius)*var(--glint-ui-scale,1))] border-[length:var(--choice-form-field-border-width)] border-input bg-white px-[calc(14px*var(--glint-ui-scale,1))] py-[calc(8px*var(--glint-ui-scale,1))] text-[length:calc(var(--choice-form-field-text-size)*var(--glint-ui-text-scale,1))] font-(family-name:--choice-field-font-family) font-medium text-v3-dark shadow-none outline-none transition-all focus-visible:border-v3-primary focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-v3-primary/10 disabled:cursor-not-allowed disabled:opacity-(--choice-form-field-disabled-opacity)";

const FORM_SECTION_SOURCE_COMPONENT = "FormSection";
const FORM_GRID_SOURCE_COMPONENT = "FormGrid";
const FORM_FIELD_SOURCE_COMPONENT = "FormField";
// The label's line box. The label-accessory slot is sized from the same
// classes (1lh) so an inline message can never change the label row height.
const FORM_FIELD_LABEL_LINE_BOX_CLASS_NAME = "text-[calc(12px*var(--glint-ui-text-scale,1))] leading-[1.3]";
const FORM_TEXT_INPUT_SOURCE_COMPONENT = "FormTextInput";
const FORM_TEXT_INPUT_WITH_SUFFIX_SOURCE_COMPONENT = "FormTextInputWithSuffix";
const FORM_HELPER_TEXT_SOURCE_COMPONENT = "FormHelperText";
const FORM_NATIVE_SELECT_SOURCE_COMPONENT = "FormNativeSelect";
const FORM_CHIP_SOURCE_COMPONENT = "FormChip";
const FORM_SWITCH_ROW_SOURCE_COMPONENT = "FormSwitchRow";
const FORM_SWITCH_GROUP_ROW_SOURCE_COMPONENT = "FormSwitchGroupRow";

export interface FormSectionProps extends Omit<React.HTMLAttributes<HTMLElement>, "title"> {
  title: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  showSeparator?: boolean;
  bodyClassName?: string;
  headerDataComponent?: string;
  titleDataComponent?: string;
  descriptionDataComponent?: string;
  bodyDataComponent?: string;
  "data-component": string;
}

function FormSection({
  title,
  description,
  badge,
  showSeparator = false,
  className,
  bodyClassName,
  headerDataComponent,
  titleDataComponent,
  descriptionDataComponent,
  bodyDataComponent,
  children,
  "data-component": dataComponent,
  ...props
}: FormSectionProps) {
  const sub = (suffix: string) => dataComponent ? `${dataComponent}_${suffix}` : undefined;

  return (
    <>
      {showSeparator && <Separator className="my-4" />}
      <AppContentCard
        as="section"
        data-component={dataComponent}
        sourceComponent={FORM_SECTION_SOURCE_COMPONENT}
        title={title}
        description={description}
        titleTrailing={badge}
        headerDataComponent={headerDataComponent ?? sub("header")}
        titleDataComponent={titleDataComponent ?? sub("title")}
        descriptionDataComponent={descriptionDataComponent ?? sub("description")}
        bodyDataComponent={bodyDataComponent ?? sub("body")}
        contentClassName={bodyClassName}
        className={className}
        {...props}
      >
        {children}
      </AppContentCard>
    </>
  );
}

export interface FormGridProps extends React.HTMLAttributes<HTMLDivElement> {
  "data-component"?: string;
}

function FormGrid({
  className,
  "data-component": dataComponent,
  ...props
}: FormGridProps) {
  return (
    <div
      {...props}
      data-component={dataComponent}
      data-source-component={FORM_GRID_SOURCE_COMPONENT}
      className={cn("grid grid-cols-1 items-start gap-[calc(16px*var(--glint-ui-scale,1))] sm:grid-cols-2", className)}
    />
  );
}

export interface FormFieldProps extends React.HTMLAttributes<HTMLDivElement> {
  label: React.ReactNode;
  labelAccessory?: React.ReactNode;
  htmlFor?: string;
  required?: boolean;
  labelDataComponent?: string;
  requiredDataComponent?: string;
  "data-component"?: string;
}

function FormField({
  label,
  labelAccessory,
  htmlFor,
  required = false,
  labelDataComponent,
  requiredDataComponent,
  className,
  children,
  "data-component": dataComponent,
  ...props
}: FormFieldProps) {
  const sub = (suffix: string) => dataComponent ? `${dataComponent}_${suffix}` : undefined;
  const labelContent = (
    <>
      {label}
      {required ? (
        <span
          data-component={requiredDataComponent ?? sub("required")}
          className="ml-0.5 text-v3-burgundy"
        >
          *
        </span>
      ) : null}
    </>
  );
  const labelNode = htmlFor ? (
    <Label
      data-component={labelDataComponent ?? sub("label")}
      htmlFor={htmlFor}
      className={cn(FORM_FIELD_LABEL_LINE_BOX_CLASS_NAME, "shrink-0 whitespace-nowrap font-semibold text-v3-text-muted")}
    >
      {labelContent}
    </Label>
  ) : (
    <div
      data-component={labelDataComponent ?? sub("label")}
      className={cn(FORM_FIELD_LABEL_LINE_BOX_CLASS_NAME, "shrink-0 whitespace-nowrap font-semibold text-v3-text-muted")}
    >
      {labelContent}
    </div>
  );

  return (
    <div
      {...props}
      data-component={dataComponent}
      data-source-component={FORM_FIELD_SOURCE_COMPONENT}
      className={cn("grid content-start gap-[calc(7px*var(--glint-ui-scale,1))]", className)}
    >
      {labelAccessory ? (
        <div
          data-component={sub("label-row")}
          className="flex min-w-0 items-center justify-between gap-2"
        >
          {labelNode}
          <div
            data-component={sub("label-accessory")}
            className={cn(FORM_FIELD_LABEL_LINE_BOX_CLASS_NAME, "ml-auto flex h-[1lh] min-w-0 items-center justify-end text-right")}
          >
            {labelAccessory}
          </div>
        </div>
      ) : (
        labelNode
      )}

      {children}
    </div>
  );
}

export interface FormTextInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  error?: boolean;
  "data-component"?: string;
}

const FormTextInput = React.forwardRef<HTMLInputElement, FormTextInputProps>(
  ({ className, error, "data-component": dataComponent, ...props }, ref) => (
    <input
      ref={ref}
      {...props}
      data-component={dataComponent}
      data-source-component={FORM_TEXT_INPUT_SOURCE_COMPONENT}
      className={cn(
        APP_FORM_CONTROL_CLASS_NAME,
        "placeholder:text-muted-foreground/45 placeholder:font-normal",
        error && "border-v3-burgundy focus-visible:border-v3-burgundy",
        className,
      )}
      aria-invalid={error || undefined}
    />
  ),
);
FormTextInput.displayName = "FormTextInput";

export interface FormTextInputWithSuffixProps extends FormTextInputProps {
  suffix: React.ReactNode;
  inputDataComponent?: string;
  suffixDataComponent?: string;
}

const FormTextInputWithSuffix = React.forwardRef<HTMLInputElement, FormTextInputWithSuffixProps>(
  ({
    suffix,
    className,
    inputDataComponent,
    suffixDataComponent,
    "data-component": dataComponent,
    ...props
  }, ref) => {
    const sub = (suffixName: string) => dataComponent ? `${dataComponent}_${suffixName}` : undefined;

    return (
    <div
      data-component={dataComponent}
      data-source-component={FORM_TEXT_INPUT_WITH_SUFFIX_SOURCE_COMPONENT}
      className="relative"
    >
      <FormTextInput
        ref={ref}
        data-component={inputDataComponent ?? sub("input")}
        className={cn("pr-[calc(38px*var(--glint-ui-scale,1))]", className)}
        {...props}
      />
      <span
        data-component={suffixDataComponent ?? sub("suffix")}
        className="pointer-events-none absolute right-[calc(14px*var(--glint-ui-scale,1))] top-1/2 -translate-y-1/2 text-[calc(12px*var(--glint-ui-text-scale,1))] font-semibold text-v3-text-muted"
      >
        {suffix}
      </span>
    </div>
    );
  },
);
FormTextInputWithSuffix.displayName = "FormTextInputWithSuffix";

export interface FormHelperTextProps extends React.HTMLAttributes<HTMLParagraphElement> {
  tone?: "default" | "error";
  "data-component"?: string;
}

function FormHelperText({
  tone = "default",
  className,
  "data-component": dataComponent,
  ...props
}: FormHelperTextProps) {
  return (
    <p
      {...props}
      data-component={dataComponent}
      data-source-component={FORM_HELPER_TEXT_SOURCE_COMPONENT}
      className={cn(
        tone === "error"
          ? "text-[calc(12px*var(--glint-ui-text-scale,1))] font-bold leading-[1.35] text-v3-burgundy"
          : "-mt-0.5 m-0 text-[calc(11.2px*var(--glint-ui-text-scale,1))] font-semibold leading-[1.45] text-v3-text-muted",
        className,
      )}
    />
  );
}

export interface FormNativeSelectOption {
  value: string;
  label: string;
}

export interface FormNativeSelectGroup {
  label: string;
  options: readonly FormNativeSelectOption[];
}

type FormNativeSelectEntry = FormNativeSelectOption | FormNativeSelectGroup;

export interface FormNativeSelectProps
  extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "onChange"> {
  options: readonly FormNativeSelectEntry[];
  onValueChange?: (value: string) => void;
  placeholder?: string;
  hideIcon?: boolean;
  wrapDataComponent?: string;
  selectDataComponent?: string;
  iconDataComponent?: string;
  "data-component"?: string;
}

function isFormNativeSelectGroup(option: FormNativeSelectEntry): option is FormNativeSelectGroup {
  return "options" in option;
}

function FormNativeSelect({
  options,
  onValueChange,
  placeholder,
  hideIcon = false,
  className,
  wrapDataComponent,
  selectDataComponent,
  iconDataComponent,
  "data-component": dataComponent,
  value,
  ...props
}: FormNativeSelectProps) {
  const sub = (suffix: string) => dataComponent ? `${dataComponent}_${suffix}` : undefined;
  const resolvedWrapDataComponent = wrapDataComponent ?? dataComponent;

  return (
    <div
      data-component={resolvedWrapDataComponent}
      data-source-component={FORM_NATIVE_SELECT_SOURCE_COMPONENT}
      className="relative"
    >
      <select
        data-component={selectDataComponent ?? sub("select")}
        className={cn(
          "box-border h-[calc(var(--choice-field-height)*var(--glint-ui-scale,1))] min-h-[calc(var(--choice-field-min-height)*var(--glint-ui-scale,1))] w-full appearance-none rounded-[calc(var(--choice-field-radius)*var(--glint-ui-scale,1))] border-[length:var(--choice-field-border-width)] border-input bg-white px-[calc(14px*var(--glint-ui-scale,1))] pr-[calc(44px*var(--glint-ui-scale,1))] text-[length:calc(var(--choice-form-field-text-size)*var(--glint-ui-text-scale,1))] font-(family-name:--choice-field-font-family) font-medium leading-[1.2] text-v3-dark outline-none focus:border-v3-primary focus:ring-[3px] focus:ring-inset focus:ring-v3-primary/10 disabled:cursor-not-allowed disabled:opacity-(--choice-form-field-disabled-opacity)",
          value === "" && "text-v3-text-muted/45 font-normal",
          className,
        )}
        value={value}
        onChange={(event) => onValueChange?.(event.target.value)}
        {...props}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) =>
          isFormNativeSelectGroup(option) ? (
            <optgroup key={option.label} label={option.label}>
              {option.options.map((groupOption) => (
                <option key={groupOption.value} value={groupOption.value}>
                  {groupOption.label}
                </option>
              ))}
            </optgroup>
          ) : (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ),
        )}
      </select>
      {hideIcon ? null : (
        <ChevronDown
          data-component={iconDataComponent ?? sub("icon")}
          className="pointer-events-none absolute right-[calc(14px*var(--glint-ui-scale,1))] top-1/2 h-[calc(16px*var(--glint-ui-scale,1))] w-[calc(16px*var(--glint-ui-scale,1))] -translate-y-1/2 text-v3-text-muted"
          aria-hidden="true"
          strokeWidth={2.2}
        />
      )}
    </div>
  );
}

export interface FormChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  "data-component"?: string;
}

function FormChip({
  selected = false,
  className,
  type = "button",
  "data-component": dataComponent,
  ...props
}: FormChipProps) {
  return (
    <SelectableItemFrame asChild isSelected={selected} isInteractive>
      <button
        type={type}
        {...props}
        data-component={dataComponent}
        data-slot="form-chip"
        data-source-component={FORM_CHIP_SOURCE_COMPONENT}
        data-selected={selected}
        className={cn(
          "min-h-[calc(34px*var(--glint-ui-scale,1))] rounded-full px-[calc(12px*var(--glint-ui-scale,1))] py-[calc(7px*var(--glint-ui-scale,1))] text-[calc(12px*var(--glint-ui-text-scale,1))] font-extrabold leading-none text-v3-text-muted disabled:cursor-not-allowed disabled:opacity-55",
          selected && "text-v3-primary",
          className,
        )}
        aria-pressed={selected}
      />
    </SelectableItemFrame>
  );
}

export interface FormSwitchRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title: React.ReactNode;
  description?: React.ReactNode;
  size?: "default" | "control";
  checked: boolean;
  onToggle: () => void;
  disabled?: boolean;
  buttonAriaLabel: string;
  /** Id of the message (e.g. in the field's label-row slot) that describes the switch. */
  buttonDescribedBy?: string;
  copyDataComponent?: string;
  titleDataComponent?: string;
  descriptionDataComponent?: string;
  buttonDataComponent?: string;
  thumbDataComponent?: string;
  "data-component"?: string;
}

function FormSwitchRow({
  title,
  description,
  size = "default",
  checked,
  onToggle,
  disabled = false,
  buttonAriaLabel,
  buttonDescribedBy,
  copyDataComponent,
  titleDataComponent,
  descriptionDataComponent,
  buttonDataComponent,
  thumbDataComponent,
  className,
  "data-component": dataComponent,
  ...props
}: FormSwitchRowProps) {
  const sub = (suffix: string) => dataComponent ? `${dataComponent}_${suffix}` : undefined;

  return (
    <div
      {...props}
      data-component={dataComponent}
      data-source-component={FORM_SWITCH_ROW_SOURCE_COMPONENT}
      className={cn(
        "flex min-h-[calc(54px*var(--glint-ui-scale,1))] items-center justify-between gap-[calc(14px*var(--glint-ui-scale,1))] rounded-[calc(14px*var(--glint-ui-scale,1))] border-[1.5px] border-v3-border bg-white px-[calc(12px*var(--glint-ui-scale,1))] py-[calc(10px*var(--glint-ui-scale,1))]",
        size === "control" && "h-[calc(38px*var(--glint-ui-scale,1))] min-h-[calc(38px*var(--glint-ui-scale,1))] border-[1.35px] py-0",
        className,
      )}
    >
      <div data-component={copyDataComponent ?? sub("copy")}>
        <strong
          data-component={titleDataComponent ?? sub("title")}
          className="block text-[calc(12px*var(--glint-ui-text-scale,1))] font-bold leading-[1.3] text-v3-dark"
        >
          {title}
        </strong>
        {description ? (
          <span
            data-component={descriptionDataComponent ?? sub("description")}
            className="mt-[calc(3px*var(--glint-ui-scale,1))] block text-[calc(11.2px*var(--glint-ui-text-scale,1))] font-semibold leading-[1.35] text-v3-text-muted"
          >
            {description}
          </span>
        ) : null}
      </div>
      <Switch
        data-component={buttonDataComponent ?? sub("button")}
        thumbDataComponent={thumbDataComponent ?? sub("thumb")}
        checked={checked}
        onCheckedChange={onToggle}
        aria-label={buttonAriaLabel}
        aria-describedby={buttonDescribedBy}
        disabled={disabled}
      />
    </div>
  );
}

export interface FormSwitchGroupOption {
  key: string;
  label: string;
  checked: boolean;
  onToggle: () => void;
  ariaLabel?: string;
  disabled?: boolean;
}

export interface FormSwitchGroupRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Size forwarded to every `FormSwitchRow`; match the sibling rows at the call site. */
  size?: "default" | "control";
  options: FormSwitchGroupOption[];
  /** Columns/gap of the options grid. Defaults to three columns at `lg`, stacked below. */
  optionsClassName?: string;
  "data-component"?: string;
}

/**
 * A borderless sub-heading (title plus description) spanning the full width, followed by one
 * regular `FormSwitchRow` per option laid out in a grid, so the rows line up with sibling
 * `FormSwitchRow`s placed in the same column grid. An enabled row looks exactly like any other
 * checked switch row: the group adds no border or tint of its own.
 */
function FormSwitchGroupRow({
  title,
  description,
  size = "default",
  options,
  optionsClassName,
  className,
  "data-component": dataComponent,
  ...props
}: FormSwitchGroupRowProps) {
  const sub = (suffix: string) => dataComponent ? `${dataComponent}_${suffix}` : undefined;

  return (
    <div
      {...props}
      data-component={dataComponent}
      data-source-component={FORM_SWITCH_GROUP_ROW_SOURCE_COMPONENT}
      className={cn("flex min-w-0 flex-col gap-[calc(10px*var(--glint-ui-scale,1))]", className)}
    >
      <div data-component={sub("copy")} className="min-w-0">
        <strong
          data-component={sub("title")}
          className="block text-[calc(12px*var(--glint-ui-text-scale,1))] font-bold leading-[1.3] text-v3-dark"
        >
          {title}
        </strong>
        {description ? (
          <span
            data-component={sub("description")}
            className="mt-[calc(3px*var(--glint-ui-scale,1))] block text-[calc(11.2px*var(--glint-ui-text-scale,1))] font-semibold leading-[1.35] text-v3-text-muted"
          >
            {description}
          </span>
        ) : null}
      </div>
      <div
        data-component={sub("options")}
        className={cn(
          "grid gap-[calc(12px*var(--glint-ui-scale,1))]",
          optionsClassName ?? "lg:grid-cols-3",
        )}
      >
        {options.map((option) => (
          <FormSwitchRow
            key={option.key}
            data-component={sub(`option-${option.key}`)}
            size={size}
            title={option.label}
            checked={option.checked}
            onToggle={option.onToggle}
            buttonAriaLabel={option.ariaLabel ?? option.label}
            disabled={option.disabled}
          />
        ))}
      </div>
    </div>
  );
}

export {
  FormSection,
  FormGrid,
  FormField,
  FormTextInput,
  FormTextInputWithSuffix,
  FormHelperText,
  FormNativeSelect,
  FormChip,
  FormSwitchRow,
  FormSwitchGroupRow,
};
