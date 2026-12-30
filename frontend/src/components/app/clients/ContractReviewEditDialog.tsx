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

import { FieldMessageText } from "@/components/app/ui/field-message";
import { FormDialogShell } from "@/components/app/ui/FormDialogShell";
import { FormField, FormGrid, FormTextInput, FormTextInputWithSuffix } from "@/components/app/ui/form-section";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useToast } from "@/hooks/use-toast";
import { eformsignApi } from "@/services/api";

interface ContractReviewEditDialogProps {
    "data-component": string;
    documentId: string;
    onClose: () => void;
    /** The document may have changed: refetch whatever shows it. */
    onDocumentChanged: () => void;
}

export function ContractReviewEditDialog({
    "data-component": dataComponent,
    documentId,
    onClose,
    onDocumentChanged,
}: ContractReviewEditDialogProps) {
    const { toast } = useToast();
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

    const saveMutation = useMutation({
        mutationFn: (payload: ContractReviewEditSavePayload) =>
            eformsignApi.saveContractReviewEdit(documentId, payload),
        onSuccess: (_result, { changes: saved }) => {
            toast({
                variant: "success",
                description: contractReviewEditSuccessMessage(saved.contractEndDate, calendar),
            });
            onDocumentChanged();
            onClose();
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

    const renderControl = (field: ContractReviewEditFieldSpec, id: string, describedBy: string | undefined, error: boolean) => {
        const value = edits[field.key] ?? current[field.key] ?? "";
        const controlProps = {
            id,
            "data-component": `${dataComponent}_field-${field.slug}_input`,
            disabled: isSaving,
            error,
            "aria-describedby": describedBy,
        };

        if (field.kind === "amount") {
            return (
                <FormTextInputWithSuffix
                    {...controlProps}
                    data-component={`${dataComponent}_field-${field.slug}_amount`}
                    suffix="원"
                    inputMode="numeric"
                    value={formatContractReviewAmount(value)}
                    onChange={(event: ChangeEvent<HTMLInputElement>) =>
                        setValue(field.key, contractReviewInputValue("amount", event.target.value))
                    }
                />
            );
        }

        return (
            <FormTextInput
                {...controlProps}
                type="text"
                inputMode={field.kind === "date" ? "numeric" : field.kind === "phone" ? "tel" : undefined}
                maxLength={contractReviewInputMaxLength(field.kind)}
                placeholder={field.kind === "date" ? "YYYY-MM-DD" : undefined}
                value={value}
                onChange={(event) => setValue(field.key, contractReviewInputValue(field.kind, event.target.value))}
            />
        );
    };

    const renderBody = () => {
        if (!snapshot.data) {
            if (snapshot.isError) {
                return (
                    <QueryErrorState
                        dataComponent={`${dataComponent}_load-error`}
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
            return (
                <div data-component={`${dataComponent}_loading`} className="space-y-3">
                    {[0, 1, 2, 3].map((index) => (
                        <Skeleton key={index} className="h-[calc(38px*var(--glint-ui-scale,1))] w-full" />
                    ))}
                </div>
            );
        }

        return (
            <form
                id={formId}
                noValidate
                data-component={`${dataComponent}_form`}
                className="space-y-4"
                onSubmit={handleSubmit}
            >
                <p data-component={`${dataComponent}_form_notice`} className="text-sm text-v3-text-muted">
                    {CONTRACT_REVIEW_EDIT_COPY.notice}
                </p>
                {failure ? (
                    <p
                        ref={failureRef}
                        role="alert"
                        data-component={`${dataComponent}_form_failure`}
                        className="text-sm font-semibold text-v3-burgundy"
                    >
                        {failure.message}
                    </p>
                ) : null}
                {failure?.needsReload ? (
                    <Button
                        type="button"
                        size="sm"
                        variant="neutral"
                        loading={snapshot.isFetching}
                        loadingLabel="불러오는 중"
                        data-component={`${dataComponent}_form_reload`}
                        onClick={() => void reload()}
                    >
                        {CONTRACT_REVIEW_EDIT_COPY.reload}
                    </Button>
                ) : null}
                {snapshot.isError ? (
                    <p
                        role="alert"
                        data-component={`${dataComponent}_form_reload-failure`}
                        className="text-sm text-v3-burgundy"
                    >
                        {CONTRACT_REVIEW_EDIT_COPY.reloadFailure}
                    </p>
                ) : null}
                {isSaving ? (
                    <p ref={pendingRef} role="status" data-component={`${dataComponent}_form_pending`} className="text-sm text-v3-text-muted">
                        {CONTRACT_REVIEW_EDIT_COPY.pending}
                    </p>
                ) : null}
                {fields.length === 0 ? (
                    <p data-component={`${dataComponent}_form_empty`} className="text-sm text-v3-text-muted">
                        {CONTRACT_REVIEW_EDIT_COPY.noFields}
                    </p>
                ) : (
                    <FormGrid data-component={`${dataComponent}_form_fields`}>
                        {fields.map((field) => {
                            const id = `${formId}-${field.key}`;
                            const error = errorFor(field.key);
                            const notes = error
                                ? []
                                : contractReviewEditFieldNotes(field.key, changes, endDateLeavesWindow);
                            const describedBy = error
                                ? `${id}-error`
                                : notes.map(({ slot }) => `${id}-${slot}`).join(" ") || undefined;
                            return (
                                <FormField
                                    key={field.key}
                                    data-component={`${dataComponent}_field-${field.slug}`}
                                    data-slot="review-edit-field"
                                    htmlFor={id}
                                    label={field.label}
                                >
                                    {renderControl(field, id, describedBy, Boolean(error))}
                                    {error ? (
                                        <FieldMessageText
                                            id={`${id}-error`}
                                            tone="error"
                                            placement="underneath"
                                            data-component={`${dataComponent}_field-${field.slug}_error`}
                                        >
                                            {error}
                                        </FieldMessageText>
                                    ) : null}
                                    {notes.map(({ slot, text }) => (
                                        <FieldMessageText
                                            key={slot}
                                            id={`${id}-${slot}`}
                                            tone="hint"
                                            placement="underneath"
                                            data-component={`${dataComponent}_field-${field.slug}_${slot}`}
                                        >
                                            {text}
                                        </FieldMessageText>
                                    ))}
                                </FormField>
                            );
                        })}
                    </FormGrid>
                )}
            </form>
        );
    };

    return (
        <Dialog
            open
            onOpenChange={(open: boolean) => {
                if (!open && !isSaving) onClose();
            }}
        >
            <FormDialogShell
                data-component={dataComponent}
                title={CONTRACT_REVIEW_EDIT_COPY.title}
                description={CONTRACT_REVIEW_EDIT_COPY.notice}
                showCloseButton={!isSaving}
                footer={
                    <>
                        <Button
                            type="button"
                            variant="neutral"
                            data-component={`${dataComponent}_actions_cancel`}
                            disabled={isSaving}
                            onClick={onClose}
                        >
                            {CONTRACT_REVIEW_EDIT_COPY.cancel}
                        </Button>
                        <Button
                            type="submit"
                            form={formId}
                            data-component={`${dataComponent}_actions_save`}
                            loading={isSaving}
                            loadingLabel={CONTRACT_REVIEW_EDIT_COPY.saving}
                            disabled={!snapshot.data || !canSave}
                        >
                            {CONTRACT_REVIEW_EDIT_COPY.save}
                        </Button>
                    </>
                }
            >
                {renderBody()}
            </FormDialogShell>
        </Dialog>
    );
}
