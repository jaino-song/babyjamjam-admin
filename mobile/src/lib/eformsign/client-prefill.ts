import type { EformsignDocument } from "@/lib/eformsign/types";

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function stringFromUnknown(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

function collectRecords(value: unknown, depth = 0): UnknownRecord[] {
  if (depth > 6 || value == null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectRecords(item, depth + 1));
  if (!isRecord(value)) return [];
  return [
    value,
    ...Object.values(value).flatMap((item) => collectRecords(item, depth + 1)),
  ];
}

function valueFromFieldRecord(record: UnknownRecord): string | null {
  const valueKeys = ["value", "field_value", "fieldValue", "data", "text"] as const;
  for (const key of valueKeys) {
    const value = stringFromUnknown(record[key]);
    if (value) return value;
  }

  for (const nested of collectRecords(record).slice(1)) {
    for (const key of valueKeys) {
      const value = stringFromUnknown(nested[key]);
      if (value) return value;
    }
  }

  return null;
}

function normalizeFieldId(value: string): string {
  return value.replace(/[\s_\-:/.()[\]{}]+/g, "").toLowerCase();
}

function fieldIdTokens(record: UnknownRecord): string[] {
  return [
    stringFromUnknown(record.id),
    stringFromUnknown(record.field_id),
    stringFromUnknown(record.fieldId),
    stringFromUnknown(record.name),
    stringFromUnknown(record.label),
    stringFromUnknown(record.field_name),
    stringFromUnknown(record.fieldName),
    stringFromUnknown(record.display_name),
    stringFromUnknown(record.displayName),
    stringFromUnknown(record.input_id),
    stringFromUnknown(record.inputId),
  ].filter((value): value is string => Boolean(value));
}

/**
 * Mirrors desktop detail-card extraction. Field identifiers must match a
 * normalized alias exactly so a sibling field such as "본인부담금 수령일"
 * cannot stand in for "본인부담금".
 */
export function documentFieldValueExact(
  doc: Pick<EformsignDocument, "fields" | "detail_template_info">,
  fieldIds: readonly string[],
): string | null {
  const normalizedIds = new Set(fieldIds.map(normalizeFieldId));
  const nonInlineKeys = new Set([
    "value",
    "field_value",
    "fieldValue",
    "data",
    "text",
    "id",
    "field_id",
    "fieldId",
    "name",
    "label",
    "field_name",
    "fieldName",
    "display_name",
    "displayName",
    "input_id",
    "inputId",
  ]);

  for (const record of [
    ...collectRecords(doc.fields),
    ...collectRecords(doc.detail_template_info),
  ]) {
    if (fieldIdTokens(record).some((token) => normalizedIds.has(normalizeFieldId(token)))) {
      const value = valueFromFieldRecord(record);
      if (value) return value;
    }

    for (const [key, entryValue] of Object.entries(record)) {
      if (nonInlineKeys.has(key) || !normalizedIds.has(normalizeFieldId(key))) continue;
      const value = stringFromUnknown(entryValue);
      if (value) return value;
    }
  }

  return null;
}
