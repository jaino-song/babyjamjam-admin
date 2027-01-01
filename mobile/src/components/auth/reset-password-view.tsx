import type { ChangeEvent, FormEventHandler } from "react";
import { CheckCircle, AlertTriangle } from "lucide-react";

import { CardContainer } from "@/components/auth/card-container";
import { AuthInlineLink } from "@/components/auth/auth-inline-link";
import { FormField } from "@/components/auth/form-field";
import { PasswordRequirements } from "@/components/auth/password-requirements";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import type { ResetPasswordFormData } from "@/lib/validations/auth";

type PasswordRequirement = { label: string; met: boolean }[];

/**
 * CardContainer derives its own `_card` / `_card_content` levels from the base,
 * so children rendered into the card body hang off `${base}_card_content`.
 */
const cardContent = (base: string) => `${base}_card_content`;

interface ResetPasswordViewProps {
  /** Canonical data-component base for the surface that renders this view. */
  "data-component": string;
  /** `invalid`: link without a token; `success`: password changed; `form`: new-password form. */
  state: "invalid" | "success" | "form";
  formData: Partial<ResetPasswordFormData>;
  fieldErrors: Record<string, string>;
  error: string | null;
  isLoading: boolean;
  passwordRequirements: PasswordRequirement;
  onFieldChange: (field: keyof ResetPasswordFormData) => (e: ChangeEvent<HTMLInputElement>) => void;
  onDismissError: () => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onRetry: () => void;
  onLogin: () => void;
}

/** Reset-password surface: invalid-link notice, success notice, or the new-password form. */
export function ResetPasswordView({
  "data-component": dataComponent,
  state,
  formData,
  fieldErrors,
  error,
  isLoading,
  passwordRequirements,
  onFieldChange,
  onDismissError,
  onSubmit,
  onRetry,
  onLogin,
}: ResetPasswordViewProps) {
  const content = cardContent(dataComponent);

  // No token provided
  if (state === "invalid") {
    return (
      <CardContainer
        data-component={dataComponent}
        data-slot="auth-reset-password-page"
      >
        <div data-component={`${content}_invalid`} className="flex flex-col items-center gap-4 text-center">
          <div data-component={`${content}_invalid_icon`} className="rounded-full bg-destructive/10 p-3">
            <AlertTriangle className="h-12 w-12 text-destructive" />
          </div>
          <h2 className="text-2xl font-bold">유효하지 않은 링크</h2>
          <p className="text-muted-foreground">
            비밀번호 재설정 링크가 유효하지 않습니다.
            <br />
            이메일의 링크를 다시 확인해 주세요.
          </p>
          <Button
            data-component={`${content}_invalid_retry-button`}
            size="lg"
            className="w-full rounded-2xl"
            onClick={onRetry}
          >
            비밀번호 재설정 다시 요청
          </Button>
          <AuthInlineLink
            dataComponent={`${content}_invalid_login-link`}
            href="/login"
            linkLabel="로그인 페이지로 돌아가기"
          />
        </div>
      </CardContainer>
    );
  }

  // Success State
  if (state === "success") {
    return (
      <CardContainer
        data-component={dataComponent}
        data-slot="auth-reset-password-page"
      >
        <div data-component={`${content}_success`} className="flex flex-col items-center gap-4 text-center">
          <div data-component={`${content}_success_icon`} className="rounded-full bg-success/10 p-3">
            <CheckCircle className="h-12 w-12 text-success" />
          </div>
          <h2 className="text-2xl font-bold">비밀번호 변경 완료!</h2>
          <p className="text-muted-foreground">
            새 비밀번호로 로그인할 수 있습니다.
          </p>
          <Button
            data-component={`${content}_success_login-button`}
            size="lg"
            className="w-full rounded-2xl"
            onClick={onLogin}
          >
            로그인하기
          </Button>
        </div>
      </CardContainer>
    );
  }

  return (
    <CardContainer
      data-component={dataComponent}
      data-slot="auth-reset-password-page"
      contentClassName="flex flex-col gap-6"
      title="새 비밀번호 설정"
      subtitle="새로운 비밀번호를 입력해 주세요."
    >
      {error && (
        <Alert variant="destructive" onClose={onDismissError}>
          {error}
        </Alert>
      )}

      <form onSubmit={onSubmit} data-component={`${content}_form`} className="flex flex-col gap-4">
        <FormField
          label="새 비밀번호"
          type="password"
          value={formData.newPassword}
          onChange={onFieldChange("newPassword")}
          error={fieldErrors.newPassword}
          disabled={isLoading}
          autoComplete="new-password"
          autoFocus
          data-component={`${content}_form_new-password-field`}
        />

        {/* Password Requirements */}
        {formData.newPassword && (
          <PasswordRequirements
            requirements={passwordRequirements}
            className="animate-fade-in"
          />
        )}

        <FormField
          label="비밀번호 확인"
          type="password"
          value={formData.confirmPassword}
          onChange={onFieldChange("confirmPassword")}
          error={fieldErrors.confirmPassword}
          disabled={isLoading}
          autoComplete="new-password"
          data-component={`${content}_form_confirm-password-field`}
        />

        <Button
          data-component={`${content}_form_submit-button`}
          type="submit"
          size="lg"
          className="w-full rounded-2xl"
          disabled={isLoading}
          loading={isLoading}
          loadingLabel="비밀번호 변경 중"
        >
          비밀번호 변경
        </Button>
      </form>

      <AuthInlineLink
        dataComponent={`${content}_login-link`}
        href="/login"
        linkLabel="로그인 페이지로 돌아가기"
      />
    </CardContainer>
  );
}
