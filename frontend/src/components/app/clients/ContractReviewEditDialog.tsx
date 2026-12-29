"use client";

import { useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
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
import { formatIsoDateInput } from "@/lib/date/format-iso-input";
import { eformsignApi } from "@/services/api";
import type {
    ContractReviewEditKey,
    ContractReviewEditSavePayload,
    ContractReviewEditValues,
} from "@/services/eformsign";

import {
    CONTRACT_REVIEW_EDIT_FIELD_SPECS,
    changedContractReviewValues,
    contractReviewCrossFieldErrors,
    contractReviewEndDateLeavesWindow,
    contractReviewFormatErrors,
    describeContractReviewSaveFailure,
    formatContractReviewAmount,
    isContractReviewNotEditable,
    isRealDate,
    type ContractReviewEditFailure,
    type ContractReviewEditFieldSpec,
} from "./contract-review-edit";

export const CONTRACT_REVIEW_EDIT_COPY = {
    action: "문서 수정",
    title: "문서 수정",
    notice: "저장하면 eformsign 계약서의 값이 바뀝니다. 고객 서명은 그대로이고 계약은 완료되지 않은 채 검토 단계에 남습니다. 앱에 저장된 고객 정보는 바뀌지 않습니다.",
    endDateLeavesWindow:
        "이 종료일로 저장하면 서명 완료로 돌아가고, 새 종료일의 검토 기간(종료일 1영업일 전부터)이 될 때까지 여기에서 다시 수정할 수 없습니다.",
    pending: "저장하고 있습니다. 최대 1분 정도 걸릴 수 있습니다.",
    endDateCompletion:
        "계약을 완료할 때는 고객 정보의 종료일이 계약 종료일과, 두 날짜로 적힌 서비스 기간의 끝날짜에 들어갈 수 있으니 고객 정보의 종료일도 같게 바꿔 주세요.",
    checkServicePeriod: "계약 날짜를 바꿨으니 서비스 기간도 맞는지 확인해 주세요.",
    success: "문서를 수정했습니다.",
    successOutsideWindow: "문서를 수정했습니다. 새 종료일의 검토 기간이 될 때까지 서명 완료로 표시됩니다.",
    loadFailure: "문서 값을 불러오지 못했습니다",
    loadNotEditable: "지금은 검토 단계가 아니어서 수정할 수 없습니다",
    reloadFailure: "문서를 다시 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
    noFields: "이 문서에는 수정할 수 있는 항목이 없습니다.",
    cancel: "취소",
    save: "저장",
    saving: "저장 중",
    reload: "다시 불러오기",
} as const;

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
                description: contractReviewEndDateLeavesWindow(saved.contractEndDate, calendar)
                    ? CONTRACT_REVIEW_EDIT_COPY.successOutsideWindow
                    : CONTRACT_REVIEW_EDIT_COPY.success,
            });
            onDocumentChanged();
            onClose();
        },
        onError: (error: unknown) => {
            setFailure(describeContractReviewSaveFailure(error));
            onDocumentChanged();
        },
        onSettled: () => {
            savingRef.current = false;
        },
    });
    const isSaving = saveMutation.isPending;

    const current = snapshot.data?.values ?? {};
    const fields = CONTRACT_REVIEW_EDIT_FIELD_SPECS.filter(({ key }) => current[key] !== undefined);
    const changes = changedContractReviewValues(current, edits);
    const newEndDate = changes.contractEndDate;
    const newEndYear = newEndDate && isRealDate(newEndDate) ? Number(newEndDate.slice(0, 4)) : null;
    // Display-only: the built-in calendar stands in until the branch calendar loads.
    const { calendar } = useBusinessDayCalendar({ extraYears: newEndYear ? [newEndYear - 1, newEndYear] : [] });
    const endDateLeavesWindow = contractReviewEndDateLeavesWindow(newEndDate, calendar);
    const formatErrors = contractReviewFormatErrors(changes);
    const crossErrors = contractReviewCrossFieldErrors(current, changes);
    const errorFor = (key: ContractReviewEditKey) =>
        failure?.fieldErrors[key] ?? (submitted ? formatErrors[key] : undefined) ?? crossErrors[key];
    const canSave = Object.keys(changes).length > 0 && !failure?.needsReload;

    const setValue = (key: ContractReviewEditKey, value: string) => {
        setEdits((previous) => ({ ...previous, [key]: value }));
        setFailure((previous) =>
            previous?.fieldErrors[key]
                ? { ...previous, fieldErrors: { ...previous.fieldErrors, [key]: undefined } }
                : previous,
        );
    };

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (savingRef.current || !snapshot.data || !canSave) return;
        setSubmitted(true);
        if (Object.keys(formatErrors).length > 0 || Object.keys(crossErrors).length > 0) return;
        savingRef.current = true;
        setFailure(null);
        saveMutation.mutate({ revision: snapshot.data.revision, changes });
    };

    const reload = async () => {
        const result = await snapshot.refetch();
        if (!result.isError) setFailure(null);
    };

    const datesChanged = changes.contractStartDate !== undefined || changes.contractEndDate !== undefined;
    // Completion rewrites both, so it is said once: at 계약 종료일, or at 서비스 기간 when
    // only that one changed.
    const completionNoteKey: ContractReviewEditKey | null = newEndDate
        ? "contractEndDate"
        : changes.servicePeriod !== undefined
            ? "servicePeriod"
            : null;
    // Non-blocking things to know before saving, said at the field.
    const notesFor = (key: ContractReviewEditKey) => {
        // Nothing derives 서비스 기간 from the contract dates.
        if (key === "servicePeriod" && datesChanged && changes.servicePeriod === undefined) {
            return [{ slot: "check-note", text: CONTRACT_REVIEW_EDIT_COPY.checkServicePeriod }];
        }
        return [
            ...(key === "contractEndDate" && endDateLeavesWindow
                ? [{ slot: "warning", text: CONTRACT_REVIEW_EDIT_COPY.endDateLeavesWindow }]
                : []),
            ...(key === completionNoteKey
                ? [{ slot: "completion-note", text: CONTRACT_REVIEW_EDIT_COPY.endDateCompletion }]
                : []),
        ];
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
                        setValue(field.key, event.target.value.replace(/\D/g, "").slice(0, 10))
                    }
                />
            );
        }

        return (
            <FormTextInput
                {...controlProps}
                type="text"
                inputMode={field.kind === "date" ? "numeric" : field.kind === "phone" ? "tel" : undefined}
                maxLength={field.kind === "date" ? 10 : field.kind === "phone" ? 20 : 100}
                placeholder={field.kind === "date" ? "YYYY-MM-DD" : undefined}
                value={value}
                onChange={(event) =>
                    setValue(
                        field.key,
                        field.kind === "date" ? formatIsoDateInput(event.target.value) : event.target.value,
                    )
                }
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
                    <p role="status" data-component={`${dataComponent}_form_pending`} className="text-sm text-v3-text-muted">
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
                            const notes = error ? [] : notesFor(field.key);
                            const describedBy = error
                                ? `${id}-error`
                                : notes.map(({ slot }) => `${id}-${slot}`).join(" ") || undefined;
                            return (
                                <FormField
                                    key={field.key}
                                    data-component={`${dataComponent}_field-${field.slug}`}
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
