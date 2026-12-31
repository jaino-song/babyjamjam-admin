import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import {
  claimEpochSchema, matchesManualRecoveryClaim, openManualRecoveryRequestSchema, openManualRecoveryResponseSchema,
  sanitizeManualRecoveryError, verifyManualRecoveryRequestSchema, verifyManualRecoveryResponseSchema,
} from "./manual-recovery-contract";

const jobId = "abcdefab-1111-4111-8111-111111111111";
const claim = { jobId, claimEpoch: "42", claimExpiresAt: "2026-12-30T05:40:00.000Z" };
const document = { companyId: "company-abc", templateId: "template_ABC", documentId: "document012" };

const smsRecipient = {
  step_idx: "2", step_type: "05", name: "Test customer", id: "", sms: "01000000001", use_sms: true,
};
const reviewer = {
  step_idx: "3", step_type: "06", name: "Test reviewer", id: "reviewer@example.test", use_sms: false, use_mail: true,
};
const bridgeSource = readFileSync(resolve(process.cwd(), "public/eformsign-recovery-bridge.js"), "utf8");

it.each([
  { label: "SMS-only participant", recipients: [smsRecipient, reviewer], accepted: true },
  { label: "explicit boolean", recipients: [{ ...smsRecipient, use_mail: false }, reviewer], accepted: true },
  { label: "explicit undefined", recipients: [{ ...smsRecipient, use_mail: undefined }, reviewer], accepted: false },
  { label: "explicit null", recipients: [{ ...smsRecipient, use_mail: null }, reviewer], accepted: false },
  { label: "explicit string", recipients: [{ ...smsRecipient, use_mail: "false" }, reviewer], accepted: false },
  { label: "missing reviewer flag", recipients: [smsRecipient, { ...smsRecipient, step_type: "06" }], accepted: false },
  { label: "participant with an email ID", recipients: [{ ...smsRecipient, id: reviewer.id }, reviewer], accepted: false },
  { label: "participant with blank SMS", recipients: [{ ...smsRecipient, sms: " " }, reviewer], accepted: false },
  { label: "participant with SMS disabled", recipients: [{ ...smsRecipient, use_sms: false }, reviewer], accepted: false },
])("validates compose recipient shape at both boundaries for $label", ({ recipients, accepted }) => {
  const draft = {
    companyId: document.companyId,
    templateId: document.templateId,
    prefill: { document_name: `Test contract [${"a".repeat(32)}]`, fields: [], recipients },
  };
  const response = { ...claim, kind: "compose", document: draft };
  const parsed = openManualRecoveryResponseSchema.safeParse(response);

  const origin = "https://mobile.example.test";
  const nonce = "a".repeat(64);
  const parent = { postMessage: jest.fn() };
  const bridgeWindow = { parent, location: { origin, hash: `#${nonce}` }, addEventListener: jest.fn() };
  const bridgeDocument = window.document.implementation.createHTMLDocument();
  const providerRoot = bridgeDocument.createElement("main");
  providerRoot.id = "provider-root";
  bridgeDocument.body.appendChild(providerRoot);
  runInNewContext(bridgeSource, { window: bridgeWindow, document: bridgeDocument });
  const [, onParentMessage] = bridgeWindow.addEventListener.mock.calls[0];
  onParentMessage({
    source: parent, origin, stopImmediatePropagation: jest.fn(),
    data: { channel: "babyjamjam:eformsign-recovery", version: 1, nonce, type: "INIT_COMPOSE", document: draft },
  });

  expect({
    response: parsed.success ? parsed.data : null,
    scripts: bridgeDocument.scripts.length,
    events: parent.postMessage.mock.calls.map(([message]) => message.type),
  }).toStrictEqual({
    response: accepted ? response : null,
    scripts: accepted ? 1 : 0,
    events: accepted ? ["READY"] : ["READY", "ERROR"],
  });
});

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
