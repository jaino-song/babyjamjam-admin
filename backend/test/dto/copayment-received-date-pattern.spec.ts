import "reflect-metadata";
import { COPAYMENT_RECEIVED_DATE_PATTERN } from "interface/dto/client.dto";

describe("COPAYMENT_RECEIVED_DATE_PATTERN", () => {
    it("matches the UTC calendar for every date candidate from 0000 through 9999", () => {
        let checked = 0;
        let accepted = 0;
        let mismatches = 0;
        let firstMismatch: { value: string; expected: boolean; actual: boolean } | undefined;

        for (let year = 0; year <= 9999; year += 1) {
            const yearText = String(year).padStart(4, "0");
            for (let month = 0; month <= 13; month += 1) {
                const monthText = String(month).padStart(2, "0");
                for (let day = 0; day <= 32; day += 1) {
                    const value = yearText + "-" + monthText + "-" + String(day).padStart(2, "0");
                    const roundTrip = new Date(Date.UTC(year, month - 1, day));
                    const expected = year >= 1000
                        && roundTrip.getUTCFullYear() === year
                        && roundTrip.getUTCMonth() + 1 === month
                        && roundTrip.getUTCDate() === day;
                    const actual = COPAYMENT_RECEIVED_DATE_PATTERN.test(value);

                    checked += 1;
                    if (actual) accepted += 1;
                    if (actual !== expected) {
                        mismatches += 1;
                        firstMismatch ??= { value, expected, actual };
                    }
                }
            }
        }

        expect({ checked, accepted, mismatches, firstMismatch }).toEqual({
            checked: 4_620_000,
            accepted: 3_287_182,
            mismatches: 0,
            firstMismatch: undefined,
        });
    });
});
