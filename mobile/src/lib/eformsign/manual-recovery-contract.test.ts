import {
  claimEpochSchema, matchesManualRecoveryClaim, openManualRecoveryRequestSchema, openManualRecoveryResponseSchema,
  sanitizeManualRecoveryError, verifyManualRecoveryRequestSchema, verifyManualRecoveryResponseSchema,
} from "./manual-recovery-contract";

const jobId = "abcdefab-1111-4111-8111-111111111111";
const claim = { jobId, claimEpoch: "42", claimExpiresAt: "2026-12-30T05:40:00.000Z" };
const document = { companyId: "company-abc", templateId: "template_ABC", documentId: "document012" };

it("accepts only the editable and verify-only claim variants", () => {
  expect(openManualRecoveryResponseSchema.parse({ ...claim, kind: "editable", document })).toHaveProperty("document", document);
  expect(openManualRecoveryResponseSchema.parse({ ...claim, kind: "verify_only" })).not.toHaveProperty("document");
  for (const data of [
    { ...claim, kind: "verify_only", document },
    { ...claim, kind: "editable", document: { ...document, token: "fixture" } },
    { ...claim, kind: "editable", document, payload: {} },
    { ...claim, kind: "editable", document, claimExpiresAt: "tomorrow" },
  ]) expect(openManualRecoveryResponseSchema.safeParse(data).success).toBe(false);
  expect(openManualRecoveryRequestSchema.parse(undefined)).toBeUndefined();
  expect(openManualRecoveryRequestSchema.safeParse({}).success).toBe(false);
});

it.each(["0", "042", "-1", "1.5", 42, "9223372036854775808", "42\n", "", null])("rejects an invalid epoch %p", claimEpoch => {
  expect(claimEpochSchema.safeParse(claimEpoch).success).toBe(false);
});

it("accepts boundary epochs and binds verification to both job and epoch", () => {
  expect(verifyManualRecoveryRequestSchema.parse({ claimEpoch: "9223372036854775807" })).toEqual({ claimEpoch: "9223372036854775807" });
  expect(verifyManualRecoveryRequestSchema.safeParse({ claimEpoch: "42", documentId: "other" }).success).toBe(false);
  const result = verifyManualRecoveryResponseSchema.parse({ kind: "verified", jobId: jobId.toUpperCase(), claimEpoch: "42" });
  expect(matchesManualRecoveryClaim(result, jobId, "42")).toBe(true);
  expect(matchesManualRecoveryClaim(result, jobId, "43")).toBe(false);
  expect(matchesManualRecoveryClaim(result, "abcdefab-1111-4111-8111-111111111112", "42")).toBe(false);
});

it("allows only known error metadata", () => {
  expect(sanitizeManualRecoveryError({
    code: "RECOVERY_UNSUPPORTED", reason: "legacy_unbound", message: "private", expiresAt: claim.claimExpiresAt,
  })).toEqual({ code: "RECOVERY_UNSUPPORTED", reason: "legacy_unbound", expiresAt: claim.claimExpiresAt });
  expect(sanitizeManualRecoveryError({ code: "private", reason: "unknown", expiresAt: "tomorrow" })).toEqual({ code: "RECOVERY_UNAVAILABLE" });
});
