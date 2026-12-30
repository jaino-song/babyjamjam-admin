"use client";

import { useMemo, useState } from "react";
import { FileImage, FileSpreadsheet, FileText, Image as ImageIcon } from "lucide-react";

import { matchesKoreanSearch } from "@/lib/search/korean-search";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import {
  useDocuments,
  getDownloadUrl,
  type Document,
} from "@/hooks/use-documents";
import { useDocumentCategories } from "@/hooks/use-document-categories";
import {
  ListCard,
  ListItemRow,
  ListLoadMoreSentinel,
  ListRowsSkeleton,
} from "@/components/app/mobile-redesign/primitives";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { useListInfiniteScroll } from "@/hooks/useListInfiniteScroll";
import { useAuthenticatedFileUrl } from "@/hooks/useAuthenticatedFileUrl";
import {
  downloadAuthenticatedFile,
  fetchAuthenticatedFileBlob,
  saveBlobAsFile,
} from "@/lib/files/authenticated-file";
import {
  DetailTabPills,
  InfoCard,
  InfoRow,
  MobileDetailActions,
  MobileDetailHeader,
  MobileDetailPage,
  MobileDetailSheet,
  MobileSearchBar,
  MobileDetailTabPanel,
  type BadgeTone,
} from "@/components/app/mobile-redesign/detail-sheet";
import "@/components/app/mobile-redesign/redesign.css";

type FileKind = "pdf" | "img" | "doc" | "xls" | "misc";
type DetailTabId = "preview" | "info" | "description" | "tags";

const ALL_FILTER = "전체";
const UNKNOWN_COUNT = "—";
const NO_DOCUMENTS: Document[] = [];
const INLINE_PREVIEW_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
]);

function fileKindFromMime(mime: string): FileKind {
  if (mime === "application/pdf") return "pdf";
  if (INLINE_PREVIEW_IMAGE_MIME_TYPES.has(mime.toLowerCase())) return "img";
  if (mime.includes("spreadsheet") || mime.includes("excel") || mime.endsWith("csv")) return "xls";
  if (mime.includes("word") || mime.includes("document") || mime.endsWith("text/plain")) return "doc";
  return "misc";
}

