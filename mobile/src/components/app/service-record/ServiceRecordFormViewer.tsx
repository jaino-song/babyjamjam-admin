"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { fetchServiceRecordFormPages, ServiceRecordFormChangedError } from "@/features/service-records/form/form-pages.api";
import { buildServiceRecordFormPdf } from "@/features/service-records/form/form-pdf";
import { toast } from "@/hooks/use-toast";
import { saveBlobAsFile } from "@/lib/files/authenticated-file";

export interface ServiceRecordFormViewerProps {
    "data-component": string;
    open: boolean;
    onClose: () => void;
    clientId: number;
    caseId: string;
    babyLabel?: string | null;
}

type FormState =
    | { status: "loading" }
    | { status: "error"; changed: boolean }
    | { status: "ready"; bytes: readonly Uint8Array[]; urls: readonly string[]; controller: AbortController };

function formBlob(bytes: Uint8Array, type: string) {
    // The page API's ArrayBuffer and pdf-lib's output are not backed by shared memory.
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
}

function formFileName(date: Date) {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `제공기록지_${year}${month}${day}.pdf`;
}

export function ServiceRecordFormViewer({
    "data-component": root, open, onClose, clientId, caseId, babyLabel,
}: ServiceRecordFormViewerProps) {
    const openerRef = useRef<Element | null>(null);
    const currentController = useRef<AbortController | null>(null);
    const [state, setState] = useState<FormState>({ status: "loading" });
    const [attempt, setAttempt] = useState(0);
    const [buildingPdf, setBuildingPdf] = useState(false);

    function isCurrent(controller: AbortController) {
        return currentController.current === controller && !controller.signal.aborted;
    }

    // Reset the previous snapshot before paint when the sheet closes or its case changes.
    useLayoutEffect(() => {
        setState({ status: "loading" });
        setBuildingPdf(false);
        if (!open) return;

        const controller = new AbortController();
        currentController.current = controller;
        const urls: string[] = [];

        async function load() {
            try {
                const bytes = await fetchServiceRecordFormPages(clientId, caseId, controller.signal);
                if (!isCurrent(controller)) return;
                for (const page of bytes) urls.push(URL.createObjectURL(formBlob(page, "image/png")));
                setState({ status: "ready", bytes, urls, controller });
            } catch (error) {
                if (isCurrent(controller)) {
                    setState({ status: "error", changed: error instanceof ServiceRecordFormChangedError });
                }
            }
        }
        void load();

        return () => {
            currentController.current = null;
            controller.abort();
            urls.forEach((url) => URL.revokeObjectURL(url));
        };
    }, [open, clientId, caseId, attempt]);

    async function download() {
        if (state.status !== "ready" || buildingPdf || !isCurrent(state.controller)) return;
        const { bytes, controller } = state;
        const filename = formFileName(new Date());
        setBuildingPdf(true);
        try {
            const pdf = await buildServiceRecordFormPdf(bytes);
            if (isCurrent(controller)) saveBlobAsFile(formBlob(pdf, "application/pdf"), filename);
        } catch {
            if (isCurrent(controller)) toast({ variant: "destructive", title: "PDF를 만들지 못했습니다" });
        } finally {
            if (isCurrent(controller)) setBuildingPdf(false);
        }
    }

    return (
        <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            <SheetContent
                side="bottom"
                overlayClassName="z-[200]"
                data-component={root}
                data-slot="sheet"
                data-source-component="ServiceRecordFormViewer"
                className="z-[201] h-dvh gap-0 overflow-hidden p-0"
                aria-describedby={undefined}
                onOpenAutoFocus={() => { openerRef.current = document.activeElement; }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    const opener = openerRef.current;
                    openerRef.current = null;
                    if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus();
                }}
            >
                <SheetHeader
                    data-component={`${root}_toolbar`}
                    data-slot="form-toolbar"
                    className="shrink-0 pt-[max(1rem,env(safe-area-inset-top))]"
                >
                    <SheetTitle data-component={`${root}_toolbar_title`} className="[overflow-wrap:anywhere]">{babyLabel ? `${babyLabel} 제공기록지 양식` : "제공기록지 양식"}</SheetTitle>
                    <div className="flex justify-end gap-2">
                        <Button
                            type="button"
                            variant="v3"
                            data-component={`${root}_toolbar_download`}
                            data-slot="form-download"
                            disabled={state.status !== "ready"}
                            loading={buildingPdf}
                            onClick={download}
                        >
                            PDF 내려받기
                        </Button>
                        <SheetClose asChild>
                            <Button type="button" variant="ghost" data-component={`${root}_toolbar_close`}>
                                닫기
                            </Button>
                        </SheetClose>
                    </div>
                </SheetHeader>
                {state.status === "loading" && (
                    <LoadingState data-component={`${root}_loading`} label="제공기록지 양식 불러오는 중" />
                )}
                {state.status === "error" && (
                    <QueryErrorState
                        dataComponent={`${root}_error`}
                        title={state.changed ? "불러오는 중에 제공기록지가 변경되었습니다" : "제공기록지 양식을 불러오지 못했습니다"}
                        onRetry={() => setAttempt((current) => current + 1)}
                    />
                )}
                {state.status === "ready" && (
                    <div data-component={`${root}_pages`} data-slot="form-pages" className="min-h-0 flex-1 space-y-4 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
                        {state.urls.map((url, index) => (
                            // eslint-disable-next-line @next/next/no-img-element -- locally created Blob URLs are not optimized.
                            <img
                                key={url}
                                src={url}
                                alt={`제공기록지 ${index + 1}쪽`}
                                width={1654}
                                height={2341}
                                loading="lazy"
                                decoding="async"
                                className="h-auto w-full"
                                data-component={`${root}_pages_page-${index + 1}`}
                                data-slot="form-page"
                                data-page-number={index + 1}
                            />
                        ))}
                    </div>
                )}
            </SheetContent>
        </Sheet>
    );
}
