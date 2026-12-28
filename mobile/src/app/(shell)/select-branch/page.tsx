"use client";


import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Check } from "lucide-react";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";

import { LoadingState } from "@/components/app/ui/LoadingState";
import { Button, ButtonLoadingContent } from "@/components/ui/button";
import { useInitialUser } from "@/providers/UserProvider";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { resetAuthorityState } from "@/lib/auth/authority-state";
import { getCurrentPushEndpoint } from "@/lib/notifications/push-endpoint";
import { logout } from "@/app/(shell)/logout/actions";
import { getUserBranches, setCurrentBranch } from "./actions";
import "@/components/app/mobile-redesign/redesign.css";

interface Branch {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  role: string;
}

const BRANCH_ICON_COLORS = [
  "hsl(var(--v3-primary))",
  "hsl(267, 50%, 46%)",
  "hsl(var(--v3-orange))",
  "hsl(var(--v3-green))",
  "hsl(var(--v3-burgundy))",
];

/** Canonical data-component base for the /select-branch route. */
const SELECT_BRANCH_BASE = "mobile_select-branch_page";
const SELECT_BRANCH_ROW = `${SELECT_BRANCH_BASE}_list_row`;

export default function SelectBranchPage() {
  const router = useRouter();
  const locale = useLocale();
  const user = useInitialUser();
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const isPageBusy = submitting || loggingOut;

  const confirmSelectBranch = useCallback(async (branchId: string): Promise<boolean> => {
    setSubmitting(true);
    try {
      await resetAuthorityState();
      const result = await setCurrentBranch(branchId);
      if (!result.success) {
        // Server action already normalizes the failure through the problem
        // contract; render its copy verbatim.
        setError(result.error || "지점 선택에 실패했어요.");
        setSubmitting(false);
        return false;
      }

      // The branch switch changes the server-rendered identity (UserProvider /
      // header branch name) as well as every branch-scoped query. A soft
      // navigation within the shared (shell) layout would re-render neither,
      // so reload the document instead.
      window.location.replace("/dashboard");
      return true;
    } catch (err) {
      console.error("[Select Branch] Error selecting branch:", summarizeErrorForLog(err));
      // Shared problem contract resolution — upstream internals are never
      // rendered; the normalized message is already safe copy.
      setError(normalizeApiError(err, { locale: "ko-KR", operation: "mutation" }).message);
      setSubmitting(false);
      return false;
    }
  }, []);

  const loadBranches = useCallback(async () => {
    let keepLoadingForNavigation = false;
    try {
      const result = await getUserBranches();

      if (!result.success) {
        setError(result.error || "지점 목록을 불러오는데 실패했어요.");
        return;
      }

      const isOwner = result.branches?.some((org) => org.role === "owner");
      if (result.branches?.length === 1 && !isOwner) {
        const org = result.branches[0];
        keepLoadingForNavigation = await confirmSelectBranch(org.id);
        return;
      }

      const fetched = result.branches || [];
      setBranches(fetched);
      // Keep the prior selection only if the refreshed list still contains it.
      setSelectedId((current) =>
        current !== null && fetched.some((b) => b.id === current) ? current : fetched[0]?.id ?? null,
      );
    } catch (err) {
      console.error("[Select Branch] Error fetching branches:", summarizeErrorForLog(err));
      // Shared problem contract resolution — upstream internals are never
      // rendered; the normalized message is already safe copy.
      setError(normalizeApiError(err, { locale: "ko-KR", operation: "mutation" }).message);
    } finally {
      if (!keepLoadingForNavigation) {
        setLoading(false);
      }
    }
  }, [confirmSelectBranch]);

  useEffect(() => {
    loadBranches();
  }, [loadBranches]);

  const handleRetry = () => {
    setError(null);
    setLoading(true);
    void loadBranches();
  };

  const handleLogout = async () => {
    if (isPageBusy) return;
    setLoggingOut(true);
    // Auth cookies are HttpOnly; the shared server action revokes the session,
    // clears those cookies, and removes this browser's push endpoint.
    try {
      const pushEndpoint = await getCurrentPushEndpoint();
      await resetAuthorityState();
      const result = await logout(pushEndpoint);
      if (!result.success) {
        // Server action already normalizes the failure through the problem
        // contract; render its copy verbatim.
        setError(result.error || "로그아웃에 실패했어요.");
        setLoggingOut(false);
        return;
      }
      window.location.replace("/login");
    } catch (err) {
      console.error("[Select Branch] Error logging out:", summarizeErrorForLog(err));
      // Shared problem contract resolution — upstream internals are never
      // rendered; the normalized message is already safe copy.
      setError(normalizeApiError(err, { locale: "ko-KR", operation: "mutation" }).message);
      setLoggingOut(false);
    }
  };

  const getRoleLabel = (role: string) => t(locale, `roles.${role}`) || t(locale, "roles.unknown");

  if (loading) {
    // Neutral frame: header, user row, list and actions reserve the ready
    // chooser's exact geometry with inert, text-free placeholders, so nothing is
    // revealed (or moved) while branches / redirects are still unknown.
    return (
      <div className="branch-page" data-component={SELECT_BRANCH_BASE} data-slot="select-branch-page">
        <div className="branch-header invisible" data-component={`${SELECT_BRANCH_BASE}_header`} data-slot="branch-header" aria-hidden="true" inert>
          <div className="branch-title" data-component={`${SELECT_BRANCH_BASE}_header_title`} data-slot="branch-title">{"\u00a0"}</div>
        </div>

        {user && (
          <div className="branch-user invisible" data-component={`${SELECT_BRANCH_BASE}_user`} data-slot="branch-user" aria-hidden="true" inert>
            <div className="branch-user-avatar" data-component={`${SELECT_BRANCH_BASE}_user_avatar`} data-slot="branch-user-avatar" />
            <div className="branch-user-info" data-component={`${SELECT_BRANCH_BASE}_user_info`} data-slot="branch-user-info">
              <div className="branch-user-name" data-component={`${SELECT_BRANCH_BASE}_user_info_name`} data-slot="branch-user-name">{"\u00a0"}</div>
              {user.email && (
                <div className="branch-user-email" data-component={`${SELECT_BRANCH_BASE}_user_info_email`} data-slot="branch-user-email">{"\u00a0"}</div>
              )}
            </div>
          </div>
        )}

        <div className="branch-list" data-component={`${SELECT_BRANCH_BASE}_list`} data-slot="branch-list">
          <div className="sr-only">
            <LoadingState label="지점 목록을 불러오는 중" data-component={`${SELECT_BRANCH_BASE}_list_loading`} />
          </div>
        </div>

        <div className="branch-actions invisible" data-component={`${SELECT_BRANCH_BASE}_actions`} data-slot="branch-actions" aria-hidden="true" inert>
          <div className="branch-btn" data-component={`${SELECT_BRANCH_BASE}_actions_confirm`} data-slot="branch-btn">{"\u00a0"}</div>
          <div className="logout-link" data-component={`${SELECT_BRANCH_BASE}_actions_logout`} data-slot="logout-link">{"\u00a0"}</div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="branch-page" data-component={SELECT_BRANCH_BASE} data-slot="select-branch-page">
        <div className="branch-header" data-component={`${SELECT_BRANCH_BASE}_header`} data-slot="branch-header">
          <div className="branch-title" data-component={`${SELECT_BRANCH_BASE}_header_title`} data-slot="branch-title">지점 선택</div>
        </div>
        <div className="auth-server-error" role="alert" data-component={`${SELECT_BRANCH_BASE}_error`}>
          {error}
        </div>
        <div className="branch-actions" style={{ marginTop: "auto" }} data-component={`${SELECT_BRANCH_BASE}_error_actions`} data-slot="branch-actions">
          <Button type="button" data-component={`${SELECT_BRANCH_BASE}_error_actions_retry`} data-slot="retry" onClick={handleRetry}>
            다시 시도
          </Button>
          <Button type="button" variant="outline" data-component={`${SELECT_BRANCH_BASE}_error_actions_login`} data-slot="login" onClick={() => router.push("/login")}>
            로그인 페이지로 돌아가기
          </Button>
        </div>
      </div>
    );
  }

  if (branches.length === 0) {
    return (
      <div className="branch-page" data-component={SELECT_BRANCH_BASE} data-slot="select-branch-page">
        <div className="branch-header" data-component={`${SELECT_BRANCH_BASE}_header`} data-slot="branch-header">
          <div className="branch-title" data-component={`${SELECT_BRANCH_BASE}_header_title`} data-slot="branch-title">접근 가능한 지점이 없습니다</div>
        </div>
        <div
          data-component={`${SELECT_BRANCH_BASE}_empty`}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
            padding: "32px 16px",
            textAlign: "center",
            color: "hsl(var(--v3-text-muted))",
          }}
        >
          <Building2 size={48} strokeWidth={1.5} />
          <p style={{ fontSize: "0.86rem", lineHeight: 1.55, color: "hsl(var(--v3-dark))" }}>
            관리자에게 지점 접근 권한을 요청해주세요.
          </p>
          <p style={{ fontSize: "0.74rem" }}>권한이 부여되면 이 페이지를 새로고침하세요.</p>
        </div>
        <div className="branch-actions" data-component={`${SELECT_BRANCH_BASE}_actions`} data-slot="branch-actions">
          <button
            type="button"
            className="branch-btn"
            data-component={`${SELECT_BRANCH_BASE}_actions_refresh`}
            data-slot="branch-btn"
            onClick={() => window.location.reload()}
          >
            새로고침
          </button>
          <button
            type="button"
            className={`logout-link${loggingOut ? " relative" : ""}`}
            data-component={`${SELECT_BRANCH_BASE}_actions_logout`}
            data-slot="logout-link"
            onClick={handleLogout}
            disabled={isPageBusy}
            aria-busy={loggingOut || undefined}
            data-loading={loggingOut ? "" : undefined}
          >
            <ButtonLoadingContent loading={loggingOut} loadingLabel="로그아웃 중"><span>로그아웃</span></ButtonLoadingContent>
          </button>
        </div>
      </div>
    );
  }

  // The validated selection drives row highlight, button eligibility, label and submission.
  const selectedBranch = branches.find((b) => b.id === selectedId) ?? branches[0];

  return (
    <div className="branch-page" data-component={SELECT_BRANCH_BASE} data-slot="select-branch-page">
      <div className="branch-header" data-component={`${SELECT_BRANCH_BASE}_header`} data-slot="branch-header">
        <div className="branch-title" data-component={`${SELECT_BRANCH_BASE}_header_title`} data-slot="branch-title">지점 선택</div>
      </div>

      {user && (
        <div className="branch-user" data-component={`${SELECT_BRANCH_BASE}_user`} data-slot="branch-user">
          <div className="branch-user-avatar" data-component={`${SELECT_BRANCH_BASE}_user_avatar`} data-slot="branch-user-avatar">
            {user.name?.charAt(0) || "?"}
          </div>
          <div className="branch-user-info" data-component={`${SELECT_BRANCH_BASE}_user_info`} data-slot="branch-user-info">
            <div className="branch-user-name" data-component={`${SELECT_BRANCH_BASE}_user_info_name`} data-slot="branch-user-name">
              {user.name || "사용자"}
            </div>
            {user.email && (
              <div className="branch-user-email" data-component={`${SELECT_BRANCH_BASE}_user_info_email`} data-slot="branch-user-email">
                {user.email}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="branch-list" data-component={`${SELECT_BRANCH_BASE}_list`} data-slot="branch-list">
        {branches.map((branch, idx) => {
          const iconColor = BRANCH_ICON_COLORS[idx % BRANCH_ICON_COLORS.length];
          const isSelected = branch.id === selectedBranch.id;
          return (
            <button
              key={branch.id}
              type="button"
              className={`branch-card ${isSelected ? "selected" : ""}`}
              onClick={() => setSelectedId(branch.id)}
              disabled={isPageBusy}
              data-component={`${SELECT_BRANCH_ROW}`}
            >
              <div
                className="branch-card-icon"
                data-component={`${SELECT_BRANCH_ROW}_icon`}
                style={{ background: iconColor }}
              >
                <Building2 size={20} strokeWidth={2.5} />
              </div>
              <div className="branch-card-info" data-component={`${SELECT_BRANCH_ROW}_info`}>
                <div className="branch-card-name" data-component={`${SELECT_BRANCH_ROW}_info_name`}>
                  {branch.name}
                  <span className="role-pill">{getRoleLabel(branch.role)}</span>
                </div>
              </div>
              {isSelected && (
                <Check className="branch-card-check" size={24} strokeWidth={3} />
              )}
            </button>
          );
        })}
      </div>

      <div className="branch-actions" data-component={`${SELECT_BRANCH_BASE}_actions`} data-slot="branch-actions">
        <button
          type="button"
          className={`branch-btn${submitting ? " relative" : ""}`}
          data-component={`${SELECT_BRANCH_BASE}_actions_confirm`}
          data-slot="branch-btn"
          aria-busy={submitting || undefined}
          data-loading={submitting ? "" : undefined}
          onClick={() => confirmSelectBranch(selectedBranch.id)}
          disabled={isPageBusy}
        >
          <ButtonLoadingContent loading={submitting} loadingLabel="이동 중">
            {`${selectedBranch.name}으로 이동`}
          </ButtonLoadingContent>
        </button>
        <button
          type="button"
          className={`logout-link${loggingOut ? " relative" : ""}`}
          data-component={`${SELECT_BRANCH_BASE}_actions_logout`}
          data-slot="logout-link"
          onClick={handleLogout}
          disabled={isPageBusy}
          aria-busy={loggingOut || undefined}
          data-loading={loggingOut ? "" : undefined}
        >
          <ButtonLoadingContent loading={loggingOut} loadingLabel="로그아웃 중"><span>로그아웃</span></ButtonLoadingContent>
        </button>
      </div>
    </div>
  );
}
