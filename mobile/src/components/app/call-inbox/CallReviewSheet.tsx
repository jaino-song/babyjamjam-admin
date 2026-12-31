"use client";

import { normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { normalizeApiError } from "@babyjamjam/shared";
import { resolveProblemMessage } from "@babyjamjam/shared/errors/problem-details";

import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Switch } from "@/components/ui/switch";
import { FieldLabelRow, fieldMessageId } from "@/components/app/ui/FieldLabelRow";
import {
  MobileDetailActions,
  MobileDetailHeader,
  MobileDetailPage,
} from "@/components/app/mobile-redesign/detail-sheet";
import { ClientAutocomplete } from "@/components/app/clients/ClientAutocomplete";
import { ClientTerminationConfirmation } from "@/components/app/clients/ClientTerminationConfirmation";
import { SERVICE_STATUS_OPTIONS } from "@/features/clients/types";
import { toast } from "@/hooks/use-toast";
import {
  useCallInboxTerminationRefresh,
  useClientDraft,
  useConfirmDraft,
  useDiscardDraft,
  usePatchDraft,
} from "@/hooks/useCallInbox";
import { useFieldMessages } from "@/hooks/use-field-messages";
import { formatCallTime, formatPhoneNumber } from "@/lib/call-inbox/format";
import { formatIsoDateInput } from "@babyjamjam/shared/utils/date-input";
import {
  focusFirstInvalidField,
  pickSlotMessage,
  type FieldSpec,
  type SlotMessage,
} from "@/lib/validations/field-message";
import { useLocale } from "@/providers/LocaleProvider";
import type {
  ClientDraftDetail,
  ClientDraftListItem,
  Proposal,
} from "@/lib/call-inbox/types";
import { findEvidenceTurnIndex, transcriptTurnId, TranscriptView } from "./TranscriptView";

/** Always-on caution for a proposal the model is unsure about; any error or hint replaces it. */
const LOW_CONFIDENCE_SLOT: SlotMessage = { text: "⚠ 확신도 낮음", tone: "muted" };

const REVIEW_BASE = "mobile_call-inbox_detail-sheet_stack_detail-page_review";
const MIXED_TERMINATION_MESSAGE_ID = `${REVIEW_BASE}_client-update_diff-row_mixed-termination`;
const MIXED_TERMINATION_MESSAGE =
  "중단은 다른 변경과 함께 적용할 수 없어요. 다른 항목을 끄고 중단만 적용하거나, 중단을 끄고 나머지를 적용한 뒤 고객 화면에서 중단해 주세요.";

// Shared problem contract resolution for mutation failures: a registered code
// drives the surfaced message; the locally authored fallback covers
// unverified failures (no silent toast-only swallowing).
function mutationFailureMessage(error: unknown, fallback: string): string {
  const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
  return normalized.verified ? normalized.message : fallback;
}

/**
 * Matches --duration-emphasis, which `.nav-page.detail` uses to slide out.
 * Not --duration-spatial: that is the list pane's horizontal slide, which is
 * the shorter of the two and would release the toast while the sheet is still
 * on its way down.
 */
const SHEET_EXIT_MS = 420;

/**
 * Every success here closes the sheet. Raising the toast in the same tick sends
 * it up from the bottom of the screen while the sheet drops past it, so the two
 * cross in the same strip. Waiting for the sheet to land reads as one motion.
 *
 * The store behind toast() is module level, so this still fires after the sheet
 * — and this component with it — has unmounted.
 */
function toastAfterSheetClose(props: Parameters<typeof toast>[0]) {
  setTimeout(() => toast(props), SHEET_EXIT_MS);
}

const FIELD_LABELS: Record<string, string> = {
  name: "산모명",
  phone: "연락처",
  address: "주소",
  dueDate: "출산예정일",
  birthDate: "출산일",
  birthday: "생년월일",
  startDate: "시작일",
  endDate: "종료일",
  duration: "서비스 기간",
  type: "서비스 유형",
  // Wording follows the client registration wizard at /clients/new, which is
  // where these same fields are filled in by hand.
  careCenter: "조리원 이용",
  voucherClient: "바우처 고객",
  breastPump: "유축기 대여",
  serviceStatus: "서비스 상태",
  fullPrice: "전체 금액",
  grant: "지원금",
  actualPrice: "실결제 금액",
};

