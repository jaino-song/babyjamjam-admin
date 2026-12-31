/**
 * `last_error_code` of a finalize job refused before any send because the end date is
 * earlier than the contract's printed start date. The refusal is permanent for that input:
 * the job fails at once and never holds its active key, so a corrected submission is new.
 */
export const END_DATE_BEFORE_CONTRACT_START_JOB_CODE = "END_DATE_BEFORE_CONTRACT_START";

export const CONTRACT_CREATION_GATE_TIMEOUT_JOB_CODE = "CONTRACT_CREATION_GATE_TIMEOUT";

const JOB_ERROR_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_:-]{0,79}$/;

export function toJobErrorCode(code: string): string {
    if (JOB_ERROR_CODE_PATTERN.test(code)) return code;

    const normalized = code.toUpperCase()
        .replace(/[^A-Z0-9_:-]/g, "_")
        .replace(/^[^A-Z0-9]+/, "")
        .slice(0, 80);
    return JOB_ERROR_CODE_PATTERN.test(normalized) ? normalized : "JOB_ERROR_CODE_INVALID";
}
