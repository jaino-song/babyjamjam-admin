import { z } from 'zod';

export const manualRecoveryJobIdSchema = z.string().uuid();
export const claimEpochSchema = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(value =>
  !/\s/.test(value) && (value.length < 19 || value <= '9223372036854775807'));
const isoDateTime = z.string().datetime({ offset: true });
const providerIdentifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}(?![\s\S])/);
export function isRecoveryBridgeId(value: unknown): value is string {
  return providerIdentifier.safeParse(value).success;
}
const claim = { jobId: manualRecoveryJobIdSchema, claimEpoch: claimEpochSchema };
const session = { ...claim, claimExpiresAt: isoDateTime };

// Keep these bounds in sync with the standalone bridge's INIT_COMPOSE guard.
export const recoveryComposeDocumentSchema = z.object({
  companyId: providerIdentifier,
  templateId: providerIdentifier,
  prefill: z.object({
    document_name: z.string().max(512).regex(/\[[a-f0-9]{32}\](?![\s\S])/),
    fields: z.array(z.object({
      id: z.string().min(1).max(256),
      value: z.string().max(16_384),
      enabled: z.boolean().optional(),
    }).strict()).max(256),
    recipients: z.array(z.object({
      step_idx: z.string().min(1).max(32),
      step_type: z.enum(['05', '06']),
      name: z.string().max(256),
      id: z.string().max(320),
      sms: z.string().max(64).optional(),
      use_sms: z.boolean(),
      use_mail: z.boolean().exactOptional(),
    }).strict().refine(recipient => recipient.use_mail !== undefined || (
      recipient.step_type === '05' && recipient.id === '' && recipient.use_sms &&
      recipient.sms !== undefined && recipient.sms.trim().length > 0
    ), { path: ['use_mail'], message: 'Required unless the recipient is an SMS-only participant' })).max(32),
  }).strict(),
}).strict();
export type RecoveryComposeDocument = z.infer<typeof recoveryComposeDocumentSchema>;

/** Open has no JSON body, including no empty object. */
export const openManualRecoveryRequestSchema = z.undefined();
export const openManualRecoveryResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('editable'), ...session, document: z.object({
    companyId: providerIdentifier, templateId: providerIdentifier, documentId: providerIdentifier,
  }).strict() }).strict(),
  z.object({ kind: z.literal('compose'), ...session, document: recoveryComposeDocumentSchema }).strict(),
  z.object({ kind: z.literal('verify_only'), ...session }).strict(),
]);
export const verifyManualRecoveryRequestSchema = z.object({ claimEpoch: claimEpochSchema }).strict();
export const verifyManualRecoveryResponseSchema = z.object({ kind: z.enum(['pending', 'verified']), ...claim }).strict();
const errorCode = z.enum([
  'AUTH_REQUIRED', 'ACCESS_DENIED', 'RESOURCE_NOT_FOUND', 'VALIDATION_FAILED', 'REQUEST_CONFLICT',
  'MANUAL_RECOVERY_CLAIMED', 'RECOVERY_UNSUPPORTED', 'RECOVERY_STALE', 'RECOVERY_PENDING',
  'RECOVERY_PAYLOAD_EXPIRED', 'RECOVERY_UNAVAILABLE',
]);
const errorReason = z.enum([
  'legacy_unbound', 'unsupported_job', 'unverified_creation', 'frame_already_exposed',
  'payload_expired', 'claim_conflict', 'document_mismatch', 'draft_unavailable',
]);
export const manualRecoveryErrorSchema = z.object({
  code: errorCode, reason: errorReason.optional(), expiresAt: isoDateTime.optional(),
}).strict();

export type OpenManualRecoveryRequest = z.infer<typeof openManualRecoveryRequestSchema>;
export type OpenManualRecoveryResponse = z.infer<typeof openManualRecoveryResponseSchema>;
export type VerifyManualRecoveryRequest = z.infer<typeof verifyManualRecoveryRequestSchema>;
export type VerifyManualRecoveryResponse = z.infer<typeof verifyManualRecoveryResponseSchema>;
export type ManualRecoveryError = z.infer<typeof manualRecoveryErrorSchema>;

export function matchesManualRecoveryClaim(response: { jobId: string; claimEpoch: string }, jobId: string, claimEpoch?: string): boolean {
  return response.jobId.toLowerCase() === jobId.toLowerCase() && (claimEpoch === undefined || response.claimEpoch === claimEpoch);
}

/** Project errors field by field; never return upstream messages or private data. */
export function sanitizeManualRecoveryError(value: unknown): ManualRecoveryError {
  const data = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const code = errorCode.safeParse(data.code);
  const reason = errorReason.safeParse(data.reason);
  const expiresAt = isoDateTime.safeParse(data.expiresAt);
  return { code: code.success ? code.data : 'RECOVERY_UNAVAILABLE',
    ...(reason.success ? { reason: reason.data } : {}), ...(expiresAt.success ? { expiresAt: expiresAt.data } : {}) };
}
