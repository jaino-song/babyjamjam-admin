import {
  findKoreanMatchIndex,
  getChosung,
  getChosungString,
  isChosung,
  isPhoneLikeSearchQuery,
  matchesKoreanSearch,
  matchesSearchQuery,
} from "./korean-search";

describe("shared Korean search", () => {
  it("extracts and recognizes Korean initials", () => {
    expect(getChosung("김")).toBe("ㄱ");
    expect(getChosungString("김현아")).toBe("ㄱㅎㅇ");
    expect(isChosung("ㄲ")).toBe(true);
    expect(isChosung("가")).toBe(false);
  });

  it("matches NFC/case-insensitive text and initial-consonant prefixes", () => {
    expect(matchesKoreanSearch("김현아", "현아")).toBe(true);
    expect(matchesKoreanSearch("Kim", "kim")).toBe(true);
    expect(matchesKoreanSearch("김현아", "ㄱㅎ")).toBe(true);
    expect(matchesKoreanSearch("김현아", "ㅎ")).toBe(false);
    expect(matchesKoreanSearch("김현아", "김")).toBe(true);
  });

  it.each([
    ["김소희", "ㄱ", true],
    ["김소희", "기", true],
    ["김소희", "김", true],
    ["김소희", "김ㅅ", true],
    ["김소희", "김소", true],
    ["김소희", "김솧", true],
    ["김소희", "김소흐", true],
    ["김소희", "김소희", true],
    ["김소희", "ㄱㅅㅎ", true],
    ["김소희", "소희", true],
    ["김소희", "솧", true],
    ["김소희", "ㅅㅎ", false],
    ["김소희", "김ㅎ", false],
    ["김소희", "깃", false],
    ["김소희", "김속", false],
    ["김소희", "감", false],
    ["김소희", "김소희정", false],
    ["박닭가", "달", true],
    ["박닭가", "닭", true],
    ["박닭가", "닭ㄱ", true],
    ["박닭가", "달가", false],
    ["최과장", "고", true],
    ["최과장", "과", true],
    ["최과장", "괒", true],
    ["최과장", "과자", true],
    ["최과장", "과장", true],
    ["달가", "닭", true],
    ["가소", "곳", false],
    ["달나", "닭", false],
    ["김 소희", "김소", true],
    ["김소희", "김 ㅅ", true],
    ["메모ㅋㅋ", "ㅋㅋ", true],
    ["좋아요 ㅎㅎ", "ㅎㅎ", true],
    ["abcㄱ", "ㄱ", true],
    ["메모ㅋ카", "ㅋㅋ", false],
    ["Baby Jam", "babyj", true],
    ["QA-기록지보조-1126", "qa-기", true],
    ["QA-기록지보조-1126", "1126", true],
  ])("matchesKoreanSearch(%j, %j) returns %j", (target, query, expected) => {
    expect(matchesKoreanSearch(target, query)).toBe(expected);
  });

  it.each([
    ["김소희", "김ㅅ", 0],
    ["김소희", "소ㅎ", 1],
    ["박소희", "소희", 1],
    ["김소희", "ㅅㅎ", -1],
    ["김소희", "", 0],
    ["메모ㅋㅋ", "ㅋㅋ", 2],
    ["😀 박 소희 소희", "소희", 2],
  ])("findKoreanMatchIndex(%j, %j) returns %i", (target, query, expected) => {
    expect(findKoreanMatchIndex(target, query)).toBe(expected);
  });

  it("matches any text field and formatted phone values", () => {
    const fields = ["정다라", "010-0000-6621", "인천광역시 연수구"];

    expect(matchesSearchQuery("ㅈㄷㄹ", fields)).toBe(true);
    expect(matchesSearchQuery("연수구", fields)).toBe(true);
    expect(matchesSearchQuery("0100000", fields)).toBe(true);
    expect(matchesSearchQuery("+82 10 0000", fields)).toBe(true);
    expect(matchesSearchQuery("없는 값", fields)).toBe(false);
    expect(matchesSearchQuery("   ", fields)).toBe(true);
  });

  it("matches a name with a mixed syllable and initial-consonant query", () => {
    expect(matchesSearchQuery("김ㅅ", ["김소희", "010-0000-0001"])).toBe(true);
  });

  it("only performs phone matching for explicitly phone-like queries", () => {
    const fields = ["정다라", "010-0000-6621"];

    expect(isPhoneLikeSearchQuery("010-0000")).toBe(true);
    expect(isPhoneLikeSearchQuery("+82 10 0000")).toBe(true);
    expect(isPhoneLikeSearchQuery("고객0100000")).toBe(false);
    expect(isPhoneLikeSearchQuery("0100000abc")).toBe(false);
    expect(matchesSearchQuery("고객0100000", fields)).toBe(false);
    expect(matchesSearchQuery("010-0000", fields)).toBe(true);
  });
});
