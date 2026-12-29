import { AxiosError, AxiosHeaders } from "axios";
import {
  createProblemDetails,
  MESSAGE_JOB_RESEND_COPY,
  MESSAGE_RECEIPT_RECOVERY_REFUSED_REASON,
  normalizeMessageHistoryPresentation,
  type MessageLogRecord,
} from "@babyjamjam/shared";
import { canRetryFailedHistory, canResendSetupJob, retryMessageHistory, resendMessageTriggerJob } from "./retry-history";

describe("shared resend feedback", () => {
  const conflict = new AxiosError("internal", "ERR_BAD_REQUEST", undefined, undefined, {
    status: 409, statusText: "Conflict", data: { message: "internal" }, headers: {}, config: { headers: new AxiosHeaders() },
  });
  it("uses conflict copy for log retry 409", async () => {
    expect(await retryMessageHistory(jest.fn().mockRejectedValue(conflict), 42))
      .toEqual({ variant: "destructive", description: MESSAGE_JOB_RESEND_COPY.conflict });
  });
  it("explains why a failed message was not resent to a new number", async () => {
    const problem = createProblemDetails({ code: "MESSAGE_RESEND_DELIVERY_UNCONFIRMED", requestId: "req-42" });
    const error = new AxiosError("internal", "ERR_BAD_REQUEST", undefined, undefined, {
      status: 409, statusText: "Conflict", data: problem, headers: {}, config: { headers: new AxiosHeaders() },
    });

    expect(await retryMessageHistory(jest.fn().mockRejectedValue(error), 42)).toEqual({
      variant: "destructive",
      description: "이전 번호로 전달됐는지 확인되지 않아 새 번호로 재발송하지 않았어요. 필요하면 새 문자를 보내 주세요.",
    });
  });
  it("uses conflict copy for job resend 409", async () => {
    expect(await resendMessageTriggerJob(jest.fn().mockRejectedValue(conflict), "job"))
      .toEqual({ variant: "destructive", description: MESSAGE_JOB_RESEND_COPY.conflict });
  });
  it("requires a numeric failed log and management permission", () => {
    expect(canRetryFailedHistory({ id: 42, status: "failed", isOutdatedDraft: false }, true)).toBe(true);
    expect(canRetryFailedHistory({ id: "42", status: "failed", isOutdatedDraft: false }, true)).toBe(false);
    expect(canRetryFailedHistory({ id: 42, status: "failed", isOutdatedDraft: false }, false)).toBe(false);
  });
  it.each([
    ["carrying the retired-draft key", { supersededTriggerJobId: "job" }, false],
    ["without the key", {}, true],
  ])("decides the retry of a failed log %s", (_label, variables, expected) => {
    const log = {
      id: 42, status: "failed", templateKey: "SERVICE_END_NOTICE", provider: "aligo_sms", variables,
    } as unknown as MessageLogRecord;
    expect(canRetryFailedHistory(normalizeMessageHistoryPresentation(log), true)).toBe(expected);
  });
  it("requires a setup job with a trigger job id and management permission", () => {
    const row = { provider: "message_job", status: "needs_setup", triggerJobId: "job" };
    expect(canResendSetupJob(row, true)).toBe(true);
    expect(canResendSetupJob(row, false)).toBe(false);
    expect(canResendSetupJob({ ...row, triggerJobId: null }, true)).toBe(false);
    expect(canResendSetupJob({ ...row, provider: "sms" }, true)).toBe(false);
  });
  it.each([
    ["sent", undefined, "success", MESSAGE_JOB_RESEND_COPY.success],
    ["needs_setup", undefined, "destructive", MESSAGE_JOB_RESEND_COPY.stillNeedsSetup],
    ["canceled", "사유", "destructive", `${MESSAGE_JOB_RESEND_COPY.notSent} 사유`],
    ["failed", undefined, "destructive", MESSAGE_JOB_RESEND_COPY.failure],
  ] as const)("keeps the global %s feedback", async (status, reason, variant, description) => {
    const resend = jest.fn().mockResolvedValue({ status, reason });
    expect(await resendMessageTriggerJob(resend, "job")).toEqual({ variant, description });
    expect(resend).toHaveBeenCalledWith("job");
  });
  it.each([
    [
      "shows the sentence for the refused-receipt token",
      "receipt_recovery_not_proven",
      `${MESSAGE_JOB_RESEND_COPY.notSent} ${MESSAGE_RECEIPT_RECOVERY_REFUSED_REASON}`,
    ],
    ["shows only the not-sent copy for an unreadable reason", "some_machine_token", MESSAGE_JOB_RESEND_COPY.notSent],
    [
      "keeps a Korean reason",
      "사용자가 발송을 취소함",
      `${MESSAGE_JOB_RESEND_COPY.notSent} 사용자가 발송을 취소함`,
    ],
  ])("%s on a canceled job resend", async (_label, reason, description) => {
    const resend = jest.fn().mockResolvedValue({ status: "canceled", reason });
    expect(await resendMessageTriggerJob(resend, "job")).toEqual({ variant: "destructive", description });
  });
});
