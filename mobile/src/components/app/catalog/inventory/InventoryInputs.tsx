import { useState } from "react";
import { FormNativeSelect } from "@/components/app/ui/form-section";
import { Input as V3Input } from "@/components/app/v3/Input";
import { InputField } from "@/components/app/v3/InputField";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CatalogSection, defineCatalogSample } from "../CatalogSection";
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

function inputSample({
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
  return defineCatalogSample({ sampleId: id, label, importPath, frame: "card", children });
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

const samples = [
  ...inputVariants.flatMap((variant) => textStates.map((state) => (
    inputSample({
      component: "ui-input", variant, state, importPath: "@/components/ui/input",
      children: (base) => (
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
      ),
    })
  ))),
  ...textStates.map((state) => (
    inputSample({
      component: "v3-input", state, importPath: "@/components/app/v3/Input",
      children: (base) => (
        <V3Input
          data-component={`${base}_control`}
          aria-label={copy.field}
          placeholder={copy.placeholder}
          defaultValue={state === "empty" ? undefined : copy.name}
          disabled={state === "disabled"}
          error={state === "error"}
          aria-invalid={state === "error" || undefined}
        />
      ),
    })
  )),
  ...[...textStates, "hint"].map((state) => (
    inputSample({
      component: "v3-input-field", state, importPath: "@/components/app/v3/InputField",
      children: (base) => {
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
      },
    })
  )),
  ...(["empty", "filled", "disabled"] as const).map((state) => (
    inputSample({
      component: "ui-textarea", state, importPath: "@/components/ui/textarea",
      children: (base) => (
        <Textarea
          data-component={`${base}_control`}
          aria-label={copy.notes}
          placeholder={copy.notesPlaceholder}
          defaultValue={state === "empty" ? undefined : copy.notesValue}
          disabled={state === "disabled"}
        />
      ),
    })
  )),
  ...(["default", "sm"] as const).flatMap((size) => selectStates.map((state) => (
    inputSample({
      component: "ui-select", size, state, importPath: "@/components/ui/select",
      children: (base) => (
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
      ),
    })
  ))),
  ...(["empty", "selected", "disabled", "no-icon"] as const).map((state) => (
    inputSample({
      component: "app-ui-form-native-select", state, importPath: formPath,
      children: (base) => <NativeSelectSample base={base} state={state} />,
    })
  )),
  ...[...toggleStates, { state: "indeterminate", checked: "indeterminate", disabled: false } as const].map(({ state, checked, disabled }) => (
    inputSample({
      component: "ui-checkbox", state, importPath: "@/components/ui/checkbox",
      children: (base) => <Checkbox data-component={`${base}_control`} aria-label={copy.checked} defaultChecked={checked} disabled={disabled} />,
    })
  )),
  ...toggleStates.map(({ state, checked, disabled }) => (
    inputSample({
      component: "ui-switch", state, importPath: "@/components/ui/switch",
      children: (base) => <Switch data-component={`${base}_control`} aria-label={copy.notification} defaultChecked={checked} disabled={disabled} />,
    })
  )),
];

const samplesById = new Map(samples);

export function renderInputSample(id: string, choiceBase: string) {
  const render = samplesById.get(id);
  if (!render) throw new Error(`Unknown catalog sample ${id}`);
  return render(choiceBase);
}

export function InventoryInputs() {
  return (
    <CatalogSection family="input">
      {samples.map(([, render]) => render())}
    </CatalogSection>
  );
}
