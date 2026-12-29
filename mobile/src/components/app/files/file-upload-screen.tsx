"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BadgeCheck,
  ChevronLeft,
  ClipboardList,
  FileChartColumn,
  FilePenLine,
  FileUser,
  Megaphone,
  Receipt,
  ReceiptText,
  type LucideIcon,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  UploadCloud,
  X,
} from "lucide-react";
import { normalizeApiError } from "@babyjamjam/shared";
import {
  DEFAULT_DOCUMENT_UPLOAD_CAPABILITIES,
  documentUploadAcceptValue,
  validateDocumentUploadCandidate,
} from "@babyjamjam/shared/file-storage";

import { useDocumentCategories } from "@/hooks/use-document-categories";
import { useDocumentUploadCapabilities, useUploadDocument } from "@/hooks/use-documents";
import { useNavigationPending } from "@/hooks/use-navigation-pending";
import { useToast } from "@/hooks/use-toast";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";

import styles from "./file-upload-screen.module.css";

const MAX_DOCUMENT_TAGS = 50;
const MAX_DOCUMENT_TAG_LENGTH = 100;
type UploadCategoryKind = "image" | "sheet" | "pdf" | "file";

interface UploadCategory {
  id: string;
  label: string;
  kind: UploadCategoryKind;
  icon: LucideIcon;
}

function extensionLabel(fileName: string, mimeType: string): string {
  const ext = fileName.split(".").pop();
  if (ext) return ext.toUpperCase();
  if (mimeType === "application/pdf") return "PDF";
  if (mimeType.startsWith("image/")) return mimeType.replace("image/", "").toUpperCase();
  return "FILE";
}

function fileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fileSizeCompactLabel(bytes: number): string {
  return fileSizeLabel(bytes).replace(" ", "");
}

function filenameWithoutExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

function parseCustomerName(fileName: string): string {
  const baseName = filenameWithoutExtension(fileName);
  const [firstSegment] = baseName.split("_");
  return firstSegment?.trim() ?? "";
}

function inferTags(fileName: string, categoryLabel: string): string[] {
  const baseName = filenameWithoutExtension(fileName);
  const segments = baseName.split("_").map((segment) => segment.trim()).filter(Boolean);
  const nonCategorySegments = segments.filter((segment) => segment !== categoryLabel);
  const [customerSegment, ...detailSegments] = nonCategorySegments;
  const tags = [categoryLabel, ...detailSegments, customerSegment].filter((tag): tag is string => Boolean(tag));
  return Array.from(new Set(tags)).slice(0, 3);
}

const CATEGORY_ICONS = [
  { key: "contract", label: "계약서", icon: FilePenLine },
  { key: "invoice", label: "청구서", icon: ReceiptText },
  { key: "receipt", label: "영수증", icon: Receipt },
  { key: "report", label: "보고서", icon: FileChartColumn },
  { key: "certificate", label: "증명서", icon: BadgeCheck },
  { key: "form", label: "양식", icon: ClipboardList },
  { key: "notice", label: "안내문", icon: Megaphone },
  { key: "employee-contract", label: "제공인력 계약서", icon: FileUser },
];

function categoryAppearance(value: string, label: string): Pick<UploadCategory, "kind" | "icon"> {
  const mapped = CATEGORY_ICONS.find((category) => category.key === value)
    ?? CATEGORY_ICONS.find((category) => category.label === label);
  // Preserve existing icons and tones for categories outside the approved mapping.
  const kind = label.includes("사진") || label.includes("이미지") ? "image"
    : label.includes("견적") || label.includes("정산") ? "sheet"
    : label.includes("계약") || label.includes("문서") ? "pdf" : "file";
  const fallback = { image: ImageIcon, sheet: FileSpreadsheet, pdf: FileText, file: FileIcon };
  return { kind, icon: mapped?.icon ?? fallback[kind] };
}

