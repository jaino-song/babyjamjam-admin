import { Suspense } from "react";
import type { ChangeEvent, FormEventHandler } from "react";
import Image from "next/image";
import Link from "next/link";

import { ButtonLoadingContent } from "@/components/ui/button";
import { LoginAuthErrorModal } from "@/components/auth/login-auth-error-modal";
import type { LoginFormData } from "@/lib/validations/auth";
import "@/components/app/mobile-redesign/redesign.css";

interface LoginViewProps {
  /** Canonical data-component base for the surface that renders this view. */
  "data-component": string;
  formData: Partial<LoginFormData>;
  errors: Record<string, string>;
  serverError: string | null;
  emailVerificationRequired: boolean;
  isResendingVerification: boolean;
  isBusy: boolean;
  rememberId: boolean;
  autoLogin: boolean;
  onFieldChange: (field: keyof LoginFormData) => (e: ChangeEvent<HTMLInputElement>) => void;
  onRememberIdChange: (checked: boolean) => void;
  onAutoLoginChange: (checked: boolean) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onResendVerification: () => void;
  onKakao: () => void;
}

/** Email/password login surface with Kakao sign-in and account links. */
export function LoginView({
  "data-component": dataComponent,
  formData,
  errors,
  serverError,
  emailVerificationRequired,
  isResendingVerification,
  isBusy,
  rememberId,
  autoLogin,
  onFieldChange,
  onRememberIdChange,
  onAutoLoginChange,
  onSubmit,
  onResendVerification,
  onKakao,
}: LoginViewProps) {
  return (
    <div className="auth-screen" data-component={dataComponent} data-slot="auth-login-page">
      <Suspense fallback={null}>
        <LoginAuthErrorModal />
      </Suspense>
      <div className="auth-brand" data-slot="auth-brand">
        <div className="auth-logo" data-slot="auth-logo">
          <Image src="/assets/logo.svg" alt="아가잼잼 로고" width={80} height={80} priority />
        </div>
        <div className="auth-title" data-slot="auth-title">아가잼잼 어드민</div>
        <div className="auth-sub" data-slot="auth-sub">지점 운영을 더 똑똑하게</div>
      </div>

      {serverError && (
        <div className="auth-server-error" role="alert" data-component={`${dataComponent}_server-error`} data-slot="auth-server-error">
          {serverError}
          {emailVerificationRequired && (
            <button
              type="button"
              className={`auth-resend-link${isResendingVerification ? " relative" : ""}`}
              aria-busy={isResendingVerification || undefined}
              data-loading={isResendingVerification ? "" : undefined}
              onClick={onResendVerification}
              disabled={isResendingVerification}
              data-component={`${dataComponent}_server-error_verify-email-link`}
              data-slot="auth-resend-link"
            >
              <ButtonLoadingContent loading={isResendingVerification} loadingLabel="재발송 중">인증 이메일 재발송</ButtonLoadingContent>
            </button>
          )}
        </div>
      )}

      <form className="auth-form" onSubmit={onSubmit} data-component={`${dataComponent}_form`} data-slot="auth-form">
        <input
          className={`auth-input ${errors.email ? "error" : ""}`}
          data-slot="auth-input"
          type="email"
          placeholder="이메일"
          autoComplete="email"
          value={formData.email ?? ""}
          onChange={onFieldChange("email")}
          disabled={isBusy}
          aria-invalid={!!errors.email}
        />
        {errors.email && <div className="auth-input-error" data-slot="auth-input-error">{errors.email}</div>}
        <input
          className={`auth-input ${errors.password ? "error" : ""}`}
          data-slot="auth-input"
          type="password"
          placeholder="비밀번호"
          autoComplete="current-password"
          value={formData.password ?? ""}
          onChange={onFieldChange("password")}
          disabled={isBusy}
          aria-invalid={!!errors.password}
        />
        {errors.password && <div className="auth-input-error" data-slot="auth-input-error">{errors.password}</div>}

        <div className="auth-options" data-slot="auth-options">
          <label className="auth-check" data-slot="auth-check" htmlFor="login-remember-id">
            <input
              id="login-remember-id"
              type="checkbox"
              checked={rememberId}
              onChange={(e) => onRememberIdChange(e.target.checked)}
              disabled={isBusy}
            />
            <span>아이디 저장</span>
          </label>
          <label className="auth-check" data-slot="auth-check" htmlFor="login-auto-login">
            <input
              id="login-auto-login"
              type="checkbox"
              checked={autoLogin}
              onChange={(e) => onAutoLoginChange(e.target.checked)}
              disabled={isBusy}
            />
            <span>자동 로그인</span>
          </label>
        </div>

        <button
          type="submit"
          className={`auth-btn${isBusy ? " relative" : ""}`}
          aria-busy={isBusy || undefined}
          data-loading={isBusy ? "" : undefined}
          disabled={isBusy}
          data-component={`${dataComponent}_form_submit-button`}
          data-slot="auth-btn"
        >
          <ButtonLoadingContent loading={isBusy} loadingLabel="로그인 중">로그인</ButtonLoadingContent>
        </button>
      </form>

      <div className="auth-divider" data-slot="auth-divider">또는</div>

      <button
        type="button"
        className="auth-oauth"
        onClick={onKakao}
        disabled={isBusy}
        data-component={`${dataComponent}_kakao-button`}
        data-slot="auth-oauth"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="rgba(0,0,0,0.85)">
          <path d="M12 3C6.5 3 2 6.5 2 11c0 2.8 1.8 5.3 4.5 6.7L5.4 21l3.5-2.3c1 .2 2 .3 3.1.3 5.5 0 10-3.5 10-8s-4.5-8-10-8z" />
        </svg>
        카카오로 시작하기
      </button>

      <div className="auth-links" data-slot="auth-links">
        <Link href="/forgot-password" data-component={`${dataComponent}_forgot-password-link`}>
          비밀번호 찾기
        </Link>
        <Link href="/register" data-component={`${dataComponent}_register-link`}>
          회원가입
        </Link>
      </div>

      <div className="auth-footer" data-slot="auth-footer">
        가입 시 <Link href="/terms">이용약관</Link>과 <Link href="/privacy">개인정보처리방침</Link>에 동의합니다.
      </div>
    </div>
  );
}
