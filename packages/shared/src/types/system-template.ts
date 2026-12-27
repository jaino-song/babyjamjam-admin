// Shared system-template contracts used by both frontend and mobile.

import { z } from "zod";
//
// The source of truth for these shapes is the backend contract surface:
// - backend/interface/dto/system-template.dto.ts
// - backend/domain/constants/system-template-registry.ts
// - backend/domain/entities/system-template.entity.ts
// - backend/domain/entities/system-template-version.entity.ts
// - backend/application/dto/system-template-with-registry.dto.ts
// - backend/interface/controllers/system-template.controller.ts
// - backend/application/services/system-template.service.ts
//
// Read endpoints return registry-enriched DTOs, while update/rollback/reset
// endpoints return the raw SystemTemplateEntity. Date-backed values serialize
// to ISO strings on the wire, so the client-facing response types below use
// string while Raw* variants retain Date for backend-reference parity.

export const SYSTEM_TEMPLATE_KEYS = [
  'GREETING',
  'SERVICE_INFO',
  'PRICE_INFO',
  'REMINDER',
  'THANKS',
  'INFO',
  'CONTRACT_GUIDE',
  'CONTRACT_REMINDER',
  'MATERNAL_NOTICE',
  'SERVICE_END_NOTICE',
  'SURVEY',
  'PROVIDER_NOTICE',
  'SERVICE_RECORD_LINK',
  'SERVICE_RECORD_REMINDER',
  'SERVICE_RECORD_MISSED_DATES',
  'CAREGIVER_SERVICE_START_NOTICE',
  'CAREGIVER_SERVICE_END_NOTICE',
] as const;

export type SystemTemplateKey = (typeof SYSTEM_TEMPLATE_KEYS)[number];

/** Runtime key validation for system-template BFF route parameters. */
export const systemTemplateKeySchema = z.enum(SYSTEM_TEMPLATE_KEYS);

export const SYSTEM_TEMPLATE_DELIVERY_MODES = [
  "sms",
  "service-feedback-link",
  "receipt-link",
] as const;

export type SystemTemplateDeliveryMode = (typeof SYSTEM_TEMPLATE_DELIVERY_MODES)[number];

/**
 * Keep the delivery path explicit for every backend registry key.  The
 * `satisfies` constraint makes adding a registry key without choosing a
 * delivery path a compile-time error instead of silently falling back to SMS.
 */
export const SYSTEM_TEMPLATE_DELIVERY_MODES_BY_KEY = {
  GREETING: "sms",
  SERVICE_INFO: "sms",
  PRICE_INFO: "sms",
  REMINDER: "sms",
  THANKS: "sms",
  INFO: "sms",
  CONTRACT_GUIDE: "sms",
  CONTRACT_REMINDER: "sms",
  MATERNAL_NOTICE: "sms",
  SERVICE_END_NOTICE: "receipt-link",
  SURVEY: "sms",
  PROVIDER_NOTICE: "sms",
  SERVICE_RECORD_LINK: "service-feedback-link",
  SERVICE_RECORD_REMINDER: "sms",
  SERVICE_RECORD_MISSED_DATES: "sms",
  CAREGIVER_SERVICE_START_NOTICE: "sms",
  CAREGIVER_SERVICE_END_NOTICE: "sms",
} satisfies Record<SystemTemplateKey, SystemTemplateDeliveryMode>;

/**
 * Resolve the delivery preparation path for a system template.
 *
 * SERVICE_RECORD_LINK and SERVICE_END_NOTICE are not generic SMS bodies: they
 * require a service-record link or a receipt link respectively. Every other
 * current system template is delivered as an ordinary SMS body.
 */
export function resolveSystemTemplateDeliveryMode(
  templateKey: SystemTemplateKey,
): SystemTemplateDeliveryMode {
  return SYSTEM_TEMPLATE_DELIVERY_MODES_BY_KEY[templateKey];
}

export const getSystemTemplateDeliveryMode = resolveSystemTemplateDeliveryMode;
export const resolveSystemTemplateDelivery = resolveSystemTemplateDeliveryMode;

export type TemplateVariableType = 'string' | 'number' | 'currency';

export interface TemplateVariable {
  key: string;
  label: string;
  type: TemplateVariableType;
  required: boolean;
  description?: string;
}

