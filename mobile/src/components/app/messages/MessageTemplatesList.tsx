"use client";

import { useMemo, useState, type ComponentProps } from "react";
import { Calendar, Check, CircleCheck, FileText, MessageSquare, Search, Send, ThumbsUp, UserCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { formatMessageDateTimeCompact, normalizeApiError } from "@babyjamjam/shared";

import { LoadingState } from "@/components/app/ui/LoadingState";
import "@/components/app/mobile-redesign/redesign.css";
import { useSystemTemplates } from "@/features/system-templates/hooks";
import { useMessageTemplates } from "@/hooks/use-message-templates";
import { useListInfiniteScroll } from "@/hooks/useListInfiniteScroll";
import {
  ListCard,
  FilterPills,
  ListCountSkeleton,
  ListLoadMoreSentinel,
} from "@/components/app/mobile-redesign/primitives";
import { MessageSectionNav, MessageSectionNavPlaceholder } from "@/components/app/mobile-redesign/MessageSectionNav";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import styles from "@/app/(shell)/messages/templates/page.module.css";

type TemplateKind = "system" | "user";
type TemplateFilter = "전체" | "기본 템플릿" | "지점 템플릿";
type TemplateIconName =
  | "message"
  | "send"
  | "check"
  | "userCheck"
  | "thumbsUp"
  | "checkCircle"
  | "calendar";

interface TemplateRow {
  id: string;
  displayId: string;
  kind: TemplateKind;
  name: string;
  group?: string;
  groupLabel?: string;
  eventLabel: string;
  updatedLabel: string;
  icon: TemplateIconName;
}

const TEMPLATE_FILTERS: TemplateFilter[] = [
  "전체",
  "기본 템플릿",
  "지점 템플릿",
];

const TEMPLATE_ICONS: TemplateIconName[] = [
  "message",
  "send",
  "check",
  "userCheck",
  "thumbsUp",
  "checkCircle",
  "calendar",
];

const getTemplateDestination = (template: TemplateRow): string => {
  if (template.kind === "system") {
    return `/messages/system-templates/${template.displayId}`;
  }

  return `/messages/templates/${encodeURIComponent(template.displayId)}/edit`;
};

const getFilterCount = (
  rows: TemplateRow[],
  filter: TemplateFilter,
): string => {
  if (filter === "전체") return String(rows.length);
  if (filter === "기본 템플릿") return String(rows.filter((row) => row.kind === "system").length);
  return String(rows.filter((row) => row.kind === "user").length);
};

const matchesFilter = (row: TemplateRow, filter: TemplateFilter): boolean => {
  if (filter === "전체") return true;
  if (filter === "기본 템플릿") return row.kind === "system";
  return row.kind === "user";
};

const normalizeSearch = (value: string): string => value.trim().toLocaleLowerCase("ko-KR");

export function MessageTemplatesList() {
  const router = useRouter();
  const [activeFilter, setActiveFilter] = useState<TemplateFilter>("전체");
  const [searchQuery, setSearchQuery] = useState("");

  const {
    data: systemTemplatesResponse,
    isPlaceholderData: isSystemPlaceholder,
    isPaused: isSystemPaused,
    isLoading: isLoadingSystemTemplates,
    isError: isSystemTemplatesError,
    error: systemTemplatesError,
    refetch: refetchSystemTemplates,
    isFetching: isFetchingSystemTemplates,
  } = useSystemTemplates();
  const {
    data: userTemplates,
    isLoading: isLoadingUserTemplates,
    isPaused: isUserPaused,
    isError: isUserTemplatesError,
    error: userTemplatesError,
    refetch: refetchUserTemplates,
    isFetching: isFetchingUserTemplates,
  } = useMessageTemplates();
  const systemTemplates = isSystemPlaceholder ? undefined : systemTemplatesResponse;
  const systemPending = systemTemplates === undefined && (isLoadingSystemTemplates || isSystemPlaceholder || isSystemPaused);
  const userPending = userTemplates === undefined && (isLoadingUserTemplates || isUserPaused);
  const systemNormalizedError = systemTemplatesError
    ? normalizeApiError(systemTemplatesError, { operation: "read", locale: "ko-KR" })
    : null;
  const userNormalizedError = userTemplatesError
    ? normalizeApiError(userTemplatesError, { operation: "read", locale: "ko-KR" })
    : null;
  const showSystem = activeFilter !== "지점 템플릿";
  const showUser = activeFilter !== "기본 템플릿";
  const isLoading = (showSystem && systemPending) || (showUser && userPending);
  const showSystemTemplatesError = showSystem && isSystemTemplatesError && !systemNormalizedError?.suppress;
  const showUserTemplatesError = showUser && isUserTemplatesError && !userNormalizedError?.suppress;

  const rows = useMemo<TemplateRow[]>(() => {
    const systemRows = (systemTemplates || []).map<TemplateRow>((template, index) => ({
      id: `system-${template.templateKey}`,
      displayId: template.templateKey,
      kind: "system",
      name: template.name,
      group: template.group,
      groupLabel: template.groupLabel,
      eventLabel: template.description || "기본 템플릿",
      updatedLabel: formatMessageDateTimeCompact(template.updatedAt),
      icon: TEMPLATE_ICONS[index % TEMPLATE_ICONS.length] ?? "message",
    }));

    const userRows = (userTemplates || []).map<TemplateRow>((template, index) => ({
      id: `user-${template.id}`,
      displayId: template.id,
      kind: "user",
      name: template.name,
      eventLabel: "지점 템플릿",
      updatedLabel: formatMessageDateTimeCompact(template.updatedAt),
      icon: TEMPLATE_ICONS[(index + 4) % TEMPLATE_ICONS.length] ?? "thumbsUp",
    }));

    return [...systemRows, ...userRows];
  }, [systemTemplates, userTemplates]);

  const visibleRows = useMemo(() => {
    const query = normalizeSearch(searchQuery);
    return rows
      .filter((row) => matchesFilter(row, activeFilter))
      .filter((row) => {
        if (!query) return true;
        return `${row.name} ${row.eventLabel}`
          .toLocaleLowerCase("ko-KR")
          .includes(query);
      });
  }, [activeFilter, rows, searchQuery]);

  const systemRowsFull = visibleRows.filter((row) => row.kind === "system");
  const userRowsFull = visibleRows.filter((row) => row.kind === "user");
  const maxFullCount = Math.max(systemRowsFull.length, userRowsFull.length);
  const { visibleCount, isInitialLoad, hasMore, sentinelRef, scrollContainerRef, loadMore } =
    useListInfiniteScroll({
      resetKey: `${activeFilter}::${searchQuery}`,
      totalItems: maxFullCount,
    });
  const systemSections = systemRowsFull.slice(0, visibleCount).reduce<TemplateSection[]>((sections, row) => {
    const title = row.group && row.groupLabel ? row.groupLabel : `기본 템플릿 · ${systemRowsFull.length}개`;
    const last = sections.at(-1);
    if (last?.title === title) last.rows.push(row);
    else sections.push({ title, rows: [row] });
    return sections;
  }, []);
  const userRows = userRowsFull.slice(0, visibleCount);

  const openTemplate = (row: TemplateRow) => router.push(getTemplateDestination(row));

  return (
    <MessageTemplatesFrame
      filters={TEMPLATE_FILTERS.map((filter, index) => {
        const countPending = (filter !== "지점 템플릿" && systemPending) || (filter !== "기본 템플릿" && userPending);
        const countFailed = (filter !== "지점 템플릿" && isSystemTemplatesError && !systemTemplates)
          || (filter !== "기본 템플릿" && isUserTemplatesError && !userTemplates);
        return {
          label: filter,
          count: <TemplateFilterCount index={index} value={countPending ? undefined : countFailed ? "—" : getFilterCount(rows, filter)} />,
        };
      })}
      activeFilter={activeFilter}
      onFilterChange={(filter) => setActiveFilter(filter as TemplateFilter)}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      scrollRef={scrollContainerRef}
      loadMore={isInitialLoad && hasMore}
      onLoadMore={loadMore}
    >
      {isLoading ? (
        <LoadingState label="템플릿을 불러오고 있습니다" data-component={`${BODY_BASE}_loading`} className="sr-only" />
      ) : null}
      {showSystemTemplatesError ? (
        <TemplateReadError dataComponent={`${BODY_BASE}_system-read-error`} title="기본 템플릿을 새로 불러오지 못했어요" description={systemNormalizedError?.message} retry={refetchSystemTemplates} isRetrying={isFetchingSystemTemplates} />
      ) : null}
      {showSystem ? (
        <TemplateSections
          dataComponent={`${BODY_BASE}_system-sections`}
          sections={systemPending ? [pendingSection("기본 템플릿")] : systemSections}
          onOpen={openTemplate}
        />
      ) : null}
      {showUserTemplatesError ? (
        <TemplateReadError dataComponent={`${BODY_BASE}_user-read-error`} title="지점 템플릿을 새로 불러오지 못했어요" description={userNormalizedError?.message} retry={refetchUserTemplates} isRetrying={isFetchingUserTemplates} />
      ) : null}
      {showUser ? (
        <TemplateSections
          dataComponent={`${BODY_BASE}_user-sections`}
          sections={userPending ? [pendingSection("지점 템플릿")] : userRows.length ? [{ title: `지점 템플릿 · ${userRowsFull.length}개`, rows: userRows }] : []}
          onOpen={openTemplate}
        />
      ) : null}
      {!isLoading && !showSystemTemplatesError && !showUserTemplatesError && visibleRows.length === 0 ? (
        <div className="detail-empty-state" data-slot="detail-empty-state" data-component={`${BODY_BASE}_empty`}>
          {searchQuery.trim() ? "조건에 맞는 템플릿이 없습니다." : "등록된 템플릿이 없습니다."}
        </div>
      ) : null}
      {!isInitialLoad && hasMore ? (
        <ListLoadMoreSentinel data-component={`${BODY_BASE}_sentinel`} sentinelRef={sentinelRef} />
      ) : null}
    </MessageTemplatesFrame>
  );
}

const PAGE_BASE = "mobile_messages_templates_page";
const CONTENT_BASE = `${PAGE_BASE}_content`;
const CARD_BASE = `${CONTENT_BASE}_list-card`;
const BODY_BASE = `${CARD_BASE}_body`;
const ROW_ICONS = { message: MessageSquare, send: Send, check: Check, userCheck: UserCheck, thumbsUp: ThumbsUp, checkCircle: CircleCheck, calendar: Calendar };

interface TemplateSection {
  title: string;
  rows: (TemplateRow | null)[];
}

function pendingSection(title: string): TemplateSection {
  return { title, rows: Array.from({ length: 6 }, () => null) };
}

function TemplateFilterCount({ index, value }: { index: number; value?: string }) {
  const base = `${CARD_BASE}_filters_pill_count-${index + 1}`;
  return (
    <span className={styles.templateCount} data-component={base} data-slot="template-count">
      {value ?? <ListCountSkeleton data-component={`${base}_loading`} />}
    </span>
  );
}

export function MessageTemplatesPending() {
  return (
    <MessageTemplatesFrame
      permissionPending
      onLoadMore={() => undefined}
      filters={TEMPLATE_FILTERS.map((label, index) => ({
        label,
        count: <TemplateFilterCount index={index} />,
      }))}
    >
      <LoadingState label="메시지 발송 권한 확인 중" data-component={`${BODY_BASE}_permission-status`} className="sr-only" />
      <TemplateSections dataComponent={`${BODY_BASE}_system-sections`} sections={[pendingSection("기본 템플릿")]} />
      <TemplateSections dataComponent={`${BODY_BASE}_user-sections`} sections={[pendingSection("지점 템플릿")]} />
    </MessageTemplatesFrame>
  );
}

function MessageTemplatesFrame({
  permissionPending = false,
  searchQuery = "",
  onSearchChange,
  filters,
  activeFilter = "전체",
  onFilterChange,
  scrollRef,
  loadMore = false,
  onLoadMore,
  children,
}: Pick<ComponentProps<typeof ListCard>, "filters" | "activeFilter" | "onFilterChange" | "scrollRef" | "loadMore" | "onLoadMore" | "children"> & {
  permissionPending?: boolean;
  searchQuery?: string;
  onSearchChange?: (search: string) => void;
}) {
  return (
    <section data-component={PAGE_BASE} data-slot="messages-page" data-source-component="MessageTemplatesFrame" data-page="messages-templates" className="messages-page">
      <div className="shell-content flex-col gap-[calc(8px*var(--glint-ui-scale,1))]" data-component={CONTENT_BASE} data-slot="messages-content">
        {permissionPending ? (
          <MessageSectionNavPlaceholder data-component={`${CONTENT_BASE}_section-nav`} activeId="templates" />
        ) : (
          <MessageSectionNav data-component={`${CONTENT_BASE}_section-nav`} activeId="templates" />
        )}
        <ListCard
          data-component={CARD_BASE}
          title="템플릿 관리"
          actionLabel="+ 새 템플릿"
          actionHref={permissionPending ? undefined : "/messages/templates/new"}
          actionDisabled={permissionPending}
          filters={permissionPending ? [] : filters}
          activeFilter={activeFilter}
          onFilterChange={onFilterChange}
          beforeFilters={(
            <>
              <label className={`search-bar ${styles.searchBar}`} data-component={`${CARD_BASE}_search`} data-slot="search-bar">
                <Search size={14} aria-hidden="true" />
                <Input
                  data-component={`${CARD_BASE}_search_input`}
                  type="text"
                  value={searchQuery}
                  disabled={permissionPending}
                  placeholder="템플릿명, 이벤트 검색"
                  aria-label="템플릿명, 이벤트 검색"
                  onChange={(event) => onSearchChange?.(event.target.value)}
                />
              </label>
              {permissionPending ? (
                <div inert aria-hidden="true" className="contents">
                  <FilterPills data-component={`${CARD_BASE}_filters`} items={filters} activeLabel={activeFilter} />
                </div>
              ) : null}
            </>
          )}
          scrollRef={scrollRef}
          loadMore={loadMore}
          onLoadMore={onLoadMore}
        >
          {children}
        </ListCard>
      </div>
    </section>
  );
}

function TemplateSections({ dataComponent, sections, onOpen }: {
  dataComponent: string;
  sections: TemplateSection[];
  onOpen?: (row: TemplateRow) => void;
}) {
  return sections.map((section, index) => {
    const base = `${dataComponent}_section-${index + 1}`;
    return (
      <section key={index} className="section-block" data-component={base} data-slot="section-block">
        <h3 className="section-header" data-component={`${base}_header`} data-slot="section-header">{section.title}</h3>
        {section.rows.map((row, rowIndex) => (
          <TemplateListRow key={rowIndex} dataComponent={`${base}_row-${rowIndex + 1}`} row={row} onOpen={onOpen} />
        ))}
      </section>
    );
  });
}

function TemplateListRow({ dataComponent, row, onOpen }: {
  dataComponent: string;
  row: TemplateRow | null;
  onOpen?: (row: TemplateRow) => void;
}) {
  const Icon = row ? ROW_ICONS[row.icon] : FileText;
  return (
    <div
      className={`list-item ${styles.listItem}`}
      data-component={dataComponent}
      data-slot="list-item"
      role={row ? "button" : undefined}
      aria-hidden={row ? undefined : true}
      tabIndex={row ? 0 : undefined}
      onClick={row ? () => onOpen?.(row) : undefined}
      onKeyDown={row ? (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen?.(row);
        }
      } : undefined}
    >
      <div className={styles.templateIcon} data-component={`${dataComponent}_icon`} data-slot="template-icon">
        <Icon size={18} aria-hidden="true" />
      </div>
      <div className="list-info" data-component={`${dataComponent}_info`} data-slot="list-info">
        <div className="list-name" data-component={`${dataComponent}_info_name`} data-slot="list-name">
          {row ? (
            <span className="min-w-0">{row.name}</span>
          ) : (
            <Skeleton className="h-[0.8em] w-24 self-center" data-component={`${dataComponent}_info_name_loading`} />
          )}
          <span className={styles.channel} data-component={`${dataComponent}_info_name_channel`} data-slot="channel">SMS</span>
        </div>
        <div className={styles.templateMeta} data-component={`${dataComponent}_info_meta`} data-slot="template-meta">
          {row ? (
            <>{row.eventLabel} · {row.updatedLabel}</>
          ) : (
            <div
              className={styles.templateMetaSkeleton}
              data-component={`${dataComponent}_info_meta_loading`}
              data-slot="template-meta-skeleton"
            >
              <Skeleton className="h-[0.65em] w-32 max-w-full" data-component={`${dataComponent}_info_meta_loading_line-1`} />
              <Skeleton className="h-[0.65em] w-20 max-w-full" data-component={`${dataComponent}_info_meta_loading_line-2`} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TemplateReadError({ dataComponent, title, description, retry, isRetrying }: {
  dataComponent: string;
  title: string;
  description?: string;
  retry: () => unknown;
  isRetrying: boolean;
}) {
  return (
    <Alert variant="warning" role="status" data-component={dataComponent}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{description}</p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void retry()} loading={isRetrying}>
          다시 시도
        </Button>
      </AlertDescription>
    </Alert>
  );
}
