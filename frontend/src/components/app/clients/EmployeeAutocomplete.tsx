"use client";

import { useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Check, ChevronsUpDown, UserPlus, X, Play } from "lucide-react";
import { useEmployees, Employee } from "@/hooks/useEmployees";
import type { ClientRegistrationScope } from "@/features/clients/api/registration-scope";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { useEmployeeDialogStore } from "@/stores/employee-dialog-store";
import { matchesSearchQuery } from "@/lib/search/korean-search";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { EmployeeFormDialog } from "@/components/app/employees/EmployeeFormDialog";
import {
    FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME,
    FieldMessageText,
} from "@/components/app/ui/field-message";
import { Label } from "@/components/ui/label";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { V3_INPUT_CONTROL_CLASS_NAME } from "@/components/ui/input";
import { getGlintUiScaleForWindow } from "@/components/app/v3/useGlintUiScale";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandSeparator,
} from "@/components/ui/command";

interface EmployeeAutocompleteProps {
    /** Caller-context canonical data-component base for this autocomplete instance. */
    "data-component"?: string;
    "data-testid"?: string;
    containerClassName?: string;
    value: number | null;
    onChange: (employeeId: number | null, employee: Employee | null) => void;
    label: string;
    required?: boolean;
    error?: boolean;
    /** Space-separated ids describing the trigger, e.g. linked field error entries. */
    describedBy?: string;
    /** Optional hint or status rendered at the right end of the label row. */
    labelTrailing?: ReactNode;
    /** Optional parent-owned ref bound to the trigger button so callers can focus it on field errors. */
    triggerButtonRef?: RefObject<HTMLButtonElement | null>;
    /**
     * The field's message for the label-row slot. It is the error text while
     * `error` is set (and then replaces `labelTrailing`); otherwise it is static
     * guidance that yields to `labelTrailing`. Nothing renders below the trigger.
     */
    helperText?: string;
    excludeIds?: number[];
    allowManualEntry?: boolean;
    onManualEntry?: (inputValue?: string) => void;
    allowManualInput?: boolean;
    manualValue?: string;
    onManualInputChange?: (value: string) => void;
    placeholder?: string;
    displayValueMode?: "name" | "phone";
    searchMode?: "all" | "phone";
    /** Refresh the shared list when a form opens, even if its cache is still fresh. */
    refreshOnMount?: boolean;
    registrationScope?: ClientRegistrationScope;
}

