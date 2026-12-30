import { z } from "zod";
import type { TokenServiceRecordContext } from "./token-session-write";

const index = z.number().int().positive();
export const missingSessionPlan = z.object({
    serviceDate: z.iso.date(),
    sessionIndex: index,
    fingerprint: z.string().min(1),
    requiresHolidayConfirmation: z.boolean(),
    moves: z.array(z.object({ serviceDate: z.iso.date(), from: index, to: index })),
});

export type MissingSessionPlan = z.infer<typeof missingSessionPlan>;
export type MissingSessionMode = "overview" | "form" | "undo";

export const missingSessionCommit = z.object({
    sessionIndex: index,
    serviceDate: z.iso.date(),
    insertionMarker: z.string().min(1),
    rowId: z.string().min(1).nullish(),
});

export function holidayLabel(date: string, context: TokenServiceRecordContext): string {
    const weekday = new Date(date).getUTCDay();
    if (weekday === 0 && !context.serviceDays?.sunday) return "일요일";
    if (weekday === 6 && !context.serviceDays?.saturday) return "토요일";
    return "공휴일";
}
