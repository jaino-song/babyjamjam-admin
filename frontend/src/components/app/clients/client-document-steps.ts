import type { StepperStep } from "@/components/app/v3/Stepper";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { extractCustomerSignedTimestamp, extractOpenEvents } from "@/lib/eformsign/document-details";
import { isCustomerSignedDisplayStatus, type resolveDocDisplayStatus } from "@/lib/eformsign/status-codes";
import type { EformsignDocument } from "@/lib/eformsign/types";
import type { LocalEformsignDocRecord } from "@/services/api";

type DisplayStatus = ReturnType<typeof resolveDocDisplayStatus>;

/** Statuses whose next step is not coming, so no step is drawn as the current one. */
const CLOSED_STATUSES: ReadonlySet<DisplayStatus> = new Set(["revoked", "expired", "voided"]);

/** "2026.12.09" → "12.09": the step captions have no room for the year. */
function shortDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const formatted = formatDateForDisplay(value, "");
  return /^\d{4}\D(\d{2}\D\d{2})$/.exec(formatted)?.[1].replace(/\D/, ".") ?? "";
}

function completedDate(detail: EformsignDocument | undefined, status: DisplayStatus): string {
  return status === "completed" ? shortDate(detail?.updated_date) : "";
}

export interface ClientDocumentSteps {
  steps: StepperStep[];
  /** Undefined when the document is closed: only the reached steps are filled. */
  activeStep: number | undefined;
}

function withActiveStep(steps: StepperStep[], status: DisplayStatus): ClientDocumentSteps {
  if (CLOSED_STATUSES.has(status)) return { steps, activeStep: undefined };
  const next = steps.findIndex((step) => !step.done);
  return { steps, activeStep: next === -1 ? steps.length : next };
}

/** The detail adds who opened and signed when; without it the list row still decides what is done. */
export function buildContractSteps(
  doc: LocalEformsignDocRecord,
  detail: EformsignDocument | undefined,
  status: DisplayStatus,
): ClientDocumentSteps {
  const isSigned = isCustomerSignedDisplayStatus(status);
  const isCompleted = status === "completed";
  const openedAt = extractOpenEvents(detail).reduce<number | null>(
    (first, { timestamp }) => (first === null || timestamp < first ? timestamp : first),
    null,
  );
  const sent = shortDate(doc.createdDate);
  return withActiveStep([
    { label: "생성", done: true, caption: sent },
    { label: "발송", done: true, caption: sent },
    { label: "열람", done: isSigned || openedAt !== null, caption: shortDate(openedAt) },
    { label: "서명", done: isSigned, caption: isSigned ? shortDate(extractCustomerSignedTimestamp(detail)) : "" },
    { label: "기관 검토", done: isCompleted, caption: "" },
    { label: "완료", done: isCompleted, caption: completedDate(detail, status) },
  ], status);
}

/** A 제공기록지 document exists only once every session is recorded, so it starts at 문서 생성. */
export function buildServiceRecordSteps(
  doc: LocalEformsignDocRecord,
  detail: EformsignDocument | undefined,
  status: DisplayStatus,
): ClientDocumentSteps {
  const isCompleted = status === "completed";
  return withActiveStep([
    { label: "기록 완료", done: true, caption: "" },
    { label: "문서 생성", done: true, caption: shortDate(doc.createdDate) },
    { label: "기관 검토", done: isCompleted, caption: "" },
    { label: "완료", done: isCompleted, caption: completedDate(detail, status) },
  ], status);
}
