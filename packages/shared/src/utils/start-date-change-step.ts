import { isoDateInKorea } from "./business-days";

/** The SERVICE_RECORD_START_DATE_LOCKED extension (see ProblemDetails.startDateLock). */
export interface StartDateChangeLock {
    serviceStarted: boolean;
    recordedSessionCount: number;
    finalized?: true;
}

export type StartDateChangeStep = "started" | "records";

/**
 * The question a locked start-date change asks. A null result skips the question and
 * still uses CONFIRM_STARTED if the server requires confirmation.
 *
 * Finalization or written sessions take precedence and open the records question.
 * "서비스 시작 후 변경" is asked only if no other confirmation was shown and the service
 * is running (진행중). The saved end date is inclusive and evaluated in Korea.
 */
export function getStartDateChangeStep(
    lock: StartDateChangeLock,
    savedEndDate: string | null | undefined,
    options?: { today?: string; otherConfirmationShown?: boolean },
): StartDateChangeStep | null {
    if (lock.finalized || lock.recordedSessionCount > 0) return "records";
    if (!lock.serviceStarted || options?.otherConfirmationShown === true) return null;
    const endDate = savedEndDate ? savedEndDate.slice(0, 10) : "";
    const today = options?.today ?? isoDateInKorea();
    const ended = endDate !== "" && today > endDate;
    return ended ? null : "started";
}