/**
 * `kind` decides how a keystroke is reshaped, not just the input's type: the
 * dates, including birthdays, use YYYY-MM-DD with an explicit four-digit year.
 */
const TEXT_FIELDS = [
  { field: "name", type: "text", kind: "plain" },
  { field: "phone", type: "tel", kind: "phone" },
  { field: "address", type: "text", kind: "plain" },
  { field: "dueDate", type: "text", kind: "date" },
  // The actual delivery date, distinct from the due date above — a
  // "아기 낳았어요" call is what fills it in.
  { field: "birthDate", type: "text", kind: "date" },
  { field: "birthday", type: "text", kind: "date" },
  { field: "startDate", type: "text", kind: "date" },
  { field: "endDate", type: "text", kind: "date" },
  { field: "duration", type: "number", kind: "plain" },
] as const;

const INPUT_HINTS: Record<string, { inputMode: "numeric"; maxLength: number; placeholder: string }> = {
  phone: { inputMode: "numeric", maxLength: 13, placeholder: "010-1234-5678" },
  date: { inputMode: "numeric", maxLength: 10, placeholder: "2026-11-20" },
};

// Realistic example dates, so the field shows the shape without format text.
const DATE_PLACEHOLDERS: Record<string, string> = {
  dueDate: "2026-11-20",
  birthDate: "2026-11-20",
  birthday: "1958-03-03",
  startDate: "2026-12-01",
  endDate: "2026-12-19",
};

function inputHintsFor(field: string) {
  const hints = INPUT_HINTS[FIELD_KIND[field] ?? ""];
  if (!hints) return undefined;
  return { ...hints, placeholder: DATE_PLACEHOLDERS[field] ?? hints.placeholder };
}

const inputIdFor = (field: string): string => `review-${field}`;

const TOGGLE_FIELDS = [
  { field: "careCenter", label: FIELD_LABELS.careCenter },
  { field: "voucherClient", label: FIELD_LABELS.voucherClient },
  { field: "breastPump", label: FIELD_LABELS.breastPump },
] as const;

const FIELD_KIND: Record<string, (typeof TEXT_FIELDS)[number]["kind"]> = Object.fromEntries(
  TEXT_FIELDS.map(({ field, kind }) => [field, kind]),
);

/**
 * Applied both to what the extraction proposes and to what the reviewer types,
 * so a number the model returned as 01012345678 reads the same as one keyed in
 * by hand.
 */
function formatFieldValue(field: string, value: string): string {
  const kind = FIELD_KIND[field];
  if (kind === "phone") return formatPhoneNumber(value);
  if (kind === "date") return formatIsoDateInput(value);
  return value;
}

/**
 * What a reviewer-editable field is checked against, or nothing for fields
 * (address, duration, ...) that only need to hold whatever was heard.
 */
function specFor(field: string, startDate?: string): FieldSpec | undefined {
  const kind = FIELD_KIND[field];
  const label = FIELD_LABELS[field] ?? field;
  if (field === "name") return { kind: "text", label, required: true };
  if (kind === "phone") return { kind: "phone", label };
  if (kind === "date") {
    return {
      kind: field === "birthday" ? "birthday" : "date",
      label,
      dateRange: field === "endDate" && startDate ? { notBefore: startDate } : undefined,
    };
  }
  return undefined;
}

function proposalFor(proposals: Proposal[], field: string): Proposal | undefined {
  return proposals.find((p) => p.field === field);
}

function proposalString(proposals: Proposal[], field: string): string {
  const value = proposalFor(proposals, field)?.value;
  if (value === null || value === undefined || typeof value === "boolean") return "";
  return String(value);
}

function proposalBool(proposals: Proposal[], field: string): boolean {
  return proposalFor(proposals, field)?.value === true;
}

function displayValue(value: Proposal["value"]): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "boolean") return value ? "예" : "아니오";
  return String(value);
}

