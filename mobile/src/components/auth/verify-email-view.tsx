import type { FormEventHandler } from "react";
import { CheckCircle, AlertTriangle } from "lucide-react";

import { AuthInlineLink } from "@/components/auth/auth-inline-link";
import { AuthCard } from "@/components/auth/auth-card";
import { FormField } from "@/components/auth/form-field";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";

interface ResendMessage {
  type: "success" | "error";
  text: string;
}

interface VerifyEmailResendFormProps {
  /** Canonical data-component of the form element. */
  "data-component": string;
  email: string;
  isLoading: boolean;
  message: ResendMessage | null;
  onEmailChange: (value: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
}

function VerifyEmailResendForm({
  "data-component": dataComponent,
  email,
  isLoading,
  message,
  onEmailChange,
  onSubmit,
}: VerifyEmailResendFormProps) {
  return (
    <form onSubmit={onSubmit} data-component={dataComponent} className="w-full flex flex-col gap-3">
      <FormField
        label="이메일 주소"
        type="email"
        value={email}
        onChange={(e) => onEmailChange(e.target.value)}
        disabled={isLoading}
        data-component={`${dataComponent}_email-field`}
      />
      {message && (
        <Alert
          variant={message.type === "success" ? "success" : "destructive"}
        >
          {message.text}
        </Alert>
      )}
      <Button
        data-component={`${dataComponent}_submit-button`}
        type="submit"
        variant="default"
        size="lg"
        className="w-full"
        loading={isLoading}
        loadingLabel="인증 이메일 재발송 중"
        disabled={isLoading || !email.trim()}
      >
        인증 이메일 재발송
      </Button>
    </form>
  );
}

interface VerifyEmailViewProps {
  /** Canonical data-component base for the surface that renders this view. */
  "data-component": string;
  status: "loading" | "success" | "error" | "no-token";
  message: string;
  resendEmail: string;
  resendLoading: boolean;
  resendMessage: ResendMessage | null;
  onResendEmailChange: (value: string) => void;
  onResend: FormEventHandler<HTMLFormElement>;
  onLogin: () => void;
}

/** Email verification surface: progress, success, failure with resend, or missing-token resend. */
export function VerifyEmailView({
  "data-component": dataComponent,
  status,
  message,
  resendEmail,
  resendLoading,
  resendMessage,
  onResendEmailChange,
  onResend,
  onLogin,
}: VerifyEmailViewProps) {
  // Loading State
  if (status === "loading") {
    return (
      <AuthCard data-component={dataComponent} data-slot="auth-verify-email-page" disableAnimation>
        <div data-component={`${dataComponent}_loading`} className="flex flex-col items-center gap-4 text-center">
          <Spinner size="lg" aria-hidden="true" />
          <span className="sr-only">이메일 인증 중...</span>
        </div>
      </AuthCard>
    );
  }

  // Success State
  if (status === "success") {
    return (
      <AuthCard data-component={dataComponent} data-slot="auth-verify-email-page">
        <div data-component={`${dataComponent}_success`} className="flex flex-col items-center gap-4 text-center">
          <div data-component={`${dataComponent}_success_icon`} className="rounded-full bg-success/10 p-3">
            <CheckCircle className="h-12 w-12 text-success" />
          </div>
          <h2 className="text-2xl font-bold">인증 완료!</h2>
          <p className="text-muted-foreground">{message}</p>
          <Button
            data-component={`${dataComponent}_success_login-button`}
            size="lg"
            className="w-full"
            onClick={onLogin}
          >
            로그인하기
          </Button>
        </div>
      </AuthCard>
    );
  }

  // Error State
  if (status === "error") {
    return (
      <AuthCard data-component={dataComponent} data-slot="auth-verify-email-page">
        <div data-component={`${dataComponent}_error`} className="flex flex-col items-center gap-4 text-center">
          <div data-component={`${dataComponent}_error_icon`} className="rounded-full bg-destructive/10 p-3">
            <AlertTriangle className="h-12 w-12 text-destructive" />
          </div>
          <h2 className="text-2xl font-bold">인증 실패</h2>
          <p className="text-muted-foreground">{message}</p>
          <Alert variant="info" className="w-full text-left">
            인증 링크가 만료되었거나 이미 사용된 경우, 아래에서 재발송을 요청할 수 있습니다.
          </Alert>

          <VerifyEmailResendForm
            data-component={`${dataComponent}_error_resend-form`}
            email={resendEmail}
            isLoading={resendLoading}
            message={resendMessage}
            onEmailChange={onResendEmailChange}
            onSubmit={onResend}
          />

          <AuthInlineLink
            dataComponent={`${dataComponent}_error_login-button`}
            href="/login"
            linkLabel="로그인 페이지로 돌아가기"
          />
        </div>
      </AuthCard>
    );
  }

  // No Token State
  return (
    <AuthCard data-component={dataComponent} data-slot="auth-verify-email-page">
      <div data-component={`${dataComponent}_no-token`} className="flex flex-col items-center gap-4 text-center">
        <div data-component={`${dataComponent}_no-token_icon`} className="rounded-full bg-warning/10 p-3">
          <AlertTriangle className="h-12 w-12 text-warning" />
        </div>
        <h2 className="text-2xl font-bold">인증 링크 정보 없음</h2>
        <p className="text-muted-foreground">
          로그인 화면에서 인증 이메일을 재발송하거나 아래에서 바로 요청할 수 있습니다.
        </p>

        <VerifyEmailResendForm
          data-component={`${dataComponent}_no-token_resend-form`}
          email={resendEmail}
          isLoading={resendLoading}
          message={resendMessage}
          onEmailChange={onResendEmailChange}
          onSubmit={onResend}
        />

        <AuthInlineLink
          dataComponent={`${dataComponent}_no-token_login-button`}
          href="/login"
          linkLabel="로그인 페이지로 돌아가기"
        />
      </div>
    </AuthCard>
  );
}
