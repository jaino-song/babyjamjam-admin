import type { ClientFormData } from "@/features/clients/types";

import type { ClientBabyDraft } from "./client-baby-allocation";

interface EndDatePreviewDraft {
    formData: ClientFormData;
    babyDraft: ClientBabyDraft;
    voucherYear: number | null;
    boundBabyOrdinal: number | undefined;
    optsOut: boolean;
}

export function endDatePreviewDraftSignature({
    formData, babyDraft, voucherYear, boundBabyOrdinal, optsOut,
}: EndDatePreviewDraft): string {
    // The dialog preserves the key order of its form and baby state when updating values.
    return JSON.stringify([formData, babyDraft, voucherYear, boundBabyOrdinal, optsOut]);
}
