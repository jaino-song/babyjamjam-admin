import type { ClientDocumentState } from "@/features/clients/types";
import type { ClientBadge } from "@/lib/client/types";

import { withClientDocumentBadges } from "./document-badges";

const active = { key: "service_status", status: "active", label: "진행중", tone: "success", priority: 1 } as unknown as ClientBadge;
const state = (overrides: Partial<ClientDocumentState> = {}): ClientDocumentState => ({
    clientId: 1, contractReview: false, serviceRecordReview: false, pending: false, expired: false, ...overrides,
});
const labels = (...args: Parameters<typeof withClientDocumentBadges>) =>
    withClientDocumentBadges(...args).map((badge) => badge.label);

it("leaves the badges alone for a client without document states", () => {
    expect(labels([active], undefined, undefined)).toEqual(["진행중"]);
});

it("always shows what needs a review", () => {
    expect(labels([active], state({ contractReview: true, serviceRecordReview: true }), undefined))
        .toEqual(["계약서·기록지 검토 필요", "진행중"]);
    expect(labels([active], state({ serviceRecordReview: true }), undefined)).toEqual(["기록지 검토 필요", "진행중"]);
});

it("shows 서명 대기 and 만료 only while the list is narrowed to them", () => {
    const both = state({ pending: true, expired: true });
    expect(labels([active], both, undefined)).toEqual(["진행중"]);
    expect(labels([active], both, "pending")).toEqual(["계약서 서명 대기", "진행중"]);
    expect(labels([active], both, "expired")).toEqual(["계약서 만료", "진행중"]);
});
