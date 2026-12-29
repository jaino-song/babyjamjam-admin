"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { FormHelperText } from "@/components/app/ui/form-section";
import { ContentPaper } from "../root/content-paper";
import { useCreateMessageTemplate, useUpdateMessageTemplate } from "@/hooks/use-message-templates";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { useNavigationPending } from "@/lib/hooks/use-navigation-pending";
import { MessageTemplate, TemplateVariable } from "@/lib/template/types";
import { extractVariables } from "@/lib/template/variable-parser";
import { MAX_BODY_LENGTH } from "@/lib/message/byte-length";
import { VariableConfigurator } from "./variable-configurator";
import { VariableInserter, PRESET_VARIABLES } from "./variable-inserter";
import { TemplateContentEditor, type TemplateContentEditorHandle } from "./template-content-editor";
import { TemplatePreview } from "./template-preview";

interface TemplateEditorProps {
    initialData?: MessageTemplate;
    /**
     * The template being edited has not arrived yet (`initialData` is still missing). The editor
     * stays mounted as a locked frame (same fields, buttons) whose values wait behind skeletons;
     * the arriving template is adopted once, and nothing can be saved before that.
     */
    isInitialDataPending?: boolean;
}

const TEMPLATE_NAME_ERROR = "템플릿 이름은 공백 이외의 문자를 포함해야 합니다.";
const TEMPLATE_CONTENT_ERROR = "템플릿 내용은 공백 이외의 문자를 포함해야 합니다.";

interface TemplateFieldErrors {
    name?: string;
    content?: string;
}

