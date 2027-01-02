"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef } from "react";
import { ArrowLeft, Download } from "lucide-react";

import { ContractPdfViewerPlaceholder } from "@/components/app/contracts/contract-pdf-viewer-placeholder";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { downloadValidatedBinary } from "@/lib/contracts/document-download";
import { eformsignApi } from "@/services/api";

const PREVIEW_ARIA_LABEL = "계약서 PDF 미리보기";

const ContractPdfViewer = dynamic(
  () =>
    import("@/components/app/contracts/contract-pdf-viewer").then(
      (module) => module.ContractPdfViewer
    ),
  {
    ssr: false,
    loading: () => (
      <ContractPdfViewerPlaceholder
        className="contract-preview-frame"
        data-component="mobile_contract-document-preview_frame-placeholder"
        aria-label={PREVIEW_ARIA_LABEL}
      />
    ),
  }
);

function isAbortErrorLike(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

/**
 * A contract document shown inside another detail sheet (the client detail),
 * with a way back and a PDF download. The contracts screen keeps its own
 * preview, which also carries the receipt actions.
 */
export function ContractDocumentPreview({
  "data-component": dataComponent,
  documentId,
  fileName,
  backLabel,
  onBack,
}: {
  "data-component": string;
  documentId: string;
  /** Download name without the extension. */
  fileName: string;
  /** Accessible name of the back button, such as "고객 상세로 돌아가기". */
  backLabel: string;
  onBack: () => void;
}) {
  const previewUrl = eformsignApi.getDocumentPreviewUrl(documentId);
  const downloadUrl = eformsignApi.getDocumentDownloadUrl(documentId);
  const downloadControllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => downloadControllerRef.current?.abort(), []);

  const handleDownload = useCallback(async () => {
    if (downloadControllerRef.current) return;
    const controller = new AbortController();
    downloadControllerRef.current = controller;
    try {
      await downloadValidatedBinary(downloadUrl, `${fileName}.pdf`, "pdf", { signal: controller.signal });
    } catch (error) {
      if (!isAbortErrorLike(error)) {
        toast({
          variant: "destructive",
          title: "PDF 다운로드 실패",
          description: "파일을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
        });
      }
    } finally {
      if (downloadControllerRef.current === controller) downloadControllerRef.current = null;
    }
  }, [downloadUrl, fileName]);

  return (
    <section
      className="contract-preview-panel"
      data-component={dataComponent}
      data-source-component="ContractDocumentPreview"
      data-scope="embedded"
      aria-label={PREVIEW_ARIA_LABEL}
    >
      <div className="contract-preview-header" data-component={`${dataComponent}_header`}>
        <button
          type="button"
          className="contract-preview-back"
          data-component={`${dataComponent}_header_back`}
          aria-label={backLabel}
          onClick={onBack}
        >
          <ArrowLeft size={18} strokeWidth={2.5} />
          <span>돌아가기</span>
        </button>
        <div
          className="contract-preview-header-actions"
          data-component={`${dataComponent}_header_actions`}
          data-slot="contract-preview-header-actions"
        >
          <Button
            type="button"
            variant="ghost"
            className="contract-preview-download"
            data-component={`${dataComponent}_header_actions_pdf-download`}
            aria-label={`${fileName} PDF 다운로드`}
            onClick={() => void handleDownload()}
          >
            <Download size={16} strokeWidth={2.5} />
            <span>다운로드</span>
          </Button>
        </div>
      </div>
      <ContractPdfViewer
        key={previewUrl}
        className="contract-preview-frame"
        data-component={`${dataComponent}_frame`}
        title={PREVIEW_ARIA_LABEL}
        fileUrl={previewUrl}
        fallbackHref={downloadUrl}
      />
    </section>
  );
}
