"use client";


import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Mail, Send } from "lucide-react";
import { normalizeApiError } from "@babyjamjam/shared";

import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Switch } from "@/components/ui/switch";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { usePushNotification } from "@/hooks/usePushNotification";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api/client";
import { settingsApi } from "@/services/api";
import {
  NOTIFICATION_EMAIL_ENABLED,
  PWA_NOTIFICATIONS_ENABLED,
} from "@/lib/notification-config";
import "@/components/app/mobile-redesign/redesign.css";

import { NotificationSettingsRow } from "./_components/notification-settings-row";
import { NotificationTestSendButton } from "./_components/notification-test-send-button";

/** Canonical data-component base for the /notification settings route. */
const NOTIFICATION_SETTINGS_BASE = "mobile_notification_settings";
const NOTIFICATION_SETTINGS_SCROLL = `${NOTIFICATION_SETTINGS_BASE}_content_card_scroll`;
const NOTIFICATION_SETTINGS_CHANNEL_SECTION = `${NOTIFICATION_SETTINGS_SCROLL}_channel-section`;
const NOTIFICATION_SETTINGS_ADMIN_SECTION = `${NOTIFICATION_SETTINGS_SCROLL}_admin-section`;

const NOTIFICATION_ROUTE_BODY_CLASS = "mobile-all-route";

interface BroadcastResult {
  sent: number;
  failed: number;
}

