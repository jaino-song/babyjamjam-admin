"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  CONTRACT_REVIEW_EDIT_COPY,
  contractReviewEditFieldNotes,
  contractReviewEditFormState,
  contractReviewEditSuccessMessage,
  contractReviewEndDateLeavesWindow,
  contractReviewInputMaxLength,
  contractReviewInputValue,
  describeContractReviewSaveFailure,
  describeContractReviewSaveFailureAfterLeaving,
  firstContractReviewErrorKey,
  formatContractReviewAmount,
  isContractReviewDate,
  isContractReviewNotEditable,
  withoutContractReviewFieldError,
  type ContractReviewEditFailure,
  type ContractReviewEditFieldSpec,
  type ContractReviewEditKey,
  type ContractReviewEditSavePayload,
  type ContractReviewEditValues,
} from "@babyjamjam/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";

import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { InputField } from "@/components/app/v3/InputField";
import { Input } from "@/components/app/v3/Input";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useSheetExit } from "@/components/ui/use-sheet-exit";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { eformsignApi } from "@/services/api";

const SOURCE_COMPONENT = "ContractReviewEditSheet";

interface ContractReviewEditSheetProps {
  "data-component": string;
  documentId: string;
  onClose: () => void;
  /** The document may have changed: refetch whatever shows it. A saved attempt passes its changes. */
  onDocumentChanged: (saved?: ContractReviewEditSavePayload["changes"]) => void;
}

