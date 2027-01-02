import type { ContractJob } from "@/lib/eformsign/document-jobs-contract";
import { DocumentJobRequestError } from "@/services/document-jobs";

export const DESKTOP_RECOVERY_GUIDANCE = "이 작업은 모바일에서 수동으로 처리할 수 없어요. PC의 전자문서 작업에서 확인해 주세요.";

export function canOpenManualRecovery(job: ContractJob): boolean {
  return !job.claimed && job.jobType === "create_document" && job.recoveryPresentation === "iframe"
    && (job.recoveryKind === "manual_send" || job.recoveryKind === "verify_result");
}

export function jobOperation(job: ContractJob): string {
  return job.jobType === "create_document" ? "서비스 계약서 생성" : "서비스 계약서 검토 완료";
}

export function jobStatus(job: ContractJob): string {
  return job.status === "requires_attention" ? "확인 필요" : "처리 실패";
}

export function jobFailureReason(job: ContractJob): string | null {
  switch (job.failureReasonCode) {
    case "PROVIDER_STATE_UNAVAILABLE": return "이폼사인에서 전송 결과를 확인하지 못했어요.";
    case "PRE_SEND_RETRY_EXHAUSTED": return "자동 처리 시도 횟수를 초과했어요.";
    case "JOB_TARGET_NOT_OWNED_BY_BRANCH": return "이 지점에서 처리할 수 없는 작업이에요.";
    case "RECOVERY_PAYLOAD_EXPIRED": return "작업 내용을 보관하는 기간이 지났어요.";
    default: return job.recoveryKind === "verify_result" ? "전송 결과를 확인하지 못했어요." : null;
  }
}

const jobDateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function formatJobDate(value: string | null): string | null {
  return value ? jobDateTime.format(new Date(value)).replaceAll("-", ".") : null;
}

export function describeJobError(error: unknown, fallback: string): string {
  if (!(error instanceof DocumentJobRequestError)) return fallback;
  if (error.code === "BRANCH_SELECTION_REQUIRED") return "선택한 지점이 변경되었어요. 목록에서 다시 확인해 주세요.";
  if (error.code === "RECOVERY_UNSUPPORTED") return DESKTOP_RECOVERY_GUIDANCE;
  if (error.code === "MANUAL_RECOVERY_CLAIMED") return "다른 곳에서 처리 중이에요. 잠시 후 목록에서 다시 확인해 주세요.";
  if (error.status === 401) return "로그인 상태를 확인한 뒤 다시 시도해 주세요.";
  if (error.status === 403) return "이 작업을 처리할 권한이 없어요. 지점 관리자에게 문의해 주세요.";
  if (error.status === 404 || error.status === 409) return "작업 상태가 바뀌었어요. 목록에서 다시 확인해 주세요.";
  if (error.status === 410) return "작업 내용을 보관하는 기간이 지났어요.";
  return fallback;
}
