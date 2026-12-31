import { renderTemplate } from "../template/utils";
import type {
  BundleServiceRecordLinkResponse,
  RecordLinkGroupSnapshotV2,
  ResetServiceRecordLinkMember,
  ServiceRecordLinkTarget,
} from "../types/service-record";

const LEGACY_LINK_BLOCK = "제공기록지 링크\n{{serviceRecordUrl}}";
const DEFAULT_INTRO_END = "시작 서비스 제공기록지 작성 링크입니다.";
const MAX_CARRIER_BYTES = 2000;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
export const SERVICE_RECORD_BUNDLE_TOKEN_PREFIX = "efl_bundle__";
const BUNDLE_TOKEN = /^efl_bundle__[A-Za-z0-9_-]{35}$/;

export function isServiceRecordBundleToken(value: unknown): value is string {
  return typeof value === "string" && value.length === 47 && BUNDLE_TOKEN.test(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID.test(value);
}

function readTargets(value: unknown): Map<string, number> | null {
  if (!Array.isArray(value)) return null;
  const targets = new Map<string, number>();
  for (const target of value as Array<Partial<ServiceRecordLinkTarget> | null>) {
    const caseId = target?.caseId;
    const version = target?.assignmentVersion;
    if (!isUuid(caseId) || typeof version !== "number" || !Number.isInteger(version)
        || version < 1 || version > 2_147_483_647 || targets.has(caseId.toLowerCase())) return null;
    targets.set(caseId.toLowerCase(), version);
  }
  return targets;
}

/** Validates stored v2 proof shape and subset consistency before any database lookup. */
export function isRecordLinkGroupSnapshotV2(value: unknown): value is RecordLinkGroupSnapshotV2 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proof = value as Partial<RecordLinkGroupSnapshotV2>;
  if (proof.version !== 2 || !isUuid(proof.bundleId) || typeof proof.sourceHash !== "string" || !proof.sourceHash
      || (proof.previewHash !== undefined && (typeof proof.previewHash !== "string" || !proof.previewHash))
      || (proof.requestIds !== undefined && (!Array.isArray(proof.requestIds) || ![...proof.requestIds].every(isUuid)))) {
    return false;
  }
  const access = readTargets(proof.accessMembers);
  const occurrence = readTargets(proof.members);
  return !!access && access.size >= 2 && !!occurrence && occurrence.size > 0
    && [...occurrence].every(([caseId, version]) => access.get(caseId) === version);
}

export const SERVICE_RECORD_LINK_DEFAULT_TEMPLATE = `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)

{{employeeName}} 관리사님, {{clientName}} 산모님의 {{serviceStartDate}} ${DEFAULT_INTRO_END}
매일 서비스 제공 완료 직전에 서비스 세부사항 기록 후에, 산모님께 승인을 받으시면 됩니다.

최초 접속 시에 관리사님의 전화번호 인증이 필요합니다. 링크 접속 후 휴대폰 번호로 본인확인하고, 방문일마다 기록을 남겨주세요.

감사합니다.

${LEGACY_LINK_BLOCK}`;

export interface ServiceRecordLinkMember {
  /** One-based active-baby ordinal. A legacy singleton may omit the rank with null. */
  readonly activeRank: number | null;
  readonly url: string;
}

export interface RenderServiceRecordLinksInput {
  /** Existing callers omit the version. Version 2 requires one shared bundle URL. */
  readonly version?: 1 | 2;
  readonly template: string;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly householdBabyCount: number | null;
  /** For v2, use the full issued access scope, including members without a new occurrence. */
  readonly members: readonly ServiceRecordLinkMember[];
}

export type RenderServiceRecordLinksResult =
  | { ok: true; content: string; buttonUrl: string | null }
  | {
      ok: false;
      reason: "invalid_template" | "invalid_members" | "missing_link_placeholder" | "message_too_large";
    };

