import type { QueryKey } from "@tanstack/react-query";

/**
 * Kinds carried by the backend's `entity-changed` event (closed set — the
 * wire contract in `backend/.../realtime`). Anything else is ignored so a
 * newer backend can add a kind without breaking an older client.
 */
export const REALTIME_ENTITY_KINDS = [
  "client",
  "employee",
  "document",
  "message",
  "service-record",
  "inquiry",
  "call",
  "file",
  "holiday",
  "settings",
  "notification",
] as const;

export type RealtimeEntityKind = (typeof REALTIME_ENTITY_KINDS)[number];

// Roots, not leaves: invalidating a root also refetches every list/detail/
// filter variant under it. Literals (not the hook modules' key factories) keep
// this file free of hook imports; entity-query-keys.test.ts pins them to the
// factories so a renamed root cannot silently stop refreshing.
export const ENTITY_QUERY_ROOTS: Record<RealtimeEntityKind, readonly QueryKey[]> = {
  // `eformsign-doc-client-names`: the contracts page's document-to-client summary, whose
  // client end date is what the review dialog offers as the completion date.
  client: [["clients"], ["dashboard"], ["eformsign-doc-client-names"]],
  employee: [["employees"]],
  document: [
    ["clients"],
    ["eformsign-documents"],
    ["eformsign-docs"],
    ["eformsign-doc-client-names"],
    ["eformsign-document-detail"],
    // The contracts page's missing-customer-name lookup; its own root, so the
    // singular `eformsign-document-detail` prefix does not reach it.
    ["eformsign-document-details"],
    ["dashboard"],
  ],
  message: [["message-triggers"], ["messages"], ["message-templates"]],
  "service-record": [
    ["service-records"],
    ["employees"],
    ["clients", "service-record-missing"],
    // A completed service record moves the client's end date (see `client`).
    ["eformsign-doc-client-names"],
  ],
  inquiry: [["consultation-inquiries"]],
  call: [["call-inbox"]],
  // The file library (`document` + `document_category`), not the eformsign `document` kind.
  file: [["documents"], ["document-categories"]],
  holiday: [
    ["holidays"],
    ["dashboard", "due"],
    ["holiday-settings"],
    ["holiday-review-events"],
    ["holiday-review-items"],
  ],
  // Mobile's voucher price hooks all sit under `voucher-price-infos`
  // (`["voucher-price-infos", "all", year]` included), so one root covers them.
  settings: [
    ["settings"],
    ["voucher-price-infos"],
    ["area-templates"],
    ["bank-account-infos"],
    ["voucher-years"],
    ["out-of-pocket-price-infos"],
    ["system-templates"],
  ],
  notification: [["notifications"]],
};

function isRealtimeEntityKind(value: unknown): value is RealtimeEntityKind {
  return (
    typeof value === "string" &&
    (REALTIME_ENTITY_KINDS as readonly string[]).includes(value)
  );
}

function dedupeRoots(roots: readonly QueryKey[]): QueryKey[] {
  const seen = new Set<string>();
  const unique: QueryKey[] = [];
  for (const root of roots) {
    const id = JSON.stringify(root);
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(root);
  }
  return unique;
}

/** Union of query roots for the given kinds, in first-seen order. */
export function queryRootsForKinds(kinds: Iterable<RealtimeEntityKind>): QueryKey[] {
  const roots: QueryKey[] = [];
  for (const kind of kinds) {
    roots.push(...ENTITY_QUERY_ROOTS[kind]);
  }
  return dedupeRoots(roots);
}

/** Every root in the map — what a reconnect refreshes to catch up on missed events. */
export function allEntityQueryRoots(): QueryKey[] {
  return queryRootsForKinds(REALTIME_ENTITY_KINDS);
}

/** Known kinds from an `entity-changed` payload; malformed data yields none. */
export function parseEntityChangedKinds(data: unknown): RealtimeEntityKind[] {
  if (typeof data !== "string") return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }

  const entities = (parsed as { entities?: unknown } | null)?.entities;
  if (!Array.isArray(entities)) return [];

  return [...new Set(entities.filter(isRealtimeEntityKind))];
}
