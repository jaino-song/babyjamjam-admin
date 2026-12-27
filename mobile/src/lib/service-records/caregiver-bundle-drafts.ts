import { DAILY_ITEMS, HEADER_FIELDS } from "@babyjamjam/service-record-ui";
import type { ServiceRecordLinkCasesResponse } from "@babyjamjam/shared/types/service-record";
import { z } from "zod";

import { sameAssignment, type BundleSelection } from "./caregiver-bundle";

const PREFIX = "daily-service-record-bundle";
const draftFields = [
    "_date", "stool_color",
    ...DAILY_ITEMS.flatMap(({ key, counts }) => counts ? counts.map(({ k }) => `${key}_${k}`) : [key]),
];
const headerFields = [...HEADER_FIELDS.map(({ k }) => k), "deliveryType"];
const answer = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const selectionSchema = z.object({ caseId: z.guid(), assignmentVersion: z.number().int().positive() });

export function bundleDraftPrefix(scope: string): string {
    return `${PREFIX}:${scope}:`;
}

export function caseDraftKey(scope: string, selection: BundleSelection): string {
    return `${bundleDraftPrefix(scope)}${selection.caseId}:${selection.assignmentVersion}`;
}

export function sanitizeBundleHeader(header: Record<string, string>) {
    return Object.fromEntries(headerFields.flatMap((key) => {
        const field = header[key];
        return typeof field === "string" ? [[key, field]] : [];
    }));
}

export function sanitizeBundleDraft(draft: Record<string, unknown> | undefined) {
    if (!draft || typeof draft !== "object") return {};
    return Object.fromEntries(draftFields.flatMap((key) => {
        const field = answer.safeParse(draft[key]);
        return field.success ? [[key, field.data]] : [];
    }));
}

export function readLastCase({ draftScopeId, cases }: ServiceRecordLinkCasesResponse): BundleSelection | undefined {
    try {
        const stored = window.localStorage.getItem(`${PREFIX}:last:${draftScopeId}`);
        const parsed = stored && selectionSchema.safeParse(JSON.parse(stored));
        if (parsed && parsed.success) return cases.find((item) => sameAssignment(item, parsed.data));
    } catch {
        // Selection can fall back to the first eligible case without local storage.
    }
}

export function rememberLastCase(scope: string, selection: BundleSelection | undefined): void {
    try {
        const key = `${PREFIX}:last:${scope}`;
        if (!selection) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, JSON.stringify({
            caseId: selection.caseId,
            assignmentVersion: selection.assignmentVersion,
        }));
    } catch {
        // Selection remains available in the current page.
    }
}