function getUrlKey(url: string): string | null {
  if (typeof url !== "string" || !/^https?:\/\/[^/?#]/i.test(url)) return null;
  if (/[\s\p{Cc}\p{Cf}\\<>"`{}]|%(?![\da-f]{2})/iu.test(url)) return null;

  try {
    const parsed = new URL(url);
    return parsed.username || parsed.password ? null : parsed.href;
  } catch {
    return null;
  }
}

/** Reads a credential from the exact URL shape emitted by the bundle issuer. */
export function serviceRecordBundleTokenFromUrl(url: string): string | null {
  const key = getUrlKey(url);
  if (key === null || /[?#]/.test(url)) return null;
  const pathname = new URL(key).pathname;
  const token = pathname.split("/").pop();
  return isServiceRecordBundleToken(token) && pathname.endsWith(`/service-record/${token}`) ? token : null;
}

export function serviceRecordBundleResponseToken(
  response: BundleServiceRecordLinkResponse<ResetServiceRecordLinkMember>,
): string | null {
  if (response.version !== 2 || !isUuid(response.bundleId) || !Array.isArray(response.members) || response.members.length < 2
      || !readTargets(response.members)) return null;
  let previousRank = 0;
  for (const member of response.members) {
    if (!Number.isSafeInteger(member.activeRank) || member.activeRank <= previousRank
        || member.serviceRecordUrl !== response.serviceRecordUrl) return null;
    previousRank = member.activeRank;
  }
  return serviceRecordBundleTokenFromUrl(response.serviceRecordUrl);
}

/** The only HTTP(S) URL in the body is the complete, standalone bundle URL. */
export function hasSingleServiceRecordBundleUrl(content: string, url: string): boolean {
  const links = content.match(/https?:\/\/[^\s]+/gi);
  const start = content.indexOf(url);
  return links?.length === 1 && links[0] === url && (start === 0 || /\s/.test(content.charAt(start - 1)));
}

function validMembers(
  count: number | null,
  members: readonly ServiceRecordLinkMember[],
  bundleUrl?: string,
): boolean {
  if (count !== null && (!Number.isSafeInteger(count) || count < 1)) return false;
  if (!Array.isArray(members) || members.length === 0 || members.length > (count ?? 1)) return false;

  const ranks = new Set<number>();
  const urls = new Set<string>();
  for (const member of members) {
    if (!member) return false;
    const { activeRank, url } = member;
    if (activeRank === null) {
      if (count !== null && count !== 1) return false;
    } else {
      if (!Number.isSafeInteger(activeRank) || activeRank < 1 ||
          (count !== null && activeRank > count) || ranks.has(activeRank)) return false;
      ranks.add(activeRank);
    }

    if (bundleUrl !== undefined) {
      if (url !== bundleUrl) return false;
    } else {
      const urlKey = getUrlKey(url);
      if (urlKey === null || urls.has(urlKey)) return false;
      urls.add(urlKey);
    }
  }
  return true;
}

const KOREAN_ORDINALS = ["첫째", "둘째", "셋째", "넷째", "다섯째", "여섯째", "일곱째", "여덟째", "아홉째", "열째"];

function renderRankedLinks(members: readonly ServiceRecordLinkMember[], bundleUrl?: string) {
  const ordered = [...members].sort((left, right) => (left.activeRank ?? 1) - (right.activeRank ?? 1));
  const ordinals = ordered.map(({ activeRank }) => KOREAN_ORDINALS[(activeRank ?? 1) - 1] ?? `${activeRank}번째`);
  const subjects = ordinals.join(ordinals.length === 2 ? "와 " : ", ");
  const action = ordinals.length > 1 ? "각각 작성해 주세요." : "작성해 주세요.";
  return {
    instruction: bundleUrl === undefined
      ? `${subjects}의 기록지를 ${action}`
      : `${subjects}의 제공기록지를 아래 링크에서 각각 작성해 주세요.`,
    blocks: bundleUrl === undefined
      ? ordered.map(({ url }, index) => `${ordinals[index]} 아기 제공기록지\n${url}`).join("\n\n")
      : `제공기록지 링크\n${bundleUrl}`,
  };
}

function renderLinkTemplate(template: string, variables: Readonly<Record<string, unknown>>, links: string): string | null {
  // Match the same variable syntax as renderTemplate, including whitespace inside braces.
  const matches = [...template.matchAll(/\{\{([^}]+)\}\}/g)].filter(([, rawKey]) => {
    const key = rawKey?.trim();
    return key === "serviceRecordLinks" || key === "serviceRecordUrl";
  });
  const insertion = matches.find(([, rawKey]) => rawKey?.trim() === "serviceRecordLinks") ?? matches[0];
  if (!insertion) return null;

  let content = "";
  let offset = 0;
  for (const match of matches) {
    const index = match.index;
    content += renderTemplate(template.slice(offset, index), variables);
    if (match === insertion) content += links;
    offset = index + match[0].length;
  }
  return content + renderTemplate(template.slice(offset), variables);
}

let carrierCharacters: ReadonlySet<string> | undefined;

function getCarrierCharacters(): ReadonlySet<string> {
  if (carrierCharacters) return carrierCharacters;
  // A2E6 is the Euro sign in KS X 1001, but some EUC-KR decoders omit it.
  const characters = new Set(["€"]);
  const decoder = new TextDecoder("euc-kr");
  const pair = new Uint8Array(2);
  // Limit the decoder to the KS X 1001 rows, excluding CP949 extensions and user-defined rows.
  for (let lead = 0xa1; lead <= 0xfd; lead++) {
    if ((lead > 0xac && lead < 0xb0) || lead === 0xc9) continue;
    pair[0] = lead;
    for (let trail = 0xa1; trail <= 0xfe; trail++) {
      pair[1] = trail;
      const character = decoder.decode(pair);
      if (character.length === 1 && character !== "\ufffd") characters.add(character);
    }
  }
  carrierCharacters = characters;
  return characters;
}

function fitsCarrier(content: string): boolean {
  let bytes = 0;
  for (const character of content) {
    const codePoint = character.charCodeAt(0);
    // Outside the two-byte carrier repertoire, budget the actual UTF-8 size per code point.
    if (codePoint <= 0x7f) bytes += 1;
    else if (character.length === 2) bytes += 4;
    else if (codePoint <= 0x7ff || getCarrierCharacters().has(character)) bytes += 2;
    else bytes += 3;

    if (bytes > MAX_CARRIER_BYTES) return false;
  }
  return bytes > 0;
}

export function renderServiceRecordLinks(input: RenderServiceRecordLinksInput): RenderServiceRecordLinksResult {
  const { version, template, variables, householdBabyCount, members } = input;
  if ((version !== undefined && version !== 1 && version !== 2)
      || typeof template !== "string" || !variables || typeof variables !== "object") {
    return { ok: false, reason: "invalid_template" };
  }
  const first: ServiceRecordLinkMember | undefined = Array.isArray(members) ? members[0] : undefined;
  if (!first) return { ok: false, reason: "invalid_members" };
  const bundleUrl = version === 2 ? first.url : undefined;
  if (version === 2 && (!bundleUrl || members.length < 2 || !serviceRecordBundleTokenFromUrl(bundleUrl))) {
    return { ok: false, reason: "invalid_members" };
  }
  if (!validMembers(householdBabyCount, members, bundleUrl)) return { ok: false, reason: "invalid_members" };

  const isUnambiguousSingleton = householdBabyCount === 1 ||
    (householdBabyCount === null && first.activeRank === null);
  let effectiveTemplate = template;
  let links = first.url;
  if (!isUnambiguousSingleton) {
    const { instruction, blocks } = renderRankedLinks(members, bundleUrl);
    if (template === SERVICE_RECORD_LINK_DEFAULT_TEMPLATE) {
      effectiveTemplate = template
        .replace(DEFAULT_INTRO_END, `${DEFAULT_INTRO_END}\n${instruction}`)
        .replace(LEGACY_LINK_BLOCK, "{{serviceRecordLinks}}");
      links = blocks;
    } else {
      links = `${instruction}\n\n${blocks}`;
    }
  }

  // Bundle messages only interpolate the existing service-record template fields.
  // Member names and arbitrary caller-supplied variables never enter the SMS.
  const templateVariables = version === 2 ? Object.fromEntries(
    ["name", "employeeName", "clientName", "serviceStartDate", "serviceEndDate"]
      .filter((key) => Object.prototype.hasOwnProperty.call(variables, key) && typeof variables[key] === "string")
      .map((key) => [key, variables[key]]),
  ) : variables;
  const content = renderLinkTemplate(effectiveTemplate, templateVariables, links);
  if (content === null) return { ok: false, reason: "missing_link_placeholder" };
  if (bundleUrl !== undefined && !hasSingleServiceRecordBundleUrl(content, bundleUrl)) {
    return { ok: false, reason: "invalid_template" };
  }
  if (!fitsCarrier(content)) return { ok: false, reason: "message_too_large" };
  return { ok: true, content, buttonUrl: bundleUrl ?? (isUnambiguousSingleton ? first.url : null) };
}
