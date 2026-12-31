"use client";

import type { ExistingBaby, ProviderSlot } from "@babyjamjam/shared";
import type { Client, ClientProvider, EmployeeSummary } from "@/features/clients/types";
import type { ClientRegistrationScope } from "@/features/clients/api/registration-scope";
import { useEmployees } from "@/hooks/useEmployees";
import { type Locale, t } from "@/lib/i18n/translations";
import { FormField, FormGrid, FormNativeSelect, FormTextInput } from "@/components/app/ui/form-section";
import { FieldMessageText } from "@/components/app/ui/field-message";
import { AppContentCardHead } from "@/components/ui/app-surface";
import { clientProviderLabel, clientRecordRankLabel, type ClientBabyField, type ClientBabyRow } from "./client-baby-allocation";

type OwnerRow = Pick<ClientBabyRow, "field" | "providerSlot">
    & Partial<Pick<ClientBabyRow, "babyId" | "availableProviderSlots" | "canChangeProvider" | "needsReplacement">>;

export function ClientBabyRecordOwners({
    base, idPrefix, locale, rows, providers, knownEmployees, messages, onChange, registrationScope, recordLabels,
}: {
    base: string;
    idPrefix: string;
    locale: Locale;
    rows: readonly OwnerRow[];
    providers: readonly ClientProvider[];
    knownEmployees: readonly (EmployeeSummary | null | undefined)[];
    messages: Partial<Record<ClientBabyField, { text: string }>>;
    recordLabels?: ReadonlyMap<string, string>;
    onChange?: (field: ClientBabyField, slot: ProviderSlot) => void;
    registrationScope?: ClientRegistrationScope;
}) {
    const { data: employees = [] } = useEmployees({ registrationScope });
    const labels = new Map(providers.map(({ slot, employeeId }) => {
        const name = employees.find((employee) => employee.id === employeeId)?.name
            ?? knownEmployees.find((employee) => employee?.id === employeeId)?.name;
        const label = clientProviderLabel(slot, locale);
        return [slot, name ? `${label} · ${name}` : label];
    }));
    const copy = (key: string) => t(locale, `clients.form.baby-record.${key}`);

    return (
        <section data-component={base} data-slot="baby-record-owners" data-source-component="ClientBabyRecordOwners"
            className="col-span-full grid gap-[calc(12px*var(--glint-ui-scale,1))]">
            <AppContentCardHead
                data-component={`${base}_head`}
                titleRowDataComponent={`${base}_head_title-row`}
                titleDataComponent={`${base}_head_title-row_title`}
                descriptionDataComponent={`${base}_head_caption`}
                titleElement="h3"
                title={copy("title")}
                description={copy("caption")}
            />
            <FormGrid data-component={`${base}_grid`}>
                {rows.map((row, index) => {
                    const rank = index + 1;
                    const savedLabel = row.babyId ? recordLabels?.get(row.babyId) : undefined;
                    const label = savedLabel ?? (rows.length === 1 ? copy("single-record") : clientRecordRankLabel(rank, locale));
                    const recipientLabel = copy("recipient-label").replace("{record}", label);
                    const rowBase = `${base}_grid_baby-${rank}`;
                    const id = `${idPrefix}-${row.field}`;
                    const message = messages[row.field]?.text ?? (row.needsReplacement ? copy("choose-replacement") : undefined);
                    const availableSlots = row.availableProviderSlots ?? [];
                    const showSelect = onChange && (row.needsReplacement || (row.canChangeProvider
                        && (row.providerSlot === null || availableSlots.length > 1 || Boolean(message))));
                    return (
                        <FormField key={row.field} data-component={rowBase} htmlFor={id} label={label}
                            labelAccessory={message && (
                                <FieldMessageText id={`${id}-error`} data-component={`${rowBase}_error`} tone="error">
                                    {message}
                                </FieldMessageText>
                            )}>
                            {showSelect ? (
                                <FormNativeSelect
                                    id={id}
                                    data-component={`${rowBase}_recipient`}
                                    aria-label={recipientLabel}
                                    aria-invalid={message ? true : undefined}
                                    aria-describedby={message ? `${id}-error` : undefined}
                                    disabled={availableSlots.length === 0}
                                    value={row.providerSlot === null ? "" : String(row.providerSlot)}
                                    placeholder={copy(availableSlots.length === 0 ? "unassigned" : "select-owner")}
                                    options={availableSlots.map((slot) => ({
                                        value: String(slot),
                                        label: labels.get(slot) ?? clientProviderLabel(slot, locale),
                                    }))}
                                    onValueChange={(value) => {
                                        const slot = availableSlots.find((slot) => String(slot) === value);
                                        if (slot !== undefined) onChange?.(row.field, slot);
                                    }}
                                />
                            ) : (
                                <FormTextInput
                                    id={id}
                                    data-component={`${rowBase}_recipient-name`}
                                    readOnly
                                    className="bg-muted"
                                    aria-label={recipientLabel}
                                    aria-describedby={message ? `${id}-error` : undefined}
                                    error={Boolean(message)}
                                    value={row.providerSlot === null ? copy("unassigned")
                                        : labels.get(row.providerSlot) ?? clientProviderLabel(row.providerSlot, locale)}
                                />
                            )}
                        </FormField>
                    );
                })}
            </FormGrid>
        </section>
    );
}

export function ClientBabyRetirementList({ base, client, babies, locale, recordLabels }: {
    base: string;
    client: Client;
    babies: readonly (ExistingBaby & { rank: number })[];
    locale: Locale;
    recordLabels?: ReadonlyMap<string, string>;
}) {
    const { data: employees = [] } = useEmployees();
    const savedSlots = new Map(client.babyAssignments?.map(({ babyId, providerSlot }) => [babyId, providerSlot]));
    const savedProviders = new Map(client.providers?.map(({ slot, employeeId }) => [slot, employeeId]));
    return (
        <ul data-component={base} data-slot="affected-babies" className="grid gap-1">
            {babies.map(({ babyId, rank }) => {
                const slot = savedSlots.get(babyId);
                const staff = slot === 0 ? client.primaryEmployee : slot === 1 ? client.secondaryEmployee : null;
                const employeeId = slot == null ? undefined : savedProviders.get(slot)
                    ?? (client.providers === undefined && client.serviceStatus !== "terminated" ? staff?.id : undefined);
                const name = [client.primaryEmployee, client.secondaryEmployee].find((employee) => employee?.id === employeeId)?.name
                    ?? employees.find((employee) => employee.id === employeeId)?.name;
                const owner = slot == null ? t(locale, "clients.form.baby-record.unassigned")
                    : name ?? clientProviderLabel(slot, locale);
                return (
                    <li key={babyId} data-component={`${base}_baby-${rank}`}>
                        {recordLabels?.get(babyId) ?? clientRecordRankLabel(rank, locale)} · {owner}
                    </li>
                );
            })}
        </ul>
    );
}

export function ClientSavedProviderInput({ employeeId, ...props }: Omit<
    React.ComponentProps<typeof FormTextInput>, "value" | "disabled"
> & { employeeId: number }) {
    const { data: employees = [] } = useEmployees();
    const name = employees.find((employee) => employee.id === employeeId)?.name;
    return <FormTextInput {...props} disabled value={name ?? ""} />;
}
