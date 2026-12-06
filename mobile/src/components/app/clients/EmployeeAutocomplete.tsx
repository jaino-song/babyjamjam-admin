"use client";

import { useMemo, type FocusEvent, type MouseEvent } from "react";
import { UserPlus } from "lucide-react";

import { useEmployees, Employee } from "@/hooks/useEmployees";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { useEmployeeDialogStore } from "@/stores/employee-dialog-store";
import { findKoreanMatchIndex, matchesSearchQuery } from "@/lib/search/korean-search";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import type { SlotMessage } from "@/lib/validations/field-message";
import { Autocomplete } from "@/components/app/ui/Autocomplete";

function stripCityPrefix(area: string): string {
    return area.replace(/^인천\s*/, "");
}

interface EmployeeAutocompleteProps {
    "data-component": string;
    "data-testid"?: string;
    value: number | null;
    fallbackLabel?: string;
    onChange: (employeeId: number | null, employee: Employee | null) => void;
    inputValue?: string;
    onInputValueChange?: (value: string) => void;
    inputId?: string;
    ariaDescribedBy?: string;
    "aria-busy"?: boolean;
    disabled?: boolean;
    label: string;
    required?: boolean;
    error?: boolean;
    /** The field's one error/hint/status message (label-row slot); wins over `helperText`. */
    message?: SlotMessage | null;
    helperText?: string;
    excludeIds?: number[];
    allowManualEntry?: boolean;
    manualEntryLabel?: string;
    manualEntryDescription?: string;
    onManualEntry?: (inputValue?: string) => void;
    /** Overrides the default search placeholder, e.g. to show a stored value. */
    placeholder?: string;
    /** Refresh the shared employee list when the owning form mounts. */
    refreshOnMount?: boolean;
}

export function EmployeeAutocomplete({
    "data-component": dataComponent,
    value,
    fallbackLabel,
    onChange,
    inputValue,
    onInputValueChange,
    inputId,
    ariaDescribedBy,
    "aria-busy": ariaBusy,
    disabled,
    label,
    required = false,
    error = false,
    message,
    helperText,
    excludeIds = [],
    allowManualEntry = false,
    manualEntryLabel,
    manualEntryDescription,
    onManualEntry,
    placeholder,
    refreshOnMount = false,
}: EmployeeAutocompleteProps) {
    const locale = useLocale();
    const { data: employees, isLoading, isError, refetch } = useEmployees({
        refetchOnMount: refreshOnMount ? "always" : true,
    });
    const setPrefillName = useEmployeeDialogStore((state) => state.setPrefillName);

    const availableEmployees = useMemo(() => {
        if (!employees) return [];
        return employees.filter((emp) => !excludeIds.includes(emp.id));
    }, [employees, excludeIds]);

    const selectedEmployee = useMemo(() => {
        if (value === null || value === undefined || !employees) return null;
        return employees.find((emp) => emp.id === value) || null;
    }, [value, employees]);

    const handleInputFocus = (event: FocusEvent<HTMLDivElement>) => {
        if (!(event.target instanceof HTMLInputElement) || event.target.dataset.slot !== "autocomplete-input") return;
        void refetch();
    };

    const handleInputClickCapture = (event: MouseEvent<HTMLDivElement>) => {
        if (!(event.target instanceof HTMLElement)) return;
        const input = event.target.closest('[data-slot="autocomplete-input"]');
        if (input?.getAttribute("data-state") === "closed") {
            void refetch();
        }
    };

    return (
        <div onFocusCapture={handleInputFocus} onClickCapture={handleInputClickCapture}>
            <Autocomplete<Employee>
                data-component={dataComponent}
                name="employee"
                inputId={inputId}
                ariaDescribedBy={ariaDescribedBy}
                aria-busy={ariaBusy}
                disabled={disabled}
                value={selectedEmployee}
                fallbackValueLabel={value != null && employees !== undefined && !selectedEmployee ? fallbackLabel : undefined}
                onChange={(emp) => onChange(emp?.id ?? null, emp)}
                inputValue={inputValue}
                onInputValueChange={onInputValueChange}
                items={availableEmployees}
                isLoading={isLoading && !ariaBusy}
                loadError={isError && employees === undefined ? {
                    message: "제공인력 목록을 불러오지 못했어요.",
                    onRetry: () => { void refetch(); },
                } : undefined}
                getItemKey={(e) => e.id}
                getItemLabel={(e) => e.name}
                getItemHeaderExtra={(e) => (
                    <span className="text-xs tabular-nums text-muted-foreground">
                        {formatKoreanPhoneNumber(e.phone)}
                    </span>
                )}
                getItemMeta={(e) => (
                    <div className="flex flex-wrap items-center gap-1">
                        {e.workArea.map((area) => (
                            <span
                                key={area}
                                className="px-2 py-0.5 rounded-full text-[0.7rem] font-medium bg-v3-primary-light text-v3-primary"
                            >
                                {stripCityPrefix(area)}
                            </span>
                        ))}
                    </div>
                )}
                filter={(e, q) =>
                    matchesSearchQuery(q, [
                        e.name,
                        e.phone,
                        ...e.workArea,
                    ])
                }
                getMatchRank={(e, q) => {
                    const index = findKoreanMatchIndex(e.name, q);
                    if (index === 0) return 0;
                    return index > 0 ? 1 : 2;
                }}
                placeholder={placeholder ?? t(locale, "clients.form.employee-search-placeholder")}
                label={label}
                required={required}
                error={error}
                message={message}
                helperText={helperText}
                emptyMessage={t(locale, "clients.form.no-employee-found")}
                manualEntry={
                    allowManualEntry
                        ? {
                              label: manualEntryLabel ?? t(locale, "contract-msg.employee-manual-entry"),
                              description: manualEntryDescription ?? t(locale, "contract-msg.employee-manual-entry-description"),
                              icon: <UserPlus className="h-4 w-4" />,
                              onSelect: (query) => {
                                  setPrefillName(query);
                                  onManualEntry?.(query);
                              },
                          }
                        : undefined
                }
            />
        </div>
    );
}