export default function NotificationPage() {
  const [isAppNotificationUpdating, setIsAppNotificationUpdating] = useState(false);

  const { toast } = useToast();
  const { data: user } = useGetAuthUser();
  const queryClient = useQueryClient();
  const {
    isSupported: isAppNotificationSupported,
    isSubscribed: isAppNotificationEnabled,
    permission: appNotificationPermission,
    isLoading: isAppNotificationLoading,
    error: appNotificationError,
    subscribe: subscribeAppNotifications,
    unsubscribe: unsubscribeAppNotifications,
    statusCheck: appNotificationStatusCheck = "ready",
    retryStatusCheck: retryAppNotificationStatusCheck,
    vapidKeyStatus = "ready",
    isVapidKeyRetrying = false,
    retryVapidKey,
  } = usePushNotification();
  // Support and subscription are unknown until the browser probe settles: wait, don't guess.
  const isAppNotificationStatusPending = PWA_NOTIFICATIONS_ENABLED && appNotificationStatusCheck === "pending";
  const isAppNotificationStatusFailed = PWA_NOTIFICATIONS_ENABLED && appNotificationStatusCheck === "failed";
  // Enabling needs the VAPID key; turning an existing subscription off never does.
  const isAppNotificationKeyBlocking =
    PWA_NOTIFICATIONS_ENABLED
    && isAppNotificationSupported
    && !isAppNotificationEnabled
    && appNotificationPermission !== "denied"
    && vapidKeyStatus !== "ready";
  const isAppNotificationKeyFailed = isAppNotificationKeyBlocking && vapidKeyStatus === "failed";
  const isOwner = user?.role === "owner";
  const accountEmail = user?.email?.trim() ?? "";
  const emailNotificationUserId = user?.id ?? "";
  const notificationPreferencesQueryKey = [
    "settings",
    "notification-preferences",
    emailNotificationUserId,
  ] as const;
  const notificationPreferencesQuery = useQuery({
    queryKey: notificationPreferencesQueryKey,
    queryFn: settingsApi.getNotificationPreferences,
    enabled: Boolean(emailNotificationUserId),
  });
  const updateNotificationPreferencesMutation = useMutation({
    mutationFn: settingsApi.updateNotificationPreferences,
    onSuccess: (data) => {
      queryClient.setQueryData(notificationPreferencesQueryKey, data);
    },
    onError: () => {
      // Locally authored copy — the toast primitive no longer re-runs the
      // legacy string adapter over it.
      toast({
        title: "이메일 알림 설정을 저장하지 못했어요",
        description: "이전 설정을 유지해요",
        variant: "destructive",
      });
    },
  });
  const appNotificationDisabled =
    isAppNotificationLoading
    || isAppNotificationStatusPending
    || isAppNotificationStatusFailed
    || isAppNotificationUpdating
    || isAppNotificationKeyBlocking
    || !PWA_NOTIFICATIONS_ENABLED
    || !isAppNotificationSupported
    || appNotificationPermission === "denied";
  const appNotificationDescription = !PWA_NOTIFICATIONS_ENABLED
    ? "앱 알림은 현재 비활성화되어 있습니다."
    : !isAppNotificationSupported
    ? "이 브라우저는 앱 알림을 지원하지 않아요."
    : appNotificationPermission === "denied"
      ? "브라우저에서 알림 권한이 차단되어 있습니다."
      : isAppNotificationEnabled
        ? "앱에서 중요한 업무 알림을 받고 있습니다."
        : "앱에서 중요한 업무 알림을 받지 않아요.";
  const hasEmailPreference = notificationPreferencesQuery.data !== undefined;
  const isEmailPreferenceLoadFailed = notificationPreferencesQuery.isError;
  const emailNotificationBaseDescription = !NOTIFICATION_EMAIL_ENABLED
    ? "이메일 알림은 현재 비활성화되어 있습니다."
    : !accountEmail
      ? <LoadingState inline size="sm" label="현재 계정 이메일을 불러오는 중입니다" data-component={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_email-row_info_meta_loading`} />
      // Re-fetching the same account's saved preference keeps the description it already has;
      // only a preference that has never loaded waits with the spinner.
      : notificationPreferencesQuery.isFetching && !hasEmailPreference
        ? <LoadingState inline size="sm" label="이메일 알림 설정을 불러오는 중입니다" data-component={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_email-row_info_meta_loading`} />
        : updateNotificationPreferencesMutation.isError
          ? "이메일 알림 설정을 저장하지 못했어요. 이전 설정을 유지해요."
          : `${accountEmail}로 주요 알림을 받습니다.`;
  const emailNotificationDescription =
    NOTIFICATION_EMAIL_ENABLED && accountEmail && isEmailPreferenceLoadFailed ? (
      <>
        <QueryErrorState
          dataComponent={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_email-row_load-error`}
          size="inline"
          title={
            hasEmailPreference
              ? "최신 정보를 불러오지 못했습니다"
              : "이메일 알림 설정을 불러오지 못했습니다"
          }
          onRetry={() => void notificationPreferencesQuery.refetch()}
          isRetrying={notificationPreferencesQuery.isFetching}
        />
        {hasEmailPreference ? emailNotificationBaseDescription : null}
      </>
    ) : (
      emailNotificationBaseDescription
    );

  const testNotificationMutation = useMutation({
    mutationFn: async () => {
      const { data } = await api.post<BroadcastResult>("/notifications/test-broadcast");
      return data;
    },
    onSuccess: (data) => {
      toast({
        variant: "success",
        title: "테스트 알림을 보냈어요",
        description: `성공 ${data.sent}건 · 실패 ${data.failed}건`,
      });
    },
    onError: (error) => {
      // Shared problem contract resolution — a registered code drives the
      // surfaced message; the local fallback covers unverified failures.
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      toast({
        title: "테스트 알림을 보내지 못했어요",
        description: normalized.verified ? normalized.message : "잠시 후 다시 시도해 주세요",
        variant: "destructive",
      });
    },
  });

  const handleAppNotificationChange = async (checked: boolean) => {
    setIsAppNotificationUpdating(true);
    const success = checked
      ? await subscribeAppNotifications()
      : await unsubscribeAppNotifications();
    setIsAppNotificationUpdating(false);

    if (!success) {
      // Locally authored copy from the push-notification hook's own failure
      // states — no upstream internals.
      toast({
        title: "앱 알림 설정을 바꾸지 못했어요",
        description: checked
          ? "앱 알림을 켜지 못했어요. 브라우저 알림 권한을 확인해 주세요"
          : "앱 알림을 끄지 못했어요. 잠시 후 다시 시도해 주세요",
        variant: "destructive",
      });
    }
  };

  const handleEmailNotificationChange = (checked: boolean) => {
    updateNotificationPreferencesMutation.mutate(checked);
  };

  useEffect(() => {
    document.body.classList.add(NOTIFICATION_ROUTE_BODY_CLASS);

    return () => {
      document.body.classList.remove(NOTIFICATION_ROUTE_BODY_CLASS);
    };
  }, []);

  return (
    <section
      data-component={NOTIFICATION_SETTINGS_BASE}
      data-slot="notification-settings-page"
      className="messages-page notification-settings-page"
    >
      <div
        className="shell-content"
        data-component={`${NOTIFICATION_SETTINGS_BASE}_content`}
        data-slot="notification-settings-content"
      >
        <div
          className="list-card notification-settings-card"
          data-component={`${NOTIFICATION_SETTINGS_BASE}_content_card`}
          data-slot="notification-settings-card"
        >
          <div className="list-title" data-component={`${NOTIFICATION_SETTINGS_BASE}_content_card_title`}>
            <span className="list-title-text">알림 설정</span>
          </div>

          <div className="list-card-scroll" data-component={NOTIFICATION_SETTINGS_SCROLL}>
            <div className="section-block" data-component={NOTIFICATION_SETTINGS_CHANNEL_SECTION}>
              <div className="section-header" data-component={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_header`}>
                수신 채널
              </div>

              <NotificationSettingsRow
                dataComponent={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_app-row`}
                label="앱 알림"
                icon={BellRing}
                tone={isAppNotificationEnabled && !isAppNotificationStatusPending && !isAppNotificationStatusFailed ? "primary" : "muted"}
                isDescriptionPending={isAppNotificationStatusPending}
                isControlPending={isAppNotificationStatusPending}
                pendingControlLabel="앱 알림 상태를 불러오는 중"
                isControlUnavailable={isAppNotificationStatusFailed}
                unavailableControlLabel="앱 알림 상태를 확인할 수 없음"
                description={isAppNotificationStatusFailed ? (
                  <QueryErrorState
                    dataComponent={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_app-row_load-error`}
                    size="inline"
                    title="앱 알림 상태를 확인하지 못했어요"
                    onRetry={() => retryAppNotificationStatusCheck?.()}
                  />
                ) : (
                  <>
                    {isAppNotificationKeyFailed ? (
                      <QueryErrorState
                        dataComponent={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_app-row_info_meta_key-error`}
                        size="inline"
                        title="앱 알림 설정 정보를 불러오지 못했어요"
                        onRetry={() => retryVapidKey?.()}
                        isRetrying={isVapidKeyRetrying}
                      />
                    ) : (
                      appNotificationDescription
                    )}
                    {appNotificationError ? (
                      <span className="notification-row-error">{appNotificationError}</span>
                    ) : null}
                  </>
                )}
                rightContent={(
                  <label className="flex h-[44px] w-[44px] cursor-pointer items-center justify-center" htmlFor="notif-app">
                    <Switch
                      id="notif-app"
                      checked={isAppNotificationEnabled}
                      onCheckedChange={handleAppNotificationChange}
                      disabled={appNotificationDisabled}
                      aria-label="앱 알림 설정"
                    />
                  </label>
                )}
              />

              <NotificationSettingsRow
                dataComponent={`${NOTIFICATION_SETTINGS_CHANNEL_SECTION}_email-row`}
                label="이메일 알림"
                icon={Mail}
                tone="orange"
                description={emailNotificationDescription}
                rightContent={(
                  <label className="flex h-[44px] w-[44px] cursor-pointer items-center justify-center" htmlFor="notif-email">
                    <Switch
                      id="notif-email"
                      checked={
                        NOTIFICATION_EMAIL_ENABLED
                        && Boolean(accountEmail)
                        && notificationPreferencesQuery.data?.emailNotificationsEnabled === true
                      }
                      onCheckedChange={handleEmailNotificationChange}
                      disabled={
                        !NOTIFICATION_EMAIL_ENABLED
                        || !accountEmail
                        || !emailNotificationUserId
                        || notificationPreferencesQuery.isFetching
                        || !hasEmailPreference
                        || (isEmailPreferenceLoadFailed && !hasEmailPreference)
                        || updateNotificationPreferencesMutation.isPending
                      }
                      aria-label="이메일 알림 설정"
                    />
                  </label>
                )}
              />
            </div>

            {isOwner ? (
              <div className="section-block" data-component={NOTIFICATION_SETTINGS_ADMIN_SECTION}>
                <div className="section-header" data-component={`${NOTIFICATION_SETTINGS_ADMIN_SECTION}_header`}>
                  관리자
                </div>

                <NotificationSettingsRow
                  dataComponent={`${NOTIFICATION_SETTINGS_ADMIN_SECTION}_test-row`}
                  label="테스트 알림"
                  icon={Send}
                  tone="primary"
                  description="모든 구독된 디바이스에 테스트 알림을 전송합니다."
                  rightContent={(
                    <NotificationTestSendButton
                      dataComponent={`${NOTIFICATION_SETTINGS_ADMIN_SECTION}_test-row_control_send-button`}
                      isPending={testNotificationMutation.isPending}
                      onSend={() => testNotificationMutation.mutate()}
                    />
                  )}
                />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