export function EmployeeAutocomplete({
    "data-component": dataComponent = "desktop_clients_employee-autocomplete",
    containerClassName,
    value,
    onChange,
    label,
    required = false,
    error = false,
    describedBy,
    labelTrailing,
    triggerButtonRef,
    helperText,
    excludeIds = [],
    allowManualEntry = true,
    onManualEntry,
    allowManualInput = false,
    manualValue = "",
    onManualInputChange,
    placeholder,
    displayValueMode = "name",
    searchMode = "all",
    refreshOnMount = false,
    registrationScope,
    "data-testid": dataTestId,
}: EmployeeAutocompleteProps) {
    const locale = useLocale();
    const helperIdBase = useId();
    const { data: employees, isLoading, isError, isFetching, refetch } = useEmployees({
        refetchOnMount: refreshOnMount ? "always" : true,
        registrationScope,
    });
    const setPrefillName = useEmployeeDialogStore((state) => state.setPrefillName);

    const [isOpen, setIsOpen] = useState(false);
    const [isRegistrationDialogOpen, setIsRegistrationDialogOpen] = useState(false);
    const [inputValue, setInputValue] = useState("");
    const typedSearchRef = useRef<string | undefined>(undefined);
    const internalTriggerRef = useRef<HTMLButtonElement>(null);
    const triggerRef = triggerButtonRef ?? internalTriggerRef;
    const popoverSideOffset = -44 * (
        typeof window === "undefined"
            ? 1
            : getGlintUiScaleForWindow(window)
    );

    const availableEmployees = useMemo(() => {
        if (!employees) return [];
        return employees.filter((emp) => !excludeIds.includes(emp.id));
    }, [employees, excludeIds]);

    const selectedEmployee = useMemo(() => {
        if (value === null || value === undefined || !employees) return null;
        return employees.find((emp) => emp.id === value) || null;
    }, [value, employees]);

    const selectedEmployeeDisplayValue = selectedEmployee
        ? displayValueMode === "phone"
            ? formatKoreanPhoneNumber(selectedEmployee.phone)
            : selectedEmployee.name
        : "";
    const manualDisplayValue = displayValueMode === "phone"
        ? formatKoreanPhoneNumber(manualValue)
        : manualValue.trim();
    const commandInputValue = selectedEmployeeDisplayValue || manualDisplayValue || inputValue;
    const searchPlaceholder = placeholder ?? t(locale, "clients.form.employee-search-placeholder");

    const filteredEmployees = useMemo(() => {
        if (!commandInputValue.trim()) return [];
        const searchTerm = commandInputValue.trim();

        return availableEmployees.filter((emp) =>
            matchesSearchQuery(
                searchTerm,
                searchMode === "phone"
                    ? [emp.phone]
                    : [emp.name, emp.phone, ...emp.workArea],
            ),
        );
    }, [availableEmployees, commandInputValue, searchMode]);

    // An assigned id whose name has not been resolved yet: the list is still on its way
    // (pending) or the lookup finally failed. The assignment itself is never released here.
    const isAssignedUnresolved = value !== null && value !== undefined && !selectedEmployee;
    const isAssignedNamePending = isAssignedUnresolved && !employees && !isError;
    const isAssignedNameFailed = isAssignedUnresolved && !employees && Boolean(isError);
    // The list loaded fine but no longer contains the assigned id (removed or out of scope).
    // The assignment is still real, so it must not read as the unassigned search prompt.
    const isAssignedMissing = isAssignedUnresolved && Boolean(employees);
    const hasDisplayValue = Boolean(selectedEmployee || manualDisplayValue || isAssignedMissing);

    const handleOpenChange = (open: boolean) => {
        setIsOpen(open);
        // 제공인력 목록 캐시는 창(탭)마다 따로 유지되어, 다른 창에서 등록한 인력이 반영되지 않는다.
        // 드롭다운을 여는 시점이 곧 최신 목록이 필요한 시점이므로 그때 다시 불러온다.
        if (open) {
            typedSearchRef.current = undefined;
            void refetch();
        }
        if (open && !selectedEmployee) {
            setInputValue(
                displayValueMode === "phone"
                    ? formatKoreanPhoneNumber(manualValue)
                    : manualValue,
            );
        }
    };

    const handleInputValueChange = (value: string) => {
        const nextValue = displayValueMode === "phone"
            ? formatKoreanPhoneNumber(value)
            : value;
        typedSearchRef.current = nextValue;
        setInputValue(nextValue);
        if (allowManualInput && !selectedEmployee) {
            onManualInputChange?.(nextValue);
        }
    };

    const handleSelect = (employee: Employee) => {
        onChange(employee.id, employee);
        setIsOpen(false);
        setInputValue(
            displayValueMode === "phone"
                ? formatKoreanPhoneNumber(employee.phone)
                : employee.name,
        );
    };

    const clearSelection = () => {
        onChange(null, null);
        onManualInputChange?.("");
        setInputValue("");
        typedSearchRef.current = undefined;
    };

    const handleClear = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        clearSelection();
    };

    const commitManualInput = () => {
        if (!allowManualInput || selectedEmployee || !commandInputValue.trim()) return;

        onManualInputChange?.(commandInputValue);
        setIsOpen(false);
        setTimeout(() => triggerRef.current?.focus(), 0);
    };

    const handleManualEntry = () => {
        const registrationName = selectedEmployee ? "" : (typedSearchRef.current?.trim() ?? manualDisplayValue);
        setPrefillName(registrationName);
        setIsOpen(false);
        setTimeout(() => {
            if (onManualEntry) {
                onManualEntry(registrationName);
                return;
            }

            setIsRegistrationDialogOpen(true);
        }, 100);
    };

    const handleRegistrationDialogClose = () => {
        setIsRegistrationDialogOpen(false);
    };

    const handleRegistrationSuccess = (employee: Employee) => {
        handleRegistrationDialogClose();
        handleSelect(employee);
    };

    const labelNode = label ? (
        <Label
            className={cn(
                "shrink-0 whitespace-nowrap text-[calc(12px*var(--glint-ui-scale,1))] font-semibold leading-[1.3] text-v3-text-muted",
                error && "text-destructive",
            )}
        >
            {label}
            {required && <span className="text-destructive ml-1">*</span>}
        </Label>
    ) : null;
    const helperTextId = `${helperIdBase}-helper`;
    const helperNode = helperText ? (
        <FieldMessageText
            id={helperTextId}
            tone={error ? "error" : "hint"}
            data-component={`${dataComponent}_label-row_message`}
        >
            {helperText}
        </FieldMessageText>
    ) : null;
    const slotNode = error && helperNode ? helperNode : labelTrailing ?? helperNode;
    const slotShowsHelper = Boolean(helperNode) && slotNode === helperNode;
    const triggerDescribedBy = [describedBy, slotShowsHelper ? helperTextId : undefined]
        .filter(Boolean)
        .join(" ") || undefined;
    return (
        <div
            data-component={dataComponent}
            className={cn("space-y-2", containerClassName)}
            data-testid={dataTestId ?? "employee-autocomplete"}
        >
            {label && (
                <div
                    data-component={`${dataComponent}_label-row`}
                    className="flex h-[1lh] min-w-0 items-center justify-between gap-2 text-[calc(12px*var(--glint-ui-scale,1))] leading-[1.3]"
                >
                    {labelNode}
                    {slotNode ? (
                        <div
                            data-component={`${dataComponent}_label-trailing`}
                            className={cn("flex items-center", FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME)}
                        >
                            {slotNode}
                        </div>
                    ) : null}
                </div>
            )}
            <Popover open={isOpen} onOpenChange={handleOpenChange}>
                <div className="relative">
                    <PopoverTrigger asChild>
                        <Button
                            ref={triggerRef}
                            variant="outline"
                            role="combobox"
                            aria-label={label}
                            aria-expanded={isOpen}
                            aria-invalid={error || undefined}
                            aria-describedby={triggerDescribedBy}
                            data-component={`${dataComponent}_input`}
                            className={cn(
                                V3_INPUT_CONTROL_CLASS_NAME,
                                "w-full justify-between font-normal hover:bg-white",
                                hasDisplayValue
                                    ? "text-v3-dark hover:text-v3-dark"
                                    : "text-muted-foreground hover:text-muted-foreground",
                                error && "border-destructive focus:ring-destructive",
                            )}
                        >
                            <span
                                data-component={`${dataComponent}_input_value`}
                                aria-busy={isAssignedNamePending || undefined}
                                className="min-w-0 flex-1 truncate text-left"
                            >
                                {selectedEmployee ? (
                                    selectedEmployeeDisplayValue
                                ) : isAssignedNamePending ? (
                                    <>
                                        <Skeleton
                                            aria-hidden="true"
                                            data-component={`${dataComponent}_input_value-skeleton`}
                                            className="inline-block h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(72px*var(--glint-ui-scale,1))] align-middle"
                                        />
                                        <span className="sr-only">제공인력 이름을 불러오는 중</span>
                                    </>
                                ) : isAssignedNameFailed ? (
                                    <span data-component={`${dataComponent}_input_value-failed`}>
                                        제공인력 이름을 불러오지 못했습니다
                                    </span>
                                ) : isAssignedMissing ? (
                                    <span data-component={`${dataComponent}_input_value_missing`}>
                                        {t(locale, "clients.form.employee-assigned-missing")}
                                    </span>
                                ) : manualDisplayValue ? (
                                    manualDisplayValue
                                ) : (
                                    searchPlaceholder
                                )}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                                {/* Fixed-size accessory slot: spinner, clear control, and empty state share one frame so the value slot never changes width. */}
                                <span
                                    data-component={`${dataComponent}_input_accessory`}
                                    className="flex h-[calc(32px*var(--glint-ui-scale,1))] w-[calc(32px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center"
                                >
                                    {isLoading && !isAssignedNamePending && (
                                        <LoadingState inline size="sm" label="제공인력 목록을 불러오는 중" data-component={`${dataComponent}_input_accessory_loading`} />
                                    )}
                                    {hasDisplayValue && !isLoading && (
                                        <span
                                            role="button"
                                            tabIndex={0}
                                            aria-label="제공인력 선택 해제"
                                            className="relative flex size-full cursor-pointer items-center justify-center after:absolute after:left-1/2 after:top-1/2 after:h-[calc(44px*var(--glint-ui-scale,1))] after:w-[calc(44px*var(--glint-ui-scale,1))] after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] text-muted-foreground transition-colors hover:text-foreground"
                                            onPointerDown={(event) => {
                                                event.preventDefault();
                                                event.stopPropagation();
                                            }}
                                            onClick={handleClear}
                                            onKeyDown={(event) => {
                                                if (event.key !== "Enter" && event.key !== " ") return;
                                                event.preventDefault();
                                                event.stopPropagation();
                                                clearSelection();
                                            }}
                                        >
                                            <X className="h-4 w-4" aria-hidden="true" />
                                        </span>
                                    )}
                                </span>
                                <ChevronsUpDown className="h-4 w-4 text-muted-foreground" />
                            </div>
                        </Button>
                    </PopoverTrigger>
                </div>
                <PopoverContent
                    data-component={`${dataComponent}_dropdown`}
                    className="glint-ui-scale-scope w-[var(--radix-popover-trigger-width)] overflow-hidden rounded-[22px] border-none bg-white p-0 text-v3-dark shadow-[0_0_0_2px_hsla(214,30%,40%,0.12),0_0_12px_hsla(214,30%,40%,0.05)]"
                    align="start"
                    sideOffset={popoverSideOffset}
                >
                    <Command shouldFilter={false} label={`${label} 검색`}>
                        <CommandInput
                            aria-label={`${label} 검색`}
                            placeholder={searchPlaceholder}
                            value={commandInputValue}
                            onValueChange={handleInputValueChange}
                            onKeyDown={(event) => {
                                if (
                                    event.key !== "Enter" ||
                                    event.nativeEvent.isComposing ||
                                    !allowManualInput
                                ) {
                                    return;
                                }

                                event.preventDefault();
                                event.stopPropagation();
                                commitManualInput();
                            }}
                            endElement={
                                allowManualInput && !selectedEmployee ? (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        data-component={`${dataComponent}_dropdown_manual-input`}
                                        aria-label="수동 입력으로 진행"
                                        title="수동 입력으로 진행"
                                        className="shrink-0 bg-transparent text-v3-primary [&_svg]:size-3.5 transition-colors hover:text-v3-primary/80 disabled:cursor-not-allowed disabled:opacity-40"
                                        disabled={!commandInputValue.trim()}
                                        onClick={commitManualInput}
                                    >
                                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                                    </Button>
                                ) : undefined
                            }
                        />
                        <CommandList>
                            {isLoading ? (
                                <LoadingState size="sm" label="제공인력 목록을 불러오는 중" data-component={`${dataComponent}_dropdown_loading`} className="py-6" />
                            ) : isError && !employees ? (
                                <QueryErrorState
                                    dataComponent={`${dataComponent}_dropdown_error`}
                                    size="inline"
                                    className="px-3"
                                    title="제공인력 목록을 불러오지 못했습니다"
                                    onRetry={() => void refetch()}
                                    isRetrying={Boolean(isFetching)}
                                />
                            ) : filteredEmployees.length === 0 ? (
                                <CommandEmpty>
                                    <span className="text-muted-foreground">
                                        {t(locale, "clients.form.no-employee-found")}
                                    </span>
                                </CommandEmpty>
                            ) : (
                                <CommandGroup className="p-0">
                                    {filteredEmployees.map((employee) => (
                                        <CommandItem
                                            key={employee.id}
                                            value={employee.id.toString()}
                                            onSelect={() => handleSelect(employee)}
                                            className="group flex flex-col items-start gap-1 rounded-[16px] px-3 py-2.5 data-[selected=true]:not-hover:bg-transparent data-[selected=true]:not-hover:text-current hover:text-white hover:rounded-none"
                                        >
                                            <div className="flex items-center gap-2 w-full">
                                                <Check
                                                    className={cn(
                                                        "h-4 w-4 shrink-0",
                                                        selectedEmployee?.id === employee.id
                                                            ? "opacity-100"
                                                            : "opacity-0",
                                                    )}
                                                />
                                                <span className="font-medium">{employee.name}</span>
                                            </div>
                                            <span className="text-xs text-muted-foreground ml-6 group-hover:text-white">
                                                {employee.workArea.join(", ")} · {formatKoreanPhoneNumber(employee.phone) || "-"}
                                            </span>
                                        </CommandItem>
                                    ))}
                                </CommandGroup>
                            )}
                        </CommandList>

                        {allowManualEntry && (
                            <>
                                <CommandSeparator />
                                <button
                                    type="button"
                                    aria-label={t(locale, "contract-msg.employee-manual-entry")}
                                    className="group flex w-full flex-col rounded-[16px] px-3 py-3 text-left transition-colors hover:bg-accent hover:text-white hover:rounded-t-none"
                                    onClick={handleManualEntry}
                                    data-testid="employee-autocomplete-add-button"
                                >
                                    <div className="flex items-center gap-2">
                                        <UserPlus className="h-4 w-4" />
                                        <span className="text-sm font-medium text-primary group-hover:text-white">
                                            {t(locale, "contract-msg.employee-manual-entry")}
                                        </span>
                                    </div>
                                    <span className="text-xs text-muted-foreground mt-1 group-hover:text-white">
                                        {t(locale, "contract-msg.employee-manual-entry-description")}
                                    </span>
                                </button>
                            </>
                        )}
                    </Command>
                </PopoverContent>
            </Popover>

            {isRegistrationDialogOpen ? (
                <EmployeeFormDialog
                    open
                    onClose={handleRegistrationDialogClose}
                    onSuccess={handleRegistrationSuccess}
                />
            ) : null}
        </div>
    );
}
