"use client";

import { TemplateVariable } from "@/lib/template/types";
import { AutoFillMsgCard, AutoFillMsgCardSide } from "@/components/app/messages/templates/AutoFillMsgCard";
import { Skeleton } from "@/components/ui/skeleton";
import { renderTemplate } from "@/lib/template/variable-parser";
import { getTextByteLength } from "@/lib/message/byte-length";

interface TemplatePreviewProps {
    content: string;
    variables: TemplateVariable[];
    isTemplatePreview?: boolean;
    /**
     * Editor preview only: the template values have not arrived yet. The frame, its labels and its
     * buttons stay exactly as they are once loaded; only the values wait behind skeletons.
     */
    pending?: boolean;
    /** Editor preview only: guidance shown inside the variable list slot when no variable exists. */
    emptyVariablesHint?: string;
}

const PREVIEW_TITLE = "실시간 미리보기";
const VARIABLE_EMPTY_TEXT = "감지된 변수가 없습니다.";

// Owner paths of the editor preview: each card extends its real parent (grid / scrolling viewport).
const CONTENT_PATH = "desktop_my-templates_preview_grid_content";
const SIDE_PATH = "desktop_my-templates_preview_grid_side_viewport_info";
const META_ITEM_PATH = `${SIDE_PATH}_meta_list_item_value`;

const PendingValue = ({ name, announce = false }: { name: string; announce?: boolean }) => (
    <Skeleton
        data-component={`${META_ITEM_PATH}_${name}-skeleton`}
        {...(announce ? { role: "status", "aria-label": "미리보기를 불러오는 중" } : {})}
        className="ml-auto inline-block h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(56px*var(--glint-ui-scale,1))] align-middle bg-v3-dim-white"
    />
);

export const TemplatePreview = ({
    content,
    variables,
    isTemplatePreview = false,
    pending = false,
    emptyVariablesHint,
}: TemplatePreviewProps) => {
    // Variables with a fallback are left out of `values` so renderTemplate's
    // fallback-aware pass fills them in, mirroring real send behavior.
    const values = variables.reduce<Record<string, string>>((acc, v) => {
        const hasFallback = typeof v.fallback === "string" && v.fallback.trim().length > 0;
        if (!hasFallback) {
            acc[v.key] = `[${v.label}]`;
        }
        return acc;
    }, {});

    const previewMessage = pending ? "" : renderTemplate(content, values, variables);
    const variableItems = pending
        ? []
        : variables.map((variable) => {
            const hasFallback = typeof variable.fallback === "string" && variable.fallback.trim().length > 0;
            return {
                token: `{{${variable.key}}}`,
                label: variable.label,
                value: hasFallback ? (variable.fallback as string) : `[${variable.label}]`,
            };
        });

    const handleCopy = () => {
        if (pending) return;
        navigator.clipboard.writeText(previewMessage);
    };

    const metaItems = [
        { label: "메시지 길이", value: pending ? <PendingValue name="length" announce /> : `${previewMessage.length}자` },
        { label: "바이트", value: pending ? <PendingValue name="bytes" /> : `${getTextByteLength(previewMessage)} bytes` },
        { label: "감지 변수", value: pending ? <PendingValue name="variable-count" /> : `${variables.length}개` },
        { label: "편집 상태", value: "읽기 전용" },
    ];

    if (isTemplatePreview) {
        const variableEmptyText = pending
            ? ""
            : emptyVariablesHint
                ? `${VARIABLE_EMPTY_TEXT} ${emptyVariablesHint}`
                : VARIABLE_EMPTY_TEXT;

        // The editor frame must not move between pending, empty, short and long content: no entry
        // animation (flat layout), the message body has a fixed size, and the side column is a
        // fixed-size scroller, so guidance or any number of variables never resize the frame.
        return (
            <div data-component="desktop_my-templates_preview" aria-busy={pending || undefined}>
                <div
                    data-component="desktop_my-templates_preview_grid"
                    className="grid gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]"
                >
                    <AutoFillMsgCard
                        layout="flat"
                        dataComponent={CONTENT_PATH}
                        showSide={false}
                        title={PREVIEW_TITLE}
                        isTemplatePreview
                        pending={pending}
                        copyButtonText="복사"
                        message={previewMessage}
                        bodyTitle={PREVIEW_TITLE}
                        bodyDescription="템플릿 변수 치환 결과를 확인할 수 있습니다."
                        handleCopy={handleCopy}
                    />
                    <div
                        data-component="desktop_my-templates_preview_grid_side"
                        className="relative h-[calc(360px*var(--glint-ui-scale,1))] min-w-0 xl:h-auto"
                    >
                        <div
                            data-component="desktop_my-templates_preview_grid_side_viewport"
                            role="region"
                            aria-label="미리보기 정보"
                            tabIndex={0}
                            className="h-full overflow-y-auto xl:absolute xl:inset-0"
                        >
                            <AutoFillMsgCardSide
                                dataComponent={SIDE_PATH}
                                title={PREVIEW_TITLE}
                                message={previewMessage}
                                metaItems={metaItems}
                                variableItems={variableItems}
                                variableEmptyText={variableEmptyText}
                                variablesPending={pending}
                            />
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div data-component="desktop_my-templates_preview">
            <AutoFillMsgCard
                title={PREVIEW_TITLE}
                isTemplatePreview={isTemplatePreview}
                copyButtonText="복사"
                message={previewMessage}
                bodyTitle={PREVIEW_TITLE}
                bodyDescription="템플릿 변수 치환 결과를 확인할 수 있습니다."
                metaItems={metaItems}
                variableItems={variableItems}
                variableEmptyText={VARIABLE_EMPTY_TEXT}
                handleCopy={handleCopy}
            />
        </div>
    );
};
