"use client";

import {
    useState,
    useMemo,
    useEffect,
    useId,
    useRef,
    type ReactNode,
} from "react";
import { Check, ChevronDown, X } from "lucide-react";

import { cn } from "@/lib/utils";
import type { SlotMessage } from "@/lib/validations/field-message";
import { Input } from "@/components/app/v3";
import { Button } from "@/components/ui/button";

import { LoadingState } from "./LoadingState";
import { FieldLabelRow } from "./FieldLabelRow";

const SOURCE_COMPONENT = "Autocomplete";
const ACTIVE_ROW_CLASS = "relative bg-v3-primary/10 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-v3-primary";
const MANUAL_ENTRY_HIGHLIGHT = Symbol("manual-entry");

function revealOption(options: HTMLDivElement, option: HTMLElement) {
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < options.scrollTop) {
        options.scrollTop = top;
    } else if (bottom > options.scrollTop + options.clientHeight) {
        options.scrollTop = bottom - options.clientHeight;
    }
}

export interface AutocompleteManualEntry {
    label: ReactNode;
    description?: ReactNode;
    icon?: ReactNode;
    onSelect: (query: string) => void;
}

export interface AutocompleteItemContext {
    highlighted: boolean;
    selected: boolean;
}

export interface AutocompleteProps<T> {
    name: string;
    "data-component": string;
    inputId?: string;
    value: T | null;
    onChange: (item: T | null) => void;
    /** Controlled text is the field value. When undefined, typing only searches for an item to pick. */
    inputValue?: string;
    onInputValueChange?: (value: string) => void;
    fallbackValueLabel?: string;
    items: T[];
    isLoading?: boolean;
    loadError?: { message: string; onRetry?: () => void };
    getItemKey: (item: T) => string | number;
    getItemLabel: (item: T) => string;
    getItemMeta?: (item: T, ctx: AutocompleteItemContext) => ReactNode;
    getItemHeaderExtra?: (item: T, ctx: AutocompleteItemContext) => ReactNode;
    filter?: (item: T, query: string) => boolean;
    getMatchRank?: (item: T, query: string) => number;
    placeholder?: string;
    label?: ReactNode;
    required?: boolean;
    error?: boolean;
    /**
     * The field's one error/hint/status message, shown at the right of the label row.
     * Wins over `helperText` while it is set.
     */
    message?: SlotMessage | null;
    /** Always-on guidance, shown in the same slot while `message` has nothing to say. */
    helperText?: string;
    /** Id of a message slot rendered by the caller (when it draws its own label row and passes `label=""`). */
    ariaDescribedBy?: string;
    "aria-busy"?: boolean;
    emptyMessage?: ReactNode;
    hideEmptyDropdown?: boolean;
    manualEntry?: AutocompleteManualEntry;
    disabled?: boolean;
    className?: string;
}

