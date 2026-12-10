import { normalizeKoreanPhoneLookupKey } from "./phone";

const CHOSUNG_LIST = [
  "ㄱ", "ㄲ", "ㄴ", "ㄷ", "ㄸ", "ㄹ", "ㅁ", "ㅂ", "ㅃ",
  "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅉ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
] as const;

const CHOSUNG_SET = new Set<string>(CHOSUNG_LIST);

const JUNGSUNG_LIST = [
  "ㅏ", "ㅐ", "ㅑ", "ㅒ", "ㅓ", "ㅔ", "ㅕ", "ㅖ", "ㅗ", "ㅘ", "ㅙ",
  "ㅚ", "ㅛ", "ㅜ", "ㅝ", "ㅞ", "ㅟ", "ㅠ", "ㅡ", "ㅢ", "ㅣ",
];

const JONGSUNG_LIST = [
  "", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ",
  "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
];

const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;
const SYLLABLES_PER_INITIAL = JUNGSUNG_LIST.length * JONGSUNG_LIST.length;

const COMPOUND_VOWEL_FIRST: Partial<Record<string, string>> = {
  "ㅘ": "ㅗ", "ㅙ": "ㅗ", "ㅚ": "ㅗ", "ㅝ": "ㅜ", "ㅞ": "ㅜ", "ㅟ": "ㅜ", "ㅢ": "ㅡ",
};

const COMPOUND_FINAL_PARTS: Partial<Record<string, readonly [string, string]>> = {
  "ㄳ": ["ㄱ", "ㅅ"], "ㄵ": ["ㄴ", "ㅈ"], "ㄶ": ["ㄴ", "ㅎ"], "ㄺ": ["ㄹ", "ㄱ"],
  "ㄻ": ["ㄹ", "ㅁ"], "ㄼ": ["ㄹ", "ㅂ"], "ㄽ": ["ㄹ", "ㅅ"], "ㄾ": ["ㄹ", "ㅌ"],
  "ㄿ": ["ㄹ", "ㅍ"], "ㅀ": ["ㄹ", "ㅎ"], "ㅄ": ["ㅂ", "ㅅ"],
};

export function getChosung(char: string): string {
  const code = char.charCodeAt(0);
  if (code >= HANGUL_START && code <= HANGUL_END) {
    return CHOSUNG_LIST[Math.floor((code - HANGUL_START) / SYLLABLES_PER_INITIAL)] ?? char;
  }
  return char;
}

export function isChosung(char: string): boolean {
  return CHOSUNG_SET.has(char);
}

export function getChosungString(value: string): string {
  return Array.from(value.normalize("NFC"), getChosung).join("");
}

function splitSyllable(char: string) {
  const code = char.charCodeAt(0);
  if (!(code >= HANGUL_START && code <= HANGUL_END)) return null;

  const offset = code - HANGUL_START;
  return {
    initial: getChosung(char),
    vowel: JUNGSUNG_LIST[Math.floor((offset % SYLLABLES_PER_INITIAL) / JONGSUNG_LIST.length)],
    final: JONGSUNG_LIST[offset % JONGSUNG_LIST.length],
  };
}

function fitsKoreanCharacter(
  queryChar: string,
  targetChar: string,
  nextTargetChar: string | undefined,
  isLast: boolean,
): boolean {
  if (queryChar === targetChar) return true;
  if (isChosung(queryChar)) return getChosung(targetChar) === queryChar;
  if (!isLast) return false;

  const query = splitSyllable(queryChar);
  const target = splitSyllable(targetChar);
  if (!query || !target || query.initial !== target.initial) return false;

  if (query.final === "") {
    return query.vowel === target.vowel || COMPOUND_VOWEL_FIRST[target.vowel] === query.vowel;
  }
  if (query.vowel !== target.vowel) return false;
  if (COMPOUND_FINAL_PARTS[target.final]?.[0] === query.final) return true;

  const next = nextTargetChar ? splitSyllable(nextTargetChar) : null;
  if (!next) return false;
  if (target.final === "" && query.final === next.initial) return true;

  const parts = COMPOUND_FINAL_PARTS[query.final];
  return !!parts && target.final === parts[0] && next.initial === parts[1];
}

function getSearchCharacters(value: string): string[] {
  return Array.from(value.normalize("NFC").toLowerCase().replace(/\s/g, ""));
}

/** Return the first match index in normalized, whitespace-free characters, or -1. */
export function findKoreanMatchIndex(target: string, query: string): number {
  const queryChars = getSearchCharacters(query);
  if (queryChars.length === 0) return 0;

  const targetChars = getSearchCharacters(target);
  const lastStart = targetChars.length - queryChars.length;
  const initialsOnly = queryChars.every(isChosung);

  for (let start = 0; start <= lastStart; start += 1) {
    // Initial-only queries may still match literal jamo anywhere in the text.
    const literalOnly = initialsOnly && start !== 0;
    const matches = queryChars.every((queryChar, offset) => {
      const targetIndex = start + offset;
      const targetChar = targetChars[targetIndex];
      if (literalOnly) return queryChar === targetChar;

      return fitsKoreanCharacter(
        queryChar,
        targetChar,
        targetChars[targetIndex + 1],
        offset === queryChars.length - 1,
      );
    });
    if (matches) return start;
  }

  return -1;
}

export function matchesKoreanSearch(target: string, query: string): boolean {
  return findKoreanMatchIndex(target, query) >= 0;
}

export type SearchableValue = string | number | null | undefined;

const PHONE_LIKE_QUERY_PATTERN = /^\+?[\d\s().-]*\d[\d\s().-]*$/;

/** Return true only when a search query is made exclusively of phone syntax. */
export function isPhoneLikeSearchQuery(query: string): boolean {
  return PHONE_LIKE_QUERY_PATTERN.test(query.trim());
}

/**
 * Match a query against multiple text fields. Phone-like queries also compare
 * lookup-only Korean phone keys so formatting and +82 do not matter.
 */
export function matchesSearchQuery(
  query: string,
  values: readonly SearchableValue[],
): boolean {
  const normalizedQuery = query.normalize("NFC").trim();
  if (!normalizedQuery) return true;

  const phoneQuery = isPhoneLikeSearchQuery(normalizedQuery)
    ? normalizeKoreanPhoneLookupKey(normalizedQuery)
    : "";

  return values.some((value) => {
    if (value == null) return false;

    const target = String(value);
    if (matchesKoreanSearch(target, normalizedQuery)) return true;
    if (!phoneQuery) return false;

    return normalizeKoreanPhoneLookupKey(target).includes(phoneQuery);
  });
}

export const matchesSearchValues = matchesSearchQuery;
