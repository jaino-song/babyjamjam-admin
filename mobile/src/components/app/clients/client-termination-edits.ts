import type { UpdateClientDto } from "@/lib/client/types";

export const MIXED_TERMINATION_MESSAGE =
    "중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.";

/** Check the ordinary edit diff, including any serialized allocation. Draft-only edits can be pending separately. */
export function hasMixedClientTerminationEdits(update: UpdateClientDto, hasPendingDraftEdits = false): boolean {
    return hasPendingDraftEdits || Object.keys(update).some((key) => key !== "serviceStatus");
}
