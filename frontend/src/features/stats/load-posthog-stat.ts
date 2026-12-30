/**
 * Keep independent statistics requests usable when one provider query fails.
 * `null` means the request ended in failure — callers render it as a final failed metric with a
 * retry, never as a loading skeleton, a zero or an empty result.
 */
export async function loadPostHogStat<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    // Preserve known failure categories without logging provider payloads, credentials or PII.
    const message = error instanceof Error && (
      error.message === "PostHog statistics are not configured" ||
      error.message === "Invalid statistics branch scope"
    ) ? error.message : "PostHog statistics are unavailable";
    console.error(message);
    return null;
  }
}
