/**
 * Unit tests for Korean 초성 (initial consonant) search utility
 * Tests the search functionality used in EmployeeAutocomplete and ClientAutocomplete
 */

import {
    getChosungString,
    isPhoneLikeSearchQuery,
    matchesKoreanSearch,
    matchesSearchQuery,
} from "../korean-search";

// ============================================
// matchesKoreanSearch tests
// ============================================
describe("matchesKoreanSearch", () => {
    describe("given regular substring search", () => {
        it("should match exact name", () => {
            expect(matchesKoreanSearch("김현아", "김현아")).toBe(true);
        });

        it("should match prefix substring", () => {
            expect(matchesKoreanSearch("김현아", "김")).toBe(true);
            expect(matchesKoreanSearch("김현아", "김현")).toBe(true);
        });

        it("should match middle/suffix substring", () => {
            expect(matchesKoreanSearch("김현아", "현")).toBe(true);
            expect(matchesKoreanSearch("김현아", "현아")).toBe(true);
            expect(matchesKoreanSearch("김현아", "아")).toBe(true);
        });

        it("should be case-insensitive for English", () => {
            expect(matchesKoreanSearch("Kim", "kim")).toBe(true);
            expect(matchesKoreanSearch("kim", "KIM")).toBe(true);
        });
    });

    describe("given 초성 search", () => {
        it("should match single 초성 at the start", () => {
            expect(matchesKoreanSearch("김현아", "ㄱ")).toBe(true);
            expect(matchesKoreanSearch("박지성", "ㅂ")).toBe(true);
            expect(matchesKoreanSearch("이민호", "ㅇ")).toBe(true);
        });

        it("should match multiple 초성 from the start", () => {
            expect(matchesKoreanSearch("김현아", "ㄱㅎ")).toBe(true);
            expect(matchesKoreanSearch("김현아", "ㄱㅎㅇ")).toBe(true);
            expect(matchesKoreanSearch("박지성", "ㅂㅈ")).toBe(true);
            expect(matchesKoreanSearch("박지성", "ㅂㅈㅅ")).toBe(true);
        });

        it("should NOT match 초성 from the middle", () => {
            // ㅎ is the second 초성, not the first
            expect(matchesKoreanSearch("김현아", "ㅎ")).toBe(false);
            // ㅎㅇ starts from second character
            expect(matchesKoreanSearch("김현아", "ㅎㅇ")).toBe(false);
        });

        it("should NOT match incorrect 초성", () => {
            expect(matchesKoreanSearch("김현아", "ㅂ")).toBe(false);
            expect(matchesKoreanSearch("테스트", "ㅅ")).toBe(false); // 테 starts with ㅌ
        });
    });

    describe("given mixed search patterns", () => {
        it("should match a complete syllable followed by the next syllable's 초성", () => {
            expect(matchesKoreanSearch("김현아", "김ㅎ")).toBe(true);
        });
    });

    describe("given employee search scenarios", () => {
        const employees = [
            { name: "김현아", phone: "010-1234-5678", workArea: ["인천", "부천"] },
            { name: "박지성", phone: "010-9999-8888", workArea: ["서울", "강남"] },
            { name: "이민호", phone: "010-5555-6666", workArea: ["부산"] },
            { name: "최민수", phone: "010-7777-8888", workArea: ["대구", "경북"] },
            { name: "강감찬", phone: "010-1111-2222", workArea: ["광주"] },
        ];

        it("should find employees by full name", () => {
            const results = employees.filter(e => matchesKoreanSearch(e.name, "김현아"));
            expect(results).toHaveLength(1);
            expect(results[0].name).toBe("김현아");
        });

        it("should find employees by single 초성", () => {
            const results = employees.filter(e => matchesKoreanSearch(e.name, "ㄱ"));
            expect(results).toHaveLength(2); // 김현아, 강감찬
            expect(results.map(e => e.name)).toContain("김현아");
            expect(results.map(e => e.name)).toContain("강감찬");
        });

        it("should narrow down with additional 초성", () => {
            const results = employees.filter(e => matchesKoreanSearch(e.name, "ㄱㅎ"));
            expect(results).toHaveLength(1);
            expect(results[0].name).toBe("김현아");
        });

        it("should find employees by surname prefix", () => {
            const results = employees.filter(e => matchesKoreanSearch(e.name, "김"));
            expect(results).toHaveLength(1);
            expect(results[0].name).toBe("김현아");
        });

        it("should find multiple employees with same surname", () => {
            // Let's say we have multiple "이" surnames
            const extendedEmployees = [
                ...employees,
                { name: "이수진", phone: "010-0000-0000", workArea: [] },
            ];
            const results = extendedEmployees.filter(e => matchesKoreanSearch(e.name, "이"));
            expect(results).toHaveLength(2);
        });
    });

    describe("given edge cases", () => {
        it("should handle empty query", () => {
            // Empty string is contained in any string
            expect(matchesKoreanSearch("김현아", "")).toBe(true);
        });

        it("should handle empty target", () => {
            expect(matchesKoreanSearch("", "김")).toBe(false);
        });

        it("should handle double consonant names", () => {
            expect(matchesKoreanSearch("까치", "ㄲ")).toBe(true);
            expect(matchesKoreanSearch("빠른배송", "ㅃ")).toBe(true);
        });

        it("should handle long 초성 sequences", () => {
            expect(matchesKoreanSearch("대한민국만세", "ㄷㅎㅁㄱㅁㅅ")).toBe(true);
            expect(matchesKoreanSearch("대한민국만세", "ㄷㅎㅁ")).toBe(true);
        });
    });
});

