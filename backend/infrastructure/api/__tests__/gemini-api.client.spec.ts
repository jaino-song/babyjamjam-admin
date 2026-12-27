import { ConfigService } from "@nestjs/config";

import type { ParsedVoucherPriceData } from "domain/ports/gemini-api.port";
import { GeminiApiClient } from "infrastructure/api/gemini-api.client";

describe("GeminiApiClient price table answer parsing", () => {
    const client = new GeminiApiClient({ get: jest.fn() } as unknown as ConfigService);

    const row = (duration: unknown) => ({
        type: "A-통합-①형",
        duration,
        fullPrice: "1,234,000원",
        grant: "1,000,000",
        actualPrice: 234000,
    });

    const parseAnswer = (durations: unknown[]): ParsedVoucherPriceData[] => {
        const content = "```json\n" + JSON.stringify(durations.map(row)) + "\n```";
        return (
            client as unknown as {
                parseGeminiResponse(response: unknown): ParsedVoucherPriceData[];
            }
        ).parseGeminiResponse({ choices: [{ message: { content } }] });
    };

    it("reads a duration written with its unit or surrounding spaces", () => {
        const parsed = parseAnswer(["10일", "10 일", " 15 ", 20, " 10일 "]);

        expect(parsed.map((item) => item.duration)).toEqual([10, 10, 15, 20, 10]);
    });

    it("passes an unreadable duration on as before without guessing a number", () => {
        const parsed = parseAnswer([
            "열흘",
            "10~15",
            "",
            null,
            "1.5",
            "일",
            "1 0일",
            "1일0",
            "10일간",
        ]);

        expect(parsed.map((item) => item.duration)).toEqual([
            NaN,
            NaN,
            NaN,
            NaN,
            NaN,
            NaN,
            NaN,
            NaN,
            NaN,
        ]);
    });

    it.each([10, "10", " 10 ", "10일", "10 일"])("reads the duration %j as 10 days", (duration) => {
        expect(parseAnswer([duration])[0]?.duration).toBe(10);
    });

    it.each([
        [1.5, 1.5],
        ["0", 0],
    ])("keeps the duration %j as %j for the apps to block", (duration, expected) => {
        expect(parseAnswer([duration])[0]?.duration).toBe(expected);
    });

    it.each([true, "0x10", "1e2", "+5", [5], null, "", "  ", "abc"])(
        "leaves the duration %j unreadable",
        (duration) => {
            expect(parseAnswer([duration])[0]?.duration).toBeNaN();
        },
    );

    it("parses amounts and types of the same answer as before", () => {
        const parsed = parseAnswer(["10일", "열흘"]);

        const expected = ["A통합1형", "1234000", "1000000", "234000"];
        expect(
            parsed.map((item) => [item.type, item.fullPrice, item.grant, item.actualPrice]),
        ).toEqual([expected, expected]);
    });
});