export const TemplateEditor = ({ initialData, isInitialDataPending = false }: TemplateEditorProps) => {
    const router = useRouter();
    const locale = useLocale();
    const { mutate: createTemplate, isPending: isCreating } = useCreateMessageTemplate();
    const { mutate: updateTemplate, isPending: isUpdating } = useUpdateMessageTemplate();
    const { isPending, beginNavigation } = useNavigationPending(isCreating || isUpdating);

    const [name, setName] = useState(initialData?.name || "");
    const [content, setContent] = useState(initialData?.content || "");
    const [variables, setVariables] = useState<TemplateVariable[]>(initialData?.variables || []);
    const [detectedKeys, setDetectedKeys] = useState<string[]>([]);
    const [fieldErrors, setFieldErrors] = useState<TemplateFieldErrors>({});
    const chipEditorRef = useRef<TemplateContentEditorHandle>(null);
    // Edits stay untouched once adopted: later refetches of the same template never overwrite them.
    const [adoptedId, setAdoptedId] = useState<string | null>(initialData?.id ?? null);
    // Locked until the template exists and its values have been adopted into the draft below,
    // so an empty stand-in is never shown (or saved) as the template's content.
    const isLocked = isInitialDataPending && !initialData;
    const isEditFrame = initialData !== undefined || isInitialDataPending;

    // Adopt the arriving template while rendering (not in an effect): the draft is filled before
    // anything is committed, so the empty stand-in never shows up as the template's content.
    if (initialData && adoptedId !== initialData.id) {
        setAdoptedId(initialData.id);
        setName(initialData.name || "");
        setContent(initialData.content || "");
        setVariables(initialData.variables || []);
        setFieldErrors({});
    }

    useEffect(() => {
        const keys = extractVariables(content);
        queueMicrotask(() => {
            setDetectedKeys(keys);

            setVariables(prev => {
                const existingKeys = new Set(prev.map(v => v.key));
                const newVars = keys
                    .filter(key => !existingKeys.has(key))
                    .map(key => ({
                        key,
                        label: PRESET_VARIABLES.find(p => p.key === key)?.label ?? key,
                        type: "text" as const,
                        required: true
                    }));

                const filtered = prev.filter(v => keys.includes(v.key));
                return [...filtered, ...newVars];
            });
        });
    }, [content]);

    const handleSave = () => {
        if (isLocked) return;
        const nextFieldErrors: TemplateFieldErrors = {
            name: name.trim().length > 0 ? undefined : TEMPLATE_NAME_ERROR,
            content: content.trim().length > 0 ? undefined : TEMPLATE_CONTENT_ERROR,
        };
        setFieldErrors(nextFieldErrors);

        if (
            name.trim().length === 0
            || content.trim().length === 0
            || isPending
            || isOverBodyLimit
        ) {
            return;
        }

        const data = { name, content, variables };
        if (initialData) {
            updateTemplate({ id: initialData.id, request: data }, {
                onSuccess: () => {
                    beginNavigation();
                    router.push("/messages/templates");
                }
            });
        } else {
            createTemplate(data, {
                onSuccess: () => {
                    beginNavigation();
                    router.push("/messages/templates");
                }
            });
        }
    };

    const handleVariableChange = (updatedVar: TemplateVariable) => {
        setVariables(prev => prev.map(v => v.key === updatedVar.key ? updatedVar : v));
    };

    const handleInsertVariable = (key: string) => {
        chipEditorRef.current?.insertVariable(key);
    };

    // Suggestion picker offers presets alongside variables already used in the
    // content, without duplicating keys that are already tracked in state.
    const chipVariables = useMemo<TemplateVariable[]>(() => {
        const existingKeys = new Set(variables.map(v => v.key));
        const presetOnly: TemplateVariable[] = PRESET_VARIABLES
            .filter(preset => !existingKeys.has(preset.key))
            .map(preset => ({
                key: preset.key,
                label: preset.label,
                type: "text",
                required: false,
            }));
        return [...variables, ...presetOnly];
    }, [variables]);

    const isOverBodyLimit = content.length > MAX_BODY_LENGTH;
    const hasValidationErrors = Boolean(fieldErrors.name || fieldErrors.content);
    const nameErrorId = "template-name-error";
    const contentErrorId = "template-content-error";
    const validationSummaryId = "template-validation-summary";

    return (
        <div className="flex flex-col gap-6">
            <ContentPaper data-component="desktop_my-templates_editor" className="p-6" disableAnimation>
                <div className="flex flex-col gap-5">
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="template-name">
                            {t(locale, "template-editor.name-label")}
                            <span className="text-destructive ml-1">*</span>
                        </Label>
                        <div className="relative">
                            <Input
                                data-component="desktop_my-templates_editor_name-input"
                                id="template-name"
                                value={isLocked ? "" : name}
                                disabled={isLocked}
                                aria-busy={isLocked || undefined}
                                onChange={(e) => {
                                    setName(e.target.value);
                                    setFieldErrors((current) => ({ ...current, name: undefined }));
                                }}
                                placeholder={isLocked ? undefined : t(locale, "template-editor.name-placeholder")}
                                error={Boolean(fieldErrors.name)}
                                aria-invalid={fieldErrors.name ? "true" : undefined}
                                aria-describedby={fieldErrors.name ? nameErrorId : undefined}
                            />
                            {isLocked ? (
                                <Skeleton
                                    data-component="desktop_my-templates_editor_name-input_skeleton"
                                    role="status"
                                    aria-label="템플릿 이름을 불러오는 중"
                                    className="pointer-events-none absolute inset-[2px] rounded-[10px] bg-v3-dim-white"
                                />
                            ) : null}
                        </div>
                        {fieldErrors.name ? (
                            <FormHelperText
                                id={nameErrorId}
                                role="alert"
                                tone="error"
                                data-component="desktop_my-templates_editor_name-error"
                            >
                                {fieldErrors.name}
                            </FormHelperText>
                        ) : null}
                    </div>

                    <TemplateContentEditor
                        ref={chipEditorRef}
                        id="template-content"
                        dataComponent="desktop_my-templates_editor"
                        label={<>{t(locale, "template-editor.content-label")}<span className="text-destructive ml-1">*</span></>}
                        quickInsert={<VariableInserter onInsert={handleInsertVariable} disabled={isLocked} />}
                        pending={isLocked}
                        content={isLocked ? "" : content}
                        onContentChange={(nextContent) => {
                            setContent(nextContent);
                            setFieldErrors((current) => ({ ...current, content: undefined }));
                        }}
                        variables={chipVariables}
                        popoverVariables={variables}
                        onVariableChange={handleVariableChange}
                        placeholder={t(locale, "template-editor.content-placeholder")}
                        ariaInvalid={Boolean(fieldErrors.content)}
                        ariaDescribedBy={fieldErrors.content ? contentErrorId : undefined}
                        error={Boolean(fieldErrors.content)}
                        hint={fieldErrors.content ? (
                            <FormHelperText
                                id={contentErrorId}
                                role="alert"
                                tone="error"
                                data-component="desktop_my-templates_editor_content-error"
                            >
                                {fieldErrors.content}
                            </FormHelperText>
                        ) : undefined}
                    />
                </div>
                {hasValidationErrors ? (
                    <FormHelperText
                        id={validationSummaryId}
                        role="alert"
                        aria-live="polite"
                        data-component="desktop_my-templates_editor_validation-summary"
                    >
                        입력한 템플릿 이름과 내용을 확인해 주세요.
                    </FormHelperText>
                ) : null}
            </ContentPaper>

            {isEditFrame ? (
                <div data-component="desktop_my-templates_editor_variables">
                    <h3 className="text-lg font-semibold mb-3 px-1">
                        {t(locale, "template-editor.variable-settings")}
                    </h3>
                    {/* Fixed-size viewport: the rows scroll inside it, so the content below
                      * (and the action buttons) never move whether the variables are loading,
                      * few or many. It is focusable so keyboard users can scroll it. */}
                    <div
                        data-component="desktop_my-templates_editor_variables_viewport"
                        role="region"
                        aria-label="변수 설정 목록"
                        aria-busy={isLocked || undefined}
                        tabIndex={0}
                        className="flex h-[calc(240px*var(--glint-ui-scale,1))] flex-col gap-3 overflow-y-auto"
                    >
                        {isLocked ? (
                            <>
                                <Skeleton
                                    data-component="desktop_my-templates_editor_variables_skeleton"
                                    role="status"
                                    aria-label="변수 설정을 불러오는 중"
                                    className="h-16 w-full shrink-0 rounded-[12px] bg-v3-dim-white"
                                />
                                <Skeleton className="h-16 w-full shrink-0 rounded-[12px] bg-v3-dim-white" />
                            </>
                        ) : variables.length > 0 ? (
                            variables.map((variable) => (
                                <VariableConfigurator
                                    key={variable.key}
                                    variable={variable}
                                    onChange={handleVariableChange}
                                />
                            ))
                        ) : (
                            <p
                                data-component="desktop_my-templates_editor_variables_empty"
                                className="px-1 text-sm text-muted-foreground"
                            >
                                이 템플릿에는 변수가 없어요.
                            </p>
                        )}
                    </div>
                </div>
            ) : variables.length > 0 ? (
                <div>
                    <h3 className="text-lg font-semibold mb-3 px-1">
                        {t(locale, "template-editor.variable-settings")}
                    </h3>
                    <div className="flex flex-col gap-3">
                        {variables.map((variable) => (
                            <VariableConfigurator
                                key={variable.key}
                                variable={variable}
                                onChange={handleVariableChange}
                            />
                        ))}
                    </div>
                </div>
            ) : null}

            <TemplatePreview
                isTemplatePreview
                pending={isLocked}
                content={content}
                variables={variables}
                emptyVariablesHint={
                    !isLocked && detectedKeys.length === 0 && content.length > 0
                        ? t(locale, "template-editor.no-variables-hint")
                        : undefined
                }
            />

            <div className="flex justify-end gap-3 pb-6">
                <Button variant="outline" onClick={() => router.back()}>
                    {t(locale, "common.cancel")}
                </Button>
                <Button
                    onClick={handleSave}
                    loading={isPending}
                    loadingLabel="저장 중"
                    disabled={isLocked || isPending || isOverBodyLimit}
                    aria-describedby={hasValidationErrors ? validationSummaryId : undefined}
                >
                    {t(locale, "common.save")}
                </Button>
            </div>
        </div>
    );
};
