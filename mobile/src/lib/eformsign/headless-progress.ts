import type {
    HeadlessProgressState,
    HeadlessProgressStep,
    HeadlessProgressStepKey,
} from "@babyjamjam/shared/types/eformsign";

export type {
    HeadlessProgressEvent,
    HeadlessProgressState,
    HeadlessProgressStep,
    HeadlessProgressStepKey,
} from "@babyjamjam/shared/types/eformsign";

export const CONTRACT_CREATION_PROGRESS_STEPS: readonly HeadlessProgressStep[] = [
    { key: "client-started", label: "전자문서 클라이언트 시작", errorLabel: "전자문서 클라이언트 시작 실패" },
    { key: "info-inserted", label: "이용자 정보 입력 완료", errorLabel: "이용자 정보 입력 실패" },
    { key: "creating", label: "전자문서 생성 중", errorLabel: "전자문서 생성 실패" },
    { key: "sent", label: "전자문서 전송 완료", errorLabel: "전자문서 전송 실패" },
];

export const CONTRACT_FINALIZE_PROGRESS_STEPS: readonly HeadlessProgressStep[] = [
    { key: "client-started", label: "전자문서 클라이언트 시작", errorLabel: "전자문서 클라이언트 시작 실패" },
    { key: "info-inserted", label: "서비스 종료일 적용중", errorLabel: "서비스 종료일 적용 실패" },
    { key: "creating", label: "전자문서 최종 확인중", errorLabel: "전자문서 최종 확인 실패" },
    { key: "sent", label: "전자문서 처리 완료", errorLabel: "전자문서 처리 실패" },
];

export const SERVICE_RECORD_FINALIZE_PROGRESS_STEPS: readonly HeadlessProgressStep[] =
    CONTRACT_FINALIZE_PROGRESS_STEPS.filter((step) => step.key !== "info-inserted");

export const INITIAL_HEADLESS_PROGRESS: HeadlessProgressState = {
    step: null,
    completed: false,
    failed: false,
};

export type HeadlessProviderFailureCode =
    | "template_workflow_config_invalid"
    | "template_workflow_unsupported"
    | "template_workflow_config_unavailable";

export const HEADLESS_PROVIDER_FAILURE_MESSAGES: Readonly<Record<HeadlessProviderFailureCode, string>> = Object.freeze({
    template_workflow_config_invalid:
        "이번 요청에서 계약서를 발송하지 않았어요. 계약서 템플릿 설정이 올바르지 않아요. 관리자에게 템플릿 설정을 확인하고 수정해 달라고 요청한 뒤 다시 시도해 주세요. 입력한 고객 정보와 날짜는 그대로 남아 있어요.",
    template_workflow_unsupported:
        "이번 요청에서 계약서를 발송하지 않았어요. 현재 계약서 템플릿에서 지원하지 않는 항목이 있어요. 관리자에게 템플릿 설정을 확인하고 항목을 수정해 달라고 요청한 뒤 다시 시도해 주세요. 입력한 고객 정보와 날짜는 그대로 남아 있어요.",
    template_workflow_config_unavailable:
        "이번 요청에서 계약서를 발송하지 않았어요. 계약서 템플릿 설정을 잠시 불러오지 못했어요. 잠시 후 다시 시도해 주세요. 입력한 고객 정보와 날짜는 그대로 남아 있어요.",
});

export function getHeadlessProviderFailureMessage(reason: unknown): string | null {
    if (typeof reason !== "string") return null;
    return Object.prototype.hasOwnProperty.call(HEADLESS_PROVIDER_FAILURE_MESSAGES, reason)
        ? HEADLESS_PROVIDER_FAILURE_MESSAGES[reason as HeadlessProviderFailureCode]
        : null;
}

export function createHeadlessProgressId(prefix = "headless"): string {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
        return crypto.randomUUID();
    }
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function isHeadlessProgressStepKey(
    value: string,
    steps: readonly HeadlessProgressStep[],
): value is HeadlessProgressStepKey {
    return steps.some((item) => item.key === value);
}

function getHeadlessProgressStepRank(
    step: HeadlessProgressStepKey | null | undefined,
    steps: readonly HeadlessProgressStep[],
): number {
    if (!step) return -1;
    return steps.findIndex((item) => item.key === step);
}

export function resolveNextHeadlessProgress(
    current: HeadlessProgressState,
    nextStep: HeadlessProgressStepKey,
    steps: readonly HeadlessProgressStep[],
): HeadlessProgressState {
    if (current.failed || current.completed) {
        return current;
    }

    const currentRank = getHeadlessProgressStepRank(current.step, steps);
    const nextRank = getHeadlessProgressStepRank(nextStep, steps);
    if (nextRank < 0 || nextRank <= currentRank) {
        return current;
    }

    return {
        step: nextStep,
        completed: nextStep === "sent",
        failed: false,
    };
}

export function resolveFailedHeadlessProgress(
    current: HeadlessProgressState,
    failedStep: string | undefined,
    steps: readonly HeadlessProgressStep[],
): HeadlessProgressState {
    if (current.failed || current.completed) {
        return current;
    }

    const step = failedStep && isHeadlessProgressStepKey(failedStep, steps)
        ? failedStep
        : current.step ?? "client-started";

    return {
        step,
        completed: false,
        failed: true,
    };
}

export function getSafeHeadlessFailureMessage(reason: string | undefined): string {
    const knownProviderFailureMessage = getHeadlessProviderFailureMessage(reason);
    if (knownProviderFailureMessage) return knownProviderFailureMessage;
    if (!reason) return "백엔드 자동 처리에 실패했어요. 잠시 후 다시 시도해 주세요";
    if (reason === "CLIENT_ASSIGNMENT_REQUIRED") return "고객의 제공인력 배정을 먼저 저장한 뒤 다시 시도해 주세요.";
    if (reason === "DOCUMENT_PROVIDER_MISMATCH") return "전자문서의 제공인력과 고객 배정 정보가 일치하지 않아요. 배정을 확인해 주세요.";
    if (reason === "CLIENT_SERVICE_TERMINATED") return "해지된 고객에게는 전자문서를 발송할 수 없어요.";
    // Token of the backend refusal for an end date earlier than the contract's printed start date.
    if (reason === "end_date_before_contract_start") return "종료일이 계약서에 적힌 시작일보다 빨라서 완료 처리하지 않았어요. 종료일을 확인해 주세요.";
    if (/timed out|timeout/i.test(reason)) return "백엔드 자동 처리 시간이 초과됐어요";
    if (/chromium|browser|executable/i.test(reason)) return "백엔드 브라우저를 실행하지 못했어요";
    if (/missing document_id/i.test(reason)) return "전자문서 전송 응답에서 문서 ID를 받지 못했어요";
    return "백엔드 자동 처리에 실패했어요";
}

// For an alert that locks the page and tells staff not to create the contract again: a sentence
// that asks for another try would contradict it, so such a reason gets no hint.
export function getLockedHeadlessFailureHint(reason: string | undefined): string | undefined {
    const message = getSafeHeadlessFailureMessage(reason);
    return message.includes("다시 시도") ? undefined : message;
}

export function shouldOpenFinalizeIframe(
    fallbackHint: "iframe" | "manual_check" | undefined,
    transportOutcomeUnknown: boolean,
): boolean {
    return !transportOutcomeUnknown && fallbackHint === "iframe";
}