function fileExtensionLabel(name: string, mime: string): string {
  const dot = name.lastIndexOf(".");
  if (dot !== -1 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase();
  if (mime === "application/pdf") return "PDF";
  if (mime.startsWith("image/")) return mime.replace("image/", "").toUpperCase();
  return mime.split("/").pop()?.toUpperCase() ?? "FILE";
}

function fileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function relativeUploadLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const now = Date.now();
  const diffMs = now - d.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "방금";
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}시간 전`;
  const isSameYear = d.getFullYear() === new Date().getFullYear();
  if (isSameYear) return `${d.getMonth() + 1}/${d.getDate()}`;
  return formatDateForDisplay(d);
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function FileKindIcon({ kind }: { kind: FileKind }) {
  const Icon =
    kind === "img" ? ImageIcon
    : kind === "xls" ? FileSpreadsheet
    : kind === "doc" ? FileText
    : kind === "pdf" ? FileText
    : FileImage;
  return (
    <div className={`file-icon ${kind}`}>
      <Icon size={18} strokeWidth={2.5} />
    </div>
  );
}

function FilePreview({ doc }: { doc: Document }) {
  const kind = fileKindFromMime(doc.mimeType);
  const sourceUrl = getDownloadUrl(doc.id);
  const canPreview = kind === "pdf" || kind === "img";
  const preview = useAuthenticatedFileUrl(sourceUrl, canPreview);

  if (canPreview && preview.loading) {
    return (
      <InfoCard data-component="mobile_files_detail-panel_preview-loading" title="미리보기" padded>
        <LoadingState label="파일 불러오는 중" className="sr-only" data-component="mobile_files_detail-panel_preview-loading_status" />
        <Skeleton
          className={kind === "pdf" ? "h-128 w-full" : "h-64 w-full"}
          data-component="mobile_files_detail-panel_preview-loading_skeleton"
          aria-hidden="true"
        />
      </InfoCard>
    );
  }
  if (canPreview && (preview.error || !preview.url)) {
    return <InfoCard data-component="mobile_files_detail-panel_preview-error" title="미리보기" padded>파일 미리보기를 불러오지 못했습니다.</InfoCard>;
  }

  if (kind === "pdf" && preview.url) {
    return (
      <div className="info-card pdf-preview-card pop-up" data-component="mobile_files_detail-panel_preview-pdf">
        <iframe
          src={preview.url}
          title={`${doc.name} PDF 미리보기`}
          style={{
            display: "block",
            width: "100%",
            minHeight: "32rem",
            border: 0,
            borderRadius: 8,
            background: "white",
          }}
        />
      </div>
    );
  }
  if (kind === "img" && preview.url) {
    return (
      <div className="info-card pdf-preview-card pop-up" data-component="mobile_files_detail-panel_preview-image">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={preview.url}
          alt={doc.name}
          style={{
            width: "100%",
            borderRadius: 8,
            background: "white",
            boxShadow: "0 2px 8px rgba(0,0,0,0.08)",
            display: "block",
          }}
        />
      </div>
    );
  }
  return (
    <InfoCard data-component="mobile_files_detail-panel_info-card" title="미리보기" padded>
      <p
        style={{
          fontSize: "0.82rem",
          color: "hsl(var(--v3-text-muted))",
          lineHeight: 1.6,
          margin: 0,
        }}
      >
        이 파일 형식은 브라우저에서 직접 미리볼 수 없습니다.
        <br />
        다운로드 후 확인해주세요.
      </p>
    </InfoCard>
  );
}

function FileDetailContent({
  doc,
  categoryLabel,
  uploaderLabel,
  activeTab,
  onTabChange,
  isDocumentsStale,
  onRetryDocuments,
  isRetryingDocuments,
}: {
  doc: Document;
  categoryLabel: string;
  uploaderLabel: string;
  activeTab: DetailTabId;
  onTabChange: (id: DetailTabId) => void;
  isDocumentsStale: boolean;
  onRetryDocuments: () => void;
  isRetryingDocuments: boolean;
}) {
  const [actionStatus, setActionStatus] = useState("");
  const kind = fileKindFromMime(doc.mimeType);
  const extLabel = fileExtensionLabel(doc.name, doc.mimeType);
  const sizeLabel = fileSizeLabel(doc.fileSize);

  const badgeToneByKind: Record<FileKind, BadgeTone> = {
    pdf: "burgundy",
    img: "green",
    doc: "primary",
    xls: "green",
    misc: "muted",
  };

  const handleDownload = async () => {
    try {
      await downloadAuthenticatedFile(getDownloadUrl(doc.id), doc.name);
      setActionStatus(`${doc.name} 다운로드를 시작했습니다.`);
    } catch {
      setActionStatus("파일 다운로드에 실패했습니다.");
    }
  };
  const handleShare = async () => {
    try {
      if (!navigator.share || !navigator.canShare || typeof File === "undefined") {
        await downloadAuthenticatedFile(getDownloadUrl(doc.id), doc.name);
        setActionStatus("공유를 지원하지 않아 파일을 다운로드했습니다.");
        return;
      }

      const blob = await fetchAuthenticatedFileBlob(getDownloadUrl(doc.id));
      const file = new File([blob], doc.name, { type: doc.mimeType });
      if (!navigator.canShare({ files: [file] })) {
        saveBlobAsFile(blob, doc.name);
        setActionStatus("공유를 지원하지 않아 파일을 다운로드했습니다.");
        return;
      }

      await navigator.share({ files: [file], title: doc.name });
      setActionStatus("파일을 공유했습니다.");
    } catch {
      setActionStatus("파일 공유에 실패했어요.");
    }
  };

  return (
    <MobileDetailPage data-component="mobile_files_detail-sheet_stack_detail-page_body" name="files">
      {isDocumentsStale && (
        <QueryErrorState
          dataComponent="mobile_files_detail-sheet_stack_detail-page_body_error"
          size="inline"
          title="최신 정보를 불러오지 못했습니다"
          onRetry={onRetryDocuments}
          isRetrying={isRetryingDocuments}
        />
      )}
      <MobileDetailHeader data-component="mobile_files_detail-sheet_stack_detail-page_body_header"
        name="files"
        avatar={<FileKindIconLarge kind={kind} />}
        avatarClassName="file-detail-avatar"
        title={doc.name}
        titleStyle={{ fontSize: "0.95rem" }}
        badges={[
          { label: extLabel, tone: badgeToneByKind[kind] },
          { label: categoryLabel, tone: "muted" },
          { label: sizeLabel, tone: "muted" },
        ]}
      />

      <MobileDetailActions data-component="mobile_files_detail-sheet_stack_detail-page_body_actions"
        name="files"
        actions={[
          {
            label: "공유",
            variant: "secondary",
            onClick: handleShare,
            dataComponent: "mobile_files_detail-sheet_stack_detail-page_body_actions_share",
          },
          {
            label: "다운로드",
            variant: "primary",
            onClick: handleDownload,
            dataComponent: "mobile_files_detail-sheet_stack_detail-page_body_actions_download",
          },
        ]}
      />
      {actionStatus && (
        <div
          className="action-feedback"
          role="status"
          data-component="mobile_files_detail-sheet_stack_detail-page_body_action-feedback"
        >
          {actionStatus}
        </div>
      )}

      <DetailTabPills
        data-component="mobile_files_detail-sheet_stack_detail-page_body_tabs"
        tabs={[
          { id: "preview", label: "미리보기" },
          { id: "info", label: "파일 정보" },
          { id: "description", label: "설명" },
          { id: "tags", label: "태그" },
        ]}
        activeTab={activeTab}
        onTabChange={(id) => onTabChange(id as DetailTabId)}
      />

      <MobileDetailTabPanel data-component="mobile_files_detail-sheet_stack_detail-page_body_tab-panel" name="files" tabId="preview" activeTab={activeTab}>
        <FilePreview doc={doc} />
      </MobileDetailTabPanel>

      <MobileDetailTabPanel data-component="mobile_files_detail-sheet_stack_detail-page_body_tab-panel-2" name="files" tabId="info" activeTab={activeTab}>
        <InfoCard data-component="mobile_files_detail-panel_info-card-2" title="파일 정보">
          <InfoRow label="파일명" value={<span style={{ fontSize: "0.72rem" }}>{doc.name}</span>} />
          <InfoRow label="형식" value={doc.mimeType} />
          <InfoRow label="카테고리" value={categoryLabel} />
          <InfoRow label="크기" value={sizeLabel} />
          <InfoRow label="공개 범위" value={doc.visibilityScope === "all_branches" ? "모든 지점" : "현재 지점"} />
        </InfoCard>
        <InfoCard data-component="mobile_files_detail-panel_info-card-3" title="관련 정보" delay={60}>
          <InfoRow label="업로더" value={uploaderLabel} />
        </InfoCard>
        <InfoCard data-component="mobile_files_detail-panel_info-card-4" title="날짜" delay={120}>
          <InfoRow label="등록일" value={formatDateTime(doc.createdAt)} />
          <InfoRow label="수정일" value={formatDateTime(doc.updatedAt)} />
        </InfoCard>
      </MobileDetailTabPanel>

      <MobileDetailTabPanel data-component="mobile_files_detail-sheet_stack_detail-page_body_tab-panel-3" name="files" tabId="description" activeTab={activeTab}>
        <InfoCard data-component="mobile_files_detail-panel_info-card-5" title="설명" padded>
          {doc.description?.trim() ? (
            <div
              style={{
                fontSize: "0.84rem",
                lineHeight: 1.55,
                color: "hsl(var(--v3-dark))",
                whiteSpace: "pre-wrap",
              }}
            >
              {doc.description}
            </div>
          ) : (
            <div
              style={{
                fontSize: "0.82rem",
                color: "hsl(var(--v3-text-muted))",
                lineHeight: 1.55,
              }}
            >
              설명이 없습니다.
            </div>
          )}
        </InfoCard>
      </MobileDetailTabPanel>

      <MobileDetailTabPanel data-component="mobile_files_detail-sheet_stack_detail-page_body_tab-panel-4" name="files" tabId="tags" activeTab={activeTab}>
        <InfoCard data-component="mobile_files_detail-panel_info-card-6" title="태그">
          {doc.tags.length > 0 ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, padding: "4px 0" }}>
              {doc.tags.map((tag) => (
                <span key={tag} className="badge-mini muted">
                  {tag}
                </span>
              ))}
            </div>
          ) : (
            <div
              style={{
                fontSize: "0.82rem",
                color: "hsl(var(--v3-text-muted))",
                lineHeight: 1.55,
              }}
            >
              태그가 없습니다.
            </div>
          )}
        </InfoCard>
      </MobileDetailTabPanel>
    </MobileDetailPage>
  );
}

function FileKindIconLarge({ kind }: { kind: FileKind }) {
  const Icon =
    kind === "img" ? ImageIcon
    : kind === "xls" ? FileSpreadsheet
    : kind === "doc" ? FileText
    : kind === "pdf" ? FileText
    : FileImage;
  return <Icon size={24} strokeWidth={2.5} />;
}

export function FileStorageScreen() {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<string>(ALL_FILTER);
  const [selectedDoc, setSelectedDoc] = useState<Document | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTabId>("preview");

  const {
    data: documentsData,
    isLoading: isDocumentsLoadingQuery,
    isPaused: isDocumentsPaused,
    isError: isDocumentsError,
    isFetching: isDocumentsFetching,
    refetch: refetchDocuments,
  } = useDocuments();
  // `undefined` means the documents were never loaded; an empty array is a real, successful empty load.
  const hasDocumentsData = documentsData !== undefined;
  const documents = documentsData ?? NO_DOCUMENTS;
  const isDocumentsLoading = isDocumentsLoadingQuery || (isDocumentsPaused && !hasDocumentsData);
  const isDocumentsLoadFailed = isDocumentsError && !hasDocumentsData;
  const isDocumentsStale = isDocumentsError && hasDocumentsData;
  const { data: categories = [] } = useDocumentCategories();

  const categoryLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) map.set(c.id, c.label);
    for (const doc of documents) {
      if (doc.categoryLabel && !map.has(doc.categoryId)) {
        map.set(doc.categoryId, doc.categoryLabel);
      }
    }
    return map;
  }, [categories, documents]);

  const searchFilteredDocs = useMemo<Document[]>(() => {
    if (!searchQuery.trim()) return documents;
    const q = searchQuery.trim();
    return documents.filter(
      (d) =>
        matchesKoreanSearch(d.name, q) ||
        (d.description && matchesKoreanSearch(d.description, q)) ||
        d.tags?.some((t) => matchesKoreanSearch(t, q)),
    );
  }, [documents, searchQuery]);

  const groupedAll = useMemo(() => {
    const map = new Map<string, Document[]>();
    for (const doc of searchFilteredDocs) {
      const key = doc.categoryId || "uncategorized";
      const bucket = map.get(key) ?? [];
      bucket.push(doc);
      map.set(key, bucket);
    }
    return map;
  }, [searchFilteredDocs]);

  const filterItems = useMemo(() => {
    const items: Array<{ label: string; count: string }> = [
      {
        label: ALL_FILTER,
        count: hasDocumentsData ? String(searchFilteredDocs.length) : UNKNOWN_COUNT,
      },
    ];
    const categoryIds = new Set([...categoryLookup.keys(), ...groupedAll.keys()]);
    for (const categoryId of categoryIds) {
      const label = categoryLookup.get(categoryId) ?? "기타";
      const count = groupedAll.get(categoryId)?.length ?? 0;
      items.push({
        label,
        count: hasDocumentsData ? String(count) : UNKNOWN_COUNT,
      });
    }
    return items;
  }, [groupedAll, searchFilteredDocs.length, categoryLookup, hasDocumentsData]);

  const sectionsFull = useMemo(() => {
    const sections: Array<{ title: string; categoryId: string; fullDocs: Document[]; fullCount: number }> = [];
    for (const [categoryId, docs] of groupedAll.entries()) {
      const label = categoryLookup.get(categoryId) ?? "기타";
      if (activeFilter !== ALL_FILTER && label !== activeFilter) continue;
      const sorted = [...docs].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      sections.push({
        title: `${label} · ${docs.length}건`,
        categoryId,
        fullDocs: sorted,
        fullCount: sorted.length,
      });
    }
    sections.sort((a, b) => a.title.localeCompare(b.title));
    return sections;
  }, [groupedAll, categoryLookup, activeFilter]);

  const maxFullCount = useMemo(
    () => sectionsFull.reduce((m, s) => Math.max(m, s.fullCount), 0),
    [sectionsFull],
  );

  const { visibleCount, isInitialLoad, hasMore, sentinelRef, scrollContainerRef, loadMore } =
    useListInfiniteScroll({
      resetKey: `${activeFilter}::${searchQuery}`,
      totalItems: maxFullCount,
    });

  const visibleSections = useMemo(
    () =>
      sectionsFull
        .map((s) => ({ ...s, docs: s.fullDocs.slice(0, visibleCount) }))
        .filter((s) => s.docs.length > 0),
    [sectionsFull, visibleCount],
  );

  const selectedCategoryLabel = selectedDoc
    ? categoryLookup.get(selectedDoc.categoryId) ?? "기타"
    : "";

  return (
    <MobileDetailSheet data-component="mobile_files_detail-sheet"
      name="files"
      isOpen={Boolean(selectedDoc)}
      onClose={() => setSelectedDoc(null)}
      list={
        <div className="shell-content" data-component="mobile_files_detail-sheet_stack_list-page_content" data-slot="files-content">
          <ListCard
            data-component="mobile_files_detail-sheet_stack_list-page_content_list-card"
            title="파일"
            count={hasDocumentsData ? `${documents.length}개` : UNKNOWN_COUNT}
            actionLabel="업로드"
            actionHref="/files/upload"
            filters={filterItems}
            activeFilter={activeFilter}
            onFilterChange={setActiveFilter}
            scrollRef={scrollContainerRef}
            loadMore={isInitialLoad && hasMore}
            onLoadMore={loadMore}
            beforeFilters={
              <MobileSearchBar
                data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_search"
                placeholder="파일명, 고객명 검색"
                label="files"
                value={searchQuery}
                onChange={setSearchQuery}
              />
            }
          >
            {isDocumentsStale && (
              <QueryErrorState
                dataComponent="mobile_files_detail-sheet_stack_list-page_content_list-card_body_error"
                size="inline"
                title="최신 정보를 불러오지 못했습니다"
                onRetry={() => void refetchDocuments()}
                isRetrying={isDocumentsFetching}
              />
            )}
            {isDocumentsLoading ? (
              <div
                className="list-rows-loading"
                data-slot="list-rows-loading"
                role="status"
                aria-label="파일 로딩 중"
                data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_body_loading-status"
              >
                <ListRowsSkeleton
                  data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_body_loading"
                  left={<span className="file-icon skeleton-base" data-slot="file-icon" />}
                  metaClassName="file-meta"
                  groupHeader
                />
              </div>
            ) : isDocumentsLoadFailed ? (
              <QueryErrorState
                dataComponent="mobile_files_detail-sheet_stack_list-page_content_list-card_body_error"
                title="파일을 불러오지 못했습니다"
                onRetry={() => void refetchDocuments()}
                isRetrying={isDocumentsFetching}
              />
            ) : visibleSections.length === 0 ? (
              <div
                style={{
                  padding: "32px 16px",
                  textAlign: "center",
                  fontSize: "0.82rem",
                  color: "hsl(var(--v3-text-muted))",
                }}
                data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_body_empty"
              >
                {searchQuery.trim() || activeFilter !== ALL_FILTER
                  ? "검색 결과가 없습니다."
                  : "등록된 파일이 없습니다."}
              </div>
            ) : (
              <>
              {visibleSections.map((section) => (
                <div
                  className="section-block"
                  key={section.categoryId}
                  data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_body_section"
                >
                  <div
                    className="section-header"
                    data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_body_section_header"
                  >
                    {section.title}
                  </div>
                  {section.docs.map((doc) => {
                    const kind = fileKindFromMime(doc.mimeType);
                    const extLabel = fileExtensionLabel(doc.name, doc.mimeType);
                    return (
                      <ListItemRow
                        key={doc.id}
                        data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_body_section_row"
                        left={<FileKindIcon kind={kind} />}
                        name={doc.name}
                        metaClassName="file-meta"
                        meta={
                          <>
                            {fileSizeLabel(doc.fileSize)}
                            <span className="sep">·</span>
                            {extLabel}
                            <span className="sep">·</span>
                            {doc.visibilityScope === "all_branches" ? "모든 지점" : "현재 지점"}
                          </>
                        }
                        right={<span className="dday-sub">{relativeUploadLabel(doc.createdAt)}</span>}
                        onClick={() => {
                          setSelectedDoc(doc);
                          setActiveTab("preview");
                        }}
                      />
                    );
                  })}
                </div>
              ))}
              {!isInitialLoad && hasMore && (
                <ListLoadMoreSentinel
                  data-component="mobile_files_detail-sheet_stack_list-page_content_list-card_body_load-sentinel"
                  sentinelRef={sentinelRef}
                />
              )}
              </>
            )}
          </ListCard>
        </div>
      }
      detail={
        selectedDoc ? (
          <FileDetailContent
            doc={selectedDoc}
            categoryLabel={selectedCategoryLabel}
            uploaderLabel={selectedDoc.uploadedBy || "-"}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            isDocumentsStale={isDocumentsStale}
            onRetryDocuments={() => void refetchDocuments()}
            isRetryingDocuments={isDocumentsFetching}
          />
        ) : (
          <div className="detail-body" data-component="mobile_files_detail-sheet_stack_detail-page_empty" />
        )
      }
    />
  );
}