export function FileUploadScreen() {
  const router = useRouter();
  const { isNavigationPending, startNavigation } = useNavigationPending();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadMutation = useUploadDocument();
  const capabilitiesQuery = useDocumentUploadCapabilities();
  const { data: capabilities } = capabilitiesQuery;
  // Use format defaults only, never placeholder permission information.
  const filePolicy = capabilities ?? DEFAULT_DOCUMENT_UPLOAD_CAPABILITIES;
  const capabilitiesReady = Boolean(capabilities && !capabilitiesQuery.isPending && !capabilitiesQuery.isError
    && typeof capabilities.canChooseVisibilityScope === "boolean");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [relatedCustomer, setRelatedCustomer] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");

  const categoriesQuery = useDocumentCategories();
  const { data: fetchedCategories = [] } = categoriesQuery;
  const categoriesLoading = categoriesQuery.isLoading || (categoriesQuery.isPaused && categoriesQuery.data === undefined);

  const categories = useMemo<UploadCategory[]>(() => {
    return fetchedCategories.map((category) => ({
      id: category.id,
      label: category.label,
      ...categoryAppearance(category.value, category.label),
    }));
  }, [fetchedCategories]);

  const selectedCategory = useMemo(
    () =>
      categories.find((category) => category.id === selectedCategoryId) ?? categories[0] ?? null,
    [categories, selectedCategoryId]
  );
  const isUploading = uploadMutation.isPending || isNavigationPending;
  const selectionDisabled = isUploading || !capabilitiesReady;
  const canSubmit = Boolean(selectedFile && name.trim() && selectedCategory && !selectionDisabled && categoriesQuery.isSuccess);
  const progress = isUploading ? Math.round(uploadProgress) : 0;
  const uploadedBytes = selectedFile ? Math.round((selectedFile.size * progress) / 100) : 0;
  const handleExit = () => {
    if (isUploading) return;
    router.push("/files");
  };

  const validateFile = useCallback((file: File): string | null => {
    return validateDocumentUploadCandidate(file, filePolicy);
  }, [filePolicy]);

  const handleFile = useCallback(
    (file: File) => {
      if (selectionDisabled) return;
      const error = validateFile(file);
      if (error) {
        setValidationError(error);
        return;
      }

      const nextName = filenameWithoutExtension(file.name);
      const nextCustomer = parseCustomerName(file.name);
      const nextCategory = selectedCategory ?? categories[0];

      setSelectedFile(file);
      setValidationError(null);
      setUploadProgress(0);
      setName(nextName);
      setRelatedCustomer(nextCustomer);
      setDescription("");
      setTags(nextCategory ? inferTags(file.name, nextCategory.label) : []);
    },
    [categories, selectedCategory, validateFile, selectionDisabled]
  );

  const handleFileInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (file) handleFile(file);
    },
    [handleFile]
  );

  const handleRemoveFile = () => {
    setSelectedFile(null);
    setValidationError(null);
    setName("");
    setRelatedCustomer("");
    setDescription("");
    setTags([]);
    setTagInput("");
    setUploadProgress(0);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleTagKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === "Enter" || event.key === ",") && tagInput.trim()) {
      event.preventDefault();
      const nextTag = tagInput.trim().slice(0, MAX_DOCUMENT_TAG_LENGTH);
      setTags((currentTags) => Array.from(new Set([...currentTags, nextTag])).slice(0, MAX_DOCUMENT_TAGS));
      setTagInput("");
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit || !selectedFile || !selectedCategory) return;

    try {
      setUploadProgress(0);
      await uploadMutation.mutateAsync({
        file: selectedFile,
        name: name.trim(),
        description: description.trim() || undefined,
        categoryId: selectedCategory.id,
        tags: Array.from(new Set([...tags, relatedCustomer.trim()].filter(Boolean))).slice(0, MAX_DOCUMENT_TAGS),
        onProgress: setUploadProgress,
        visibilityScope: "branch",
      });
      toast({ description: "문서를 업로드했어요", variant: "success" });
      startNavigation();
      router.push("/files");
    } catch (error) {
      // Shared problem contract resolution — a registered body surfaces its
      // catalog copy; the locally authored fallback covers unverified
      // failures (upload failures are never silently swallowed).
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      toast({
        description: normalized.verified ? normalized.message : "문서를 업로드하지 못했어요",
        variant: "destructive",
      });
    }
  };

  return (
    <section
      data-component="mobile_files-upload_screen_root"
      data-source-component="FileUploadScreen"
      data-slot="files-upload-page-shell"
      className={styles.page}
    >
      <header data-component="mobile_files-upload_screen_root_header" className={styles.detailHeader}>
        <button
          type="button"
          className={styles.detailBack}
          onClick={handleExit}
          disabled={isUploading}
        >
          <ChevronLeft size={22} strokeWidth={2.5} />
          <span>파일</span>
        </button>
        <div data-component="mobile_files-upload_screen_root_header_title" className={styles.detailTitle}>파일 업로드</div>
      </header>

      <main data-component="mobile_files-upload_screen_root_scroll" className={styles.uploadScroll}>
        {validationError && (
          <div data-component="mobile_files-upload_screen_root_scroll_validation-error" className={styles.validationError} role="alert">
            {validationError}
          </div>
        )}

        {capabilitiesQuery.isError ? (
          <QueryErrorState
            dataComponent="mobile_files-upload_screen_root_scroll_capabilities-error"
            size="inline"
            onRetry={() => { void capabilitiesQuery.refetch(); }}
            isRetrying={capabilitiesQuery.isFetching}
          />
        ) : !capabilitiesReady ? (
          <LoadingState
            inline
            size="sm"
            label="업로드 설정 불러오는 중"
            className="sr-only"
            data-component="mobile_files-upload_screen_root_scroll_capabilities-loading"
          />
        ) : null}

        <div
          data-component="mobile_files-upload_screen_root_scroll_dropzone"
          data-slot="dropzone"
          role="button"
          tabIndex={selectionDisabled ? -1 : 0}
          aria-disabled={selectionDisabled}
          className={`${styles.dropzone} ${selectedFile ? styles.hasFile : ""}`}
          onClick={() => { if (!selectionDisabled) fileInputRef.current?.click(); }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              if (!selectionDisabled) fileInputRef.current?.click();
            }
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept={documentUploadAcceptValue(filePolicy)}
            className={styles.fileInput}
            onChange={handleFileInputChange}
            disabled={selectionDisabled}
          />

          {selectedFile ? (
            <>
              <div data-component="mobile_files-upload_screen_root_scroll_dropzone_file-preview" className={styles.filePreview}>
                <div
                  data-component="mobile_files-upload_screen_root_scroll_dropzone_file-preview_icon"
                  className={`${styles.filePreviewIcon} ${selectedFile.type.startsWith("image/") ? styles.imageFile : styles.pdfFile}`}
                >
                  {selectedFile.type.startsWith("image/") ? (
                    <ImageIcon size={24} strokeWidth={2.5} />
                  ) : (
                    <FileText size={24} strokeWidth={2.5} />
                  )}
                </div>
                <div data-component="mobile_files-upload_screen_root_scroll_dropzone_file-preview_info" className={styles.filePreviewInfo}>
                  <div data-component="mobile_files-upload_screen_root_scroll_dropzone_file-preview_info_name" className={styles.filePreviewName}>{selectedFile.name}</div>
                  <div data-component="mobile_files-upload_screen_root_scroll_dropzone_file-preview_info_meta" className={styles.filePreviewMeta}>
                    {fileSizeLabel(selectedFile.size)} · {extensionLabel(selectedFile.name, selectedFile.type)}
                  </div>
                </div>
                <span
                  className={styles.filePreviewRemove}
                  data-slot="file-preview-remove"
                  role="button"
                  tabIndex={0}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleRemoveFile();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      event.stopPropagation();
                      handleRemoveFile();
                    }
                  }}
                  aria-label="선택한 파일 삭제"
                >
                  <X size={14} strokeWidth={2.5} />
                </span>
              </div>
              <div data-component="mobile_files-upload_screen_root_scroll_dropzone_progress" className={styles.uploadProgress} aria-hidden="true">
                <div data-component="mobile_files-upload_screen_root_scroll_dropzone_progress_bar" className={styles.uploadProgressBar} style={{ width: `${progress}%` }} />
              </div>
              <div data-component="mobile_files-upload_screen_root_scroll_dropzone_progress-meta" className={styles.uploadProgressMeta}>
                {uploadMutation.isPending ? (
                  <LoadingState inline size="sm" label="업로드 중" data-component="mobile_files-upload_screen_root_scroll_dropzone_progress-meta_loading" />
                ) : <span>업로드 준비됨</span>}
                <span>
                  {fileSizeCompactLabel(uploadedBytes)} / {fileSizeCompactLabel(selectedFile.size)} · {progress}%
                </span>
              </div>
            </>
          ) : (
            <>
              <div data-component="mobile_files-upload_screen_root_scroll_dropzone_empty-icon" className={styles.dropzoneIcon}>
                <UploadCloud size={22} strokeWidth={2.5} />
              </div>
              <div data-component="mobile_files-upload_screen_root_scroll_dropzone_empty-title" data-slot="dropzone-title" className={styles.dropzoneTitle}>탭하여 파일 업로드</div>
            </>
          )}
        </div>

        <section data-component="mobile_files-upload_screen_root_scroll_category-card" data-slot="form-card" className={styles.formCard}>
          <div data-component="mobile_files-upload_screen_root_scroll_category-card_row" data-slot="form-row" className={styles.formRow}>
            <label id="file-category-label" data-slot="form-label" className={styles.formLabel}>
              카테고리 <span className={styles.required}>*</span>
            </label>
            {/* A fixed-size viewport: the area is the same height while the options load and after,
                whatever the number of options. Rows beyond it scroll inside; no option is dropped. */}
            <div
              data-component="mobile_files-upload_screen_root_scroll_category-card_row_grid"
              data-slot="category-grid"
              role="group"
              aria-labelledby="file-category-label"
              aria-busy={categoriesLoading || undefined}
              data-loading={categoriesLoading ? "" : undefined}
              className={styles.categoryGrid}
            >
              {categoriesLoading ? (
                <>
                  <LoadingState
                    label="카테고리 불러오는 중"
                    className="sr-only"
                    data-component="mobile_files-upload_screen_root_scroll_category-card_row_grid_loading"
                  />
                  {/* One chip row with the real chip frame; only the icon and name wait. Not selectable. */}
                  {[0, 1].map((index) => (
                    <div
                      key={index}
                      data-component="mobile_files-upload_screen_root_scroll_category-card_row_grid_chip-placeholder"
                      data-slot="category-chip-placeholder"
                      aria-hidden="true"
                      className={`${styles.categoryChip} ${styles.categoryChipPending}`}
                    >
                      <span data-slot="category-chip-icon" className={styles.categoryChipIcon}>
                        <Skeleton className="h-full w-full rounded-[8px]" />
                      </span>
                      <Skeleton className={styles.categoryChipLabelPlaceholder} />
                    </div>
                  ))}
                </>
              ) : categoriesQuery.isError ? (
                <QueryErrorState size="inline"
                  dataComponent="mobile_files-upload_screen_root_scroll_category-card_row_grid_error"
                  onRetry={() => { void categoriesQuery.refetch(); }}
                  isRetrying={categoriesQuery.isFetching} />
              ) : categories.map((category) => (
                <button
                  key={category.id}
                  data-component="mobile_files-upload_screen_root_scroll_category-card_row_grid_chip"
                  data-slot="category-chip"
                  aria-pressed={selectedCategory?.id === category.id}
                  title={category.label}
                  type="button"
                  className={`${styles.categoryChip} ${selectedCategory?.id === category.id ? styles.selected : ""}`}
                  onClick={() => {
                    setSelectedCategoryId(category.id);
                    if (selectedFile) {
                      setTags(inferTags(selectedFile.name, category.label));
                    }
                  }}
                >
                  <span data-slot="category-chip-icon" className={`${styles.categoryChipIcon} ${styles[category.kind]}`}>
                    <category.icon size={14} strokeWidth={2.5} aria-hidden="true" />
                  </span>
                  <span data-slot="category-chip-label" className={styles.categoryChipLabel}>{category.label}</span>
                </button>
              ))}
              {categoriesQuery.isSuccess && categories.length === 0 && (
                <div
                  data-component="mobile_files-upload_screen_root_scroll_category-card_row_grid_empty"
                  className={styles.formHelper}
                >
                  업로드하려면 먼저 파일 카테고리를 등록해 주세요.
                </div>
              )}
            </div>
          </div>
        </section>

        <section data-component="mobile_files-upload_screen_root_scroll_metadata-card" data-slot="form-card" className={styles.formCard}>
          <div data-component="mobile_files-upload_screen_root_scroll_metadata-card_customer-row" data-slot="form-row" className={styles.formRow}>
            <label htmlFor="related-customer" data-slot="form-label" className={styles.formLabel}>
              관련 고객
            </label>
            <input
              id="related-customer"
              data-slot="form-input"
              className={`${styles.formInput} ${relatedCustomer ? styles.filled : ""}`}
              value={relatedCustomer}
              maxLength={MAX_DOCUMENT_TAG_LENGTH}
              onChange={(event) => setRelatedCustomer(event.target.value)}
              placeholder="고객 이름 검색 (선택)"
            />
            <div data-component="mobile_files-upload_screen_root_scroll_metadata-card_customer-row_helper" className={styles.formHelper}>고객 이름을 태그로 저장해 파일 검색에 활용합니다.</div>
          </div>
          <div data-component="mobile_files-upload_screen_root_scroll_metadata-card_name-row" data-slot="form-row" className={styles.formRow}>
            <label htmlFor="file-name" data-slot="form-label" className={styles.formLabel}>
              파일명
            </label>
            <input
              id="file-name"
              data-slot="form-input"
              className={`${styles.formInput} ${name ? styles.filled : ""}`}
              value={name}
              maxLength={255}
              onChange={(event) => setName(event.target.value)}
              placeholder="파일명을 입력하세요"
            />
            <div data-component="mobile_files-upload_screen_root_scroll_metadata-card_name-row_helper" className={styles.formHelper}>확장자는 자동으로 추가됩니다.</div>
          </div>
        </section>

        <section data-component="mobile_files-upload_screen_root_scroll_description-card" data-slot="form-card" className={styles.formCard}>
          <div data-component="mobile_files-upload_screen_root_scroll_description-card_row" data-slot="form-row" className={styles.formRow}>
            <label htmlFor="file-description" data-slot="form-label" className={styles.formLabel}>
              설명
            </label>
            <textarea
              id="file-description"
              data-slot="form-textarea" className={styles.formTextarea}
              value={description}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="파일에 대한 간단한 설명 (선택)"
            />
          </div>
        </section>

        <section data-component="mobile_files-upload_screen_root_scroll_tags-card" data-slot="form-card" className={styles.formCard}>
          <div data-component="mobile_files-upload_screen_root_scroll_tags-card_row" data-slot="form-row" className={styles.formRow}>
            <label htmlFor="file-tags" data-slot="form-label" className={styles.formLabel}>
              태그
            </label>
            <div data-component="mobile_files-upload_screen_root_scroll_tags-card_row_input-wrap" data-slot="tag-input-wrap" className={styles.tagInputWrap}>
              {tags.map((tag) => (
                <span key={tag} className={styles.tagChip}>
                  {tag}
                  <button
                    type="button"
                    className={styles.tagChipX}
                    data-slot="tag-chip-x"
                    onClick={() => setTags((currentTags) => currentTags.filter((currentTag) => currentTag !== tag))}
                    aria-label={`${tag} 태그 삭제`}
                  >
                    <X size={10} strokeWidth={2.5} />
                  </button>
                </span>
              ))}
              <input
                id="file-tags"
                data-slot="tag-input"
                className={styles.tagInput}
                value={tagInput}
                maxLength={MAX_DOCUMENT_TAG_LENGTH}
                onChange={(event) => setTagInput(event.target.value)}
                onKeyDown={handleTagKeyDown}
                placeholder="태그 추가..."
              />
            </div>
            <div data-component="mobile_files-upload_screen_root_scroll_tags-card_row_helper" className={styles.formHelper}>엔터 또는 쉼표로 태그를 추가하세요.</div>
          </div>
        </section>
      </main>

      <footer data-component="mobile_files-upload_screen_root_actions" data-slot="upload-actions" className={styles.uploadActions}>
        <Button
          type="button"
          variant="secondary"
          data-component="mobile_files-upload_screen_root_actions_cancel"
          onClick={handleExit}
          disabled={isUploading}
        >
          취소
        </Button>
        <Button
          type="button"
          data-component="mobile_files-upload_screen_root_actions_submit"
          disabled={!canSubmit}
          loading={isUploading}
          loadingLabel="업로드 중"
          onClick={handleSubmit}
        >
          업로드 완료
        </Button>
      </footer>
    </section>
  );
}