function displayUpdateValue(field: string, value: Proposal["value"]): string {
  if (field === "serviceStatus") {
    return SERVICE_STATUS_OPTIONS.find((option) => option.value === value)?.label ?? displayValue(value);
  }
  return displayValue(value);
}

function isTerminationProposal(proposal: Proposal): boolean {
  return proposal.field === "serviceStatus" && proposal.value === "terminated";
}

export function CallReviewSheet({
  draftId,
  listItem,
  onClose,
}: {
  draftId: string | null;
  listItem?: ClientDraftListItem | null;
  onClose: () => void;
}) {
  const { data: draft, isLoading, isError, refetch, isFetching } = useClientDraft(draftId);

  if (draftId === null) return null;

  return (
    <MobileDetailPage name="call-inbox" data-component={REVIEW_BASE}>
      {isError && draft && (
        <QueryErrorState
          dataComponent={`${REVIEW_BASE}_error`}
          size="inline"
          title="최신 정보를 불러오지 못했습니다"
          onRetry={() => void refetch()}
          isRetrying={isFetching}
        />
      )}
      {isLoading || (!draft && !isError) ? (
        <LoadingState data-component={`${REVIEW_BASE}_loading`} label="불러오는 중" />
      ) : !draft ? (
        <QueryErrorState
          dataComponent={`${REVIEW_BASE}_error`}
          size="inline"
          onRetry={() => void refetch()}
          isRetrying={isFetching}
        />
      ) : draft.type === "NEW_CLIENT" ? (
        <NewClientReview key={draft.id} draft={draft} listItem={listItem ?? null} onClose={onClose} />
      ) : (
        <ClientUpdateReview key={draft.id} draft={draft} onClose={onClose} />
      )}
    </MobileDetailPage>
  );
}

function EvidenceChip({
  proposal,
  transcript,
  onJump,
}: {
  proposal: Proposal | undefined;
  transcript: { speaker: string; text: string }[];
  onJump: (index: number) => void;
}) {
  if (!proposal?.evidence) return null;
  return (
    <button
      type="button"
      onClick={() => {
        const index = findEvidenceTurnIndex(transcript, proposal.evidence);
        if (index >= 0) onJump(index);
      }}
      className="mt-1 inline-block rounded-md border border-dashed border-v3-border px-2 py-1 text-left text-[0.68rem] text-v3-text-muted"
      data-component={`${REVIEW_BASE}_evidence-chip`}
    >
      🎙 {proposal.evidence}
    </button>
  );
}

function ReviewHeader({ draft, title }: { draft: ClientDraftDetail; title: string }) {
  const driveUrl = `https://drive.google.com/file/d/${draft.callRecord.driveFileId}/view`;
  return (
    <>
      <MobileDetailHeader
        data-component={`${REVIEW_BASE}_header`}
        name="call-inbox"
        avatar={<span className="text-[1rem]">📞</span>}
        avatarTone={draft.type === "NEW_CLIENT" ? "green" : "orange"}
        title={title}
        badges={[
          {
            label: draft.type === "NEW_CLIENT" ? "신규 상담" : "변경 요청",
            tone: draft.type === "NEW_CLIENT" ? "green" : "orange",
          },
        ]}
      />
      <div className="flex items-center justify-between px-1 text-[0.72rem] text-v3-text-muted">
        <span>{formatCallTime(draft.callRecord.recordedAt ?? draft.callRecord.createdAt)}</span>
        {draft.callRecord.driveFileId && (
          <a href={driveUrl} target="_blank" rel="noreferrer" className="text-v3-primary">
            ▶ 원본 듣기
          </a>
        )}
      </div>
      {draft.requestSummary && (
        <p className="px-1 text-[0.8rem] leading-relaxed text-v3-text">{draft.requestSummary}</p>
      )}
    </>
  );
}

function ReadOnlyBanner({ draft }: { draft: ClientDraftDetail }) {
  const label = draft.status === "CONFIRMED" ? "검토 완료" : "폐기됨";
  const who = draft.reviewedBy?.name;
  const when = draft.reviewedAt ? formatCallTime(draft.reviewedAt) : null;
  return (
    <div
      className="rounded-xl bg-gray-100 px-3 py-2 text-[0.78rem] text-v3-text"
      data-component={`${REVIEW_BASE}_readonly-banner`}
    >
      {label}
      {who ? ` · ${who}` : ""}
      {when ? ` · ${when}` : ""}
    </div>
  );
}

