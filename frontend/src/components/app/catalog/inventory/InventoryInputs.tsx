import { useState } from "react";
import {
  FormChip,
  FormNativeSelect,
  FormSwitchRow,
  FormTextInput,
  FormTextInputWithSuffix,
} from "@/components/app/ui/form-section";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TitleSelectMolecule } from "@/components/ui/title-select-molecule";
import { TitleTextInputMolecule } from "@/components/ui/title-text-input-molecule";
import { TitleTextareaMolecule } from "@/components/ui/title-textarea-molecule";
import { CatalogSample, CatalogSection, catalogSampleComponent } from "../CatalogSection";
import { catalogCopy as copy } from "../catalog-sample-content";

const inputVariants = ["default", "v3", "v3-pill"] as const;
const textStates = ["empty", "filled", "disabled", "error"] as const;
const selectStates = ["empty", "selected", "disabled", "error"] as const;
const toggleStates = [
  { state: "unchecked", checked: false, disabled: false },
  { state: "checked", checked: true, disabled: false },
  { state: "unchecked.disabled", checked: false, disabled: true },
  { state: "checked.disabled", checked: true, disabled: true },
] as const;
const selectedOption = copy.selectOptions[0].value;
const formPath = "@/components/app/ui/form-section";

function InputSample({
  component, variant = "-", size = "-", state, importPath, children,
}: {
  component: string;
  variant?: string;
  size?: string;
  state: string;
  importPath: string;
  children: (base: string) => React.ReactNode;
}) {
  const id = `input/${component}/${variant}/${size}/${state}`;
  const label = [component.replace(/^(app-ui|ui)-/, ""), variant, size, state]
    .filter((part) => part !== "-").join(" · ");
  return (
    <CatalogSample sampleId={id} label={label} importPath={importPath} frame="card">
      {children(catalogSampleComponent(id))}
    </CatalogSample>
  );
}

function NativeSelectSample({
  state, base,
}: {
  state: "empty" | "selected" | "disabled" | "no-icon";
  base: string;
}) {
  const [value, setValue] = useState(state === "empty" ? "" : selectedOption);
  return (
    <FormNativeSelect
      data-component={`${base}_control`}
      aria-label={copy.category}
      options={copy.selectOptions}
      placeholder={copy.selectPlaceholder}
      value={value}
      onValueChange={setValue}
      disabled={state === "disabled"}
      hideIcon={state === "no-icon"}
    />
  );
}

function TitledSelectSample({ state, base }: { state: string; base: string }) {
  const [value, setValue] = useState(state === "empty" || state === "error" ? "" : selectedOption);
  return (
    <div
      ref={(element) => {
        // The molecule exposes data-component names for its trigger, but no arbitrary trigger props.
        element?.querySelector('button[data-slot="select-trigger"]:enabled')?.setAttribute("data-catalog-opener", "");
      }}
    >
      <TitleSelectMolecule
        dataComponent={`${base}_field`}
        triggerDataComponent={`${base}_field_trigger`}
        contentDataComponent={`${base}_field_options`}
        label={copy.category}
        options={copy.selectOptions}
        placeholder={copy.selectPlaceholder}
        value={value}
        onValueChange={setValue}
        disabled={state === "disabled"}
        required={state === "required"}
        helperText={state === "error" ? copy.error : state === "hint" ? copy.hint : undefined}
        helperTone={state === "hint" ? "hint" : "error"}
      />
    </div>
  );
}

function SwitchRowSample({
  base, initial, disabled, size,
}: {
  base: string; initial: boolean; disabled: boolean; size: "default" | "control";
}) {
  const [checked, setChecked] = useState(initial);
  return (
    <FormSwitchRow
      data-component={`${base}_control`}
      title={copy.notification}
      description={size === "default" ? copy.notificationDescription : undefined}
      buttonAriaLabel={copy.notification}
      checked={checked}
      onToggle={() => setChecked(!checked)}
      size={size}
      disabled={disabled}
    />
  );
}

function ChipSample({ base, initial, disabled }: { base: string; initial: boolean; disabled: boolean }) {
  const [selected, setSelected] = useState(initial);
  return (
    <FormChip
      data-component={`${base}_control`}
      selected={selected}
      disabled={disabled}
      onClick={() => setSelected(!selected)}
    >
      {copy.checked}
    </FormChip>
  );
}