/** Edits the values of a signed contract that is waiting at the review step. */
export function ContractReviewEditSheet({
  "data-component": dataComponent,
  documentId,
  onClose,
  onDocumentChanged,
}: ContractReviewEditSheetProps) {
  const { toast } = useToast();
  const { open, close, exitWatcher } = useSheetExit();
  const formId = useId();
  // Only what the user typed. It survives a failed save and a reload of the document.
  const [edits, setEdits] = useState<ContractReviewEditValues>({});
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<ContractReviewEditFailure | null>(null);
  // Two submits can arrive before a re-render disables the button.
  const savingRef = useRef(false);
  // What the last 저장 has to show: a field, or (without a key) the general message.
  const [attention, setAttention] = useState<{ key?: ContractReviewEditKey } | null>(null);
  const handledAttentionRef = useRef<{ key?: ContractReviewEditKey } | null>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);
  const pendingRef = useRef<HTMLParagraphElement>(null);
  // The save's callbacks outlive the view; a failure that arrives after it is gone needs a toast.
  const shownRef = useRef(false);
  useEffect(() => {
    shownRef.current = true;
    return () => {
      shownRef.current = false;
    };
  }, []);

  const snapshot = useQuery({
    queryKey: ["contract-review-edit", documentId],
    queryFn: () => eformsignApi.getContractReviewEdit(documentId),
    retry: false,
    gcTime: 0,
    // A background refetch must not move the revision under what the user is typing.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  // These callbacks run even if the screen is left while the save is in flight.
  const saveMutation = useMutation({
    mutationFn: (payload: ContractReviewEditSavePayload) =>
      eformsignApi.saveContractReviewEdit(documentId, payload),
    onSuccess: (_result, { changes: saved }) => {
      toast({
        variant: "success",
        description: contractReviewEditSuccessMessage(saved.contractEndDate, calendar),
      });
      onDocumentChanged(saved);
      close(onClose);
    },
    onError: (error: unknown) => {
      if (!shownRef.current) {
        toast({ variant: "destructive", description: describeContractReviewSaveFailureAfterLeaving(error) });
        onDocumentChanged();
        return;
      }
      const next = describeContractReviewSaveFailure(error);
      setFailure(next);
      setAttention({ key: firstContractReviewErrorKey(fields, (key) => next.fieldErrors[key]) });
      onDocumentChanged();
    },
    onSettled: () => {
      savingRef.current = false;
    },
  });
  const isSaving = saveMutation.isPending;

  const current = snapshot.data?.values ?? {};
  const { fields, changes, errorFor, hasErrors, canSave } =
    contractReviewEditFormState({ current, edits, failure, submitted });
  const newEndDate = changes.contractEndDate;
  const newEndYear = newEndDate && isContractReviewDate(newEndDate) ? Number(newEndDate.slice(0, 4)) : null;
  // Display-only: the built-in calendar stands in until the branch calendar loads.
  const { calendar } = useBusinessDayCalendar({ extraYears: newEndYear ? [newEndYear - 1, newEndYear] : [] });
  const endDateLeavesWindow = contractReviewEndDateLeavesWindow(newEndDate, calendar);

  const setValue = (key: ContractReviewEditKey, value: string) => {
    setEdits((previous) => ({ ...previous, [key]: value }));
    setFailure((previous) => withoutContractReviewFieldError(previous, key));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingRef.current || !snapshot.data || !canSave) return;
    setSubmitted(true);
    if (hasErrors) {
      // errorFor still hides format errors before the first press.
      const errors = contractReviewEditFormState({ current, edits, failure, submitted: true });
      setAttention({ key: firstContractReviewErrorKey(fields, errors.errorFor) });
      return;
    }
    savingRef.current = true;
    setFailure(null);
    saveMutation.mutate({ revision: snapshot.data.revision, changes });
  };

  useEffect(() => {
    if (isSaving) pendingRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [isSaving]);

  useEffect(() => {
    // Inputs stay disabled until the save settles, and a disabled input cannot take focus.
    if (!attention || isSaving || handledAttentionRef.current === attention) return;
    handledAttentionRef.current = attention;
    if (!attention.key) {
      // role=alert announces it, so it does not take focus as well.
      failureRef.current?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const input = document.getElementById(`${formId}-${attention.key}`);
    input?.focus({ preventScroll: true });
    // The whole field: its label, input and error.
    input?.closest('[data-slot="review-edit-field"]')?.scrollIntoView?.({ block: "nearest" });
  }, [attention, isSaving, formId]);

  const reload = async () => {
    const result = await snapshot.refetch();
    if (!result.isError) setFailure(null);
  };

  const requestClose = () => {
    if (!isSaving) close(onClose);
  };

  const renderField = (field: ContractReviewEditFieldSpec) => {
    const id = `${formId}-${field.key}`;
    const base = `${dataComponent}_body_form_field-${field.slug}`;
    const value = edits[field.key] ?? current[field.key] ?? "";
    const error = errorFor(field.key);
    const notes = error ? [] : contractReviewEditFieldNotes(field.key, changes, endDateLeavesWindow);
    const describedBy = error
      ? `${id}-error`
      : notes.map(({ slot }) => `${id}-${slot}`).join(" ") || undefined;
    const isAmount = field.kind === "amount";

    return (
      <div key={field.key} data-component={base} data-slot="review-edit-field" className="flex min-w-0 flex-col gap-1">
        <InputField
          data-component={`${base}_row`}
          title={field.label}
          inputProps={{
            id,
            type: "text",
            "data-component": `${base}_input`,
            disabled: isSaving,
            error: Boolean(error),
            "aria-invalid": Boolean(error) || undefined,
            "aria-describedby": describedBy,
            inputMode: isAmount || field.kind === "date" ? "numeric" : field.kind === "phone" ? "tel" : undefined,
            maxLength: field.kind === "amount" ? undefined : contractReviewInputMaxLength(field.kind),
            placeholder: field.kind === "date" ? "YYYY-MM-DD" : undefined,
            value: isAmount ? formatContractReviewAmount(value) : value,
            onChange: (event: ChangeEvent<HTMLInputElement>) =>
              setValue(field.key, contractReviewInputValue(field.kind, event.target.value)),
          }}
          renderInput={
            isAmount
              ? (inputProps) => (
                  <div data-component={`${base}_amount`} className="relative">
                    <Input {...inputProps} className={cn(inputProps.className, "pr-10")} />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-sm text-v3-text-muted"
                    >
                      원
                    </span>
                  </div>
                )
              : undefined
          }
        />
        {error ? (
          <p id={`${id}-error`} data-component={`${base}_error`} className="text-xs font-semibold text-v3-burgundy">
            {error}
          </p>
        ) : null}
        {notes.map(({ slot, text }) => (
          <p
            key={slot}
            id={`${id}-${slot}`}
            data-component={`${base}_${slot}`}
            className="text-xs font-semibold text-v3-text-muted"
          >
            {text}
          </p>
        ))}
      </div>
    );
  };

  const renderBody = () => {
    if (!snapshot.data) {
      if (snapshot.isError) {
        return (
          <QueryErrorState
            dataComponent={`${dataComponent}_body_load-error`}
            title={
              isContractReviewNotEditable(snapshot.error)
                ? CONTRACT_REVIEW_EDIT_COPY.loadNotEditable
                : CONTRACT_REVIEW_EDIT_COPY.loadFailure
            }
            onRetry={() => void snapshot.refetch()}
            isRetrying={snapshot.isFetching}
          />
        );
      }
      return <LoadingState label="불러오는 중" data-component={`${dataComponent}_body_loading`} />;
    }

    const form = `${dataComponent}_body_form`;
    return (
      <form id={formId} noValidate data-component={form} className="flex flex-col gap-4" onSubmit={handleSubmit}>
        {failure ? (
          <p
            ref={failureRef}
            role="alert"
            data-component={`${form}_failure`}
            className="text-sm font-semibold text-v3-burgundy"
          >
            {failure.message}
          </p>
        ) : null}
        {failure?.needsReload ? (
          <Button
            type="button"
            variant="neutral"
            loading={snapshot.isFetching}
            loadingLabel="불러오는 중"
            data-component={`${form}_reload`}
            className="h-11 self-start rounded-2xl"
            onClick={() => void reload()}
          >
            {CONTRACT_REVIEW_EDIT_COPY.reload}
          </Button>
        ) : null}
        {snapshot.isError ? (
          <p role="alert" data-component={`${form}_reload-failure`} className="text-sm text-v3-burgundy">
            {CONTRACT_REVIEW_EDIT_COPY.reloadFailure}
          </p>
        ) : null}
        {isSaving ? (
          <p ref={pendingRef} role="status" data-component={`${form}_pending`} className="text-sm text-v3-text-muted">
            {CONTRACT_REVIEW_EDIT_COPY.pending}
          </p>
        ) : null}
        {fields.length === 0 ? (
          <p data-component={`${form}_empty`} className="text-sm text-v3-text-muted">
            {CONTRACT_REVIEW_EDIT_COPY.noFields}
          </p>
        ) : (
          fields.map(renderField)
        )}
      </form>
    );
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
    >
      <SheetContent
        side="bottom"
        inert={!open || undefined}
        overlayClassName="z-[200]"
        data-component={dataComponent}
        data-source-component={SOURCE_COMPONENT}
        className="z-[201] flex max-h-[94dvh] w-full min-w-0 flex-col gap-0 overflow-hidden rounded-t-[28px] bg-white p-0"
      >
        {exitWatcher}
        <SheetHeader data-component={`${dataComponent}_header`} className="gap-1 px-4 pb-3 pr-16 pt-4">
          <SheetTitle className="text-[1.25rem] font-bold text-v3-dark">{CONTRACT_REVIEW_EDIT_COPY.title}</SheetTitle>
          <SheetDescription className="text-xs font-semibold text-v3-text-muted">
            {CONTRACT_REVIEW_EDIT_COPY.notice}
          </SheetDescription>
          <SheetClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="닫기"
              disabled={isSaving}
              data-component={`${dataComponent}_header_close`}
              className="absolute right-2 top-2 size-11 rounded-xl bg-white text-v3-text-muted"
            >
              <X size={20} strokeWidth={2} />
            </Button>
          </SheetClose>
        </SheetHeader>

        <div
          data-component={`${dataComponent}_body`}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-4"
        >
          {renderBody()}
        </div>

        <SheetFooter
          data-component={`${dataComponent}_footer`}
          className="mt-0 flex-row gap-2 border-t border-v3-border bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <Button
            type="button"
            variant="neutral"
            disabled={isSaving}
            data-component={`${dataComponent}_footer_cancel`}
            className="h-11 min-w-0 flex-1 rounded-2xl"
            onClick={requestClose}
          >
            {CONTRACT_REVIEW_EDIT_COPY.cancel}
          </Button>
          <Button
            type="submit"
            form={formId}
            loading={isSaving}
            loadingLabel={CONTRACT_REVIEW_EDIT_COPY.saving}
            disabled={!snapshot.data || !canSave}
            data-component={`${dataComponent}_footer_save`}
            className="h-11 min-w-0 flex-1 rounded-2xl"
          >
            {CONTRACT_REVIEW_EDIT_COPY.save}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
