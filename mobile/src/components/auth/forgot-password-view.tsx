import type { ChangeEventHandler, FormEventHandler } from "react";
import Image from "next/image";
import Link from "next/link";
import { Check } from "lucide-react";

import { AuthInlineLink } from "@/components/auth/auth-inline-link";
import { ButtonLoadingContent } from "@/components/ui/button";
import "@/components/app/mobile-redesign/redesign.css";

interface ForgotPasswordViewProps {
  /** Canonical data-component base for the surface that renders this view. */
  "data-component": string;
  isSuccess: boolean;
  email: string;
  fieldError: string | null;
  error: string | null;
  isLoading: boolean;
  onEmailChange: ChangeEventHandler<HTMLInputElement>;
  onSubmit: FormEventHandler<HTMLFormElement>;
}

/** Reset-link request form, replaced by a confirmation once the link was sent. */
export function ForgotPasswordView({
  "data-component": dataComponent,
  isSuccess,
  email,
  fieldError,
  error,
  isLoading,
  onEmailChange,
  onSubmit,
}: ForgotPasswordViewProps) {
  if (isSuccess) {
    return (
      <div className="auth-screen" data-component={dataComponent} data-slot="auth-forgot-password-page">
        <div className="auth-brand" data-component={`${dataComponent}_brand`} data-slot="auth-brand">
          <div className="auth-logo" data-component={`${dataComponent}_brand_logo`} data-slot="auth-logo">
            <Image src="/assets/logo.svg" alt="아가잼잼 로고" width={80} height={80} priority />
          </div>
          <div className="auth-title" data-component={`${dataComponent}_brand_title`} data-slot="auth-title">
            이메일 전송 완료
          </div>
          <div className="auth-sub-stack" data-component={`${dataComponent}_brand_subtitle-stack`} data-slot="auth-sub-stack">
            <div className="auth-sub sub-variant active" data-component={`${dataComponent}_brand_subtitle-stack_subtitle`} data-slot="auth-sub">
              메일을 확인하여 비밀번호를 재설정해 주세요.
            </div>
          </div>
        </div>

        <div
          className="auth-step-view active"
          data-auth-step="2"
          data-component={`${dataComponent}_success`}
          data-slot="auth-step-view"
        >
          <div className="auth-status" data-component={`${dataComponent}_success_status`} data-slot="auth-status">
            <div className="status-icon success" data-component={`${dataComponent}_success_status_icon`} data-slot="status-icon">
              <Check size={32} strokeWidth={2.5} />
            </div>
            <div className="status-message" data-component={`${dataComponent}_success_status_message`} data-slot="status-message">
              <strong>{email}</strong>로
              <br />
              비밀번호 재설정 링크가 전송되었습니다.
            </div>
            <div className="status-message status-message-muted" data-component={`${dataComponent}_success_status_submessage`} data-slot="status-message">
              이메일을 확인하여 비밀번호를 재설정해 주세요.
            </div>
            <div className="status-info" data-component={`${dataComponent}_success_status_info`} data-slot="status-info">
              이메일이 도착하지 않았다면 스팸 폴더를 확인해 주세요.
            </div>
          </div>

          <div className="auth-form auth-success-actions" data-component={`${dataComponent}_success_actions`} data-slot="auth-form">
            <AuthInlineLink
              dataComponent={`${dataComponent}_success_actions_login-button`}
              href="/login"
              linkLabel="로그인 페이지로 돌아가기"
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-screen" data-component={dataComponent} data-slot="auth-forgot-password-page">
      <div className="auth-brand" data-component={`${dataComponent}_brand`} data-slot="auth-brand">
        <div className="auth-logo" data-component={`${dataComponent}_brand_logo`} data-slot="auth-logo">
          <Image src="/assets/logo.svg" alt="아가잼잼 로고" width={80} height={80} priority />
        </div>
        <div className="auth-title" data-component={`${dataComponent}_brand_title`} data-slot="auth-title">
          비밀번호 찾기
        </div>
        <div className="auth-sub-stack" data-component={`${dataComponent}_brand_subtitle-stack`} data-slot="auth-sub-stack">
          <div className="auth-sub sub-variant active" data-component={`${dataComponent}_brand_subtitle-stack_subtitle`} data-slot="auth-sub">
            가입하신 이메일 주소를 입력하시면
            <br />
            비밀번호 재설정 링크를 보내드립니다.
          </div>
        </div>
      </div>

      {error && (
        <div className="auth-server-error" role="alert" data-component={`${dataComponent}_server-error`} data-slot="auth-server-error">
          {error}
        </div>
      )}

      <form className="auth-form" onSubmit={onSubmit} data-component={`${dataComponent}_form`} data-slot="auth-form">
        <div className="auth-input-group" data-component={`${dataComponent}_form_email-field`} data-slot="auth-input-group">
          <label className="auth-label" data-slot="auth-label" htmlFor="forgot-email">
            이메일
          </label>
          <input
            id="forgot-email"
            className={`auth-input ${fieldError ? "error" : ""}`}
            data-slot="auth-input"
            type="email"
            placeholder="example@email.com"
            autoComplete="email"
            autoFocus
            value={email}
            onChange={onEmailChange}
            disabled={isLoading}
            aria-invalid={!!fieldError}
            aria-describedby={fieldError ? "forgot-email-error" : undefined}
          />
          {fieldError && (
            <div
              className="auth-helper error"
              id="forgot-email-error"
              data-component={`${dataComponent}_form_email-field_error`}
              data-slot="auth-helper"
            >
              {fieldError}
            </div>
          )}
        </div>

        <button
          type="submit"
          className={`auth-btn${isLoading ? " relative" : ""}`}
          aria-busy={isLoading || undefined}
          data-loading={isLoading ? "" : undefined}
          disabled={isLoading}
          data-component={`${dataComponent}_form_submit-button`}
          data-slot="auth-btn"
        >
          <ButtonLoadingContent loading={isLoading} loadingLabel="처리 중">비밀번호 재설정 링크 전송</ButtonLoadingContent>
        </button>
      </form>

      <div className="auth-footer-link" data-component={`${dataComponent}_footer-link`} data-slot="auth-footer-link">
        <span>비밀번호가 기억나셨나요?&nbsp;</span>
        <Link href="/login" data-component={`${dataComponent}_footer-link_login-link`}>
          로그인
        </Link>
      </div>
    </div>
  );
}