export function InventoryInputs() {
  return (
    <CatalogSection family="input">
      {inputVariants.flatMap((variant) => textStates.map((state) => (
        <InputSample key={`input-${variant}-${state}`} component="ui-input" variant={variant} state={state} importPath="@/components/ui/input">
          {(base) => (
            <Input
              data-component={`${base}_control`}
              variant={variant}
              aria-label={copy.field}
              placeholder={copy.placeholder}
              defaultValue={state === "empty" ? undefined : copy.name}
              disabled={state === "disabled"}
              error={state === "error"}
              aria-invalid={state === "error" || undefined}
            />
          )}
        </InputSample>
      )))}
      {textStates.map((state) => (
        <InputSample key={`form-text-${state}`} component="app-ui-form-text-input" state={state} importPath={formPath}>
          {(base) => (
            <FormTextInput
              data-component={`${base}_control`}
              aria-label={copy.field}
              placeholder={copy.placeholder}
              defaultValue={state === "empty" ? undefined : copy.name}
              disabled={state === "disabled"}
              error={state === "error"}
            />
          )}
        </InputSample>
      ))}
      {textStates.map((state) => (
        <InputSample key={`suffix-${state}`} component="app-ui-form-text-input-with-suffix" state={state} importPath={formPath}>
          {(base) => (
            <FormTextInputWithSuffix
              data-component={`${base}_control`}
              aria-label={copy.count}
              defaultValue={state === "empty" ? undefined : copy.countValue}
              suffix={copy.countUnit}
              disabled={state === "disabled"}
              error={state === "error"}
            />
          )}
        </InputSample>
      ))}
      {inputVariants.flatMap((variant) => (variant === "v3" ? [...textStates, "required", "hint"] : ["filled"]).map((state) => (
        <InputSample key={`title-input-${variant}-${state}`} component="ui-title-text-input-molecule" variant={variant} state={state} importPath="@/components/ui/title-text-input-molecule">
          {(base) => (
            <TitleTextInputMolecule
              dataComponent={`${base}_field`}
              labelRowDataComponent={`${base}_field_label-row`}
              inputDataComponent={`${base}_field_control`}
              label={copy.field}
              placeholder={copy.placeholder}
              defaultValue={state === "empty" ? undefined : copy.name}
              variant={variant}
              disabled={state === "disabled"}
              error={state === "error"}
              aria-invalid={state === "error" || undefined}
              required={state === "required"}
              helperText={state === "error" ? copy.error : state === "hint" ? copy.hint : undefined}
              helperTone={state === "hint" ? "hint" : "error"}
            />
          )}
        </InputSample>
      )))}
      {(["empty", "filled", "disabled"] as const).map((state) => (
        <InputSample key={`textarea-${state}`} component="ui-textarea" state={state} importPath="@/components/ui/textarea">
          {(base) => (
            <Textarea
              data-component={`${base}_control`}
              aria-label={copy.notes}
              placeholder={copy.notesPlaceholder}
              defaultValue={state === "empty" ? undefined : copy.notesValue}
              disabled={state === "disabled"}
            />
          )}
        </InputSample>
      ))}
      {[...textStates, "required", "hint"].map((state) => (
        <InputSample key={`title-textarea-${state}`} component="ui-title-textarea-molecule" state={state} importPath="@/components/ui/title-textarea-molecule">
          {(base) => (
            <TitleTextareaMolecule
              dataComponent={`${base}_field`}
              textareaDataComponent={`${base}_field_control`}
              label={copy.notes}
              placeholder={copy.notesPlaceholder}
              defaultValue={state === "empty" ? undefined : copy.notesValue}
              disabled={state === "disabled"}
              required={state === "required"}
              aria-invalid={state === "error" || undefined}
              helperText={state === "error" ? copy.error : state === "hint" ? copy.hint : undefined}
              helperTone={state === "hint" ? "hint" : "error"}
            />
          )}
        </InputSample>
      ))}
      {(["default", "sm"] as const).flatMap((size) => selectStates.map((state) => (
        <InputSample key={`select-${size}-${state}`} component="ui-select" size={size} state={state} importPath="@/components/ui/select">
          {(base) => (
            <Select defaultValue={state === "selected" ? selectedOption : undefined} disabled={state === "disabled"}>
              <SelectTrigger
                data-component={`${base}_trigger`}
                data-catalog-opener={state === "disabled" ? undefined : ""}
                aria-label={copy.category}
                aria-invalid={state === "error" || undefined}
                size={size}
              >
                <SelectValue placeholder={copy.selectPlaceholder} />
              </SelectTrigger>
              <SelectContent data-component={`${base}_options`}>
                {copy.selectOptions.map(({ value, label, disabled }) => (
                  <SelectItem key={value} value={value} disabled={disabled} data-component={`${base}_options_${value}`}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </InputSample>
      )))}
      {(["empty", "selected", "disabled", "no-icon"] as const).map((state) => (
        <InputSample key={`native-select-${state}`} component="app-ui-form-native-select" state={state} importPath={formPath}>
          {(base) => <NativeSelectSample base={base} state={state} />}
        </InputSample>
      ))}
      {[...selectStates, "required", "hint"].map((state) => (
        <InputSample key={`title-select-${state}`} component="ui-title-select-molecule" state={state} importPath="@/components/ui/title-select-molecule">
          {(base) => <TitledSelectSample base={base} state={state} />}
        </InputSample>
      ))}
      {[...toggleStates, { state: "indeterminate", checked: "indeterminate", disabled: false } as const].map(({ state, checked, disabled }) => (
        <InputSample key={`checkbox-${state}`} component="ui-checkbox" state={state} importPath="@/components/ui/checkbox">
          {(base) => <Checkbox data-component={`${base}_control`} aria-label={copy.checked} defaultChecked={checked} disabled={disabled} />}
        </InputSample>
      ))}
      {toggleStates.map(({ state, checked, disabled }) => (
        <InputSample key={`switch-${state}`} component="ui-switch" state={state} importPath="@/components/ui/switch">
          {(base) => <Switch data-component={`${base}_control`} aria-label={copy.notification} defaultChecked={checked} disabled={disabled} />}
        </InputSample>
      ))}
      {(["default", "control"] as const).flatMap((size) => toggleStates.map(({ state, checked, disabled }) => (
        <InputSample key={`switch-row-${size}-${state}`} component="app-ui-form-switch-row" size={size} state={state} importPath={formPath}>
          {(base) => <SwitchRowSample base={base} size={size} initial={checked} disabled={disabled} />}
        </InputSample>
      )))}
      {toggleStates.map(({ state, checked, disabled }) => {
        const chipState = state.replace("unchecked", "rest").replace("checked", "selected");
        return (
          <InputSample key={`chip-${chipState}`} component="app-ui-form-chip" state={chipState} importPath={formPath}>
            {(base) => <ChipSample base={base} initial={checked} disabled={disabled} />}
          </InputSample>
        );
      })}
    </CatalogSection>
  );
}
