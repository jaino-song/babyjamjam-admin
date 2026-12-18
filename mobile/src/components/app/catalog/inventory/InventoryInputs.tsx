import { useState } from "react";
import { FormNativeSelect } from "@/components/app/ui/form-section";
import { Input as V3Input } from "@/components/app/v3/Input";
import { InputField } from "@/components/app/v3/InputField";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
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
  const label = [component.replace(/^(app-ui|ui|v3)-/, ""), variant, size, state]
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
        <InputSample key={`v3-input-${state}`} component="v3-input" state={state} importPath="@/components/app/v3/Input">
          {(base) => (
            <V3Input
              data-component={`${base}_control`}
              aria-label={copy.field}
              placeholder={copy.placeholder}
              defaultValue={state === "empty" ? undefined : copy.name}
              disabled={state === "disabled"}
              error={state === "error"}
              aria-invalid={state === "error" || undefined}
            />
          )}
        </InputSample>
      ))}
      {[...textStates, "hint"].map((state) => (
        <InputSample key={`input-field-${state}`} component="v3-input-field" state={state} importPath="@/components/app/v3/InputField">
          {(base) => {
            const message = state === "error" ? copy.error : state === "hint" ? copy.hint : undefined;
            return (
              <InputField
                data-component={`${base}_field`}
                title={copy.field}
                message={message}
                messageId={`${base}_message`}
                messageTone={state === "error" ? "error" : "muted"}
                inputProps={{
                  id: `${base}_input`,
                  "data-component": `${base}_field_control`,
                  "aria-describedby": message ? `${base}_message` : undefined,
                  "aria-invalid": state === "error" || undefined,
                  placeholder: copy.placeholder,
                  defaultValue: state === "empty" ? undefined : copy.name,
                  disabled: state === "disabled",
                }}
              />
            );
          }}
        </InputSample>
      ))}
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
    </CatalogSection>
  );
}