export interface CustomVariable {
  key: string;
  label: string;
  required: boolean;
}

export type SystemTemplateGroup = 'mother' | 'provider';

/** Optional for compatibility with older server responses. */
export interface SystemTemplatePresentation {
  group?: SystemTemplateGroup;
  groupLabel?: string;
}

export interface SystemTemplateContract extends SystemTemplatePresentation {
  key: SystemTemplateKey;
  name: string;
  description: string;
  requiredVariables: TemplateVariable[];
  defaultContent: string;
}

export interface RawSystemTemplateRecord {
  id: string;
  templateKey: SystemTemplateKey;
  content: string;
  customVariables: CustomVariable[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SystemTemplateRecord {
  id: string;
  templateKey: SystemTemplateKey;
  content: string;
  customVariables: CustomVariable[];
  createdAt: string;
  updatedAt: string;
}

export interface RawSystemTemplate extends RawSystemTemplateRecord, SystemTemplatePresentation {
  name: string;
  description: string;
  requiredVariables: TemplateVariable[];
}

export interface SystemTemplate extends SystemTemplateRecord, SystemTemplatePresentation {
  name: string;
  description: string;
  requiredVariables: TemplateVariable[];
}

export interface UpdateSystemTemplateRequest {
  content: string;
  customVariables?: CustomVariable[];
}

export interface ValidateSystemTemplateRequest {
  content: string;
}

export interface PreviewSystemTemplateRequest {
  content?: string;
  data: Record<string, unknown>;
}

/**
 * Backend DTO-compatible request schemas.
 *
 * The production backend uses `forbidNonWhitelisted`, so these schemas reject
 * unknown top-level and nested fields instead of silently forwarding a body
 * that the backend will reject later. `data` remains an open record because
 * preview variables are intentionally caller-defined.
 */
export const customVariableSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  required: z.boolean(),
}).strict();

export const updateSystemTemplateSchema = z.object({
  content: z.string().min(1),
  customVariables: z.array(customVariableSchema).optional(),
}).strict();

export const validateSystemTemplateSchema = z.object({
  content: z.string().min(1),
}).strict();

export const previewSystemTemplateSchema = z.object({
  content: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
}).strict();

export type UpdateSystemTemplateInput = z.infer<typeof updateSystemTemplateSchema>;
export type ValidateSystemTemplateInput = z.infer<typeof validateSystemTemplateSchema>;
export type PreviewSystemTemplateInput = z.infer<typeof previewSystemTemplateSchema>;

export interface SystemTemplateValidationResult {
  valid: boolean;
  missingVariables: string[];
  unknownVariables: string[];
  syntaxErrors: string[];
}

export interface RawSystemTemplateVersionRecord {
  id: string;
  templateId: string;
  content: string;
  versionNumber: number;
  createdBy: string | null;
  createdAt: Date;
}

export interface SystemTemplateVersionRecord {
  id: string;
  templateId: string;
  content: string;
  versionNumber: number;
  createdBy: string | null;
  createdAt: string;
}

export interface SystemTemplateVersionSummary {
  versionNumber: number;
  createdAt: string;
  createdBy: string | null;
}

export interface SystemTemplateVersionDetail extends SystemTemplateVersionSummary {
  content: string;
}

export type SystemTemplateListResponse = SystemTemplate[];
export type UpdateSystemTemplateResponse = SystemTemplateRecord;
export type ValidateSystemTemplateResponse = SystemTemplateValidationResult;
export type PreviewSystemTemplateResponse = string;
export type SystemTemplateVersionListResponse = SystemTemplateVersionSummary[];
export type SystemTemplateVersionDetailResponse = SystemTemplateVersionDetail;
export type RollbackSystemTemplateResponse = SystemTemplateRecord;
export type ResetSystemTemplateResponse = SystemTemplateRecord;

export type CaregiverTemplateLifecycleAction = "activate" | "disable" | "delete" | "restore";
export interface CaregiverTemplateLifecycleResponse {
  key: "CAREGIVER_SERVICE_START_NOTICE" | "CAREGIVER_SERVICE_END_NOTICE";
  state: "active" | "disabled" | "deleted";
  deletedAt: string | null;
  snapshotVersion: 2;
}
