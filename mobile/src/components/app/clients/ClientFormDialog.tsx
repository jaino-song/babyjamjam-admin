"use client";

import { normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { isSessionCutClient } from "@babyjamjam/shared/client/session-cut-display";
import type { ClientEndDateChangePreview } from "@babyjamjam/shared/types/service-record";
import { formatIsoDateInput } from "@babyjamjam/shared/utils/date-input";
import { getStartDateChangeStep, type StartDateChangeStep } from "@babyjamjam/shared/utils/start-date-change-step";
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
    findOutOfPocketPriceInfo,
    formatOutOfPocketDurationLabel,
    getUserErrorMessage,
    resolveProblemPresentation,
    isMutationFailureMessage,
    type StartDateChangeMode,
} from "@babyjamjam/shared";
import {
    normalizeApiError,
    resolveProblemMessage,
    type NormalizedApiError,
    type ProblemError,
} from "@babyjamjam/shared/errors/problem-details";
import { useCreateClient, useTerminateClient, useUpdateClient } from "@/hooks/useClients";
import { useOutOfPocketPriceInfos, useVoucherPriceInfos, useVoucherYears } from "@/hooks/useVoucherData";
import { EmployeeAutocomplete } from "./EmployeeAutocomplete";
import { EmployeeFormDialog } from "../employees/EmployeeFormDialog";
import {
    buildClientUpdatePayload,
    splitEmployeeChangeFromStartDateChange,
    CLIENT_END_DATE_CHANGED_MESSAGE,
    CLIENT_END_DATE_WITH_CAREGIVER_MESSAGE,
    END_DATE_CHANGED_PROBLEM_CODE,
    hasServicePeriodChange,
} from "./client-update-payload";
import { calendarYearsForDates, getServiceDateDurationCheck } from "./duration-mismatch";
import { holdServicePeriod, matchesStoredServiceDayCount, slideServicePeriodEnd, type HeldServicePeriod } from "./service-period-slide";
import { ClientDocumentConfirmation, ClientServicePeriodConfirmation, useClientDocumentConfirmation } from "./client-save-confirmations";
import { getDocumentConfirmationForSave } from "./contract-info-changes";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import {
    CALENDAR_CHANGED_FOR_SAVE_MESSAGE,
    VOUCHER_PRICE_CHANGED_FOR_SAVE_MESSAGE,
} from "@/hooks/calendar-save-message";
import { CalendarLoadNotice } from "@/components/app/holidays/calendar-load-notice";
import { hasTrimPricingChange, isEndDateOnlyChange, TRIM_PRICING_CHANGE_MESSAGE } from "./end-date-change";
import { useClientEndDateChange, type EndDateDecision } from "./use-client-end-date-change";
import { ClientEndDateChangeModal } from "./ClientEndDateChangeModal";
import { isConfirmedMultipleBirth } from "@/lib/service-records/baby-display";
import { ClientTerminationConfirmation } from "./ClientTerminationConfirmation";
import { hasMixedClientTerminationEdits, MIXED_TERMINATION_MESSAGE } from "./client-termination-edits";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import type { Employee } from "@/hooks/useEmployees";
import {
    Client,
    CreateClientDto,
    UpdateClientDto,
    type ServiceStatus
} from "@/lib/client/types";
import {
    getServiceStatusFormOptions,
    SERVICE_STATUS_BOOKING_HELPER,
    SERVICE_STATUS_BOOKING_REFUSAL,
} from "@/lib/client/service-status-form-options";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { useFieldMessages } from "@/hooks/use-field-messages";
import {
    focusFirstInvalidField,
    type FieldSpec,
    type SlotMessage,
    type SlotTone,
} from "@/lib/validations/field-message";
import { getErrorMessage } from "@/lib/errors/api-error-mapper";
import { isStrictIsoDate, normalizeIsoDate } from "@/lib/contracts/date-input";
import { getVoucherRepricingOpening, resolveVoucherLookupYear, resolveVoucherRepricing } from "@/lib/voucher-year";
import type { KrBusinessDayCalendar } from "@/lib/date/business-days";
import voucherOptions from "../messages/templates/json/voucher.json";

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    SelectGroup,
    SelectLabel,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TogglePill } from "@/components/app/ui/toggle-pill";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { StatusBadge } from "@/components/app/ui/status-badge";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";

interface ClientFormDialogProps {
    open: boolean;
    onClose: () => void;
    client?: Client | null; // null/undefined for create mode, Client for edit mode
    onSuccess?: (client: Client) => void; // Optional callback when client is created/updated
}

// Fields that are the price fields or that the price table is looked up by.
const PRICE_BASELINE_FREEZING_FIELDS: ReadonlySet<keyof CreateClientDto> = new Set<keyof CreateClientDto>([
    "fullPrice",
    "grant",
    "actualPrice",
    "duration",
    "type",
    "voucherClient",
    "startDate",
    "endDate",
]);

type ClientFormState = Omit<CreateClientDto, "primaryEmployeeId"> & { primaryEmployeeId: number | null };

interface ClientFormErrorState {
    message: string;
    normalized?: NormalizedApiError;
}

/** The form and the prices as they were when staff pressed save. */
interface PressedSave {
    draftSignature: string;
    voucherPriceSaveKey: string | null;
}

interface StartDateConfirmation {
    id: number;
    dto: UpdateClientDto;
    voucherPriceSaveKey: string | null;
    lock: NonNullable<NonNullable<NormalizedApiError["problem"]>["startDateLock"]>;
    /** A finalized household always has written sessions, so it goes straight to "records". */
    step: StartDateChangeStep;
}

interface StructuredErrorPresentation {
    detail: string;
    fieldId?: "name" | "phone" | "serviceStatus";
    label: string;
    pointer: string;
    summaryId: string;
}

// Format number with commas (handles comma-formatted strings too)
const CLIENT_FORM_DIALOG_BASE = "mobile_clients_form-dialog";
const CLIENT_FORM_ERROR_SUMMARY_ID = `${CLIENT_FORM_DIALOG_BASE}_error-summary`;
const MIXED_TERMINATION_MESSAGE_ID = `${CLIENT_FORM_DIALOG_BASE}_content_contract-status-field_mixed-termination`;

/** Extension a client update's 409 carries when re-laying the remaining sessions needs hand-picked dates. */
const MANUAL_SCHEDULE_REQUIRED_CODE = "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE";

const SERVICE_DAY_FIELDS = [
    { key: "allowSaturdayService", textKey: "clients.form.service-day-saturday", slot: "saturday" },
    { key: "allowSundayService", textKey: "clients.form.service-day-sunday", slot: "sunday" },
    { key: "allowHolidayService", textKey: "clients.form.service-day-holiday", slot: "holiday" },
] as const;

type ClientFormField = "name" | "birthday" | "dueDate" | "phone" | "address" | "startDate" | "endDate" | "copaymentReceivedDate";

// Top-to-bottom order of the validated fields; the first invalid one is focused on save.
const CLIENT_FORM_FIELD_ORDER: readonly ClientFormField[] = [
    "name",
    "birthday",
    "dueDate",
    "phone",
    "address",
    "startDate",
    "endDate",
    "copaymentReceivedDate",
];

const SLOT_TONE_CLASS: Record<SlotTone, string> = {
    muted: "text-v3-text-muted",
    ok: "text-v3-green",
    err: "text-v3-burgundy",
    pending: "text-v3-primary",
};

const messageIdFor = (field: string): string => `${field}-message`;

function renderFieldMessage(
    dataComponent: string,
    field: string,
    message: SlotMessage | null,
    placement: "above" | "underneath",
) {
    return (
        <span
            id={messageIdFor(field)}
            className={cn(
                "text-[0.68rem] font-bold leading-[1.2]",
                placement === "above" ? "ml-auto min-w-0 truncate text-right" : "block",
                SLOT_TONE_CLASS[message?.tone ?? "muted"],
            )}
            aria-live="polite"
            data-component={`${dataComponent}_helper`}
            data-placement={placement === "underneath" ? placement : undefined}
        >
            {message?.text}
        </span>
    );
}

interface FieldLabelRowProps {
    "data-component": string;
    htmlFor: string;
    label: string;
    required?: boolean;
    message?: SlotMessage | null;
    messagePlacement?: "above" | "underneath";
}

/**
 * Label plus the field's single message slot at its top right. The row is one
 * label line tall (h-[1lh] on the label's own type), so a message never moves
 * the input below it; one that does not fit is cut with an ellipsis.
 */
function FieldLabelRow({
    "data-component": dataComponent,
    htmlFor,
    label,
    required = false,
    message = null,
    messagePlacement = "above",
}: FieldLabelRowProps) {
    return (
        <div
            className="flex h-[1lh] min-w-0 items-center gap-2 text-sm leading-none"
            data-component={`${dataComponent}_label-row`}
        >
            <Label htmlFor={htmlFor} className="shrink-0 whitespace-nowrap">
                {label}
                {required ? <span className="text-destructive ml-1">*</span> : null}
            </Label>
            {messagePlacement === "above" ? renderFieldMessage(dataComponent, htmlFor, message, "above") : null}
        </div>
    );
}

const getKnownFieldId = (problemError: ProblemError): "name" | "phone" | "serviceStatus" | undefined => {
    if (problemError.location !== undefined && problemError.location !== "body") {
        return undefined;
    }
    if (problemError.pointer === "/name") return "name";
    if (problemError.pointer === "/phone") return "phone";
    if (problemError.pointer === "/serviceStatus") return "serviceStatus";
    return undefined;
};

const PRICE_FIELDS = ["fullPrice", "grant", "actualPrice"] as const;
const PRICE_LOAD_FAILED_MESSAGE = "요금 정보를 불러오지 못했어요";
const priceDigits = (value: string | null | undefined): string => (value ?? "").replace(/\D/g, "");

const formatPrice = (price: number | string): string => {
    if (!price && price !== 0) return "";
    // Remove existing commas before parsing
    const cleaned = typeof price === "string" ? price.replace(/,/g, "") : String(price);
    const num = parseInt(cleaned, 10);
    if (isNaN(num)) return "";
    return num.toLocaleString("ko-KR");
};

// Parse price string to raw number string (removes commas)
const parsePrice = (value: string | null | undefined): string => {
    if (!value) return "";
    return value.replace(/,/g, "");
};

// Format ISO date string to yyyy-MM-dd for HTML date input
const formatDateForInput = (dateString: string | null | undefined): string => {
    if (!dateString) return "";
    // Handle ISO format (e.g., "2025-12-26T00:00:00.000Z")
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return "";
    return date.toISOString().split("T")[0];
};

// A null result means the calculation reached a year the calendar cannot cover.
function calculateEndDate(
    calendar: KrBusinessDayCalendar,
    startDate: string,
    days: number,
    slide?: () => ReturnType<typeof slideServicePeriodEnd>,
): { endDate: string; days: number } | null {
    try {
        return slide?.() ?? { endDate: calendar.calcEndDateBusinessDays(startDate, days), days };
    } catch {
        return null;
    }
}

