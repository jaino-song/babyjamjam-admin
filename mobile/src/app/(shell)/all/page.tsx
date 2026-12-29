"use client";

import { useMemo } from "react";
import { normalizeApiError } from "@babyjamjam/shared";
import {
  BarChart3,
  Bell,
  Bot,
  Calculator,
  Calendar,
  CalendarDays,
  FileText,
  MessageCircle,
  MessageSquareText,
  Send,
  Shield,
  UserCheck,
  Users,
} from "lucide-react";

import { useAllClients } from "@/hooks/useClients";
import { useEmployees } from "@/hooks/useEmployees";
import { useMessageTemplates } from "@/hooks/use-message-templates";
import { usePushNotification } from "@/hooks/usePushNotification";
import { useConsultationInquiries } from "@/hooks/use-consultation-inquiries";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { AllSettingsRedesign } from "@/components/app/mobile-redesign/AllSettingsRedesign";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { MobileMenuGroupItems } from "@/components/app/mobile-redesign/primitives";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import { useInitialUser } from "@/providers/UserProvider";

/** Canonical data-component base for the /all route. */
const ALL_PAGE_BASE = "mobile_all_page";

function safeArrayPayload<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === "object") {
    const data = (payload as Record<string, unknown>).data;
    if (Array.isArray(data)) return data as T[];
    const items = (payload as Record<string, unknown>).items;
    if (Array.isArray(items)) return items as T[];
  }
  return [];
}

