"use client";
import { getUserErrorMessage } from "@babyjamjam/shared";
import { isSameOriginPath } from "@babyjamjam/shared/utils";


import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronLeft, X } from "lucide-react";

import { formatWorkAreaLabel, GRADES, WORK_AREAS } from "@/components/app/employees/employee-form.constants";
import { useCreateEmployee, type CreateEmployeeDto } from "@/hooks/useEmployees";
import { getDeletedPhoneMatch, type DeletedPhoneMatch } from "@/components/app/employees/deleted-phone-match";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { Button, ButtonLoadingContent } from "@/components/ui/button";
import { employeeMessages } from "@/features/employees/messages";
import { EmployeeSmsAutomationField } from "@/components/app/employees/EmployeeSmsAutomationField";
import { useNavigationPending } from "@/hooks/use-navigation-pending";
import { api } from "@/lib/api/client";
import { t } from "@/lib/i18n/translations";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { useLocale } from "@/providers/LocaleProvider";
import { useFieldMessages } from "@/hooks/use-field-messages";
import {
  focusFirstInvalidField,
  pickSlotMessage,
  type FieldSpec,
  type SlotMessage,
  type SlotTone,
} from "@/lib/validations/field-message";
import { useEmployeeDialogStore } from "@/stores/employee-dialog-store";
import { useEmployeeWizardStore } from "@/stores/employee-wizard-store";

import styles from "./page.module.css";

const PHONE_DUPLICATE_CHECK_MAX_RETRIES = 3;
const PHONE_DUPLICATE_CHECK_RETRY_DELAY_MS = 1000;
const TOTAL_STEPS = 2;

const GRADE_STARS: Record<string, string> = {
  "프리미엄": "★★★",
  "베스트": "★★",
  "스탠다드": "★",
};

const WORK_AREA_DISPLAY_ORDER = [
  "인천 부평구",
  "인천 계양구",
  "인천 연수구",
  "인천 남동구",
  "인천 미추홀구",
  "인천 서구",
  "인천 중구",
  "인천 동구",
] as const;

const ORDERED_WORK_AREAS = WORK_AREA_DISPLAY_ORDER.filter((area) =>
  (WORK_AREAS as readonly string[]).includes(area)
);

const getPhoneDuplicateCheckFailedMessage = (locale: "ko" | "en"): string =>
  locale === "ko"
    ? "문제가 발생했어요. 새로고침 해주세요."
    : "Something went wrong. Please refresh and try again.";

const getPhoneDuplicateCheckPendingMessage = (locale: "ko" | "en"): string =>
  locale === "ko"
    ? "번호를 확인하고 있습니다."
    : "Checking the number.";

type EmployeeWizardValidatedField = "name" | "phone" | "workArea";

// DOM id of each validated field, used to focus the first problem on "다음"/"등록".
const FIELD_DOM_IDS: Readonly<Record<EmployeeWizardValidatedField, string>> = {
  name: "employee-name",
  phone: "employee-phone",
  workArea: "employee-work-area",
};

/** Always-on guidance for the open-to-next-work field, shown in its label-row slot. */
const OPEN_STATUS_GUIDANCE = "고객 매칭 노출 · 언제든 변경";

const SLOT_TONE_CLASS_NAMES: Readonly<Record<SlotTone, string>> = {
  muted: styles.slot_muted,
  ok: styles.slot_ok,
  err: styles.slot_err,
  pending: styles.slot_pending,
};

export function sanitizeReturnTo(path: string | null): string | null {
  if (!path) return null;
  // isSameOriginPath resolves the value the way a browser (and
  // router.push) actually resolves it, not a bare prefix check: a bare
  // `startsWith("/") && !startsWith("//")` check cannot see that
  // "/\evil.test" resolves to the host "evil.test", exactly like
  // "//evil.test" does — and searchParams.get() already decodes a
  // "%5C"-encoded query value to a literal backslash before this runs.
  if (!isSameOriginPath(path)) return null;
  return path;
}

