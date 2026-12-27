import { DAILY_ITEMS, DAY_PAGES, HEADER_FIELDS } from "@babyjamjam/service-record-ui";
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
const formSchema = z.object({
    header: z.record(z.string(), z.string()).optional(),
    drafts: z.record(z.string().regex(/^[1-9]\d*$/), z.object({
        pageIdx: z.number().int().min(0).max(DAY_PAGES.length - 1),
        draft: z.record(z.string(), answer),
        editVersion: z.string().optional(),
    })).optional(),
});
const selectionSchema = z.object({ caseId: z.guid(), assignmentVersion: z.number().int().positive() });

export interface StoredSessionDraft {
    pageIdx: number;
    draft: Record<string, unknown>;
    editVersion?: string;
}

export interface StoredFormState {
    header?: Record<string, string>;
    drafts?: Record<number, StoredSessionDraft>;
}

export function caseDraftKey(scope: string, selection: BundleSelection): string {
    return `${PREFIX}:${scope}:${selection.caseId}:${selection.assignmentVersion}`;
}

function sanitizeFormState(value: StoredFormState): StoredFormState {
    const header = value.header && Object.fromEntries(headerFields.flatMap((key) => {
        const field = value.header?.[key];
        return typeof field === "string" ? [[key, field]] : [];
    }));
    const drafts = value.drafts && Object.fromEntries(Object.entries(value.drafts).map(([index, item]) => [
        index,
        {
            pageIdx: item.pageIdx,
            editVersion: item.editVersion,
            draft: Object.fromEntries(draftFields.flatMap((key) => {
                const field = answer.safeParse(item.draft[key]);
                return field.success ? [[key, field.data]] : [];
            })),
        },
    ]));
    return { header, drafts };
}

/** Session storage isolates tabs. Memory keeps inputs usable when the browser denies storage. */
export function createBundleDraftStore() {
    const memory = new Map<string, StoredFormState | null>();
    const unsaved = new Set<string>();

    return {
        read(key: string): StoredFormState | null {
            if (memory.has(key)) return memory.get(key) ?? null;
            try {
                const raw = window.sessionStorage.getItem(key);
                const parsed = raw && formSchema.safeParse(JSON.parse(raw));
                return parsed && parsed.success ? sanitizeFormState(parsed.data) : null;
            } catch {
                return null;
            }
        },
        write(key: string, value: StoredFormState | null): void {
            const safe = value ? sanitizeFormState(value) : null;
            memory.set(key, safe);
            try {
                if (safe) window.sessionStorage.setItem(key, JSON.stringify(safe));
                else window.sessionStorage.removeItem(key);
                unsaved.delete(key);
            } catch {
                if (safe) unsaved.add(key);
                else unsaved.delete(key);
            }
        },
        prune(scope: string, allowedKeys: Set<string>): void {
            const prefix = `${PREFIX}:${scope}:`;
            const remove = (keys: Iterable<string>) => {
                for (const key of keys) {
                    if (!key.startsWith(prefix) || allowedKeys.has(key)) continue;
                    this.write(key, null);
                }
            };
            remove(memory.keys());
            try {
                remove(Object.keys(window.sessionStorage));
            } catch {
                // Known in-memory entries are already cleared.
            }
        },
        hasUnsaved(): boolean {
            return unsaved.size > 0;
        },
    };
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