export function Autocomplete<T>({
    name,
    "data-component": dataComponent,
    inputId,
    value,
    onChange,
    inputValue: controlledInputValue,
    onInputValueChange,
    fallbackValueLabel,
    items,
    isLoading = false,
    loadError,
    getItemKey,
    getItemLabel,
    getItemMeta,
    getItemHeaderExtra,
    filter,
    getMatchRank,
    placeholder,
    label,
    required,
    error,
    message,
    helperText,
    ariaDescribedBy,
    "aria-busy": ariaBusy,
    emptyMessage,
    hideEmptyDropdown = false,
    manualEntry,
    disabled = false,
    className,
}: AutocompleteProps<T>) {
    const [searchQuery, setSearchQuery] = useState("");
    const [isOpen, setIsOpen] = useState(false);
    const [highlight, setHighlight] = useState<string | number | typeof MANUAL_ENTRY_HIGHLIGHT | null>(null);
    const [optionsMaxHeight, setOptionsMaxHeight] = useState(200);
    const containerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const optionsRef = useRef<HTMLDivElement>(null);
    const previousHighlightedItem = useRef<{ key: string | number; index: number; wasLoading: boolean } | null>(null);
    const manualEntryRef = useRef<HTMLDivElement>(null);
    const interacting = useRef(false);
    const blurredDuringPress = useRef(false);
    const interactionRelease = useRef<number | undefined>(undefined);
    const selectedLabel = value !== null ? getItemLabel(value) : fallbackValueLabel ?? "";
    const hasSelection = value !== null || Boolean(fallbackValueLabel);
    const loadingSubject = (typeof label === "string" || typeof label === "number") && label !== ""
        ? label
        : "선택 항목";
    const isFreeText = controlledInputValue !== undefined;
    const currentInputValue = controlledInputValue ?? searchQuery;
    const isEditing = isOpen && !disabled;
    const displayInputValue = !isEditing && (!isFreeText || (value === null && fallbackValueLabel))
        ? selectedLabel
        : currentInputValue;
    const query = currentInputValue.trim();

    const openDropdown = () => {
        if (!disabled) setIsOpen(true);
    };
    const closeDropdown = () => {
        setIsOpen(false);
        setSearchQuery("");
        setHighlight(null);
    };
    const leaveDropdown = () => {
        closeDropdown();
        inputRef.current?.blur();
    };

    useEffect(() => {
        const releaseInteraction = () => {
            if (!interacting.current) return;
            window.clearTimeout(interactionRelease.current);
            interactionRelease.current = window.setTimeout(() => {
                interacting.current = false;
            }, 80);
        };
        window.addEventListener("pointerup", releaseInteraction);
        window.addEventListener("pointercancel", releaseInteraction);
        return () => {
            window.removeEventListener("pointerup", releaseInteraction);
            window.removeEventListener("pointercancel", releaseInteraction);
            window.clearTimeout(interactionRelease.current);
        };
    }, []);

    useEffect(() => {
        if (!isEditing) return;
        const handleOutside = (event: Event) => {
            if (event.type === "focusin") {
                if (!blurredDuringPress.current || !(event.target instanceof Element)) return;
                blurredDuringPress.current = false;
            }
            if (!containerRef.current?.contains(event.target as Node)) {
                closeDropdown();
                if (event.type === "pointerdown") inputRef.current?.blur();
            }
        };
        document.addEventListener("pointerdown", handleOutside, true);
        // Touch scrolling can blur the input before focus moves to a different field.
        document.addEventListener("focusin", handleOutside);
        return () => {
            blurredDuringPress.current = false;
            document.removeEventListener("pointerdown", handleOutside, true);
            document.removeEventListener("focusin", handleOutside);
        };
    }, [isEditing]);

    if (disabled && isOpen) closeDropdown();

    const filteredItems = useMemo(() => {
        if (!query) return items;
        const matches = items.filter((item) =>
            filter
                ? filter(item, query)
                : getItemLabel(item).toLowerCase().includes(query.toLowerCase())
        );
        if (!getMatchRank) return matches;
        return matches
            .map((item) => ({ item, rank: getMatchRank(item, query) }))
            .sort((a, b) => a.rank - b.rank)
            .map(({ item }) => item);
    }, [items, query, filter, getItemLabel, getMatchRank]);

    const showError = !isLoading && !!loadError;
    const isDropdownVisible = isEditing &&
        (!hideEmptyDropdown || isLoading || showError || !!manualEntry || filteredItems.length > 0);
    const visibleItemCount = isLoading || showError ? 0 : filteredItems.length;
    const optionCount = visibleItemCount + (manualEntry ? 1 : 0);
    const isListboxVisible = isDropdownVisible && (isLoading || optionCount > 0);
    const highlightedItemIndex = highlight !== null && highlight !== MANUAL_ENTRY_HIGHLIGHT && visibleItemCount > 0
        ? filteredItems.findIndex((item) => getItemKey(item) === highlight)
        : -1;
    const activeIndex = highlight === MANUAL_ENTRY_HIGHLIGHT ? (manualEntry ? visibleItemCount : -1)
        : highlightedItemIndex >= 0 ? highlightedItemIndex
        : !isFreeText && query && visibleItemCount > 0 ? 0
        : -1;
    const toggleActionLabel = isDropdownVisible ? "목록 닫기" : "목록 열기";
    const selectedIndex = isDropdownVisible && !isFreeText && !query && value !== null && visibleItemCount > 0
        ? filteredItems.findIndex((item) => getItemKey(item) === getItemKey(value))
        : -1;

    useEffect(() => {
        if (!isDropdownVisible) return;
        const viewport = window.visualViewport;
        let settleTimer: number | undefined;

        const roomForOptions = () => {
            const visibleBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
            const manualEntryHeight = manualEntryRef.current?.getBoundingClientRect().height ?? 0;
            return visibleBottom - (inputRef.current?.getBoundingClientRect().bottom ?? 0) - manualEntryHeight - 2;
        };
        const resizeOptions = (room: number) => setOptionsMaxHeight(Math.max(132, Math.min(200, room)));
        const fit = () => {
            const room = roomForOptions();
            resizeOptions(room);
            window.clearTimeout(settleTimer);
            if (room < 150) {
                containerRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
                settleTimer = window.setTimeout(() => resizeOptions(roomForOptions()), 420);
            }
        };

        fit();
        viewport?.addEventListener("resize", fit);
        return () => {
            viewport?.removeEventListener("resize", fit);
            window.clearTimeout(settleTimer);
        };
    }, [isDropdownVisible]);

    useEffect(() => {
        const options = optionsRef.current;
        const selected = options?.children.item(selectedIndex);
        if (options && selected instanceof HTMLElement) revealOption(options, selected);
    }, [selectedIndex, optionsMaxHeight]);

    useEffect(() => {
        const options = optionsRef.current;
        const previous = previousHighlightedItem.current;
        if (isLoading && isListboxVisible && options && previous && previous.key === highlight) {
            // The empty listbox can lose its scroll position even if this item returns at the same index.
            previousHighlightedItem.current = { ...previous, wasLoading: true };
            return;
        }

        if (!isListboxVisible || !options || highlightedItemIndex < 0 || highlight === null || highlight === MANUAL_ENTRY_HIGHLIGHT) {
            previousHighlightedItem.current = null;
            return;
        }

        previousHighlightedItem.current = { key: highlight, index: highlightedItemIndex, wasLoading: false };
        if (previous?.key !== highlight || (!previous.wasLoading && previous.index === highlightedItemIndex)) return;

        const option = options.children.item(highlightedItemIndex);
        if (option instanceof HTMLElement) revealOption(options, option);
    }, [highlight, highlightedItemIndex, isListboxVisible, isLoading]);

    const handleSelect = (item: T) => {
        if (disabled) return;
        onInputValueChange?.(getItemLabel(item));
        onChange(item);
        leaveDropdown();
    };

    const handleClear = () => {
        if (disabled) return;
        onInputValueChange?.("");
        onChange(null);
        leaveDropdown();
    };

    const handleManualEntry = () => {
        if (disabled || !manualEntry) return;
        if (isFreeText) {
            closeDropdown();
        } else {
            leaveDropdown();
        }
        setTimeout(() => manualEntry.onSelect(currentInputValue), 100);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const fromInput = e.target === inputRef.current;
        if (disabled || (fromInput && (e.nativeEvent.isComposing || e.keyCode === 229))) return;
        if (
            e.key === "Escape" &&
            (fromInput ? isEditing : isDropdownVisible) &&
            e.currentTarget.contains(e.target as Node)
        ) {
            e.preventDefault();
            leaveDropdown();
            return;
        }
        if (!fromInput || !isDropdownVisible) return;

        if ((e.key === "ArrowDown" || e.key === "ArrowUp") && optionCount > 0) {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            const start = activeIndex < 0 && step < 0 ? 0 : activeIndex;
            const nextIndex = (start + step + optionCount) % optionCount;
            setHighlight(nextIndex === visibleItemCount
                ? MANUAL_ENTRY_HIGHLIGHT
                : getItemKey(filteredItems[nextIndex]));
            const options = optionsRef.current;
            const nextOption = options?.children.item(nextIndex);
            if (options && nextOption instanceof HTMLElement) revealOption(options, nextOption);
        } else if (e.key === "Enter") {
            const hasActiveItem = activeIndex >= 0 && activeIndex < visibleItemCount;
            const hasActiveManualEntry = manualEntry && activeIndex === visibleItemCount;
            const useFreeTextManualEntry =
                isFreeText && manualEntry && !isLoading && !showError && filteredItems.length === 0 && query;
            if (!isFreeText || hasActiveItem || hasActiveManualEntry || useFreeTextManualEntry) e.preventDefault();
            if (hasActiveItem) {
                handleSelect(filteredItems[activeIndex]);
            } else if (hasActiveManualEntry || useFreeTextManualEntry) {
                handleManualEntry();
            }
        }
    };

    const sub = (suffix: string) => `${dataComponent}_${suffix}`;
    const inputDc = sub("input");
    const toggleDc = sub("toggle");
    const dropdownDc = sub("dropdown");
    const addBtnDc = sub("add-button");
    const clearBtnDc = sub("clear");
    const resolvedInputId = inputId ?? name;
    const slotMessage: SlotMessage | null =
        message ?? (helperText ? { text: helperText, tone: error ? "err" : "muted" } : null);
    const hasLabelRow = Boolean(label) || slotMessage !== null;
    // Several autocompletes can share a `name`, so the slot needs an id of its own.
    const slotId = useId();
    const optionsId = `${slotId}-options`;
    const optionId = (index: number) => `${optionsId}-${index + 1}`;
    const manualEntryId = `${optionsId}-manual`;

    return (
        <div
            ref={containerRef}
            data-component={dataComponent}
            data-slot="autocomplete"
            data-source-component={SOURCE_COMPONENT}
            data-testid={dataComponent}
            data-disabled={disabled ? "true" : undefined}
            className={cn("scroll-mt-4 space-y-2", className)}
            onKeyDown={handleKeyDown}
            onPointerDown={() => {
                window.clearTimeout(interactionRelease.current);
                interacting.current = true;
            }}
            onBlur={(event) => {
                if (event.currentTarget.contains(event.relatedTarget)) return;
                if (interacting.current) {
                    blurredDuringPress.current = true;
                    return;
                }
                closeDropdown();
            }}
        >
            {hasLabelRow && (
                <FieldLabelRow
                    data-component={dataComponent}
                    htmlFor={resolvedInputId}
                    label={label}
                    required={Boolean(required)}
                    message={slotMessage}
                    messageId={slotId}
                />
            )}
            <div data-component={sub("control")} className="relative">
                <Input
                    id={resolvedInputId}
                    ref={inputRef}
                    type="text"
                    role="combobox"
                    aria-expanded={isListboxVisible}
                    aria-controls={isListboxVisible ? optionsId : undefined}
                    aria-autocomplete="list"
                    aria-activedescendant={isListboxVisible && activeIndex >= 0
                        ? activeIndex === visibleItemCount ? manualEntryId : optionId(activeIndex)
                        : undefined}
                    autoComplete="off"
                    value={displayInputValue}
                    onChange={(e) => {
                        const next = e.target.value;
                        if (!isFreeText) {
                            setSearchQuery(next);
                            if (optionsRef.current) optionsRef.current.scrollTop = 0;
                        }
                        onInputValueChange?.(next);
                        setHighlight(null);
                        openDropdown();
                    }}
                    onClick={openDropdown}
                    onFocus={openDropdown}
                    placeholder={isEditing && !isFreeText && hasSelection ? selectedLabel : placeholder}
                    disabled={disabled}
                    aria-busy={ariaBusy}
                    aria-describedby={hasLabelRow ? slotId : ariaDescribedBy}
                    aria-invalid={error ? true : undefined}
                    data-component={inputDc}
                    data-slot="autocomplete-input"
                    data-state={isDropdownVisible ? "open" : "closed"}
                    className={cn(
                        "h-[44px] pr-24 data-[state=open]:!rounded-b-none data-[state=open]:!shadow-none",
                        !error &&
                            "data-[state=open]:!border-input data-[state=open]:focus:!border-input data-[state=open]:focus-visible:!border-input",
                        error && "border-destructive"
                    )}
                />
                <div
                    data-component={sub("actions")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1"
                >
                    {hasSelection && !isLoading && !disabled && (
                        <button
                            type="button"
                            onClick={handleClear}
                            className="relative flex h-8 w-8 items-center justify-center rounded-2xl after:absolute after:-inset-1.5 after:content-['']"
                            aria-label="선택 해제"
                            data-component={clearBtnDc}
                        >
                            <X className="h-3.5 w-3.5 text-muted-foreground hover:text-foreground" />
                        </button>
                    )}
                    {isLoading && (
                        <LoadingState data-component={sub("actions_loading")} inline label={`${loadingSubject} 목록을 불러오는 중`} size="sm" />
                    )}
                    {!isLoading && !disabled && (
                        <button
                            type="button"
                            onClick={() => {
                                if (isDropdownVisible) {
                                    leaveDropdown();
                                } else {
                                    inputRef.current?.focus();
                                    openDropdown();
                                }
                            }}
                            className="relative flex h-8 w-8 items-center justify-center rounded-2xl after:absolute after:-inset-1.5 after:content-[''] text-v3-primary transition-colors hover:text-v3-primary/80 disabled:cursor-not-allowed disabled:opacity-40"
                            aria-label={toggleActionLabel}
                            title={toggleActionLabel}
                            data-component={toggleDc}
                            data-slot="autocomplete-toggle"
                        >
                            <ChevronDown className={cn("h-3.5 w-3.5", isDropdownVisible && "rotate-180")} aria-hidden="true" />
                        </button>
                    )}
                </div>

                {isDropdownVisible && (
                    <div
                        data-component={dropdownDc}
                        data-slot="autocomplete-dropdown"
                        data-testid={dropdownDc}
                        data-state="open"
                        className="absolute top-full left-0 right-0 z-50 overflow-hidden rounded-2xl !rounded-t-none border !border-v3-border bg-white shadow-[0_4px_16px_rgba(0,0,0,0.06)] animate-in fade-in-0 zoom-in-95"
                        onMouseDown={(event) => event.preventDefault()}
                    >
                        {isLoading ? (
                            <LoadingState data-component={sub("loading")} label={`${loadingSubject} 목록을 불러오는 중`} size="sm" className="py-6" />
                        ) : loadError ? (
                            <div data-component={sub("error")} className="flex flex-col items-center gap-2 py-4 text-sm text-muted-foreground">
                                {loadError.message}
                                {loadError.onRetry && (
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        data-component={sub("retry")}
                                        onClick={loadError.onRetry}
                                    >
                                        다시 시도
                                    </Button>
                                )}
                            </div>
                        ) : filteredItems.length === 0 ? (
                            <div data-component={sub("empty")} className="py-6 text-center text-sm text-muted-foreground">
                                {emptyMessage ?? "결과 없음"}
                            </div>
                        ) : null}
                        {isListboxVisible && <div
                            ref={optionsRef}
                            id={optionsId}
                            role="listbox"
                            aria-label="검색 결과"
                            aria-busy={isLoading || undefined}
                            aria-owns={manualEntry ? manualEntryId : undefined}
                            data-component={sub("options")}
                            className="relative overflow-y-auto"
                            style={{ maxHeight: optionsMaxHeight }}
                        >
                            {visibleItemCount > 0 && filteredItems.map((item, index) => {
                                const itemKey = getItemKey(item);
                                const selected =
                                    value != null &&
                                    getItemKey(value) === itemKey;
                                const highlighted = activeIndex === index;
                                const ctx = { highlighted, selected };
                                const meta = getItemMeta?.(item, ctx);
                                const headerExtra = getItemHeaderExtra?.(item, ctx);
                                return (
                                    <div
                                        key={itemKey}
                                        id={optionId(index)}
                                        role="option"
                                        aria-selected={selected}
                                        data-component={sub(`option-${index + 1}`)}
                                        onClick={(e) => {
                                            e.preventDefault();
                                            handleSelect(item);
                                        }}
                                        onPointerMove={(event) => {
                                            if (event.pointerType === "mouse") setHighlight(itemKey);
                                        }}
                                        className={cn(
                                            "flex flex-col items-start px-3 py-2 cursor-pointer transition-colors",
                                            highlighted && ACTIVE_ROW_CLASS,
                                            selected && !highlighted && "bg-v3-primary/10"
                                        )}
                                    >
                                        <div
                                            data-component={sub(`option-${index + 1}-header`)}
                                            className="flex items-center gap-2 w-full"
                                        >
                                            <Check
                                                className={cn(
                                                    "h-4 w-4 shrink-0",
                                                    selected ? "opacity-100" : "opacity-0"
                                                )}
                                            />
                                            <span
                                                data-component={sub(`option-${index + 1}-label`)}
                                                className="font-medium text-sm"
                                            >
                                                {getItemLabel(item)}
                                            </span>
                                            {headerExtra}
                                        </div>
                                        {meta != null && meta !== "" && (
                                            <div
                                                data-component={sub(`option-${index + 1}-meta`)}
                                                className="text-xs ml-6 mt-1 text-muted-foreground"
                                            >
                                                {meta}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>}

                        {manualEntry && (
                            <>
                                <div data-component={sub("manual-divider")} className="h-px bg-v3-border" />
                                <div
                                    ref={manualEntryRef}
                                    id={manualEntryId}
                                    role="option"
                                    aria-selected={false}
                                    onClick={(e) => {
                                        e.preventDefault();
                                        handleManualEntry();
                                    }}
                                    onPointerMove={(event) => {
                                        if (event.pointerType === "mouse") setHighlight(MANUAL_ENTRY_HIGHLIGHT);
                                    }}
                                    className={cn(
                                        "flex flex-col w-full py-3 px-3 cursor-pointer transition-colors",
                                        activeIndex === visibleItemCount && ACTIVE_ROW_CLASS
                                    )}
                                    data-component={addBtnDc}
                                    data-testid={addBtnDc}
                                >
                                    <div data-component={sub("manual-header")} className="flex items-center gap-2">
                                        {manualEntry.icon}
                                        <span
                                            data-component={sub("manual-label")}
                                            className="text-sm font-medium text-primary"
                                        >
                                            {manualEntry.label}
                                        </span>
                                    </div>
                                    {manualEntry.description && (
                                        <span
                                            data-component={sub("manual-description")}
                                            className="text-xs mt-1 ml-6 text-muted-foreground"
                                        >
                                            {manualEntry.description}
                                        </span>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                )}
            </div>

        </div>
    );
}
