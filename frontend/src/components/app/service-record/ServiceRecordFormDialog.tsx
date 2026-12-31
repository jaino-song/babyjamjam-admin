"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fetchServiceRecordFormPages, ServiceRecordFormChangedError } from "@/features/service-records/form/form-pages.api";
import { buildServiceRecordFormPdf } from "@/features/service-records/form/form-pdf";

export interface ServiceRecordFormDialogProps {
    clientId: number;
    caseId: string;
    onClose: () => void;
    /** Lets the caller restore focus to the button that opened the dialog. */
    onCloseAutoFocus?: (event: Event) => void;
    "data-component": string;
}

type FormState =
    | { status: "loading" }
    | { status: "error"; changed: boolean }
    | { status: "ready"; bytes: readonly Uint8Array[]; urls: readonly string[]; signal: AbortSignal };

function createObjectUrl(bytes: Uint8Array, type: string) {
    // The page API's ArrayBuffer response and pdf-lib's saved bytes are not shared buffers.
    return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
}

function formFileName(date: Date) {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `제공기록지_${year}${month}${day}.pdf`;
}

function savePdf(bytes: Uint8Array, filename: string, signal: AbortSignal) {
    const url = createObjectUrl(bytes, "application/pdf");
    // Give the browser time to consume the download URL, but also release it on close.
    const timer = window.setTimeout(release, 1000);
    function release() {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", release);
        URL.revokeObjectURL(url);
    }
    signal.addEventListener("abort", release, { once: true });

    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
}

export function ServiceRecordFormDialog({ clientId, caseId, onClose, onCloseAutoFocus, "data-component": dataComponent }: ServiceRecordFormDialogProps) {
    const [state, setState] = useState<FormState>({ status: "loading" });
    const [attempt, setAttempt] = useState(0);
    const [buildingPdf, setBuildingPdf] = useState(false);
    const [downloadFailed, setDownloadFailed] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const urls: string[] = [];

        async function load() {
            try {
                const bytes = await fetchServiceRecordFormPages(clientId, caseId, signal);
                if (signal.aborted) return;
                for (const page of bytes) urls.push(createObjectUrl(page, "image/png"));
                setState({ status: "ready", bytes, urls, signal });
            } catch (error) {
                if (!signal.aborted) setState({ status: "error", changed: error instanceof ServiceRecordFormChangedError });
            }
        }
        void load();

        return () => {
            controller.abort();
            urls.forEach((url) => URL.revokeObjectURL(url));
        };
    }, [clientId, caseId, attempt]);

    async function download() {
        if (state.status !== "ready" || state.signal.aborted || buildingPdf) return;
        const { bytes, signal } = state;
        const filename = formFileName(new Date());
        setBuildingPdf(true);
        setDownloadFailed(false);
        try {
            const pdf = await buildServiceRecordFormPdf(bytes);
            if (!signal.aborted) savePdf(pdf, filename, signal);
        } catch {
            if (!signal.aborted) setDownloadFailed(true);
        } finally {
            if (!signal.aborted) setBuildingPdf(false);
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent
                data-component={dataComponent}
                data-source-component="ServiceRecordFormDialog"
                className="h-[90vh] max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-[760px]"
                showCloseButton
                onCloseAutoFocus={onCloseAutoFocus}
            >
                <DialogHeader data-component={`${dataComponent}_header`}>
                    <DialogTitle data-component={`${dataComponent}_header_title`}>제공기록지 양식</DialogTitle>
                    <DialogDescription data-component={`${dataComponent}_header_description`}>
                        제공기록지를 확인하고 PDF로 내려받을 수 있습니다.
                    </DialogDescription>
                </DialogHeader>
                {state.status === "loading" && (
                    <LoadingState
                        data-component={`${dataComponent}_loading`}
                        label="제공기록지 양식 불러오는 중"
                        className="h-full py-0"
                    />
                )}
                {state.status === "error" && (
                    <QueryErrorState
                        dataComponent={`${dataComponent}_error`}
                        title={state.changed ? "불러오는 중에 제공기록지가 변경되었습니다" : "제공기록지 양식을 불러오지 못했습니다"}
                        className="h-full py-0"
                        onRetry={() => {
                            setState({ status: "loading" });
                            setAttempt((current) => current + 1);
                        }}
                    />
                )}
                {state.status === "ready" && (
                    <div data-component={`${dataComponent}_pages`} data-slot="form-pages" className="space-y-4 overflow-y-auto">
                        {downloadFailed && (
                            <QueryErrorState
                                dataComponent={`${dataComponent}_pages_download-error`}
                                title="PDF를 만들지 못했습니다"
                                onRetry={download}
                            />
                        )}
                        {state.urls.map((url, index) => (
                            <div
                                key={url}
                                data-component={`${dataComponent}_pages_page`}
                                data-slot="form-page"
                                data-page-number={index + 1}
                            >
                                <Image
                                    src={url}
                                    alt={`제공기록지 ${index + 1}쪽`}
                                    width={595}
                                    height={842}
                                    className="h-auto w-full"
                                    unoptimized
                                    loading="lazy"
                                />
                            </div>
                        ))}
                    </div>
                )}
                <DialogFooter data-component={`${dataComponent}_footer`}>
                    <Button
                        data-component={`${dataComponent}_footer_download`}
                        type="button"
                        variant="positive"
                        disabled={state.status !== "ready"}
                        loading={buildingPdf}
                        loadingLabel="PDF 만드는 중"
                        onClick={download}
                    >
                        PDF 내려받기
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