function buildReturnUrl(basePath: string, params: Record<string, string | null>) {
  const [pathname, queryString] = basePath.split("?", 2);
  const nextParams = new URLSearchParams(queryString ?? "");

  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      nextParams.set(key, value);
    }
  });

  const query = nextParams.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export default function NewEmployeePage() {
  const router = useRouter();
  const { isNavigationPending, startNavigation } = useNavigationPending();
  const searchParams = useSearchParams();
  const locale = useLocale();
  const createEmployee = useCreateEmployee();
  const prefillName = useEmployeeDialogStore((state) => state.prefillName);
  const clearPrefillName = useEmployeeDialogStore((state) => state.clearPrefillName);
  const store = useEmployeeWizardStore();
  const { currentStep, setField, setCurrentStep, reset } = store;

  const [error, setError] = useState<string | null>(null);
  const [deletedPhoneMatch, setDeletedPhoneMatch] = useState<(DeletedPhoneMatch & { dto: CreateEmployeeDto }) | null>(null);
  // Keep only the displayed detail after clearing the pending match for the exit animation.
  const [deletedPhoneDetail, setDeletedPhoneDetail] = useState<string>();
  const [isCheckingPhoneDuplicate, setIsCheckingPhoneDuplicate] = useState(false);
  const [isPhoneDuplicate, setIsPhoneDuplicate] = useState(false);
  const [hasPhoneDuplicateCheckFailed, setHasPhoneDuplicateCheckFailed] = useState(false);
  const [lastCheckedPhoneDigits, setLastCheckedPhoneDigits] = useState<string | null>(null);

  const phoneDigits = useMemo(() => store.phone.replace(/\D/g, ""), [store.phone]);
  const fieldSpecs: Record<EmployeeWizardValidatedField, FieldSpec> = {
    name: { kind: "text", label: t(locale, "employees.form.name"), required: true },
    phone: { kind: "phone", label: t(locale, "employees.form.phone"), required: true, mobileOnly: true },
    // Only tracks "had a selection" / "submitted"; its text is the work-area copy below.
    workArea: { kind: "text", label: t(locale, "employees.form.work-area"), required: true },
  };
  const fieldMessages = useFieldMessages<EmployeeWizardValidatedField>({
    values: {
      name: store.name,
      phone: store.phone,
      workArea: store.workArea.length > 0 ? "selected" : "",
    },
    specs: fieldSpecs,
    locale,
  });
  const phoneStatusMessage: SlotMessage | null = phoneDigits.length === 11
    ? hasPhoneDuplicateCheckFailed
      ? { text: getPhoneDuplicateCheckFailedMessage(locale), tone: "err" }
      : isPhoneDuplicate
        ? { text: t(locale, "employees.form.error-phone-duplicate"), tone: "err" }
        : isCheckingPhoneDuplicate
          ? { text: getPhoneDuplicateCheckPendingMessage(locale), tone: "pending" }
          : lastCheckedPhoneDigits === phoneDigits
            ? { text: "등록 가능한 번호입니다.", tone: "ok" }
            : null
    : null;
  const phoneMessage = pickSlotMessage(fieldMessages.slot("phone"), phoneStatusMessage);
  const nameMessage = fieldMessages.slot("name");
  const workAreaMessage: SlotMessage = fieldMessages.slot("workArea")
    ? { text: t(locale, "employees.form.work-area-required"), tone: "err" }
    : { text: `${store.workArea.length}개 선택됨 · 복수 선택 가능`, tone: "muted" };

  const returnTo = useMemo(
    () => sanitizeReturnTo(searchParams.get("returnTo")),
    [searchParams]
  );
  const target = searchParams.get("target");

  useEffect(() => {
    if (prefillName && !store.name) {
      setField("name", prefillName);
      clearPrefillName();
    }
  }, [clearPrefillName, prefillName, setField, store.name]);

  useEffect(() => {
    if (phoneDigits.length !== 11) {
      return;
    }

    const abortController = new AbortController();

    const waitForRetryDelay = () =>
      new Promise<void>((resolve) => {
        const finish = () => {
          abortController.signal.removeEventListener("abort", handleAbort);
          resolve();
        };

        const timeoutId = setTimeout(finish, PHONE_DUPLICATE_CHECK_RETRY_DELAY_MS);

        const handleAbort = () => {
          clearTimeout(timeoutId);
          finish();
        };

        if (abortController.signal.aborted) {
          handleAbort();
          return;
        }

        abortController.signal.addEventListener("abort", handleAbort, { once: true });
      });

    const checkPhoneDuplicate = async () => {
      setIsCheckingPhoneDuplicate(true);
      setIsPhoneDuplicate(false);
      setHasPhoneDuplicateCheckFailed(false);
      setLastCheckedPhoneDigits(null);

      let attempt = 0;

      while (!abortController.signal.aborted && attempt <= PHONE_DUPLICATE_CHECK_MAX_RETRIES) {
        try {
          const response = await api.get("/employees/check-phone", {
            params: { phone: phoneDigits },
            signal: abortController.signal,
          });

          if (!abortController.signal.aborted) {
            setIsPhoneDuplicate(response.data?.exists === true);
            setHasPhoneDuplicateCheckFailed(false);
            setLastCheckedPhoneDigits(phoneDigits);
          }
          return;
        } catch {
          if (abortController.signal.aborted) {
            return;
          }

          attempt += 1;
          if (attempt > PHONE_DUPLICATE_CHECK_MAX_RETRIES) {
            setIsPhoneDuplicate(false);
            setHasPhoneDuplicateCheckFailed(true);
            return;
          }

          await waitForRetryDelay();
        }
      }
    };

    void checkPhoneDuplicate().finally(() => {
      if (!abortController.signal.aborted) {
        setIsCheckingPhoneDuplicate(false);
      }
    });

    return () => {
      abortController.abort();
      setIsCheckingPhoneDuplicate(false);
    };
  }, [phoneDigits]);

  const isStepSatisfied = (step: number): boolean => {
    switch (step) {
      case 0:
        return (
          fieldMessages.invalidFields(["name", "phone"]).length === 0 &&
          !isCheckingPhoneDuplicate &&
          lastCheckedPhoneDigits === phoneDigits &&
          !hasPhoneDuplicateCheckFailed &&
          !isPhoneDuplicate
        );
      case 1:
        return store.workArea.length > 0;
      default:
        return true;
    }
  };

  const validateStep = (step: number): boolean => {
    if (isStepSatisfied(step)) return true;

    // Each problem is shown in its own field's message slot; reveal them all and
    // take the user to the first one. Only a failed duplicate-check request,
    // which belongs to no single field, goes to the form-level error box.
    fieldMessages.markSubmitted();
    const invalidFields = fieldMessages.invalidFields(step === 0 ? ["name", "phone"] : ["workArea"]);
    if (invalidFields.length > 0) {
      focusFirstInvalidField(invalidFields.map((field) => FIELD_DOM_IDS[field]));
    } else if (step === 0) {
      if (hasPhoneDuplicateCheckFailed) {
        setError(getUserErrorMessage(getPhoneDuplicateCheckFailedMessage(locale)));
      }
      focusFirstInvalidField([FIELD_DOM_IDS.phone]);
    }
    return false;
  };

  const activeStep = Math.min(Math.max(currentStep, 0), TOTAL_STEPS - 1);
  const isFirstStep = activeStep === 0;
  const isLastStep = activeStep === TOTAL_STEPS - 1;
  const progress = ((activeStep + 1) / TOTAL_STEPS) * 100;
  const activeStepTitle = activeStep === 0 ? "기본 정보" : "근무 정보";
  const activeStepDescription =
    activeStep === 0
      ? "제공인력님의 기본 정보를 입력해주세요."
      : "근무 지역과 다음 배정 가능 여부를 선택해주세요.";
  const selectedSummary = [store.name.trim(), store.grade].filter(Boolean);
  const isBusy = createEmployee.isPending || isNavigationPending;
  const isNextButtonDisabled = isBusy;

  const handleStepChange = (nextStep: number) => {
    if (nextStep > currentStep && !validateStep(currentStep)) {
      return;
    }

    setError(null);
    setCurrentStep(nextStep);
  };

  const handleComplete = async (onDeletedPhoneMatch?: CreateEmployeeDto["onDeletedPhoneMatch"]) => {
    if (isBusy) return;
    if (!validateStep(currentStep)) {
      return;
    }

    setError(null);
    const dto: CreateEmployeeDto = onDeletedPhoneMatch && deletedPhoneMatch
      ? { ...deletedPhoneMatch.dto, onDeletedPhoneMatch }
      : store.getCreateDto();
    try {
      const newEmployee = await createEmployee.mutateAsync(dto);

      setDeletedPhoneMatch(null);
      reset();

      if (returnTo) {
        const safeTarget = target === "primary" || target === "secondary" ? target : null;
        startNavigation();
        router.push(
          buildReturnUrl(returnTo, {
            employeeCreatedId: String(newEmployee.id),
            target: safeTarget,
          })
        );
        return;
      }

      startNavigation();
      router.push(`/employees?id=${newEmployee.id}`);
    } catch (err: unknown) {
      const match = getDeletedPhoneMatch(err);
      if (match) {
        setDeletedPhoneDetail(match.detail || undefined);
        setDeletedPhoneMatch({ ...match, dto });
        return;
      }
      setDeletedPhoneMatch(null);
      setError(getUserErrorMessage(err, t(locale, "employees.form.error-create-failed")));
    }
  };
  const handleExit = () => {
    if (isBusy) return;
    reset();
    router.push(returnTo ?? "/employees");
  };

  const handleNext = () => {
    if (isLastStep) {
      void handleComplete();
      return;
    }

    handleStepChange(activeStep + 1);
  };

  const handlePrev = () => {
    if (!isFirstStep) {
      handleStepChange(activeStep - 1);
    }
  };

  return (
    <>
    <div
      className={styles.page}
      data-component="mobile_employees-new_screen_root"
      data-slot="employees-new-page-shell"
    >
      <div className={styles.navbar} data-component="mobile_employees-new_screen_root_navbar">
        <button
          className={styles.navbarIconButton}
          type="button"
          onClick={handleExit}
          disabled={isBusy}
          aria-label={returnTo ? "이전 화면으로 돌아가기" : "제공인력 목록으로 돌아가기"}
        >
          <ChevronLeft aria-hidden="true" size={20} strokeWidth={2.5} />
        </button>
        <div className={styles.navbarTitle} data-component="mobile_employees-new_screen_root_navbar_title">
          {t(locale, "employees.form.create-title")}
        </div>
        <button
          className={styles.navbarIconButton}
          type="button"
          onClick={handleExit}
          disabled={isBusy}
          aria-label="닫기"
        >
          <X aria-hidden="true" size={20} strokeWidth={2.5} />
        </button>
      </div>

      <div className={styles.wizardContent} data-component="mobile_employees-new_screen_root_wizard">
        <div className={styles.wizardHeader} data-component="mobile_employees-new_screen_root_wizard_header">
          <div className={styles.progressRow} data-component="mobile_employees-new_screen_root_wizard_header_progress-row">
            <div className={styles.progressTrack} data-component="mobile_employees-new_screen_root_wizard_header_progress-row_progress-track">
              <div
                className={styles.progressFill}
                data-component="mobile_employees-new_screen_root_wizard_header_progress-row_progress-track_progress-fill"
                style={{ width: `${progress}%` }}
              />
            </div>
            <div className={styles.stepCount} data-component="mobile_employees-new_screen_root_wizard_header_progress-row_step-count">
              <span>{activeStep + 1}</span> / {TOTAL_STEPS} 단계
            </div>
          </div>
          <div className={styles.stepTitle} data-component="mobile_employees-new_screen_root_wizard_header_step-title">{activeStepTitle}</div>
          <div className={styles.stepDescription} data-component="mobile_employees-new_screen_root_wizard_header_step-description">
            {activeStepDescription}
          </div>
        </div>

        {activeStep === 1 && selectedSummary.length > 0 && (
          <div className={styles.summaryPills} data-component="mobile_employees-new_screen_root_wizard_summary-pills">
            {selectedSummary.map((summary) => (
              <span className={styles.summaryPill} key={summary}>
                {summary}
              </span>
            ))}
          </div>
        )}

        <div
          className={cn(styles.formScroll, activeStep === 0 ? styles.activeStep : styles.hiddenStep)}
          data-component="mobile_employees-new_screen_root_wizard_basic-step"
        >
          <div className={styles.formCard} data-component="mobile_employees-new_screen_root_wizard_basic-step_basic-card">
            <div className={styles.formRow} data-component="mobile_employees-new_screen_root_wizard_basic-step_basic-card_name-field">
              <div className={styles.fieldHeader} data-component="mobile_employees-new_screen_root_wizard_basic-step_basic-card_name-field_header">
                <label htmlFor="employee-name" className={styles.formLabel}>
                  {t(locale, "employees.form.name")} <span className={styles.required}>*</span>
                </label>
                <span
                  id="employee-name-message"
                  className={cn(styles.formSlot, SLOT_TONE_CLASS_NAMES[nameMessage?.tone ?? "muted"])}
                  aria-live="polite"
                  data-component="mobile_employees-new_screen_root_wizard_basic-step_basic-card_name-field_helper"
                >
                  {nameMessage?.text}
                </span>
              </div>
              <input
                id="employee-name"
                className={cn(styles.formInput, nameMessage?.tone === "err" && styles.formInputError)}
                value={store.name}
                onChange={(event) => {
                  setField("name", event.target.value);
                  setError(null);
                }}
                {...fieldMessages.bind("name")}
                placeholder="홍길동"
                aria-required="true"
                aria-invalid={nameMessage?.tone === "err"}
                aria-describedby="employee-name-message"
                required
              />
            </div>

            <div className={styles.formRow} data-component="mobile_employees-new_screen_root_wizard_basic-step_basic-card_phone-field">
              <div className={styles.fieldHeader} data-component="mobile_employees-new_screen_root_wizard_basic-step_basic-card_phone-field_header">
                <label htmlFor="employee-phone" className={styles.formLabel}>
                  {t(locale, "employees.form.phone")} <span className={styles.required}>*</span>
                </label>
                <span
                  id="employee-phone-message"
                  className={cn(styles.formSlot, SLOT_TONE_CLASS_NAMES[phoneMessage?.tone ?? "muted"])}
                  aria-live="polite"
                  data-component="mobile_employees-new_screen_root_wizard_basic-step_basic-card_phone-field_helper"
                >
                  {phoneMessage?.tone === "ok" ? "✓ " : ""}
                  {phoneMessage?.text}
                </span>
              </div>
              <input
                id="employee-phone"
                className={cn(styles.formInput, phoneMessage?.tone === "err" && styles.formInputError)}
                value={store.phone}
                onChange={(event) => {
                  setField("phone", formatKoreanPhoneNumber(event.target.value));
                  setError(null);
                }}
                {...fieldMessages.bind("phone")}
                placeholder="010-1234-5678"
                type="tel"
                inputMode="numeric"
                maxLength={20}
                aria-invalid={phoneMessage?.tone === "err"}
                aria-required="true"
                aria-describedby="employee-phone-message"
                required
              />
            </div>
          </div>

          <div className={styles.formCard} data-component="mobile_employees-new_screen_root_wizard_basic-step_grade-card">
            <div className={styles.cardTitleRow} data-component="mobile_employees-new_screen_root_wizard_basic-step_grade-card_title">
              <span className={styles.cardTitleText}>
                {t(locale, "employees.form.grade")} <span className={styles.required}>*</span>
              </span>
              <span
                id="employee-grade-message"
                className={cn(styles.formSlot, styles.slot_muted)}
                aria-live="polite"
                data-component="mobile_employees-new_screen_root_wizard_basic-step_grade-card_helper"
              />
            </div>
            <div className={styles.gradeRow} aria-describedby="employee-grade-message" data-component="mobile_employees-new_screen_root_wizard_basic-step_grade-card_grade-field">
              {GRADES.map((grade) => {
                const isSelected = store.grade === grade;

                return (
                  <button
                    className={cn(styles.gradeChip, isSelected && styles.selected)}
                    type="button"
                    key={grade}
                    onClick={() => {
                      setField("grade", grade);
                      setError(null);
                    }}
                    aria-pressed={isSelected}
                  >
                    <span className={styles.gradeName}>{grade}</span>
                    <span className={styles.gradeSub}>{GRADE_STARS[grade] ?? "★"}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {error && activeStep === 0 && (
            <div className={styles.errorBox} data-component="mobile_employees-new_screen_root_wizard_basic-step_error">
              {error && getUserErrorMessage(error)}
            </div>
          )}
        </div>

        <div
          className={cn(styles.formScroll, activeStep === 1 ? styles.activeStep : styles.hiddenStep)}
          data-component="mobile_employees-new_screen_root_wizard_work-step"
        >
          <div className={styles.formCard} data-component="mobile_employees-new_screen_root_wizard_work-step_work-area-card">
            <div className={styles.cardTitleRow} data-component="mobile_employees-new_screen_root_wizard_work-step_work-area-card_title">
              <span className={styles.cardTitleText}>
                {t(locale, "employees.form.work-area")} <span className={styles.required}>*</span>
              </span>
              <span
                id="employee-work-area-message"
                className={cn(styles.formSlot, SLOT_TONE_CLASS_NAMES[workAreaMessage.tone])}
                aria-live="polite"
                data-component="mobile_employees-new_screen_root_wizard_work-step_work-area-card_helper"
              >
                {workAreaMessage.text}
              </span>
            </div>
            <div
              id="employee-work-area"
              className={styles.areaRow}
              data-component="mobile_employees-new_screen_root_wizard_work-step_work-area-card_options"
              aria-describedby="employee-work-area-message"
            >
              {ORDERED_WORK_AREAS.map((area) => {
                const isSelected = store.workArea.includes(area);

                return (
                  <button
                    key={area}
                    type="button"
                    onClick={() => {
                      setField(
                        "workArea",
                        isSelected
                          ? store.workArea.filter((selectedArea) => selectedArea !== area)
                          : [...store.workArea, area]
                      );
                      setError(null);
                    }}
                    className={cn(styles.areaChip, isSelected && styles.selected)}
                    aria-pressed={isSelected}
                  >
                    {formatWorkAreaLabel(area)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.formCard} data-component="mobile_employees-new_screen_root_wizard_work-step_open-status-card">
            <div className={styles.cardTitleRow} data-component="mobile_employees-new_screen_root_wizard_work-step_open-status-card_title">
              <span className={styles.cardTitleText}>{t(locale, "employees.form.open-to-next-work")}</span>
              <span
                id="employee-open-status-message"
                className={cn(styles.formSlot, styles.slot_muted)}
                aria-live="polite"
                data-component="mobile_employees-new_screen_root_wizard_work-step_open-status-card_helper"
              >
                {OPEN_STATUS_GUIDANCE}
              </span>
            </div>
            <div className={styles.openRow} aria-describedby="employee-open-status-message" data-component="mobile_employees-new_screen_root_wizard_work-step_open-status-card_options">
              {[
                { value: true, label: "배정 가능", tone: "ok" },
                { value: false, label: "배정 불가", tone: "no" },
              ].map((option) => {
                const isSelected = store.openToNextWork === option.value;

                return (
                  <button
                    className={cn(
                      styles.openChip,
                      isSelected && styles.selected,
                      isSelected && styles[option.tone]
                    )}
                    type="button"
                    key={String(option.value)}
                    onClick={() => {
                      setField("openToNextWork", option.value);
                      setError(null);
                    }}
                    aria-pressed={isSelected}
                  >
                    <span className={styles.openIcon}>
                      {option.value ? (
                        <Check aria-hidden="true" size={16} strokeWidth={2.8} />
                      ) : (
                        <X aria-hidden="true" size={16} strokeWidth={2.8} />
                      )}
                    </span>
                    <span className={styles.openLabel}>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <EmployeeSmsAutomationField data-component="mobile_employees-new_screen_root_wizard_work-step_sms-automation"
            checked={store.smsAutomationEnabled} onCheckedChange={(checked) => setField("smsAutomationEnabled", checked)} disabled={isBusy} />
          {error && activeStep === 1 && (
            <div className={styles.errorBox} data-component="mobile_employees-new_screen_root_wizard_work-step_error">
              {error && getUserErrorMessage(error)}
            </div>
          )}
        </div>
        <div className={styles.actions} data-component="mobile_employees-new_screen_root_wizard_actions">
          <button
            className={cn(styles.actionButton, styles.secondary)}
            type="button"
            onClick={handlePrev}
            disabled={isFirstStep}
          >
            이전
          </button>
          <button
            className={cn(isBusy && "relative", styles.actionButton, styles.primary)}
            type="button"
            onClick={handleNext}
            disabled={isBusy || isNextButtonDisabled}
            aria-busy={isBusy || undefined}
            data-loading={isBusy ? "" : undefined}
          >
            <ButtonLoadingContent loading={isBusy} loadingLabel="등록 중">
              {isLastStep ? "✓ 등록" : "다음 →"}
            </ButtonLoadingContent>
          </button>
        </div>
      </div>
    </div>
    <MobileTwoButtonModal
      data-component="mobile_employees-new_screen_root_deleted-phone-choice"
      open={deletedPhoneMatch !== null}
      title={employeeMessages[locale].deletedPhoneChoice}
      description={deletedPhoneDetail ? `${deletedPhoneDetail} ${employeeMessages[locale].deletedPhoneChoice}` : undefined}
      cancelLabel={employeeMessages[locale].cancel}
      confirmLabel={deletedPhoneMatch?.name !== undefined
        ? locale === "en" ? `Restore ${deletedPhoneMatch.name}` : `${deletedPhoneMatch.name}님 복원`
        : employeeMessages[locale].restoreDeleted}
      confirmVariant="default"
      loading={isBusy}
      onOpenChange={(nextOpen) => { if (!nextOpen && !isBusy) setDeletedPhoneMatch(null); }}
      onCancel={() => { if (!isBusy) setDeletedPhoneMatch(null); }}
      onConfirm={() => handleComplete("restore")}
    >
      <Button
        data-component="mobile_employees-new_screen_root_deleted-phone-choice_register-new"
        type="button"
        variant="outline"
        disabled={isBusy}
        onClick={() => void handleComplete("register_new")}
      >
        {employeeMessages[locale].registerNew}
      </Button>
    </MobileTwoButtonModal>
    </>
  );
}
