import type { ProviderSlot } from "@babyjamjam/shared";

import { FormNativeSelect } from "@/components/app/ui/form-section";
import { Input } from "@/components/app/v3/Input";

import { clientProviderLabel, showsClientRecordOwnerSelect, type ClientBabyRow } from "./client-baby-allocation";

type OwnerRow = Pick<ClientBabyRow, "providerSlot" | "availableProviderSlots" | "canChangeProvider" | "needsReplacement">;

interface ClientBabyRecordOwnerControlProps {
  "data-component": string;
  id: string;
  recordLabel: string;
  row: OwnerRow;
  providerLabels: ReadonlyMap<ProviderSlot, string>;
  hasMessage?: boolean;
  describedBy?: string;
  onChange?: (slot: ProviderSlot) => void;
}

export function ClientBabyRecordOwnerControl({
  "data-component": base, id, recordLabel, row, providerLabels, hasMessage = false, describedBy, onChange,
}: ClientBabyRecordOwnerControlProps) {
  const { providerSlot, availableProviderSlots } = row;
  const labelFor = (slot: ProviderSlot) => providerLabels.get(slot) ?? clientProviderLabel(slot);
  const controlProps = {
    id,
    "aria-label": `${recordLabel} 담당자`,
    "aria-invalid": hasMessage || undefined,
    "aria-describedby": describedBy,
  };

  if (showsClientRecordOwnerSelect(row, onChange !== undefined, hasMessage)) {
    return (
      <FormNativeSelect
        data-component={`${base}_select-wrap`}
        data-slot="record-owner-control"
        {...controlProps}
        disabled={availableProviderSlots.length === 0}
        value={providerSlot === null ? "" : String(providerSlot)}
        placeholder={availableProviderSlots.length === 0 ? "미배정" : "담당자 선택"}
        options={availableProviderSlots.map((slot) => ({ value: String(slot), label: labelFor(slot) }))}
        onValueChange={(value) => {
          const slot = availableProviderSlots.find((candidate) => String(candidate) === value);
          if (slot !== undefined) onChange?.(slot);
        }}
      />
    );
  }

  return (
    <Input
      data-component={`${base}_owner-input`}
      data-slot="record-owner-control"
      {...controlProps}
      readOnly
      className="bg-muted"
      error={hasMessage}
      value={providerSlot === null ? "미배정" : labelFor(providerSlot)}
    />
  );
}