function TranscriptSection({
  draft,
  highlight,
}: {
  draft: ClientDraftDetail;
  highlight: number | null;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="text-[0.75rem] font-bold text-v3-text-muted">통화 전문</div>
      <TranscriptView
        data-component={`${REVIEW_BASE}_transcript`}
        transcript={draft.callRecord.transcript}
        highlightIndex={highlight}
      />
    </div>
  );
}

function useEvidenceJump() {
  const [highlight, setHighlight] = useState<number | null>(null);
  const jump = (index: number) => {
    setHighlight(index);
    if (typeof document !== "undefined") {
      document.getElementById(transcriptTurnId(index))?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };
  return { highlight, jump };
}

function NewClientReview({
  draft,
  listItem,
  onClose,
}: {
  draft: ClientDraftDetail;
  listItem: ClientDraftListItem | null;
  onClose: () => void;
}) {
  const { proposals } = draft;
  const confirmDraft = useConfirmDraft(draft.id);
  const discardDraft = useDiscardDraft(draft.id);
  const { highlight, jump } = useEvidenceJump();

  const [fields, setFields] = useState<Record<string, string>>(() => {
    const seed: Record<string, string> = {};
    for (const { field } of TEXT_FIELDS) {
      const raw = proposalString(proposals, field);
      seed[field] = formatFieldValue(field, field === "birthday" ? normalizeBirthdayIsoDate(raw) ?? raw : raw);
    }
    if (!seed.phone && draft.callRecord.callerPhone) {
      seed.phone = formatPhoneNumber(draft.callRecord.callerPhone);
    }
    return seed;
  });
  const [toggles, setToggles] = useState<Record<string, boolean>>(() => ({
    careCenter: proposalBool(proposals, "careCenter"),
    voucherClient: proposalBool(proposals, "voucherClient"),
    breastPump: proposalBool(proposals, "breastPump"),
  }));
  const [sendGreeting, setSendGreeting] = useState(true);

  const setField = (field: string, value: string) =>
    setFields((prev) => ({ ...prev, [field]: value }));

  const isPending = draft.status === "PENDING";
  const busy = confirmDraft.isPending || discardDraft.isPending;

  const locale = useLocale();
  const fieldMessages = useFieldMessages<string>({
    values: fields,
    // A draft that is already reviewed is read-only, so it has nothing to validate.
    specs: isPending
      ? Object.fromEntries(
          TEXT_FIELDS.map(({ field }) => [field, specFor(field, fields.startDate)]),
        )
      : {},
    locale,
  });

  const handleDiscard = async () => {
    try {
      await discardDraft.mutateAsync({});
      toastAfterSheetClose({ title: "폐기했어요", variant: "success" });
      onClose();
    } catch (error) {
      toast({ title: mutationFailureMessage(error, "폐기하지 못했어요"), variant: "destructive" });
    }
  };

  const handleConfirm = async () => {
    // Each problem is shown in its own field's message slot; take the reviewer to the first one.
    fieldMessages.markSubmitted();
    const invalidFields = fieldMessages.invalidFields(TEXT_FIELDS.map(({ field }) => field));
    if (invalidFields.length > 0) {
      focusFirstInvalidField(invalidFields.map(inputIdFor));
      return;
    }
    const name = fields.name?.trim() ?? "";
    const durationRaw = fields.duration?.trim() ?? "";
    const durationParsed = durationRaw ? Number(durationRaw) : NaN;
    try {
      const result = await confirmDraft.mutateAsync({
        fields: {
          name,
          phone: fields.phone?.trim() || null,
          address: fields.address?.trim() || null,
          dueDate: fields.dueDate?.trim() || null,
          birthDate: fields.birthDate?.trim() || null,
          birthday: fields.birthday?.trim() || null,
          startDate: fields.startDate?.trim() || null,
          endDate: fields.endDate?.trim() || null,
          duration: Number.isFinite(durationParsed) ? durationParsed : null,
          careCenter: toggles.careCenter ?? false,
          voucherClient: toggles.voucherClient ?? false,
          breastPump: toggles.breastPump ?? false,
        },
        suppressGreetingSms: !sendGreeting,
      });
      toastAfterSheetClose({
        title: `고객을 등록했어요 (#${result.clientId})`,
        variant: "success",
      });
      onClose();
    } catch (error) {
      toast({ title: mutationFailureMessage(error, "고객을 등록하지 못했어요"), variant: "destructive" });
    }
  };

  return (
    <div className="flex flex-col gap-4 px-1 pb-6" data-component={`${REVIEW_BASE}_new-client`}>
      <ReviewHeader draft={draft} title="신규 상담 검토" />

      {!isPending && <ReadOnlyBanner draft={draft} />}

      {listItem?.phoneMatchesExistingClient && (
        <div
          className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[0.78rem] font-medium text-amber-700"
          data-component={`${REVIEW_BASE}_new-client_duplicate-banner`}
        >
          기존 고객과 전화번호가 일치합니다
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div className="text-[0.75rem] font-bold text-v3-text-muted">추출된 고객 정보 — 수정 후 등록</div>
        {TEXT_FIELDS.map(({ field, type }) => {
          const proposal = proposalFor(proposals, field);
          const isLow = proposal?.confidence === "low";
          const hints = inputHintsFor(field);
          const slot = fieldMessages.slot(field);
          const hasError = slot?.tone === "err";
          return (
            <div key={field} className="flex flex-col gap-1">
              <FieldLabelRow
                data-component={`${REVIEW_BASE}_new-client_${field}-field`}
                htmlFor={inputIdFor(field)}
                label={FIELD_LABELS[field]}
                message={slot}
              />
              <Input
                id={inputIdFor(field)}
                type={type}
                value={fields[field] ?? ""}
                disabled={!isPending}
                inputMode={hints?.inputMode}
                maxLength={hints?.maxLength}
                placeholder={hints?.placeholder}
                onChange={(e) => setField(field, formatFieldValue(field, e.target.value))}
                {...fieldMessages.bind(field)}
                error={hasError}
                aria-invalid={hasError ? true : undefined}
                aria-describedby={fieldMessageId(inputIdFor(field))}
                className={isLow ? "border-amber-400 bg-amber-50" : undefined}
              />
              <EvidenceChip proposal={proposal} transcript={draft.callRecord.transcript} onJump={jump} />
            </div>
          );
        })}

        <div className="flex flex-col gap-2">
          {TOGGLE_FIELDS.map(({ field, label }) => (
            <div key={field} className="flex items-center justify-between">
              <span className="text-[0.8rem] text-v3-dark">{label}</span>
              <Switch
                checked={toggles[field] ?? false}
                disabled={!isPending}
                onCheckedChange={(checked) =>
                  setToggles((prev) => ({ ...prev, [field]: checked }))
                }
              />
            </div>
          ))}
          <div className="flex items-center justify-between">
            <span className="text-[0.8rem] text-v3-dark">등록 인사 문자 발송</span>
            <Switch checked={sendGreeting} disabled={!isPending} onCheckedChange={setSendGreeting} />
          </div>
        </div>
      </div>

      {isPending && (
        <MobileDetailActions
          data-component={`${REVIEW_BASE}_new-client_actions`}
          name="call-inbox"
          actions={[
            {
              label: "폐기",
              variant: "secondary",
              onClick: handleDiscard,
              disabled: busy,
              busy: discardDraft.isPending,
            },
            {
              label: "고객 등록",
              busyLabel: "등록 중",
              variant: "primary",
              onClick: handleConfirm,
              disabled: busy,
              busy: confirmDraft.isPending,
            },
          ]}
        />
      )}

      <TranscriptSection draft={draft} highlight={highlight} />
    </div>
  );
}

function ClientUpdateReview({
  draft,
  onClose,
}: {
  draft: ClientDraftDetail;
  onClose: () => void;
}) {
  const { clientId, proposals } = draft;
  const confirmDraft = useConfirmDraft(draft.id);
  const refreshAfterStale = useCallInboxTerminationRefresh();
  const discardDraft = useDiscardDraft(draft.id);
  const patchDraft = usePatchDraft(draft.id);
  const { highlight, jump } = useEvidenceJump();

  const isPending = draft.status === "PENDING";
  const isLinked = clientId != null;
  const storedStatus = typeof draft.client?.serviceStatus === "string" ? draft.client.serviceStatus : null;
  const [terminationTargetId, setTerminationTargetId] = useState<number | null>(null);
  const [showMixedTermination, setShowMixedTermination] = useState(false);
  const terminationInFlight = useRef(false);

  const handleTerminationConflict = useCallback((targetId: number) => {
    setTerminationTargetId(null);
    toast({ title: resolveProblemMessage("REQUEST_CONFLICT", "ko-KR"), variant: "destructive" });
    refreshAfterStale(targetId);
  }, [refreshAfterStale]);

  useLayoutEffect(() => {
    if (terminationTargetId !== null && clientId !== terminationTargetId) {
      handleTerminationConflict(terminationTargetId);
    }
  }, [clientId, terminationTargetId, handleTerminationConflict]);

  // per-row include toggles (all ON by default)
  const [included, setIncluded] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(proposals.map((p) => [p.field, true])),
  );

  // per-row editable values (seeded from proposal.value)
  const [editedValues, setEditedValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      proposals
        .filter((p) => typeof p.value !== "boolean")
        .map((p) => [
          p.field,
          p.value === null || p.value === undefined
            ? ""
            : p.field === "birthday"
              ? normalizeBirthdayIsoDate(String(p.value)) ?? String(p.value)
              : formatFieldValue(p.field, String(p.value)),
        ]),
    ),
  );

  const includedCount = proposals.filter((p) => included[p.field]).length;
  const busy = confirmDraft.isPending || discardDraft.isPending;

  // Only included, reviewer-editable rows are checked; an excluded row is not applied.
  const locale = useLocale();
  const editableFields = proposals
    .filter((p) => typeof p.value !== "boolean" && !isTerminationProposal(p) && (included[p.field] ?? true))
    .map((p) => p.field);
  const fieldMessages = useFieldMessages<string>({
    values: editedValues,
    specs: isPending
      ? Object.fromEntries(
          editableFields.map((field) => [field, specFor(field, editedValues.startDate)]),
        )
      : {},
    locale,
  });

  const handleDiscard = async () => {
    try {
      await discardDraft.mutateAsync({});
      toastAfterSheetClose({ title: "폐기했어요", variant: "success" });
      onClose();
    } catch (error) {
      toast({ title: mutationFailureMessage(error, "폐기하지 못했어요"), variant: "destructive" });
    }
  };

  const handleApply = async () => {
    // Each problem is shown in its own row's message slot; take the reviewer to the first one.
    fieldMessages.markSubmitted();
    const invalidFields = fieldMessages.invalidFields(editableFields);
    if (invalidFields.length > 0) {
      focusFirstInvalidField(invalidFields.map(inputIdFor));
      return;
    }

    const changes: Record<string, string | number | boolean | null> = {};
    for (const proposal of proposals) {
      if (!included[proposal.field]) continue;
      if (typeof proposal.value === "boolean" || isTerminationProposal(proposal)) {
        changes[proposal.field] = proposal.value;
      } else {
        const raw = editedValues[proposal.field] ?? "";
        if (proposal.field === "birthday") {
          changes.birthday = raw || null;
          continue;
        }
        // coerce numeric fields
        if (typeof proposal.value === "number") {
          const n = Number(raw);
          changes[proposal.field] = Number.isFinite(n) ? n : null;
        } else {
          changes[proposal.field] = raw || null;
        }
      }
    }

    if (changes.serviceStatus === "terminated" && storedStatus !== "terminated") {
      if (Object.keys(changes).some((field) => field !== "serviceStatus")) {
        setShowMixedTermination(true);
        return;
      }
      setTerminationTargetId(clientId);
      return;
    }

    try {
      await confirmDraft.mutateAsync({ changes });
      toastAfterSheetClose({
        title: `변경사항 ${includedCount}건을 적용했어요`,
        variant: "success",
      });
      onClose();
    } catch (error) {
      toast({
        title: mutationFailureMessage(error, "적용하지 못했어요. 값을 확인해 주세요"),
        variant: "destructive",
      });
    }
  };

  const handleConfirmTermination = async () => {
    if (terminationTargetId === null || terminationTargetId !== clientId || terminationInFlight.current) return;
    terminationInFlight.current = true;
    try {
      await confirmDraft.mutateAsync({
        changes: { serviceStatus: "terminated" },
        confirmTermination: true,
        expectedClientId: terminationTargetId,
      });
      setTerminationTargetId(null);
      toastAfterSheetClose({ title: "서비스를 중단했어요", variant: "success" });
      onClose();
    } catch (error) {
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      if (normalized.problem?.code === "REQUEST_CONFLICT") {
        handleTerminationConflict(terminationTargetId);
        return;
      }
      setTerminationTargetId(null);
      toast({
        title: normalized.verified ? normalized.message : "적용하지 못했어요. 값을 확인해 주세요",
        variant: "destructive",
      });
    } finally {
      terminationInFlight.current = false;
    }
  };

  return (
    <div className="flex flex-col gap-4 px-1 pb-6" data-component={`${REVIEW_BASE}_client-update`}>
      <ReviewHeader draft={draft} title="변경 요청 검토" />

      {!isPending && <ReadOnlyBanner draft={draft} />}

      {draft.client ? (
        <div
          className="flex items-center justify-between rounded-xl bg-blue-50 px-3 py-2.5 text-[0.78rem]"
          data-component={`${REVIEW_BASE}_client-update_client-card`}
        >
          <span className="text-v3-dark">
            <b>{draft.client.name}</b>
            {draft.client.phone ? ` · ${formatPhoneNumber(draft.client.phone)}` : ""}
          </span>
          <a href="/clients" className="text-v3-primary">
            고객 상세 보기 ›
          </a>
        </div>
      ) : (
        <ClientAutocomplete
          data-component={`${REVIEW_BASE}_client-update_client-autocomplete`}
          label="고객 연결"
          value={draft.clientId}
          placeholder="전화번호 미매칭 — 고객 검색"
          onChange={(clientId) => {
            setShowMixedTermination(false);
            patchDraft.mutate({ clientId: clientId ?? null });
          }}
        />
      )}

      <div className="flex flex-col gap-2">
        <div className="text-[0.75rem] font-bold text-v3-text-muted">제안된 변경 사항</div>
        {proposals.map((proposal) => {
          const isLow = proposal.confidence === "low";
          const hasCurrent =
            proposal.currentValue !== null && proposal.currentValue !== undefined;
          const isIncluded = included[proposal.field] ?? true;
          const canEdit = isPending && typeof proposal.value !== "boolean" && !isTerminationProposal(proposal);
          const mixedMessageId = isPending && showMixedTermination && proposal.field === "serviceStatus"
            ? MIXED_TERMINATION_MESSAGE_ID
            : undefined;

          return (
            <div
              key={proposal.field}
              className={`rounded-xl border p-3 ${isIncluded ? "border-v3-border" : "border-v3-border opacity-50"}`}
              data-component={`${REVIEW_BASE}_client-update_diff-row`}
            >
              <div className="mb-1 flex items-center gap-2 text-[0.72rem] text-v3-text-muted">
                {canEdit ? (
                  <div className="min-w-0 flex-1">
                    <FieldLabelRow
                      data-component={`${REVIEW_BASE}_client-update_${proposal.field}-field`}
                      htmlFor={inputIdFor(proposal.field)}
                      label={FIELD_LABELS[proposal.field] ?? proposal.field}
                      message={pickSlotMessage(
                        fieldMessages.slot(proposal.field),
                        isLow ? LOW_CONFIDENCE_SLOT : null,
                      )}
                    />
                  </div>
                ) : (
                  <span className="flex-1">{FIELD_LABELS[proposal.field] ?? proposal.field}</span>
                )}
                <div className="flex shrink-0 items-center gap-2">
                  {isLow && !canEdit && (
                    <span className="font-bold text-amber-600">{LOW_CONFIDENCE_SLOT.text}</span>
                  )}
                  {isPending && (
                    <Switch
                      checked={isIncluded}
                      onCheckedChange={(checked) => {
                        setShowMixedTermination(false);
                        setIncluded((prev) => ({ ...prev, [proposal.field]: checked }));
                      }}
                      aria-label={`${FIELD_LABELS[proposal.field] ?? proposal.field} 포함`}
                      aria-describedby={mixedMessageId}
                    />
                  )}
                </div>
              </div>
              {hasCurrent && (
                <div className="mb-1 flex items-center gap-2 text-[0.78rem] text-v3-text-muted">
                  <span className="line-through">{displayUpdateValue(proposal.field, proposal.currentValue ?? null)}</span>
                  <span>→</span>
                </div>
              )}
              {canEdit ? (
                <Input
                  id={inputIdFor(proposal.field)}
                  type={proposal.field === "phone" ? "tel" : "text"}
                  value={editedValues[proposal.field] ?? ""}
                  disabled={!isIncluded}
                  inputMode={inputHintsFor(proposal.field)?.inputMode}
                  maxLength={inputHintsFor(proposal.field)?.maxLength}
                  placeholder={inputHintsFor(proposal.field)?.placeholder}
                  onChange={(e) => {
                    setShowMixedTermination(false);
                    setEditedValues((prev) => ({
                      ...prev,
                      [proposal.field]: formatFieldValue(proposal.field, e.target.value),
                    }));
                  }}
                  {...fieldMessages.bind(proposal.field)}
                  error={fieldMessages.slot(proposal.field)?.tone === "err"}
                  aria-invalid={fieldMessages.slot(proposal.field)?.tone === "err" ? true : undefined}
                  aria-describedby={mixedMessageId
                    ? `${fieldMessageId(inputIdFor(proposal.field))} ${mixedMessageId}`
                    : fieldMessageId(inputIdFor(proposal.field))}
                  className="text-[0.85rem]"
                />
              ) : (
                <div className="flex items-center gap-2 text-[0.85rem]">
                  <span className="font-bold text-v3-orange">{displayUpdateValue(proposal.field, proposal.value)}</span>
                </div>
              )}
              <EvidenceChip
                proposal={proposal}
                transcript={draft.callRecord.transcript}
                onJump={jump}
              />
              {mixedMessageId && (
                <p
                  id={mixedMessageId}
                  data-component={mixedMessageId}
                  data-slot="mixed-termination"
                  className="mt-2 text-[0.75rem] leading-snug text-destructive"
                >
                  {MIXED_TERMINATION_MESSAGE}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {isPending && (
        <MobileDetailActions
          data-component={`${REVIEW_BASE}_client-update_actions`}
          name="call-inbox"
          actions={[
            {
              label: "폐기",
              variant: "secondary",
              onClick: handleDiscard,
              disabled: busy,
              busy: discardDraft.isPending,
            },
            {
              label: `변경 적용 (${includedCount}건)`,
              busyLabel: "적용 중",
              variant: "primary",
              onClick: handleApply,
              disabled: !isLinked || includedCount === 0 || busy || terminationTargetId !== null,
              busy: confirmDraft.isPending,
            },
          ]}
        />
      )}

      {terminationTargetId !== null && isPending && (
        <ClientTerminationConfirmation
          clientId={terminationTargetId}
          data-component={`${REVIEW_BASE}_client-update_termination-confirmation`}
          open
          loading={confirmDraft.isPending}
          onConfirm={handleConfirmTermination}
          onCancel={() => setTerminationTargetId(null)}
          onPreviewError={(error) => {
            setTerminationTargetId(null);
            toast({
              title: normalizeApiError(error, { locale: "ko-KR", operation: "read" }).message,
              variant: "destructive",
            });
          }}
          onStale={() => handleTerminationConflict(terminationTargetId)}
        />
      )}

      <TranscriptSection draft={draft} highlight={highlight} />
    </div>
  );
}
