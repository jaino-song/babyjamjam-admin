const STORAGE_PREFIX = "eformsign-job-failures-seen";

export function failureSeenStorageKey(userId: string, branchId: string): string {
  return `${STORAGE_PREFIX}:${userId}:${branchId}`;
}

/** Ids this browser session has already told the user about. Never throws. */
export function readSeenFailureIds(storageKey: string): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string"));
  } catch {
    return new Set();
  }
}

export function writeSeenFailureIds(storageKey: string, ids: Iterable<string>): void {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(Array.from(ids)));
  } catch {
    // Storage can be blocked or full; the in-memory set still de-duplicates this page load.
  }
}

export interface FailureHistoryProgress {
  cursor: bigint;
  pendingCount: bigint;
}

const HISTORY_SUFFIX = ":history:v1";
const MAX_ORDINAL = BigInt("9223372036854775807");

export function parseFailureOrdinal(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(value)) return;
  const ordinal = BigInt(value);
  if (ordinal <= MAX_ORDINAL && ordinal.toString() === value) return ordinal;
}

export function readFailureHistory(storageKey: string): FailureHistoryProgress | undefined {
  try {
    const raw = window.sessionStorage.getItem(storageKey + HISTORY_SUFFIX);
    if (raw === null) return;
    const record: unknown = JSON.parse(raw);
    if (!record || typeof record !== "object" || !("cursor" in record) || !("pendingCount" in record)) return;
    const cursor = parseFailureOrdinal(record.cursor);
    const pendingCount = parseFailureOrdinal(record.pendingCount);
    if (cursor !== undefined && pendingCount !== undefined && pendingCount <= cursor) {
      return { cursor, pendingCount };
    }
  } catch {
    // Missing or unreadable storage starts a new baseline.
  }
}

export function writeFailureHistory(storageKey: string, { cursor, pendingCount }: FailureHistoryProgress): void {
  try {
    window.sessionStorage.setItem(storageKey + HISTORY_SUFFIX, JSON.stringify({
      cursor: cursor.toString(),
      pendingCount: pendingCount.toString(),
    }));
  } catch {
    // The mounted provider still keeps the cursor and pending notice in memory.
  }
}