type EndDateCalculation = "start" | "duration" | "service-days";

export function ClientFormDialog({ open, onClose, client, onSuccess }: ClientFormDialogProps) {
    const locale = useLocale();
    const isEditMode = !!client;
    const isCut = client != null && isSessionCutClient(client);

    // Read pre-filled name from Zustand store (when opened from ClientAutocomplete)
    const prefillName = useClientDialogStore((state) => state.prefillName);
    const clearPrefillName = useClientDialogStore((state) => state.clearPrefillName);

    const [pendingDurationConfirmation, setPendingDurationConfirmation] = useState<string | null>(null);
    const {
        pending: pendingDocumentConfirmation,
        shown: shownDocumentConfirmation,
        setPending: setPendingDocumentConfirmation,
    } = useClientDocumentConfirmation();
    const [isRefreshingCalendar, setIsRefreshingCalendar] = useState(false);
    const [calendarSaveFailed, setCalendarSaveFailed] = useState(false);
    const [calendarSaveMessage, setCalendarSaveMessage] = useState<string | null>(null);
    const [endDateUnsupported, setEndDateUnsupported] = useState(false);
    // Each request has its own identity so a save-time refresh cannot overwrite a newer edit.
    const autoEndDateRef = useRef<{ pending: true; reason: EndDateCalculation } | { pending: false } | null>(null);
    const heldServicePeriodRef = useRef<HeldServicePeriod | null>(null);
    const autoDayCountRef = useRef<number | null>(null);
    const submissionInFlightRef = useRef(false);
    const [startDateConfirmation, setStartDateConfirmation] = useState<StartDateConfirmation | null>(null);
    const [isRetryingStartDate, setIsRetryingStartDate] = useState(false);
    const startDateRetryInFlightRef = useRef(false);

    const createClient = useCreateClient();
    const updateClient = useUpdateClient();
    const terminateClient = useTerminateClient();
    const { pending, isChecking, request, takeDecision, dismiss, markStale } = useClientEndDateChange();

    // Form state - use extended type to allow null for primaryEmployeeId during form editing
    const [formData, setFormData] = useState<ClientFormState>({
        name: "",
        birthday: "",
        dueDate: "",
        address: "",
        phone: "",
        primaryEmployeeId: null, // null means "not selected yet"
        secondaryEmployeeId: null,
        type: "",
        duration: null,
        fullPrice: "",
        grant: "",
        actualPrice: "",
        startDate: "",
        endDate: "",
        copaymentReceivedDate: "",
        careCenter: false,
        voucherClient: false,
        breastPump: false,
        allowSaturdayService: false,
        allowSundayService: false,
        allowHolidayService: false,
        serviceStatus: "pre_booking",
    });
    const [terminationDraft, setTerminationDraft] = useState<ClientFormState | null>(null);
    const [mixedTerminationDraft, setMixedTerminationDraft] = useState<ClientFormState | null>(null);
    const startsTermination = !!client && client.serviceStatus !== "terminated" && formData.serviceStatus === "terminated";
    const terminationConfirmationOpen = open && startsTermination && terminationDraft === formData;
    const showMixedTermination = startsTermination && mixedTerminationDraft === formData;
    // Turns on the first time staff touch a price field or anything the price table is looked up by,
    // and stays on until the dialog reopens. While it is off, a price-table fill is still the form
    // catching up with its own table on open; once on, the price baseline stays what was stored.
    const priceBaselineFrozenRef = useRef(false);
    // Until staff touch a price or its drivers, the table can fill in the opening amounts during save.
    const { fullPrice, grant, actualPrice, ...draftWithoutPrices } = formData;
    const draftSignature = JSON.stringify(!isEditMode || priceBaselineFrozenRef.current ? formData : draftWithoutPrices);
    const liveDraftSignatureRef = useRef<string | null>(null);
    const documentEndDateDecisionRef = useRef<(EndDateDecision & PressedSave) | undefined>(undefined);
    const endDateDecisionSaveRef = useRef<PressedSave | null>(null);
    useLayoutEffect(() => {
        liveDraftSignatureRef.current = draftSignature;
    }, [draftSignature]);

    const {
        calendar,
        ready: calendarReady,
        error: calendarError,
        retry: retryCalendar,
        refreshForSave,
    } = useBusinessDayCalendar({ extraYears: calendarYearsForDates(formData.startDate, formData.endDate) });

    const { startDate, duration, allowSaturdayService, allowSundayService, allowHolidayService } = formData;
    const serviceDays = useMemo(() => ({
        saturday: allowSaturdayService ?? false,
        sunday: allowSundayService ?? false,
        holiday: allowHolidayService ?? false,
    }), [allowSaturdayService, allowSundayService, allowHolidayService]);

    const fieldSpecs: Record<ClientFormField, FieldSpec> = {
        name: { kind: "text", label: t(locale, "clients.form.name"), required: true },
        birthday: { kind: "birthday", label: t(locale, "clients.form.birthday"), required: true },
        dueDate: { kind: "date", label: t(locale, "clients.form.due-date") },
        // 수정 모드에서 저장된 번호를 그대로 둔 동안은 유선 번호도 통과해요. 바꾸는 순간부터 휴대전화 번호만 받아요.
        phone: {
            kind: "phone",
            label: t(locale, "clients.form.phone"),
            required: true,
            mobileOnly: true,
            acceptedPhone: isEditMode ? client?.phone : null,
        },
        address: { kind: "text", label: t(locale, "clients.form.address"), required: true },
        startDate: { kind: "date", label: t(locale, "clients.form.start-date") },
        endDate: {
            kind: "date",
            label: t(locale, "clients.form.end-date"),
            dateRange: { notBefore: formData.startDate ?? "" },
        },
        copaymentReceivedDate: { kind: "date", label: t(locale, "clients.form.copayment-received-date") },
    };
    const fieldMessages = useFieldMessages<ClientFormField>({
        values: {
            name: formData.name,
            birthday: formData.birthday ?? "",
            dueDate: formData.dueDate ?? "",
            phone: formData.phone ?? "",
            address: formData.address ?? "",
            startDate: formData.startDate ?? "",
            endDate: formData.endDate ?? "",
            copaymentReceivedDate: formData.copaymentReceivedDate ?? "",
        },
        specs: fieldSpecs,
        locale,
    });
    const { reset: resetFieldMessages } = fieldMessages;

    const [errorState, setErrorState] = useState<ClientFormErrorState | null>(null);
    const [hasUnknownMutationOutcome, setHasUnknownMutationOutcome] = useState(false);
    const contentRef = useRef<HTMLDivElement>(null);
    const formSessionRef = useRef<{ open: boolean; clientId: number | null }>({ open: false, clientId: null });
    const [initializedFormSession, setInitializedFormSession] = useState<typeof formSessionRef.current | null>(null);
    useLayoutEffect(() => () => { formSessionRef.current.open = false; }, [open, client?.id]);
    const errorSummaryRef = useRef<HTMLDivElement>(null);

    // State for EmployeeFormDialog
    const [isEmployeeDialogOpen, setIsEmployeeDialogOpen] = useState(false);
    const [employeeDialogTarget, setEmployeeDialogTarget] = useState<"primary" | "secondary" | null>(null);

    // Track if prices were manually edited
    const [pricesManuallyEdited, setPricesManuallyEdited] = useState(false);
    const [hasTypedAmounts, setHasTypedAmounts] = useState(false);
    const hasTouchedVoucherPricingRef = useRef(false);

    // The form as it was opened on the client. An edit sends only what differs from it, so a field
    // the backend changed meanwhile (the end date, on a session delay) is not written back.
    const formDataBaselineRef = useRef<ClientFormState | null>(null);
    // The prices the form filled in from its price table before anything was touched. Not part of the
    // baseline: that keeps the stored prices, so a price filled in after a touch is compared to them.
    const openingTablePricesRef = useRef<Pick<ClientFormState, "fullPrice" | "grant" | "actualPrice"> | null>(null);

    const { data: voucherYears = [] } = useVoucherYears();
    const yearOptions = { availableYears: voucherYears, currentYear: new Date().getFullYear() };
    const voucherYear = resolveVoucherLookupYear({
        ...yearOptions,
        startDate: isCut ? normalizeIsoDate(client?.startDate) : formData.startDate,
        endDate: isCut ? normalizeIsoDate(client?.endDate) : formData.endDate,
    });
    const canRepriceStoredAmounts = open && isEditMode && !isCut && !hasTouchedVoucherPricingRef.current
        && initializedFormSession?.open && initializedFormSession.clientId === client?.id;
    const openingPricing = getVoucherRepricingOpening(
        canRepriceStoredAmounts ? formDataBaselineRef.current : null, formData.startDate, voucherYear, yearOptions,
    );
    // No year asks for every year's rows; they are needed only while a re-pricing is in play.
    const allYearsLookup = useVoucherPriceInfos(openingPricing?.type ?? "", openingPricing ? undefined : voucherYear);
    const voucherLookup = useVoucherPriceInfos(formData.type || "", voucherYear);
    const repricing = resolveVoucherRepricing(openingPricing, allYearsLookup, voucherLookup);
    const {
        data: voucherPriceInfos,
        isLoading: isPriceLoading,
        isPaused: isPricePaused,
        isError: isVoucherPriceError,
    } = voucherLookup;
    const repricedPrices = repricing?.prices ?? null;
    const displayedPrices = repricedPrices ?? { fullPrice, grant, actualPrice };
    const {
        data: outOfPocketPriceInfos,
        isLoading: isOutOfPocketPriceLoading,
        isPaused: isOutOfPocketPricePaused,
        isError: isOutOfPocketPriceError,
    } = useOutOfPocketPriceInfos();

    // Get available durations for the selected voucher type
    const availableDurations = useMemo(() => {
        if (!voucherPriceInfos) return [];
        // Get unique durations sorted
        const durations = [...new Set(voucherPriceInfos.map(info => Number(info.duration)))];
        return durations.sort((a, b) => a - b);
    }, [voucherPriceInfos]);

    // Get price info for selected type and duration
    const selectedPriceInfo = useMemo(() => {
        if (!formData.voucherClient) {
            return findOutOfPocketPriceInfo(outOfPocketPriceInfos, formData.duration);
        }
        if (!voucherPriceInfos || !formData.duration) return null;
        return voucherPriceInfos.find(
            info => Number(info.duration) === formData.duration
        );
    }, [formData.duration, formData.voucherClient, outOfPocketPriceInfos, voucherPriceInfos]);

    const durationOptions = useMemo(() => {
        const options = formData.voucherClient
            ? availableDurations.map((days) => ({ value: String(days), label: `${days}일` }))
            : (outOfPocketPriceInfos ?? []).map((priceInfo) => ({
                value: String(priceInfo.duration),
                label: formatOutOfPocketDurationLabel(priceInfo.duration),
            }));
        if (isCut && duration != null && !options.some(({ value }) => value === String(duration))) {
            options.push({ value: String(duration), label: `${duration}일` });
        }
        return options;
    }, [availableDurations, duration, formData.voucherClient, isCut, outOfPocketPriceInfos]);

    const canAutoFillVoucherPrices = !isCut && !pricesManuallyEdited
        && formData.voucherClient && Boolean(formData.type && formData.duration);
    const isPriceLookupPending = isPriceLoading || (isPricePaused && !voucherPriceInfos);
    const savesTablePrices = canAutoFillVoucherPrices && (!isEditMode || priceBaselineFrozenRef.current);
    const isAutoFillPending = repricing?.pending || (savesTablePrices && isPriceLookupPending);
    const arePriceInputsLocked = formData.voucherClient
        ? isAutoFillPending || !formData.type || !formData.duration || isPriceLoading
        : !formData.duration || isOutOfPocketPriceLoading || isOutOfPocketPriceError;
    // A locked full price still shows what a save will send: with no duration chosen, or after a failed lookup.
    const isFullPriceLookupPending = formData.voucherClient
        ? isAutoFillPending || isPriceLookupPending
        : isOutOfPocketPriceLoading || (isOutOfPocketPricePaused && !outOfPocketPriceInfos);
    const hasFullPriceLookupFailed = formData.voucherClient
        ? Boolean(formData.type) && isVoucherPriceError
        : isOutOfPocketPriceError;
    const isFullPriceBlank = !isCut && arePriceInputsLocked
        && (isFullPriceLookupPending || (Boolean(formData.duration) && !hasFullPriceLookupFailed));

    const shouldClearVoucherPrices = canAutoFillVoucherPrices && !isPriceLookupPending && !selectedPriceInfo;
    const voucherPriceSaveKey = repricing
        ? JSON.stringify([voucherYear, repricing])
        : savesTablePrices
            ? JSON.stringify([voucherYear, formData.type, formData.duration, isAutoFillPending, selectedPriceInfo])
            : null;
    // An awaited calendar check or start-date confirmation can outlive the lookup it used.
    const latestVoucherPriceSaveKey = useRef(voucherPriceSaveKey);
    useLayoutEffect(() => {
        latestVoucherPriceSaveKey.current = voucherPriceSaveKey;
    }, [voucherPriceSaveKey]);
    // A save dropped because its prices changed says so where a changed calendar does.
    const announcePriceChange = (...pressedKeys: (string | null)[]): boolean => {
        if (pressedKeys.every((key) => key === latestVoucherPriceSaveKey.current)) return false;
        setCalendarSaveMessage(VOUCHER_PRICE_CHANGED_FOR_SAVE_MESSAGE);
        setPendingDurationConfirmation(null);
        setPendingDocumentConfirmation(null);
        return true;
    };

    // Auto-fill prices when type and duration are selected (only if not manually edited)
    useEffect(() => {
        if (!initializedFormSession?.open || initializedFormSession !== formSessionRef.current) return;
        if (open && !isCut && !pricesManuallyEdited && (selectedPriceInfo || shouldClearVoucherPrices)) {
            let active = true;
            queueMicrotask(() => {
                if (!active) return;
                setFormData(prev => {
                    const next = !selectedPriceInfo
                        ? { ...prev, fullPrice: "", grant: "", actualPrice: "" }
                        : prev.voucherClient
                        ? {
                            ...prev,
                            fullPrice: parsePrice(selectedPriceInfo.fullPrice),
                            grant: "grant" in selectedPriceInfo ? parsePrice(selectedPriceInfo.grant) : prev.grant,
                            actualPrice: "actualPrice" in selectedPriceInfo ? parsePrice(selectedPriceInfo.actualPrice) : prev.actualPrice,
                        }
                        : {
                            ...prev,
                            fullPrice: parsePrice(selectedPriceInfo.fullPrice),
                            grant: "0",
                            actualPrice: parsePrice(selectedPriceInfo.fullPrice),
                        };
                    // Until staff touch a price field or a price driver, this fill is the form catching
                    // up with its own price table, not an edit: the saved client is not being re-priced.
                    // Remember it apart from the baseline, which keeps the STORED prices; see handleSubmit.
                    if (isEditMode && !priceBaselineFrozenRef.current) {
                        openingTablePricesRef.current = {
                            fullPrice: next.fullPrice,
                            grant: next.grant,
                            actualPrice: next.actualPrice,
                        };
                    }
                    return next;
                });
            });
            return () => { active = false; };
        }
    }, [open, initializedFormSession, isCut, isEditMode, selectedPriceInfo, pricesManuallyEdited, shouldClearVoucherPrices]);

    const requestEndDateCalculation = (reason: EndDateCalculation) => {
        if (isEditMode && reason === "duration") {
            heldServicePeriodRef.current = null;
            autoDayCountRef.current = null;
        }
        const previous = autoEndDateRef.current;
        const pendingDuration = previous?.pending && previous.reason === "duration";
        autoEndDateRef.current = { pending: true, reason: pendingDuration && reason === "start" ? "duration" : reason };
        setEndDateUnsupported(false);
    };

    // Reset duration when type changes
    const handleTypeChange = (newType: string) => {
        if (isCut) return;
        hasTouchedVoucherPricingRef.current = true;
        priceBaselineFrozenRef.current = true;
        if (duration != null) requestEndDateCalculation("duration");
        setFormData(prev => ({
            ...prev,
            type: newType,
            duration: null, // Reset duration when type changes
            // Only reset prices if not manually edited
            ...(pricesManuallyEdited ? {} : {
                fullPrice: "",
                grant: "",
                actualPrice: "",
            }),
        }));
    };

    const handleVoucherClientChange = (voucherClient: boolean) => {
        if (isCut) return;
        hasTouchedVoucherPricingRef.current = true;
        priceBaselineFrozenRef.current = true;
        if (duration != null) requestEndDateCalculation("duration");
        setPricesManuallyEdited(false);
        setHasTypedAmounts(false);
        setFormData(prev => ({
            ...prev,
            voucherClient,
            type: "",
            duration: null,
            fullPrice: "",
            grant: "",
            actualPrice: "",
        }));
    };

    // Reset form when dialog opens/closes or client changes
    useEffect(() => {
        if (!open) {
            formSessionRef.current.open = false;
            dismiss();
            autoEndDateRef.current = null;
            queueMicrotask(() => {
                setPendingDurationConfirmation(null);
                setPendingDocumentConfirmation(null);
                setStartDateConfirmation(null);
                setTerminationDraft(null);
                setMixedTerminationDraft(null);
            });
            return;
        }
        const sessionClientId = client?.id ?? null;
        if (formSessionRef.current.open && formSessionRef.current.clientId === sessionClientId) return;
        const session = { open: true, clientId: sessionClientId };
        formSessionRef.current = session;
        autoEndDateRef.current = null;
        if (!open) {
            return;
        }

        const nextFormData = client
            ? {
                name: client.name,
                birthday: normalizeBirthdayIsoDate(client.birthday) ?? client.birthday ?? "",
                dueDate: formatDateForInput(client.dueDate),
                address: client.address || "",
                phone: client.phone || "",
                primaryEmployeeId: client.primaryEmployee?.id ?? null,
                secondaryEmployeeId: client.secondaryEmployee?.id ?? null,
                type: client.type || "",
                duration: client.duration,
                fullPrice: client.fullPrice || "",
                grant: client.grant || "",
                actualPrice: client.actualPrice || "",
                startDate: formatDateForInput(client.startDate),
                endDate: formatDateForInput(client.endDate),
                copaymentReceivedDate: client.copaymentReceivedDate ?? "",
                careCenter: client.careCenter,
                voucherClient: client.voucherClient,
                breastPump: client.breastPump,
                allowSaturdayService: client.allowSaturdayService ?? false,
                allowSundayService: client.allowSundayService ?? false,
                allowHolidayService: client.allowHolidayService ?? false,
                serviceStatus: client.serviceStatus || "pre_booking",
            }
            : {
                name: prefillName || "",
                birthday: "",
                dueDate: "",
                address: "",
                phone: "",
                primaryEmployeeId: null,
                secondaryEmployeeId: null,
                type: "",
                duration: null,
                fullPrice: "",
                grant: "",
                actualPrice: "",
                startDate: "",
                endDate: "",
                copaymentReceivedDate: "",
                careCenter: false,
                voucherClient: false,
                breastPump: false,
                allowSaturdayService: false,
                allowSundayService: false,
                allowHolidayService: false,
                serviceStatus: "pre_booking" as const,
            };
        const nextPricesManuallyEdited = client
            ? Boolean(client.fullPrice || client.grant || client.actualPrice)
            : false;

        queueMicrotask(() => {
            if (!session.open || session !== formSessionRef.current) return;
            heldServicePeriodRef.current = holdServicePeriod(nextFormData.startDate, nextFormData.endDate, {
                saturday: nextFormData.allowSaturdayService,
                sunday: nextFormData.allowSundayService,
                holiday: nextFormData.allowHolidayService,
            });
            autoDayCountRef.current = null;
            formDataBaselineRef.current = nextFormData;
            priceBaselineFrozenRef.current = false;
            hasTouchedVoucherPricingRef.current = false;
            openingTablePricesRef.current = null;
            setPricesManuallyEdited(nextPricesManuallyEdited);
            setHasTypedAmounts(false);
            setFormData(nextFormData);
            setInitializedFormSession(session);
            if (!client) {
                clearPrefillName();
            }
            resetFieldMessages();
            setErrorState(null);
            setPendingDurationConfirmation(null);
            setPendingDocumentConfirmation(null);
            setCalendarSaveFailed(false);
            setCalendarSaveMessage(null);
            setEndDateUnsupported(false);
            setStartDateConfirmation(null);
            setTerminationDraft(null);
            setMixedTerminationDraft(null);
            setHasUnknownMutationOutcome(false);
            dismiss();
        });
    }, [open, client, prefillName, clearPrefillName, resetFieldMessages, setPendingDocumentConfirmation, dismiss]);

    useEffect(() => {
        const request = autoEndDateRef.current;
        if (!open || !request?.pending) return;
        const canCalculate = Boolean(duration && startDate && isStrictIsoDate(startDate));
        if (canCalculate && !calendarReady) return;

        let active = true;
        queueMicrotask(() => {
            if (!active || autoEndDateRef.current !== request) return;
            let next: ReturnType<typeof calculateEndDate> = null;
            if (duration && startDate && canCalculate) {
                const serviceCalendar = calendar.withServiceDays(serviceDays);
                const held = heldServicePeriodRef.current;
                const slide = isEditMode && request.reason === "start" && held
                    ? () => slideServicePeriodEnd({
                        heldCalendar: calendar.withServiceDays(held.serviceDays),
                        calendar: serviceCalendar,
                        held,
                        nextStartDate: startDate,
                    })
                    : undefined;
                const days = isEditMode && request.reason === "service-days" ? autoDayCountRef.current ?? duration : duration;
                next = calculateEndDate(serviceCalendar, startDate, days, slide);
                const nextHeld = holdServicePeriod(startDate, next?.endDate ?? "", serviceDays);
                if (nextHeld) {
                    heldServicePeriodRef.current = nextHeld;
                    autoDayCountRef.current = next?.days ?? null;
                }
            }
            autoEndDateRef.current = next?.endDate ? { pending: false } : null;
            setEndDateUnsupported(canCalculate && next === null);
            setFormData(previous => ({ ...previous, endDate: next?.endDate ?? "" }));
        });
        return () => { active = false; };
    }, [open, startDate, duration, calendar, calendarReady, serviceDays, isEditMode]);

    const handleChange = (field: keyof CreateClientDto, value: unknown) => {
        if (PRICE_BASELINE_FREEZING_FIELDS.has(field)) {
            priceBaselineFrozenRef.current = true;
            if (field !== "startDate" && field !== "endDate") hasTouchedVoucherPricingRef.current = true;
        }
        if (field === "endDate") {
            autoEndDateRef.current = null;
            autoDayCountRef.current = null;
            const held = holdServicePeriod(startDate ?? "", String(value ?? ""), serviceDays);
            if (held) heldServicePeriodRef.current = held;
            setEndDateUnsupported(false);
        } else if (formData[field] !== value) {
            if (field === "startDate") requestEndDateCalculation("start");
            else if (field === "duration") requestEndDateCalculation("duration");
            else {
                const auto = autoEndDateRef.current;
                if (auto && SERVICE_DAY_FIELDS.some(({ key }) => key === field)) {
                    requestEndDateCalculation(auto.pending ? auto.reason : "service-days");
                }
            }
        }
        setFormData(prev => ({ ...prev, [field]: value }));
    };

    // Handle manual price changes
    const handlePriceChange = (field: "fullPrice" | "grant" | "actualPrice", value: string) => {
        if (isCut) return;
        setPricesManuallyEdited(true);
        setHasTypedAmounts(true);
        hasTouchedVoucherPricingRef.current = true;
        priceBaselineFrozenRef.current = true;
        setFormData(prev => ({ ...prev, ...repricedPrices, [field]: value }));
    };

    const setErrorAndScroll = (errorMessage: string, normalized?: NormalizedApiError) => {
        setErrorState({
            message: normalized?.message ?? getUserErrorMessage(errorMessage),
            normalized,
        });
        if (normalized?.outcome === "UNKNOWN") {
            setHasUnknownMutationOutcome(true);
        }
    };

    const handleMutationError = async (
        error: unknown,
        endDateGuardSent: boolean,
        updateDto?: UpdateClientDto,
        confirmedDocumentChanges = false,
        confirmedDurationMismatch = false,
        attemptedVoucherPriceSaveKey: string | null = null,
    ): Promise<void> => {
        const normalized = normalizeApiError(error, {
            locale: locale === "en" ? "en-US" : "ko-KR",
            operation: "mutation",
        });
        const responseData = error && typeof error === "object" && "response" in error
            ? (error.response as { data?: unknown } | undefined)?.data : error;
        const claimsProblem = responseData !== null && typeof responseData === "object"
            && ("type" in responseData || "requestId" in responseData);
        const isLegacyClientError = !normalized.verified && !claimsProblem
            && normalized.status !== undefined && normalized.status >= 400 && normalized.status < 500;
        // Only the first attempt may open confirmations. A failed retry uses normal error handling.
        const lock = normalized.problem?.startDateLock;
        if (
            updateDto && client
            && normalized.status === 409
            && normalized.problem?.code === "SERVICE_RECORD_START_DATE_LOCKED"
            && lock
            && latestVoucherPriceSaveKey.current === attemptedVoucherPriceSaveKey
        ) {
            const otherConfirmationShown = confirmedDurationMismatch || confirmedDocumentChanges;
            const step = getStartDateChangeStep(lock, client.endDate, { otherConfirmationShown });
            const retry = { id: client.id, dto: updateDto, voucherPriceSaveKey: attemptedVoucherPriceSaveKey };
            if (step === null) {
                await retryStartDateChange("CONFIRM_STARTED", retry);
                return;
            }
            setStartDateConfirmation({ ...retry, lock, step });
            return;
        }
        // The save carried the end date this form was opened with and the backend found it moved.
        if (
            endDateGuardSent
            && normalized.status === 409
            && normalized.problem?.code === END_DATE_CHANGED_PROBLEM_CODE
        ) {
            setErrorAndScroll(CLIENT_END_DATE_CHANGED_MESSAGE);
            return;
        }
        if (
            normalized.status === 409
            && normalized.problem?.code === "REQUEST_CONFLICT"
            && normalized.problem.errors?.some(({ pointer }) => pointer === "/endDateChange")
        ) {
            setErrorAndScroll(CLIENT_END_DATE_WITH_CAREGIVER_MESSAGE);
            return;
        }
        // A handover the server cannot re-lay on its own: send the admin to the schedule editor.
        if (
            normalized.status === 409
            && responseData !== null
            && typeof responseData === "object"
            && (responseData as { scheduleCode?: unknown }).scheduleCode === MANUAL_SCHEDULE_REQUIRED_CODE
        ) {
            setErrorAndScroll(t(locale, "clients.form.error-manual-schedule"));
            return;
        }
        const shouldUseNormalized = !isLegacyClientError;
        if (shouldUseNormalized) {
            setErrorAndScroll(normalized.message, normalized);
            return;
        }
        setErrorAndScroll(getErrorMessage(error, locale, "clients.form.error-save-failed"));
    };

    const retryStartDateChange = async (
        startDateChangeMode: StartDateChangeMode,
        request?: Pick<StartDateConfirmation, "id" | "dto" | "voucherPriceSaveKey">,
    ) => {
        const remembered = request ?? startDateConfirmation;
        if (!open || !remembered || remembered.id !== client?.id || startDateRetryInFlightRef.current) return;
        if (announcePriceChange(remembered.voucherPriceSaveKey)) {
            setStartDateConfirmation(null);
            return;
        }
        const session = formSessionRef.current;
        startDateRetryInFlightRef.current = true;
        setIsRetryingStartDate(true);
        try {
            const { startDateDto, employeeDto } = splitEmployeeChangeFromStartDateChange(remembered.dto);
            let updatedClient = await updateClient.mutateAsync({
                id: remembered.id,
                dto: { ...startDateDto, startDateChangeMode },
            });
            if (!session.open || session !== formSessionRef.current) return;
            if (employeeDto) {
                try {
                    updatedClient = await updateClient.mutateAsync({ id: remembered.id, dto: employeeDto });
                } catch (error: unknown) {
                    if (!session.open || session !== formSessionRef.current) return;
                    setStartDateConfirmation(null);
                    const normalized = normalizeApiError(error, {
                        locale: locale === "en" ? "en-US" : "ko-KR",
                        operation: "mutation",
                    });
                    const responseData = error && typeof error === "object" && "response" in error
                        ? (error.response as { data?: unknown } | undefined)?.data : error;
                    const claimsProblem = responseData !== null && typeof responseData === "object"
                        && ("type" in responseData || "requestId" in responseData);
                    const isLegacyClientError = !normalized.verified && !claimsProblem
                        && normalized.status !== undefined && normalized.status >= 400 && normalized.status < 500;
                    const msg = t(locale, "clients.form.error-employee-after-start-date");
                    if (isLegacyClientError) {
                        setErrorAndScroll(msg);
                    } else if (normalized.outcome === "UNKNOWN") {
                        setErrorAndScroll(normalized.message, normalized);
                    } else {
                        setErrorAndScroll(msg, { ...normalized, message: msg });
                    }
                    return;
                }
                if (!session.open || session !== formSessionRef.current) return;
            }
            setStartDateConfirmation(null);
            onSuccess?.(updatedClient);
            onClose();
        } catch (error: unknown) {
            if (!session.open || session !== formSessionRef.current) return;
            setStartDateConfirmation(null);
            await handleMutationError(error, remembered.dto.expectedEndDate !== undefined);
        } finally {
            startDateRetryInFlightRef.current = false;
            setIsRetryingStartDate(false);
        }
    };

    const dismissStartDateConfirmation = () => {
        if (!startDateRetryInFlightRef.current) setStartDateConfirmation(null);
    };

    const handleEndDatePreviewResult = async (
        result: Awaited<ReturnType<typeof request>>,
        requestedDraft: string,
    ): Promise<boolean> => {
        switch (result.status) {
            case "none":
                return true;
            case "pending":
                endDateDecisionSaveRef.current = { draftSignature: requestedDraft, voucherPriceSaveKey };
                break;
            case "superseded":
                break;
            case "refused":
                setErrorAndScroll(result.message);
                break;
            case "failed":
                if (result.reason === "stale" || normalizeApiError(result.error).problem?.code === END_DATE_CHANGED_PROBLEM_CODE) {
                    await handleMutationError(result.error, true);
                } else {
                    // Previewing does not write, even if its problem response says the outcome is unknown.
                    setErrorAndScroll(normalizeApiError(result.error, {
                        locale: locale === "en" ? "en-US" : "ko-KR",
                        operation: "read",
                    }).message);
                }
                break;
        }
        return false;
    };

    // Opening table prices count as part of the baseline until a price-related edit.
    const getEffectiveBaseline = (storedBaseline: ClientFormState) => {
        return openingTablePricesRef.current && !priceBaselineFrozenRef.current
            ? { ...storedBaseline, ...openingTablePricesRef.current }
            : storedBaseline;
    };

    const confirmTermination = async () => {
        const session = formSessionRef.current;
        if (!client || !terminationConfirmationOpen || !session.open || session.clientId !== client.id
            || submissionInFlightRef.current || liveDraftSignatureRef.current !== draftSignature) return;

        submissionInFlightRef.current = true;
        try {
            const updatedClient = await terminateClient.mutateAsync(client.id);
            if (!session.open || session !== formSessionRef.current) return;
            setTerminationDraft(null);
            onSuccess?.(updatedClient);
            onClose();
        } catch (error) {
            if (!session.open || session !== formSessionRef.current) return;
            setTerminationDraft(null);
            await handleMutationError(error, false);
        } finally {
            submissionInFlightRef.current = false;
        }
    };

    const handleSubmit = async (
        confirmedPeriod?: string,
        confirmedContractKey?: string,
        confirmedRecordKey?: string,
        decision?: EndDateDecision & PressedSave,
    ) => {
        const session = formSessionRef.current;
        if (!session.open || submissionInFlightRef.current || hasUnknownMutationOutcome || terminationConfirmationOpen
            || startDateConfirmation || startDateRetryInFlightRef.current) return;
        if (isAutoFillPending || (decision && decision.draftSignature !== liveDraftSignatureRef.current)) {
            if (decision) announcePriceChange(decision.voucherPriceSaveKey);
            return;
        }
        const autoEndDate = autoEndDateRef.current;
        if (!startsTermination && (!calendarReady || endDateUnsupported || autoEndDate?.pending)) {
            setPendingDurationConfirmation(null);
            setPendingDocumentConfirmation(null);
            return;
        }
        setErrorState(null);
        const currentForm = repricedPrices ? { ...formData, ...repricedPrices } : formData;

        if (startsTermination) {
            const storedBaseline = formDataBaselineRef.current;
            if (!storedBaseline) return;
            const baseline = getEffectiveBaseline(storedBaseline);
            const update = buildClientUpdatePayload({ baseline, current: currentForm });
            // The ordinary serializer omits a cleared primary provider, but the form still has that edit.
            const clearedPrimary = baseline.primaryEmployeeId !== null && formData.primaryEmployeeId === null;
            if (hasMixedClientTerminationEdits(update, clearedPrimary)) {
                setMixedTerminationDraft(formData);
                return;
            }
            setMixedTerminationDraft(null);
            setTerminationDraft(formData);
            return;
        }

        // 고객 기본 정보만 필수이며 서비스 정보는 상담 단계에서 비워둘 수 있다.
        // Each problem is shown in its own field's message slot; take the user to the first one.
        fieldMessages.markSubmitted();
        const invalidFields = fieldMessages.invalidFields(CLIENT_FORM_FIELD_ORDER);
        if (invalidFields.length > 0) {
            focusFirstInvalidField(invalidFields);
            return;
        }
        let endDateGuardSent = false;
        let updateDto: UpdateClientDto | undefined;
        let appliedDecision: typeof decision;
        const storedBaseline = isEditMode ? formDataBaselineRef.current : null;
        const baseline = storedBaseline && getEffectiveBaseline(storedBaseline);
        const isCurrent = () => session === formSessionRef.current && liveDraftSignatureRef.current === draftSignature
            && latestVoucherPriceSaveKey.current === voucherPriceSaveKey;
        // Every place that drops this save calls this; it says why only when the price key moved.
        const explainDroppedSave = () => {
            if (!session.open || session !== formSessionRef.current) return;
            announcePriceChange(voucherPriceSaveKey, ...(decision ? [decision.voucherPriceSaveKey] : []));
        };
        const getConfirmationBlock = (answer: ClientEndDateChangePreview) => {
            const baseline = formDataBaselineRef.current;
            if (answer.kind === "TRIM" && baseline
                && hasTrimPricingChange(baseline, currentForm, pricesManuallyEdited || repricedPrices !== null)) {
                return TRIM_PRICING_CHANGE_MESSAGE;
            }
        };
        let confirmedDocumentChanges = false;
        let confirmedDurationMismatch = false;
        submissionInFlightRef.current = true;
        try {
            setIsRefreshingCalendar(true);
            const fresh = await refreshForSave();
            if (!session.open || session !== formSessionRef.current) return;
            setIsRefreshingCalendar(false);
            // Changed prices stop this press before the calendar answer is used: the end date stays and no
            // calendar sentence takes the place of the price one.
            if (latestVoucherPriceSaveKey.current !== voucherPriceSaveKey) {
                // An earlier failed calendar check must not stay in the place of the price message.
                setCalendarSaveFailed(false);
                setPendingDurationConfirmation(null);
                setPendingDocumentConfirmation(null);
                explainDroppedSave();
                return;
            }
            setCalendarSaveFailed(!fresh.ok);
            if (!fresh.ok) {
                setPendingDurationConfirmation(null);
                setPendingDocumentConfirmation(null);
                explainDroppedSave();
                return;
            }
            const serviceCalendar = fresh.calendar.withServiceDays(serviceDays);
            if (autoEndDate && autoEndDateRef.current !== autoEndDate) {
                explainDroppedSave();
                return;
            }
            let recalculated = false;
            let unsupported = false;
            if (autoEndDate && startDate && duration) {
                const days = isEditMode ? autoDayCountRef.current ?? duration : duration;
                const next = calculateEndDate(serviceCalendar, startDate, days);
                const endDate = next?.endDate ?? "";
                unsupported = next === null;
                recalculated = endDate !== formData.endDate;
                if (recalculated) {
                    const held = holdServicePeriod(startDate, endDate, serviceDays);
                    if (held) {
                        heldServicePeriodRef.current = held;
                        autoDayCountRef.current = days;
                    }
                    setFormData(previous => ({ ...previous, endDate }));
                }
                if (unsupported) {
                    autoEndDateRef.current = null;
                    setEndDateUnsupported(true);
                }
            }
            if (fresh.changed || recalculated || unsupported) {
                setPendingDurationConfirmation(null);
                setPendingDocumentConfirmation(null);
                if (!unsupported) setCalendarSaveMessage(CALENDAR_CHANGED_FOR_SAVE_MESSAGE);
                // A moved end date keeps the calendar sentence: nothing else would tell staff why it moved.
                if (!recalculated || unsupported) explainDroppedSave();
                return;
            }
            setCalendarSaveMessage(null);

            if (isEditMode && !storedBaseline) return;
            if (!isCurrent()) {
                explainDroppedSave();
                return;
            }
            if (client && baseline) {
                const endDate = formData.endDate;
                if (endDate && isEndDateOnlyChange(baseline, formData)) {
                    if (decision?.endDate === endDate) {
                        appliedDecision = decision;
                    } else {
                        const result = await request({
                            clientId: client.id,
                            endDate,
                            expectedEndDate: storedBaseline?.endDate || null,
                            locale,
                            isCurrent,
                            getConfirmationBlock,
                        });
                        if (!await handleEndDatePreviewResult(result, draftSignature)) {
                            // A pending answer asks staff to confirm again, so the save is not dropped yet.
                            if (result.status !== "pending") explainDroppedSave();
                            return;
                        }
                        if (!isCurrent()) {
                            explainDroppedSave();
                            return;
                        }
                    }
                }
            }
            if (decision && !appliedDecision) {
                explainDroppedSave();
                return;
            }
            const { hasMismatch: periodMismatch, periodKey, businessDays } = getServiceDateDurationCheck(
                formData.startDate, formData.endDate, formData.duration, serviceCalendar,
            );
            const hasMismatch = !appliedDecision && periodMismatch && (!baseline || hasServicePeriodChange(baseline, formData));
            confirmedDurationMismatch = hasMismatch && confirmedPeriod === periodKey;
            if (hasMismatch && !confirmedDurationMismatch &&
                !matchesStoredServiceDayCount(fresh.calendar, storedBaseline, formData.duration, businessDays)) {
                setPendingDocumentConfirmation(null);
                setPendingDurationConfirmation(periodKey);
                return;
            }
            setPendingDurationConfirmation(null);
            const allowBusinessDayMismatch = hasMismatch;

            if (client && baseline) {
                const documentConfirmation = getDocumentConfirmationForSave(
                    client, baseline, currentForm, confirmedPeriod, confirmedContractKey, confirmedRecordKey,
                    appliedDecision?.kind === "TRIM" ? appliedDecision.sessionCut : undefined,
                );
                documentEndDateDecisionRef.current = documentConfirmation.pending && appliedDecision
                    ? { ...appliedDecision, draftSignature } : undefined;
                setPendingDocumentConfirmation(documentConfirmation.pending);
                if (documentConfirmation.pending) return;
                confirmedDocumentChanges = documentConfirmation.confirmed;
                updateDto = {
                    ...buildClientUpdatePayload({ baseline, current: currentForm, allowBusinessDayMismatch }),
                    ...repricedPrices,
                };
                if (appliedDecision) {
                    const { kind, decisionKey } = appliedDecision;
                    updateDto.endDateChange = { kind, decisionKey };
                }
                // The preview and server apply the trim to the stored prices, even if the form auto-filled them.
                if (isCut || appliedDecision?.kind === "TRIM") {
                    delete updateDto.fullPrice;
                    delete updateDto.grant;
                    delete updateDto.actualPrice;
                    delete updateDto.voucherClient;
                    delete updateDto.type;
                }
                endDateGuardSent = updateDto.expectedEndDate !== undefined;
                const updatedClient = await updateClient.mutateAsync({ id: client.id, dto: updateDto });
                if (!session.open || session !== formSessionRef.current) return;
                onSuccess?.(updatedClient);
            } else {
                const createDto: CreateClientDto = {
                    name: formData.name,
                    birthday: formData.birthday || null,
                    dueDate: formData.dueDate || null,
                    address: formData.address || null,
                    phone: formData.phone || null,
                    primaryEmployeeId: formData.primaryEmployeeId,
                    secondaryEmployeeId: formData.secondaryEmployeeId,
                    type: formData.voucherClient ? formData.type || null : null,
                    duration: formData.duration || null,
                    fullPrice: formData.fullPrice || null,
                    grant: formData.voucherClient ? formData.grant || null : "0",
                    actualPrice: formData.voucherClient ? formData.actualPrice || null : formData.fullPrice || null,
                    startDate: formData.startDate || null,
                    endDate: formData.endDate || null,
                    ...(formData.copaymentReceivedDate && { copaymentReceivedDate: formData.copaymentReceivedDate }),
                    careCenter: formData.careCenter,
                    voucherClient: formData.voucherClient,
                    breastPump: formData.breastPump,
                    allowSaturdayService: formData.allowSaturdayService ?? false,
                    allowSundayService: formData.allowSundayService ?? false,
                    allowHolidayService: formData.allowHolidayService ?? false,
                    // 고객-04: creating always starts at 예약 전.
                    serviceStatus: "pre_booking",
                    ...(allowBusinessDayMismatch && { allowBusinessDayMismatch: true }),
                };
                const newClient = await createClient.mutateAsync(createDto);
                if (!session.open || session !== formSessionRef.current) return;
                onSuccess?.(newClient);
            }
            onClose();
        } catch (error: unknown) {
            if (!session.open || session !== formSessionRef.current) return;
            if (client && appliedDecision && normalizeApiError(error).problem?.code === "CLIENT_END_DATE_CHANGE_STALE") {
                markStale(appliedDecision.decisionKey, error);
                const result = await request({
                    clientId: client.id,
                    endDate: appliedDecision.endDate,
                    expectedEndDate: updateDto?.expectedEndDate ?? null,
                    locale,
                    isCurrent,
                    getConfirmationBlock,
                });
                await handleEndDatePreviewResult(result, draftSignature);
                if (result.status !== "pending") explainDroppedSave();
                return;
            }
            await handleMutationError(
                error, endDateGuardSent, updateDto, confirmedDocumentChanges, confirmedDurationMismatch, voucherPriceSaveKey,
            );
        } finally {
            if (session === formSessionRef.current) {
                submissionInFlightRef.current = false;
                setIsRefreshingCalendar(false);
            }
        }
    };

    const isSubmitting = createClient.isPending || updateClient.isPending || terminateClient.isPending || isRetryingStartDate || isRefreshingCalendar || isChecking;
    // 고객-04: a new client is always 예약 전, and a save can no longer move a client between 예약 전
    // and 대기·진행·완료 (only [예약 확정] does), so the select offers only what the server accepts.
    const serviceStatusOptions = getServiceStatusFormOptions({
        isCreate: !isEditMode,
        bookingConfirmedAt: client?.bookingConfirmedAt,
        currentStatus: client?.serviceStatus ?? "pre_booking",
    });
    const isBookingUnconfirmed = !isEditMode || client?.bookingConfirmedAt == null;
    const structuredErrors = useMemo<StructuredErrorPresentation[]>(() => {
        const problemErrors = errorState?.normalized?.problem?.errors ?? [];
        return problemErrors.map((problemError, index) => {
            const fieldId = getKnownFieldId(problemError);
            const label = fieldId === "serviceStatus"
                ? t(locale, "clients.form.contract-status")
                : fieldId
                    ? t(locale, `clients.form.${fieldId}`)
                    : resolveProblemPresentation(locale).unmappedField;
            return {
                // 고객-04: the server's catalog text does not say what to do; the form shows its own sentence.
                detail: fieldId === "serviceStatus" ? SERVICE_STATUS_BOOKING_REFUSAL : problemError.detail,
                fieldId,
                label,
                pointer: problemError.pointer || "/",
                summaryId: `${CLIENT_FORM_ERROR_SUMMARY_ID}_item-${index}`,
            };
        });
    }, [errorState, locale]);

    const fieldErrorMessageIds = useMemo(() => {
        const ids: Record<"name" | "phone" | "serviceStatus", string[]> = {
            name: [],
            phone: [],
            serviceStatus: [],
        };
        structuredErrors.forEach((problemError) => {
            if (problemError.fieldId) {
                ids[problemError.fieldId].push(problemError.summaryId);
            }
        });
        return ids;
    }, [structuredErrors]);

    const storedAmounts = isEditMode && initializedFormSession?.open && initializedFormSession.clientId === client?.id
        ? formDataBaselineRef.current
        : null;
    const keepsStoredAmounts = storedAmounts !== null
        && PRICE_FIELDS.some((key) => priceDigits(storedAmounts[key]) !== "")
        && PRICE_FIELDS.every((key) => priceDigits(formData[key]) === priceDigits(storedAmounts[key]))
        && formData.type === storedAmounts.type
        && voucherYear === resolveVoucherLookupYear({
            ...yearOptions, startDate: storedAmounts.startDate, endDate: storedAmounts.endDate,
        });
    // A start-year change the lookups could not re-price, or a chosen type that never loaded.
    const isStartDatePriceUnloaded = repricing
        ? allYearsLookup.isError || isVoucherPriceError
        : !isCut && formData.voucherClient && Boolean(formData.type) && isVoucherPriceError
            && !voucherPriceInfos?.length && !hasTypedAmounts && !keepsStoredAmounts;
    // Not part of the field's validation: the date itself is fine and saving stays open.
    const startDatePriceMessage: SlotMessage | null = isStartDatePriceUnloaded
        ? { text: PRICE_LOAD_FAILED_MESSAGE, tone: "err" }
        : null;

    const fieldHasError = (field: ClientFormField): boolean =>
        fieldMessages.slot(field)?.tone === "err"
        || (field === "name" && fieldErrorMessageIds.name.length > 0)
        || (field === "phone" && fieldErrorMessageIds.phone.length > 0);
    const describedBy = (field: ClientFormField | "serviceStatus", serverErrorIds: readonly string[] = []): string =>
        [messageIdFor(field), ...serverErrorIds].join(" ");

    useEffect(() => {
        if (!errorState) {
            return;
        }

        // Use a timer to ensure the Alert is rendered before scrolling and focusing it.
        const timeoutId = setTimeout(() => {
            contentRef.current?.parentElement?.scrollTo?.({ top: 0, behavior: "smooth" });
            errorSummaryRef.current?.focus();
        }, 0);
        return () => clearTimeout(timeoutId);
    }, [errorState]);

    const focusFormField = (fieldId: "name" | "phone" | "serviceStatus") => {
        const field = document.getElementById(fieldId);
        if (field instanceof HTMLElement) {
            field.focus();
        }
    };

    return (
        <Dialog data-component={CLIENT_FORM_DIALOG_BASE} open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl shadow-xl" data-testid="client-form-dialog">
                <DialogHeader>
                    <DialogTitle>
                        {isEditMode
                            ? t(locale, "clients.form.edit-title")
                            : t(locale, "clients.form.add-title")
                        }
                    </DialogTitle>
                    <DialogDescription className="sr-only">
                        {isEditMode
                            ? t(locale, "clients.form.edit-description")
                            : t(locale, "clients.form.add-description")
                        }
                    </DialogDescription>
                </DialogHeader>

                <div ref={contentRef} data-component={`${CLIENT_FORM_DIALOG_BASE}_content`} className="space-y-6 py-4">
                    {errorState && (
                        <Alert
                            ref={errorSummaryRef}
                            id={CLIENT_FORM_ERROR_SUMMARY_ID}
                            data-component={CLIENT_FORM_ERROR_SUMMARY_ID}
                            variant="destructive"
                            tabIndex={-1}
                        >
                            <AlertDescription>
                                <p data-component={`${CLIENT_FORM_ERROR_SUMMARY_ID}_message`}>
                                    {errorState.message}
                                </p>
                                {structuredErrors.length > 0 && (
                                    <ul
                                        className="mt-2 space-y-1"
                                        data-component={`${CLIENT_FORM_ERROR_SUMMARY_ID}_items`}
                                    >
                                        {structuredErrors.map((problemError) => {
                                            const message = `${problemError.label}: ${problemError.detail}`;
                                            const fieldId = problemError.fieldId;
                                            return (
                                                <li key={problemError.summaryId} id={problemError.summaryId}>
                                                    {fieldId ? (
                                                        <Button
                                                            asChild
                                                            variant="link"
                                                            size="sm"
                                                            className="h-auto p-0 text-left"
                                                        >
                                                            <a
                                                                href={`#${problemError.fieldId}`}
                                                                onClick={(event) => {
                                                                    event.preventDefault();
                                                                    focusFormField(fieldId);
                                                                }}
                                                            >
                                                                {message}
                                                            </a>
                                                        </Button>
                                                    ) : (
                                                        message
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                                {errorState.normalized?.problem?.requestId && (
                                    <p
                                        className="mt-2 text-xs"
                                        data-component={`${CLIENT_FORM_ERROR_SUMMARY_ID}_request-id`}
                                    >
                                        {locale === "en" ? "Request ID" : "요청 ID"}: {errorState.normalized.problem.requestId}
                                    </p>
                                )}
                                {hasUnknownMutationOutcome && !isMutationFailureMessage(errorState.message) && (
                                    <p
                                        className="mt-2 text-xs"
                                        data-component={`${CLIENT_FORM_ERROR_SUMMARY_ID}_status-guidance`}
                                    >
                                        {resolveProblemPresentation(locale).checkStatus}
                                    </p>
                                )}
                            </AlertDescription>
                        </Alert>
                    )}

                    {/* Basic Info Section */}
                    <div className="space-y-4">
                        <h4 className="text-sm font-medium text-primary">
                            {t(locale, "clients.form.section-basic")}
                        </h4>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_name-field`}
                                    htmlFor="name"
                                    label={t(locale, "clients.form.name")}
                                    required
                                    message={fieldMessages.slot("name")}
                                />
                                <Input
                                    id="name"
                                    value={formData.name}
                                    onChange={(e) => handleChange("name", e.target.value)}
                                    {...fieldMessages.bind("name")}
                                    error={fieldHasError("name")}
                                    aria-invalid={fieldHasError("name")}
                                    aria-describedby={describedBy("name", fieldErrorMessageIds.name)}
                                />
                            </div>
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_birthday-field`}
                                    htmlFor="birthday"
                                    label={t(locale, "clients.form.birthday")}
                                    required
                                    message={fieldMessages.slot("birthday")}
                                />
                                <Input
                                    id="birthday"
                                    placeholder="1958-03-03"
                                    inputMode="numeric"
                                    value={formData.birthday ?? ""}
                                    onChange={(e) => handleChange("birthday", formatIsoDateInput(e.target.value))}
                                    {...fieldMessages.bind("birthday")}
                                    maxLength={10}
                                    error={fieldHasError("birthday")}
                                    aria-invalid={fieldHasError("birthday")}
                                    aria-describedby={describedBy("birthday")}
                                />
                            </div>
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_due-date-field`}
                                    htmlFor="dueDate"
                                    label={t(locale, "clients.form.due-date")}
                                    message={fieldMessages.slot("dueDate")}
                                />
                                <Input
                                    id="dueDate"
                                    placeholder="2026-11-20"
                                    inputMode="numeric"
                                    value={formData.dueDate || ""}
                                    onChange={(e) => handleChange("dueDate", formatIsoDateInput(e.target.value))}
                                    {...fieldMessages.bind("dueDate")}
                                    maxLength={10}
                                    error={fieldHasError("dueDate")}
                                    aria-invalid={fieldHasError("dueDate")}
                                    aria-describedby={describedBy("dueDate")}
                                />
                            </div>
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_phone-field`}
                                    htmlFor="phone"
                                    label={t(locale, "clients.form.phone")}
                                    required
                                    message={fieldMessages.slot("phone")}
                                />
                                <Input
                                    id="phone"
                                    placeholder="010-1234-5678"
                                    value={formData.phone ?? ""}
                                    onChange={(e) => handleChange("phone", formatKoreanPhoneNumber(e.target.value))}
                                    {...fieldMessages.bind("phone")}
                                    maxLength={20}
                                    error={fieldHasError("phone")}
                                    aria-invalid={fieldHasError("phone")}
                                    aria-describedby={describedBy("phone", fieldErrorMessageIds.phone)}
                                />
                            </div>
                            <div className="space-y-2 sm:col-span-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_address-field`}
                                    htmlFor="address"
                                    label={t(locale, "clients.form.address")}
                                    required
                                    message={fieldMessages.slot("address")}
                                />
                                <Input
                                    id="address"
                                    value={formData.address ?? ""}
                                    onChange={(e) => handleChange("address", e.target.value)}
                                    {...fieldMessages.bind("address")}
                                    error={fieldHasError("address")}
                                    aria-invalid={fieldHasError("address")}
                                    aria-describedby={describedBy("address")}
                                />
                            </div>
                        </div>
                    </div>

                    <Separator />

                    {/* Employee Section */}
                    <div className="space-y-4">
                        <h4 className="text-sm font-medium text-primary">
                            {t(locale, "clients.form.section-employee")}
                        </h4>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <EmployeeAutocomplete
                                data-component="mobile_clients_form-dialog_content_employee-grid_primary-autocomplete"
                                value={formData.primaryEmployeeId}
                                fallbackLabel={client?.primaryEmployee?.id === formData.primaryEmployeeId
                                    ? client?.primaryEmployee?.name
                                    : undefined}
                                onChange={(id) => handleChange("primaryEmployeeId", id)}
                                label={t(locale, "clients.form.primary-employee")}
                                excludeIds={formData.secondaryEmployeeId != null ? [formData.secondaryEmployeeId] : []}
                                allowManualEntry
                                onManualEntry={() => {
                                    setEmployeeDialogTarget("primary");
                                    setIsEmployeeDialogOpen(true);
                                }}
                            />
                            <EmployeeAutocomplete
                                data-component="mobile_clients_form-dialog_content_employee-grid_secondary-autocomplete"
                                value={formData.secondaryEmployeeId ?? null}
                                fallbackLabel={client?.secondaryEmployee?.id === formData.secondaryEmployeeId
                                    ? client?.secondaryEmployee?.name
                                    : undefined}
                                onChange={(id) => handleChange("secondaryEmployeeId", id)}
                                label={t(locale, "clients.form.secondary-employee")}
                                excludeIds={formData.primaryEmployeeId != null ? [formData.primaryEmployeeId] : []}
                                allowManualEntry
                                onManualEntry={() => {
                                    setEmployeeDialogTarget("secondary");
                                    setIsEmployeeDialogOpen(true);
                                }}
                            />
                        </div>
                    </div>

                    <Separator />

                    {/* Service Info Section */}
                    <div className="space-y-4">
                        <h4 className="text-sm font-medium text-primary">
                            {t(locale, "clients.form.section-service")}
                        </h4>

                        <FieldLabelRow
                            data-component={`${CLIENT_FORM_DIALOG_BASE}_content_customer-type-field`}
                            htmlFor="voucherClient"
                            label={t(locale, "clients.form.customer-type")}
                        />
                        <div id="voucherClient" className="flex justify-center" data-component={`${CLIENT_FORM_DIALOG_BASE}_content_customer-type-toggle-field`}>
                            <TogglePill
                                data-component={`${CLIENT_FORM_DIALOG_BASE}_content_customer-type-toggle-field_toggle`}
                                value={formData.voucherClient}
                                onValueChange={handleVoucherClientChange}
                                disabled={isCut}
                                leftLabel={t(locale, "clients.form.voucher-client")}
                                rightLabel={t(locale, "clients.form.self-pay-client")}
                                ariaLabel={t(locale, "clients.form.customer-type")}
                            />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            {formData.voucherClient && <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_voucher-type-field`}
                                    htmlFor="type"
                                    label={t(locale, "clients.form.voucher-type")}
                                />
                                <Select
                                    value={formData.type || ""}
                                    onValueChange={handleTypeChange}
                                    disabled={isCut}
                                >
                                    <SelectTrigger id="type" aria-describedby={messageIdFor("type")}>
                                        <SelectValue placeholder={t(locale, "clients.form.voucher-type")} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {Object.entries(voucherOptions.voucherOptions).map(([groupName, types]) => (
                                            <SelectGroup key={groupName}>
                                                <SelectLabel className="font-semibold">{groupName}</SelectLabel>
                                                {Object.entries(types).map(([typeValue, typeData]) => (
                                                    <SelectItem key={typeValue} value={typeValue} className="pl-6">
                                                        {typeData.label}
                                                    </SelectItem>
                                                ))}
                                            </SelectGroup>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>}
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_duration-field`}
                                    htmlFor="duration"
                                    label={t(locale, "clients.form.duration")}
                                    message={!isCut && !formData.voucherClient && isOutOfPocketPriceError
                                        ? { text: PRICE_LOAD_FAILED_MESSAGE, tone: "err" }
                                        : null}
                                />
                                <div className="relative">
                                    <Select
                                        value={formData.duration?.toString() || ""}
                                        onValueChange={(value) => {
                                            if (isCut) return;
                                            handleChange("duration", value ? Number(value) : null);
                                            // Reset manual edit flag when duration changes to allow auto-fill
                                            setPricesManuallyEdited(false);
                                            setHasTypedAmounts(false);
                                        }}
                                        disabled={isCut || (formData.voucherClient
                                            ? !formData.type || isPriceLoading
                                            : isOutOfPocketPriceLoading || isOutOfPocketPriceError)}
                                    >
                                        <SelectTrigger
                                            id="duration"
                                            aria-describedby={isCut ? "duration-cut-help" : messageIdFor("duration")}
                                        >
                                            <SelectValue placeholder={t(locale, "clients.form.duration")} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {durationOptions.map((option) => (
                                                <SelectItem key={option.value} value={option.value}>
                                                    {option.label}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {!isCut && (formData.voucherClient ? isPriceLoading : isOutOfPocketPriceLoading) && (
                                        <LoadingState
                                            inline
                                            size="sm"
                                            label="서비스 기간 요금 정보를 불러오는 중"
                                            data-component={`${CLIENT_FORM_DIALOG_BASE}_content_duration-field_loading`}
                                            className="absolute right-10 top-1/2 -translate-y-1/2"
                                        />
                                    )}
                                </div>
                                {isCut && (
                                    <p
                                        id="duration-cut-help"
                                        className="text-[0.75rem] leading-snug text-v3-text-muted"
                                        data-component={`${CLIENT_FORM_DIALOG_BASE}_content_duration-field_cut-helper`}
                                    >
                                        회차 조정으로 바뀐 값이에요
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>

                    <Separator />

                    {/* Pricing Section */}
                    <div className="space-y-4">
                        <div className="flex items-center gap-2">
                            <h4 className="text-sm font-medium text-primary">
                                {t(locale, "clients.form.section-pricing")}
                            </h4>
                            {(repricedPrices || (!isCut && selectedPriceInfo && !pricesManuallyEdited)) && (
                                <StatusBadge variant="doc_requested" size="sm">
                                    {t(locale, "clients.form.auto-filled")}
                                </StatusBadge>
                            )}
                        </div>

                        <div className={formData.voucherClient ? "grid grid-cols-1 sm:grid-cols-3 gap-4" : "grid grid-cols-1 gap-4"}>
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_full-price-field`}
                                    htmlFor="fullPrice"
                                    label={t(locale, "clients.form.full-price")}
                                />
                                <div className="relative">
                                    <Input
                                        id="fullPrice"
                                        aria-describedby={messageIdFor("fullPrice")}
                                        placeholder="0"
                                        value={isFullPriceBlank ? "" : formatPrice(displayedPrices.fullPrice || "")}
                                        onChange={(e) => handlePriceChange("fullPrice", e.target.value.replace(/,/g, ""))}
                                        disabled={arePriceInputsLocked || isCut}
                                        className="pr-8"
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                        원
                                    </span>
                                </div>
                            </div>
                            {formData.voucherClient && <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_grant-field`}
                                    htmlFor="grant"
                                    label={t(locale, "clients.form.grant")}
                                />
                                <div className="relative">
                                    <Input
                                        id="grant"
                                        aria-describedby={messageIdFor("grant")}
                                        placeholder="0"
                                        value={isAutoFillPending ? "" : formatPrice(displayedPrices.grant || "")}
                                        onChange={(e) => handlePriceChange("grant", e.target.value.replace(/,/g, ""))}
                                        disabled={isCut || isAutoFillPending}
                                        className="pr-8"
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                        원
                                    </span>
                                </div>
                            </div>}
                            {formData.voucherClient && <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_actual-price-field`}
                                    htmlFor="actualPrice"
                                    label={t(locale, "clients.form.actual-price")}
                                />
                                <div className="relative">
                                    <Input
                                        id="actualPrice"
                                        aria-describedby={messageIdFor("actualPrice")}
                                        placeholder="0"
                                        value={isAutoFillPending ? "" : formatPrice(displayedPrices.actualPrice || "")}
                                        onChange={(e) => handlePriceChange("actualPrice", e.target.value.replace(/,/g, ""))}
                                        disabled={isCut || isAutoFillPending}
                                        className="pr-8"
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                        원
                                    </span>
                                </div>
                            </div>}
                        </div>
                    </div>

                    <Separator />

                    {/* Contract Section */}
                    <div className="space-y-4">
                        <h4 className="text-sm font-medium text-primary">
                            {t(locale, "clients.form.section-contract")}
                        </h4>

                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                            <div className="space-y-2 sm:col-span-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_contract-status-field`}
                                    htmlFor="serviceStatus"
                                    label={t(locale, "clients.form.contract-status")}
                                    message={fieldErrorMessageIds.serviceStatus.length > 0
                                        ? { text: SERVICE_STATUS_BOOKING_REFUSAL, tone: "err" }
                                        : null}
                                />
                                <Select
                                    value={isEditMode ? formData.serviceStatus || "" : "pre_booking"}
                                    onValueChange={(value) => handleChange("serviceStatus", value as ServiceStatus)}
                                    disabled={!isEditMode}
                                >
                                    <SelectTrigger
                                        id="serviceStatus"
                                        aria-describedby={showMixedTermination
                                            ? [MIXED_TERMINATION_MESSAGE_ID, ...fieldErrorMessageIds.serviceStatus].join(" ")
                                            : describedBy("serviceStatus", fieldErrorMessageIds.serviceStatus)}
                                        aria-invalid={showMixedTermination || fieldErrorMessageIds.serviceStatus.length > 0}
                                    >
                                        <SelectValue placeholder={t(locale, "clients.form.contract-status")} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {serviceStatusOptions.map((status) => (
                                            <SelectItem key={status.value} value={status.value}>
                                                {status.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                {showMixedTermination && (
                                    <p
                                        id={MIXED_TERMINATION_MESSAGE_ID}
                                        data-component={MIXED_TERMINATION_MESSAGE_ID}
                                        data-slot="mixed-termination"
                                        className="text-[0.75rem] leading-snug text-destructive"
                                    >
                                        {MIXED_TERMINATION_MESSAGE}
                                    </p>
                                )}
                                {isBookingUnconfirmed ? (
                                    <p
                                        className="text-[0.75rem] leading-snug text-v3-text-muted"
                                        data-component={`${CLIENT_FORM_DIALOG_BASE}_content_contract-status-field_booking-helper`}
                                    >
                                        {SERVICE_STATUS_BOOKING_HELPER}
                                    </p>
                                ) : null}
                            </div>
                            <CalendarLoadNotice
                                indicator="spinner"
                                error={calendarError ?? (calendarSaveFailed ? "load-failed" : endDateUnsupported ? "unsupported-year" : null)}
                                onRetry={() => { setCalendarSaveFailed(false); retryCalendar(); }}
                                message={calendarSaveMessage}
                                loading={!calendarReady && !calendarError}
                                dataComponent={`${CLIENT_FORM_DIALOG_BASE}_content_calendar-notice`}
                            />
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_start-date-field`}
                                    htmlFor="startDate"
                                    label={t(locale, "clients.form.start-date")}
                                    message={fieldMessages.slot("startDate") ?? startDatePriceMessage}
                                />
                                <Input
                                    id="startDate"
                                    placeholder="2026-12-01"
                                    inputMode="numeric"
                                    value={formData.startDate || ""}
                                    onChange={(e) => handleChange("startDate", formatIsoDateInput(e.target.value))}
                                    {...fieldMessages.bind("startDate")}
                                    maxLength={10}
                                    error={fieldHasError("startDate")}
                                    aria-invalid={fieldHasError("startDate")}
                                    aria-describedby={describedBy("startDate")}
                                />
                            </div>
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_end-date-field`}
                                    htmlFor="endDate"
                                    label={t(locale, "clients.form.end-date")}
                                    message={fieldMessages.slot("endDate")}
                                />
                                <Input
                                    id="endDate"
                                    placeholder="2026-12-19"
                                    inputMode="numeric"
                                    value={formData.endDate || ""}
                                    onChange={(e) => handleChange("endDate", formatIsoDateInput(e.target.value))}
                                    {...fieldMessages.bind("endDate")}
                                    maxLength={10}
                                    error={fieldHasError("endDate")}
                                    aria-invalid={fieldHasError("endDate")}
                                    aria-describedby={describedBy("endDate")}
                                />
                            </div>
                            <div className="space-y-2">
                                <FieldLabelRow
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_copayment-received-date-field`}
                                    htmlFor="copaymentReceivedDate"
                                    label={t(locale, "clients.form.copayment-received-date")}
                                    messagePlacement="underneath"
                                />
                                <Input
                                    data-component={`${CLIENT_FORM_DIALOG_BASE}_content_copayment-received-date-input`}
                                    id="copaymentReceivedDate"
                                    placeholder="2026-12-05"
                                    inputMode="numeric"
                                    value={formData.copaymentReceivedDate ?? ""}
                                    onChange={(event) => handleChange("copaymentReceivedDate", formatIsoDateInput(event.target.value))}
                                    {...fieldMessages.bind("copaymentReceivedDate")}
                                    maxLength={10}
                                    error={fieldHasError("copaymentReceivedDate")}
                                    aria-invalid={fieldHasError("copaymentReceivedDate")}
                                    aria-describedby={describedBy("copaymentReceivedDate")}
                                />
                                {renderFieldMessage(
                                    `${CLIENT_FORM_DIALOG_BASE}_content_copayment-received-date-field`,
                                    "copaymentReceivedDate",
                                    fieldMessages.slot("copaymentReceivedDate"),
                                    "underneath",
                                )}
                            </div>
                        </div>
                    </div>

                    <Separator />

                    {/* Flags Section */}
                    <div className="space-y-2">
                        <FieldLabelRow
                            data-component={`${CLIENT_FORM_DIALOG_BASE}_content_flags-field`}
                            htmlFor="clientFlags"
                            label={t(locale, "clients.form.section-flags")}
                        />

                        <div id="clientFlags" role="group" aria-describedby={messageIdFor("clientFlags")} className="flex flex-wrap gap-6">
                            <div className="flex items-center gap-2">
                                <Switch
                                    id="careCenter"
                                    checked={formData.careCenter}
                                    onCheckedChange={(checked) => handleChange("careCenter", checked)}
                                />
                                <Label htmlFor="careCenter" className="cursor-pointer">
                                    {t(locale, "clients.form.care-center")}
                                </Label>
                            </div>
                            <div className="flex items-center gap-2">
                                <Switch
                                    id="breastPump"
                                    checked={formData.breastPump}
                                    onCheckedChange={(checked) => handleChange("breastPump", checked)}
                                />
                                <Label htmlFor="breastPump" className="cursor-pointer">
                                    {t(locale, "clients.form.breast-pump")}
                                </Label>
                            </div>
                        </div>

                        <div
                            data-component={`${CLIENT_FORM_DIALOG_BASE}_content_field-service-days`}
                            className="space-y-2 pt-2"
                        >
                            <p className="text-sm font-medium">{t(locale, "clients.form.section-service-days")}</p>
                            <p className="text-xs text-muted-foreground">{t(locale, "clients.form.service-days-help")}</p>
                            <div role="group" className="flex flex-wrap gap-6">
                                {SERVICE_DAY_FIELDS.map(({ key, textKey, slot }) => (
                                    <div
                                        key={key}
                                        data-component={`${CLIENT_FORM_DIALOG_BASE}_content_field-service-days_${slot}`}
                                        className="flex items-center gap-2"
                                    >
                                        <Switch
                                            id={key}
                                            checked={formData[key] ?? false}
                                            onCheckedChange={(checked) => handleChange(key, checked)}
                                        />
                                        <Label htmlFor={key} className="cursor-pointer">
                                            {t(locale, textKey)}
                                        </Label>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>

                <DialogFooter data-component={`${CLIENT_FORM_DIALOG_BASE}_actions`}>
                    <Button variant="outline" onClick={onClose} disabled={isSubmitting}>
                        {t(locale, "common.cancel")}
                    </Button>
                    <Button
                        onClick={() => void handleSubmit()}
                        disabled={isSubmitting || hasUnknownMutationOutcome || terminationConfirmationOpen || isAutoFillPending
                            || (!startsTermination && (!calendarReady || endDateUnsupported))}
                        loading={isSubmitting}
                        loadingLabel={isEditMode ? "저장 중" : "등록 중"}
                    >
                        {isEditMode ? t(locale, "common.save") : t(locale, "common.create")}
                    </Button>
                </DialogFooter>

                {/* Nested EmployeeFormDialog for adding new employees */}
                <EmployeeFormDialog
                    open={isEmployeeDialogOpen}
                    onClose={() => {
                        setIsEmployeeDialogOpen(false);
                        setEmployeeDialogTarget(null);
                    }}
                    onSuccess={(newEmployee: Employee) => {
                        // Auto-select the newly created employee in the appropriate field
                        if (employeeDialogTarget === "primary") {
                            handleChange("primaryEmployeeId", newEmployee.id);
                        } else if (employeeDialogTarget === "secondary") {
                            handleChange("secondaryEmployeeId", newEmployee.id);
                        }
                    }}
                />
            </DialogContent>
            <ClientServicePeriodConfirmation
                data-component={`${CLIENT_FORM_DIALOG_BASE}_duration-confirmation`}
                open={open && pendingDurationConfirmation !== null}
                loading={isSubmitting}
                onCancel={() => setPendingDurationConfirmation(null)}
                onConfirm={() => {
                    if (pendingDurationConfirmation !== null) void handleSubmit(pendingDurationConfirmation);
                }}
            />
            <ClientDocumentConfirmation
                data-component={`${CLIENT_FORM_DIALOG_BASE}_document-change-confirmation`}
                open={open && pendingDocumentConfirmation !== null}
                locale={locale}
                pending={shownDocumentConfirmation}
                loading={isSubmitting}
                onCancel={() => setPendingDocumentConfirmation(null)}
                onConfirm={() => {
                    if (pendingDocumentConfirmation) {
                        void handleSubmit(
                            pendingDocumentConfirmation.confirmedPeriod,
                            pendingDocumentConfirmation.contractKey,
                            pendingDocumentConfirmation.recordKey,
                            documentEndDateDecisionRef.current,
                        );
                    }
                }}
            />
            <MobileTwoButtonModal
                data-component={`${CLIENT_FORM_DIALOG_BASE}_start-date-started-confirmation`}
                open={open && startDateConfirmation?.step === "started"}
                title="서비스 시작 후 변경"
                description="서비스가 이미 시작되었어요. 그래도 변경할까요?"
                cancelLabel="취소"
                confirmLabel="진행"
                confirmVariant="default"
                actionOrder="cancel-confirm"
                loading={isSubmitting}
                onOpenChange={(isOpen) => { if (!isOpen) dismissStartDateConfirmation(); }}
                onCancel={dismissStartDateConfirmation}
                onConfirm={() => {
                    void retryStartDateChange("CONFIRM_STARTED");
                }}
            />
            <MobileTwoButtonModal
                data-component={`${CLIENT_FORM_DIALOG_BASE}_start-date-records-confirmation`}
                open={open && startDateConfirmation?.step === "records"}
                title="제공기록지 회차 처리"
                description="이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?"
                cancelLabel="처음부터 시작"
                // Starting over would delete a finalized household's signed sessions, so it only moves them.
                cancelDisabled={startDateConfirmation?.lock.finalized === true}
                confirmLabel="모두 옮기기"
                confirmVariant="default"
                actionOrder="cancel-confirm"
                loading={isSubmitting}
                onOpenChange={(isOpen) => { if (!isOpen) dismissStartDateConfirmation(); }}
                onCancel={() => { void retryStartDateChange("RESTART"); }}
                onConfirm={() => retryStartDateChange("MOVE")}
            />
            <ClientEndDateChangeModal
                data-component={`${CLIENT_FORM_DIALOG_BASE}_end-date-change`}
                pending={open ? pending : null}
                overviewClientId={isConfirmedMultipleBirth(client) ? client?.id : undefined}
                loading={isSubmitting}
                onConfirm={() => {
                    const decision = takeDecision();
                    const pressed = endDateDecisionSaveRef.current;
                    endDateDecisionSaveRef.current = null;
                    if (!decision || !pressed) return;
                    if (pressed.draftSignature === liveDraftSignatureRef.current) {
                        void handleSubmit(undefined, undefined, undefined, { ...decision, ...pressed });
                    } else {
                        announcePriceChange(pressed.voucherPriceSaveKey);
                    }
                }}
                onDismiss={dismiss}
            />
            {client && (
                <ClientTerminationConfirmation
                    data-component={`${CLIENT_FORM_DIALOG_BASE}_termination-confirmation`}
                    clientId={client.id}
                    open={terminationConfirmationOpen}
                    loading={terminateClient.isPending}
                    onConfirm={confirmTermination}
                    onCancel={() => setTerminationDraft(null)}
                    onPreviewError={(error) => {
                        setTerminationDraft(null);
                        const normalized = normalizeApiError(error, {
                            locale: locale === "en" ? "en-US" : "ko-KR",
                            operation: "read",
                        });
                        setErrorState({ message: normalized.message, normalized });
                    }}
                    onStale={() => {
                        setTerminationDraft(null);
                        terminateClient.refreshAfterStale(client.id);
                        setErrorAndScroll(resolveProblemMessage("REQUEST_CONFLICT", locale === "en" ? "en-US" : "ko-KR"));
                    }}
                />
            )}
        </Dialog>
    );
}
