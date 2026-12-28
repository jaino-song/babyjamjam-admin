import {
    getClientBadgeStatusToken,
    getDefaultClientBadgeStatusToken,
    type ClientBadgeKey,
    type ClientBadgeStatus,
} from "../tokens/status-badge";

/**
 * Legacy client-badge derivation, shared verbatim by both apps.
 *
 * The backend's `client.badges` array is the authority; this builder exists
 * only for payloads that predate it (or omit it), so that BOTH apps degrade
 * identically instead of mobile recovering while desktop renders nothing —
 * the drift the 2026-08 state-derivation audit flagged.
 */
export type ClientBadgeTone = "danger" | "success" | "primary" | "warning" | "neutral";

export interface LegacyClientBadgeInput {
    serviceStatus?: string | null;
    /** The service ended but the service record is not complete (shown as 기록 미완료, not 완료). */
    serviceRecordOverdue?: boolean | null;
    documentStatus?: string | null;
    breastPump?: boolean | null;
    careCenter?: boolean | null;
}

export interface LegacyClientBadge {
    key: ClientBadgeKey;
    status: ClientBadgeStatus;
    label: string;
    tone: ClientBadgeTone;
    priority: number;
}

const LEGACY_CLIENT_BADGE_ORDER: Record<ClientBadgeKey, number> = {
    // Never derived here (it needs the client note), but kept in the order for the type.
    contract_info_mismatch: 5,
    contract_required: 10,
    contract_status: 15,
    service_status: 20,
    breast_pump: 30,
    care_center: 40,
};

function badgeStatusForServiceStatus(
    serviceStatus: string | null | undefined,
    serviceRecordOverdue?: boolean | null,
): ClientBadgeStatus {
    switch (serviceStatus) {
        case "pre_booking":
            return "preBooking";
        case "active":
            return "active";
        case "replacement_requested":
        case "terminated":
            return "terminated";
        case "completed":
            return serviceRecordOverdue ? "recordIncomplete" : "completed";
        case "waiting":
        default:
            return "pending";
    }
}

function legacyBadge(
    key: ClientBadgeKey,
    status: ClientBadgeStatus,
    labelOverride?: string,
): LegacyClientBadge {
    const token = getClientBadgeStatusToken(key, status) ?? getDefaultClientBadgeStatusToken(status);
    return {
        key,
        status,
        label: labelOverride ?? token.defaultLabel,
        tone: token.variant === "info" ? "primary" : token.variant,
        priority: LEGACY_CLIENT_BADGE_ORDER[key],
    };
}

/** Derive the badge list the backend would have sent, from the raw client fields. */
export function legacyClientBadges(client: LegacyClientBadgeInput): LegacyClientBadge[] {
    const badges: LegacyClientBadge[] = [];

    // 철회 요청됨 (040/045): the contract is still ACTIVE — cancellation is only requested and
    // may be refused — so it never reads "계약서 필요" (no 발송 필요), and it must not be counted
    // by the contract_required filters. It surfaces as its own warning-toned contract_status badge
    // beside (not instead of) the real service-status badge.
    const revokeRequested = client.documentStatus === "revoke_requested";

    if (client.serviceStatus === "active" && client.documentStatus !== "completed" && !revokeRequested) {
        badges.push(legacyBadge("contract_required", "terminated"));
    }

    if (client.serviceStatus === "active" && revokeRequested) {
        badges.push(legacyBadge("contract_status", "review"));
    }

    badges.push(legacyBadge(
        "service_status",
        badgeStatusForServiceStatus(client.serviceStatus, client.serviceRecordOverdue),
        client.serviceStatus === "replacement_requested" ? "교체 요청" : undefined,
    ));

    if (client.breastPump) badges.push(legacyBadge("breast_pump", "breastPump"));
    if (client.careCenter) badges.push(legacyBadge("care_center", "careCenter"));

    return badges;
}
