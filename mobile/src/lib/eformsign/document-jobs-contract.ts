import { z } from "zod";

import { manualRecoveryJobIdSchema } from "./manual-recovery-contract";

export const DOCUMENT_JOBS_BRANCH_HEADER = "x-expected-branch-id";
export const DOCUMENT_JOBS_PATH = "/api/eformsign-docs/jobs";
export const DOCUMENT_JOB_ACTIONS = ["recovery/open", "recovery/verify", "retry", "cancel"] as const;
export type DocumentJobAction = (typeof DOCUMENT_JOB_ACTIONS)[number];

const dateTime = z.string().datetime({ offset: true });
const failureReason = z.enum([
  "PROVIDER_STATE_UNAVAILABLE",
  "PRE_SEND_RETRY_EXHAUSTED",
  "JOB_TARGET_NOT_OWNED_BY_BRANCH",
  "RECOVERY_PAYLOAD_EXPIRED",
]);
const attentionIdentity = z.object({
  documentKind: z.literal("service_contract"),
  source: z.literal("staff"),
  status: z.enum(["failed", "requires_attention"]),
});
const contractJobFields = attentionIdentity.extend({
  jobId: manualRecoveryJobIdSchema,
  jobType: z.enum(["create_document", "finalize_document"]),
  clientName: z.string().nullable(),
  attempts: z.number().int().nonnegative().safe(),
  createdAt: dateTime,
  startedAt: dateTime.nullable(),
  completedAt: dateTime.nullable(),
  updatedAt: dateTime,
  recoveryKind: z.enum(["manual_send", "verify_result"]).nullable(),
  recoveryPresentation: z.enum(["iframe", "legacy"]).nullable().optional(),
  retryable: z.boolean().optional(),
  cancellable: z.boolean().optional(),
});
const contractJob = contractJobFields.extend({
  failureReasonCode: failureReason.nullable(),
  claimed: z.boolean(),
}).strict();

export const contractJobsSchema = z.object({ requiresAttention: z.array(contractJob) }).strict();
export type ContractJob = z.infer<typeof contractJob>;

const upstreamJob = contractJobFields.extend({
  progressStep: z.string().nullable(),
  failureReasonCode: z.unknown(),
});

/** Keep only the mobile rows and display hints. Unrelated upstream job payloads stay server-side. */
export function projectContractJobs(value: unknown): z.infer<typeof contractJobsSchema> {
  const { requiresAttention } = z.object({ requiresAttention: z.array(z.unknown()) }).parse(value);
  const seen = new Set<string>();
  const jobs = requiresAttention.filter(row => attentionIdentity.safeParse(row).success).map(row => {
    const { progressStep, failureReasonCode, ...job } = upstreamJob.parse(row);
    const id = job.jobId.toLowerCase();
    if (seen.has(id)) throw new Error("Duplicate document job");
    seen.add(id);
    const reason = failureReason.safeParse(failureReasonCode);
    return {
      ...job,
      failureReasonCode: reason.success ? reason.data : null,
      claimed: progressStep === "manual_in_progress" || Boolean(progressStep?.startsWith("manual_in_progress:")),
    };
  });
  return contractJobsSchema.parse({ requiresAttention: jobs });
}

// A successful retry may return the ID of the newly queued job.
export const retryDocumentJobSchema = z.object({
  jobId: manualRecoveryJobIdSchema,
  status: z.literal("queued"),
}).strict();
export const cancelDocumentJobSchema = z.object({
  jobId: manualRecoveryJobIdSchema,
  outcome: z.enum(["cancelled", "already_cancelled"]),
}).strict();