export default function AllMenuPage() {
  const authUserQuery = useGetAuthUser();
  const initialUser = authUserQuery.data;
  const shellUser = useInitialUser();
  const accessPending = authUserQuery.isPending || authUserQuery.isLoading || authUserQuery.isFetching;
  const accessUnavailable = accessPending || authUserQuery.isError;
  const isOwner = !accessUnavailable && initialUser?.role === "owner";
  // Cached and shell roles can reserve space while access is unavailable.
  const reserveOwnerRows = accessUnavailable
    && (initialUser === undefined ? shellUser : initialUser)?.role === "owner";
  const canManageBranchFeatures = canManageBranchFromAuthQuery(authUserQuery);
  const clientsQuery = useAllClients();
  const employeesQuery = useEmployees();
  const messageTemplatesQuery = useMessageTemplates();
  const pushNotification = usePushNotification();
  const unreadCountQuery = useConsultationInquiries({ page: 1, limit: 1, readState: "unread" });

  const clients = safeArrayPayload(clientsQuery.data);
  const employees = safeArrayPayload(employeesQuery.data);
  const messageTemplates = safeArrayPayload(messageTemplatesQuery.data);
  const unreadConsultationCount = unreadCountQuery.data?.total;
  // A load paused offline has no data and is not "loading" to react-query, but it is no more a known
  // zero than a running one: both read as loading until a load has actually succeeded.
  const isClientsInitialLoading = (clientsQuery.isLoading || clientsQuery.isPaused) && clientsQuery.data === undefined;
  // No employee value to show: nothing is cached (loading, failed, or a retry paused offline).
  // Judged from the data alone, so an unknown count is never printed as "0명".
  const isEmployeesValueUnavailable = employeesQuery.data === undefined;
  const isMessageTemplatesInitialLoading = (messageTemplatesQuery.isLoading || messageTemplatesQuery.isPaused) && messageTemplatesQuery.data === undefined;
  const isUnreadInitialLoading = unreadCountQuery.isLoading && unreadCountQuery.data === undefined;
  const employeesNormalizedError = employeesQuery.error
    ? normalizeApiError(employeesQuery.error, { operation: "read", locale: "ko-KR" })
    : null;
  const clientsNormalizedError = clientsQuery.error
    ? normalizeApiError(clientsQuery.error, { operation: "read", locale: "ko-KR" })
    : null;
  const messageTemplatesNormalizedError = messageTemplatesQuery.error
    ? normalizeApiError(messageTemplatesQuery.error, { operation: "read", locale: "ko-KR" })
    : null;
  const unreadNormalizedError = unreadCountQuery.error
    ? normalizeApiError(unreadCountQuery.error, { operation: "read", locale: "ko-KR" })
    : null;
  // Unlike the other counts, a suppressed (canceled) read still shows the alert: with no cached
  // value the count would otherwise sit on a skeleton forever with nothing to retry.
  const showEmployeesError = employeesQuery.isError;
  const showClientsError = clientsQuery.isError && Boolean(clientsNormalizedError) && !clientsNormalizedError?.suppress;
  const showMessageTemplatesError = messageTemplatesQuery.isError && Boolean(messageTemplatesNormalizedError) && !messageTemplatesNormalizedError?.suppress;
  const showUnreadError = unreadCountQuery.isError && Boolean(unreadNormalizedError) && !unreadNormalizedError?.suppress;
  const isClientsValueUnavailable = isClientsInitialLoading || (showClientsError && clientsQuery.data === undefined);
  const isMessageTemplatesValueUnavailable = isMessageTemplatesInitialLoading || (showMessageTemplatesError && messageTemplatesQuery.data === undefined);

  const menuGroups = useMemo<MobileMenuGroupItems[]>(() => {
    return [
      { title: "메인", rows: [{ label: "에이전트", href: "/agent", icon: Bot, tone: "primary" }] },
      {
        title: "지점 관리",
        rows: [
          {
            label: "상담",
            href: "/consultations",
            icon: MessageCircle,
            tone: "burgundy",
            badgeLoading: isUnreadInitialLoading,
            badgeSkeletonWidth: "18px",
            ...(unreadConsultationCount !== undefined && unreadConsultationCount > 0 ? { badge: String(unreadConsultationCount) } : {}),
          },
          {
            label: "고객",
            href: "/clients",
            icon: Users,
            tone: "primary",
            value: isClientsValueUnavailable ? undefined : `${clients.length}명`,
            valueLoading: isClientsValueUnavailable,
            valueSkeletonWidth: "28px",
          },
          {
            label: "제공인력",
            href: "/employees",
            icon: UserCheck,
            tone: "purple",
            value: isEmployeesValueUnavailable ? undefined : `${employees.length}명`,
            valueLoading: isEmployeesValueUnavailable,
            valueSkeletonWidth: "28px",
          },
          {
            label: "전자문서",
            href: "/contracts",
            icon: FileText,
            tone: "green",
          },
          {
            label: "일정 캘린더",
            href: "/employees/schedule",
            icon: Calendar,
            tone: "orange",
            disabled: true,
            statusLabel: "출시 예정",
          },
          {
            label: "통계 보고서",
            href: "/stats",
            icon: BarChart3,
            tone: "green",
          },
        ],
      },
      {
        title: "서비스 관리",
        rows: [
          { label: "가격표", href: "/prices", icon: Calculator, tone: "orange" },
          {
            label: "메시지",
            href: "/messages",
            icon: MessageSquareText,
            tone: "primary",
            value: isMessageTemplatesValueUnavailable ? undefined : `${messageTemplates.length}건`,
            valueLoading: isMessageTemplatesValueUnavailable,
            valueSkeletonWidth: "32px",
          },
          accessUnavailable
            ? { placeholder: "automation" }
            : canManageBranchFeatures
            ? { label: "발송 자동화", href: "/messages/automation", icon: Send, tone: "gold" as const }
            : {
                label: "발송 자동화",
                href: "/messages/automation",
                icon: Send,
                tone: "gold" as const,
                disabled: true,
                statusLabel: "권한 필요",
              },
        ],
      },
      {
        title: "설정",
        rows: [
          accessUnavailable
            ? { placeholder: "restricted-setting" }
            : canManageBranchFeatures
            ? { label: "공휴일", href: "/holidays", icon: CalendarDays, tone: "burgundy" }
            : {
                label: "관리자 전용 설정",
                href: "",
                icon: Shield,
                tone: "muted",
                statusLabel: "권한 필요",
              },
          {
            label: "알림 설정",
            href: "/notification",
            icon: Bell,
            tone: "muted",
            value: pushNotification.isLoading ? undefined : pushNotification.isSubscribed ? "활성" : "비활성",
            valueLoading: pushNotification.isLoading,
            valueSkeletonWidth: "38px",
          },
          ...(isOwner
            ? [
                {
                  label: "오너 관리자",
                  href: "/system-admin",
                  icon: UserCheck,
                  tone: "purple" as const,
                },
                {
                  label: "홈페이지 관리",
                  href: "/website-admin",
                  icon: FileText,
                  tone: "green" as const,
                },
              ]
            : reserveOwnerRows
            ? [{ placeholder: "additional-setting-one" }, { placeholder: "additional-setting-two" }]
            : []),
        ],
      },
    ];
  }, [
    clients.length,
    employees.length,
    messageTemplates.length,
    unreadConsultationCount,
    isEmployeesValueUnavailable,
    isClientsValueUnavailable,
    isMessageTemplatesValueUnavailable,
    isUnreadInitialLoading,
    pushNotification.isLoading,
    pushNotification.isSubscribed,
    isOwner,
    reserveOwnerRows,
    accessUnavailable,
    canManageBranchFeatures,
  ]);

  return (
    <div data-component={ALL_PAGE_BASE} data-slot="all-page" className="md:hidden">
      {showClientsError ? (
        <div className="space-y-3 px-4 pt-4">
          <Alert
            variant="warning"
            role="status"
            aria-live="polite"
            data-component="mobile_all_page_clients-read-error"
          >
            <AlertTitle>고객 수를 새로 불러오지 못했어요</AlertTitle>
            <AlertDescription>
              <p>{clientsNormalizedError?.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => void clientsQuery.refetch()}
                disabled={clientsQuery.isFetching}
              >
                다시 시도
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {showEmployeesError ? (
        <div className="space-y-3 px-4 pt-4">
          <Alert
            variant="warning"
            role="status"
            aria-live="polite"
            data-component="mobile_all_page_employees-read-error"
          >
            <AlertTitle>제공인력 수를 새로 불러오지 못했어요</AlertTitle>
            <AlertDescription>
              <p>{employeesNormalizedError?.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => void employeesQuery.refetch()}
                disabled={employeesQuery.isFetching}
              >
                다시 시도
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {showMessageTemplatesError ? (
        <div className="space-y-3 px-4 pt-4">
          <Alert
            variant="warning"
            role="status"
            aria-live="polite"
            data-component="mobile_all_page_message-templates-read-error"
          >
            <AlertTitle>메시지 템플릿 수를 새로 불러오지 못했어요</AlertTitle>
            <AlertDescription>
              <p>{messageTemplatesNormalizedError?.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => void messageTemplatesQuery.refetch()}
                disabled={messageTemplatesQuery.isFetching}
              >
                다시 시도
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {showUnreadError ? (
        <div className="space-y-3 px-4 pt-4">
          <Alert
            variant="warning"
            role="status"
            aria-live="polite"
            data-component="mobile_all_page_unread-count-read-error"
          >
            <AlertTitle>읽지 않은 상담 수를 불러오지 못했어요</AlertTitle>
            <AlertDescription>
              <p>{unreadNormalizedError?.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => void unreadCountQuery.refetch()}
                disabled={unreadCountQuery.isFetching}
              >
                다시 시도
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {authUserQuery.isError ? (
        <QueryErrorState
          dataComponent={`${ALL_PAGE_BASE}_access-error`}
          size="inline"
          title="메뉴 접근 권한을 확인하지 못했습니다"
          isRetrying={authUserQuery.isFetching}
          onRetry={() => void authUserQuery.refetch()}
        />
      ) : null}
      <AllSettingsRedesign
        menuGroups={menuGroups}
        ownerAccess={isOwner ? "allowed" : reserveOwnerRows ? "unavailable" : "denied"}
      />
    </div>
  );
}
