import type { ServiceRecordSession } from "@babyjamjam/service-record-ui";

import {
    DAY_STATUS_ADMIN_EDITED,
    DAY_STATUS_CHANGED,
    DAY_STATUS_DONE,
    DAY_STATUS_EDITABLE,
    DAY_STATUS_READONLY,
} from "./ids";

export interface AdminSessionStatusInput {
    pending: boolean;
    adminEdited: boolean;
    done: boolean;
    adminEditing: boolean;
    unsubmitted?: boolean;
}

export interface AdminSessionStatus {
    label: string;
    tone: "warning" | "success" | undefined;
}

export function isDatedUnsignedSession(session: ServiceRecordSession | undefined): boolean {
    return Boolean(session?.serviceDate && !session.clientSignature && !session.clientSignedAt);
}

/** Pending changes take precedence, then a dated unsigned row stays 미제출 until submission. */
export function getAdminSessionStatus({ pending, adminEdited, done, adminEditing, unsubmitted }: AdminSessionStatusInput): AdminSessionStatus {
    if (pending) return { label: DAY_STATUS_CHANGED, tone: "warning" };
    if (!done && unsubmitted) return { label: "미제출", tone: "warning" };
    if (adminEdited) return { label: DAY_STATUS_ADMIN_EDITED, tone: "success" };
    return { label: done ? DAY_STATUS_DONE : adminEditing ? DAY_STATUS_EDITABLE : DAY_STATUS_READONLY, tone: undefined };
}