describe("matchesSearchQuery", () => {
    const fields = ["정다라", "010-0000-6621", "인천광역시 연수구", "Alpha Branch"];

    it("matches NFC text, case-insensitive values, and initial consonants", () => {
        expect(matchesSearchQuery("정다라", fields)).toBe(true);
        expect(matchesSearchQuery("alpha", fields)).toBe(true);
        expect(matchesSearchQuery("ㅈㄷㄹ", fields)).toBe(true);
        expect(matchesSearchQuery("연수구", fields)).toBe(true);
    });

    it("matches formatted phone values across domestic and country-code queries", () => {
        expect(matchesSearchQuery("0100000", fields)).toBe(true);
        expect(matchesSearchQuery("010-0000", fields)).toBe(true);
        expect(matchesSearchQuery("+82 10 0000", fields)).toBe(true);
        expect(matchesSearchQuery("82 10 0000", fields)).toBe(true);
    });

    it("does not treat mixed alphanumeric input as a phone-only query", () => {
        expect(isPhoneLikeSearchQuery("고객0100000")).toBe(false);
        expect(matchesSearchQuery("고객0100000", fields)).toBe(false);
    });

    it("treats a whitespace-only query as no filtering", () => {
        expect(matchesSearchQuery("   ", fields)).toBe(true);
    });
});

// ============================================
// Performance considerations (documented tests)
// ============================================
describe("Performance considerations", () => {
    it("should handle large list filtering efficiently", () => {
        // Generate 1000 Korean names
        const surnames = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임"];
        const firstNames = ["현아", "지성", "민호", "수진", "영희", "철수", "민수", "영재", "지혜", "준영"];

        const largeList: string[] = [];
        for (let i = 0; i < 100; i++) {
            for (const surname of surnames) {
                for (const firstName of firstNames) {
                    largeList.push(surname + firstName);
                }
            }
        }

        const start = performance.now();
        const results = largeList.filter(name => matchesKoreanSearch(name, "ㄱㅎ"));
        const end = performance.now();

        expect(end - start).toBeLessThan(100);
        expect(results.every(name => 
            getChosungString(name).startsWith("ㄱㅎ")
        )).toBe(true);
    });
});
