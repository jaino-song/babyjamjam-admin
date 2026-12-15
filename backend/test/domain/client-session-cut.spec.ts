import { applySessionCut, type SessionCutFields } from "domain/services/client-session-cut";

function client(duration: number | null, fullPrice: string | null, grant: string | null, actualPrice: string | null): SessionCutFields {
    return {
        duration, fullPrice, grant, actualPrice,
        originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
    };
}

describe("applySessionCut", () => {
    const voucher = client(15, "2196000", "1303000", "893000");
    const voucherOriginals = {
        originalDuration: 15, originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
    };

    it.each([
        ["non-voucher", client(20, "1000000", "0", "1000000"), 18, {
            duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000",
            originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
        }],
        ["A통합1형", voucher, 14, {
            duration: 14, fullPrice: "2049600", grant: "1216133", actualPrice: "833467", ...voucherOriginals,
        }],
        ["A통합2형", client(20, "2928000", "1767000", "1161000"), 18, {
            duration: 18, fullPrice: "2635200", grant: "1590300", actualPrice: "1044900",
            originalDuration: 20, originalFullPrice: "2928000", originalGrant: "1767000", originalActualPrice: "1161000",
        }],
        ["grant missing", client(20, "1000000", null, "1000000"), 18, {
            duration: 18, fullPrice: "900000", grant: null, actualPrice: "900000",
            originalDuration: 20, originalFullPrice: "1000000", originalGrant: null, originalActualPrice: "1000000",
        }],
        ["total empty", client(20, "", "500000", "500000"), 18, {
            duration: 18, fullPrice: "", grant: "450000", actualPrice: "450000",
            originalDuration: 20, originalFullPrice: "", originalGrant: "500000", originalActualPrice: "500000",
        }],
        ["amounts exceeding safe integers", client(2, "9007199254740995", "0", "9007199254740995"), 1, {
            duration: 1, fullPrice: "4503599627370497", grant: "0", actualPrice: "4503599627370497",
            originalDuration: 2, originalFullPrice: "9007199254740995", originalGrant: "0", originalActualPrice: "9007199254740995",
        }],
        ["grant above total", client(2, "1000", "2000", "0"), 1, {
            duration: 1, fullPrice: "500", grant: "1000", actualPrice: "0",
            originalDuration: 2, originalFullPrice: "1000", originalGrant: "2000", originalActualPrice: "0",
        }],
        ["grant above total, own share missing", client(2, "1000", "2000", null), 1, {
            duration: 1, fullPrice: "500", grant: "1000", actualPrice: null,
            originalDuration: 2, originalFullPrice: "1000", originalGrant: "2000", originalActualPrice: null,
        }],
        ["formatted total and missing share", client(20, "1,000,000", null, null), 18, {
            duration: 18, fullPrice: "1,000,000", grant: null, actualPrice: null,
            originalDuration: 20, originalFullPrice: "1,000,000", originalGrant: null, originalActualPrice: null,
        }],
    ] as const)("prorates %s and saves the raw originals", (_name, input, count, expected) => {
        const result = applySessionCut(input, count);
        expect(result).toEqual(expected);
        expect(result?.actualPrice ?? "").not.toMatch(/^-/);
    });

    it.each([
        [13, "1903200", "1129266", "773934"],
        [12, "1756800", "1042400", "714400"],
    ] as const)("uses the original voucher amounts when cutting again to %s", (count, fullPrice, grant, actualPrice) => {
        const firstCut = applySessionCut(voucher, 14)!;
        expect(applySessionCut(firstCut, count)).toEqual({
            duration: count, fullPrice, grant, actualPrice, ...voucherOriginals,
        });
    });

    it.each([[20, 20], [20, 21], [null, 18], [20, 0], [20, 17.5]])(
        "does nothing when the duration is %s and the requested count is %s",
        (duration, count) => expect(applySessionCut(client(duration, "1000000", "0", "1000000"), count)).toBeNull(),
    );
});
