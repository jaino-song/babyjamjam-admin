import type { Prisma } from "@prisma/client";
import { codeOnlyProblemException } from "application/utils/problem-bodies";

const CUTOFF_KEY = "service_record_in_house_cutoff_at";
const ISO_INSTANT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export async function readServiceRecordCutoff(
    tx: { system_setting: Pick<Prisma.TransactionClient["system_setting"], "findUnique"> },
): Promise<Date | null> {
    const setting = await tx.system_setting.findUnique({ where: { key: CUTOFF_KEY } });
    if (!setting) return null;

    const match = ISO_INSTANT.exec(setting.value);
    if (match && match[0] === setting.value) {
        const [, minute, second = "00", fraction = "", offset] = match;
        const local = `${minute}:${second}.${fraction.padEnd(3, "0")}`;
        const calendar = new Date(`${local}Z`);
        if (Number.isFinite(calendar.getTime()) && calendar.toISOString() === `${local}Z`) {
            return new Date(`${local}${offset}`);
        }
    }
    throw codeOnlyProblemException("INTERNAL_ERROR");
}
