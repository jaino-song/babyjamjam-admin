"use client";

import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { TemplateEditor } from "@/components/app/my-templates/template-editor";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { useMessageTemplate } from "@/hooks/use-message-templates";
import { ContentPaper } from "@/components/app/root/content-paper";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";

function BackButton() {
    return (
        <div data-component="desktop_messages_sections_template-edit-nav" className="mb-4">
            <Button variant="ghost" size="icon" asChild>
                <Link href="/messages/templates">
                    <ArrowLeft className="h-6 w-6" />
                </Link>
            </Button>
        </div>
    );
}

export default function EditTemplatePage() {
    const params = useParams();
    const id = params.id as string;
    const locale = useLocale();

    const { data: template, isLoading, isPaused, isError, refetch, isFetching } = useMessageTemplate(id);

    // One persistent frame for every state: nav, title and description stay put, and only the
    // template's values (name, content, variables) wait, fail or arrive inside the editor.
    const isLoadingFirst = isLoading || (isPaused && template === undefined);
    const hasLoadFailed = !template && !isLoadingFirst && isError;
    const isMissing = !template && !isLoadingFirst && !isError;

    return (
        <div data-component="desktop_messages_sections_template-edit" className="bg-background">
            <section data-component="desktop_messages_sections_template-edit_template-edit-content" className="px-4 sm:px-6 md:px-12 py-6 sm:py-8 mx-auto">
                <BackButton />
                <ContentPaper
                    title={t(locale, "template-editor.edit-title")}
                    subtitle={t(locale, "template-editor.edit-subtitle")}
                    className="min-h-[70vh]"
                >
                    {isError && template !== undefined ? (
                        <QueryErrorState
                            dataComponent="desktop_messages_sections_template-edit_template-edit-content_load-error"
                            size="inline"
                            title="최신 정보를 불러오지 못했습니다"
                            onRetry={() => void refetch()}
                            isRetrying={isFetching}
                        />
                    ) : null}
                    {hasLoadFailed ? (
                        <QueryErrorState
                            dataComponent="desktop_messages_sections_template-edit_template-edit-content_load-error"
                            title="템플릿을 불러오지 못했습니다"
                            onRetry={() => void refetch()}
                            isRetrying={isFetching}
                        />
                    ) : null}
                    {isMissing ? (
                        <Alert variant="destructive">
                            <AlertDescription>{t(locale, "common.error-loading")}</AlertDescription>
                        </Alert>
                    ) : null}
                    {/* The id keys the editor: the same template keeps one editor from its first
                      * frame to its loaded values; another template never inherits its draft. */}
                    {template || isLoadingFirst ? (
                        <TemplateEditor
                            key={id}
                            initialData={template}
                            isInitialDataPending={isLoadingFirst}
                        />
                    ) : null}
                </ContentPaper>
            </section>
        </div>
    );
}
