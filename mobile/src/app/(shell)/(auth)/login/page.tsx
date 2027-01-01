"use client";


import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";

import { loginSchema, type LoginFormData } from "@/lib/validations/auth";
import { useNavigationPending } from "@/hooks/use-navigation-pending";
import { loginWithEmail } from "./actions";
import { authApi } from "@/services/api";
import { resetAuthorityState } from "@/lib/auth/authority-state";
import { safeStorageGetItem, safeStorageRemoveItem, safeStorageSetItem } from "@/lib/safe-storage";
import { LoginView } from "@/components/auth/login-view";

/** Canonical data-component base for the /login route. */
const LOGIN_BASE = "mobile_auth_login";

const LoginPage = () => {
  const router = useRouter();
  const { isNavigationPending, startNavigation } = useNavigationPending();

  const [autoLogin, setAutoLogin] = useState(false);
  const [rememberId, setRememberId] = useState(false);
  const [formData, setFormData] = useState<Partial<LoginFormData>>({
    email: "",
    password: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [emailVerificationRequired, setEmailVerificationRequired] = useState(false);
  const [isResendingVerification, setIsResendingVerification] = useState(false);

  useEffect(() => {
    const savedAutoLogin = safeStorageGetItem("local", "login:autoLogin") === "true";
    const savedRememberId = safeStorageGetItem("local", "login:rememberId") === "true";
    const savedEmail = safeStorageGetItem("local", "login:savedEmail") || "";

    setAutoLogin(savedAutoLogin);
    setRememberId(savedRememberId);

    if (savedRememberId && savedEmail) {
      setFormData((prev) => ({ ...prev, email: savedEmail }));
    }
  }, []);

  const handleChange = (field: keyof LoginFormData) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({ ...prev, [field]: e.target.value }));
    if (errors[field]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    setServerError(null);
    setEmailVerificationRequired(false);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setServerError(null);
    setErrors({});
    setEmailVerificationRequired(false);

    const result = loginSchema.safeParse(formData);
    if (!result.success) {
      const fieldErrors: Record<string, string> = {};
      result.error.issues.forEach((issue) => {
        const field = issue.path[0] as string;
        if (!fieldErrors[field]) fieldErrors[field] = issue.message;
      });
      setErrors(fieldErrors);
      return;
    }

    setIsLoading(true);

    try {
      safeStorageSetItem("local", "login:autoLogin", autoLogin ? "true" : "false");
      safeStorageSetItem("local", "login:rememberId", rememberId ? "true" : "false");
      if (rememberId) {
        safeStorageSetItem("local", "login:savedEmail", result.data.email);
      } else {
        safeStorageRemoveItem("local", "login:savedEmail");
      }

      await resetAuthorityState();
      const response = await loginWithEmail(result.data.email, result.data.password, autoLogin);

      if (response.success) {
        startNavigation();
        // Every navigation below crosses an identity boundary (new
        // account/branch session). The shared (shell) layout would not
        // re-render its server-rendered UserProvider on a soft navigation, so
        // reload the document instead.
        if (response.onboardingRequired) {
          window.location.replace(response.onboardingRoute || "/onboarding");
          return;
        }
        if (response.requiresBranchSelection) {
          window.location.replace("/select-branch");
        } else {
          window.location.replace("/dashboard");
        }
      } else {
        if (response.authErrorCode) {
          router.replace(`/login?authError=${encodeURIComponent(response.authErrorCode)}`);
          return;
        }
        setServerError(response.error || "로그인에 실패했어요.");
        if (response.emailVerificationRequired) {
          if (result.data.email) {
            safeStorageSetItem("local", "auth:verificationEmail", result.data.email);
          }
          setEmailVerificationRequired(true);
        }
      }
    } catch (err) {
      console.error("Login error:", summarizeErrorForLog(err));
      // Shared problem contract resolution — upstream internals are never
      // rendered; the normalized message is already safe copy.
      setServerError(normalizeApiError(err, { locale: "ko-KR", operation: "mutation" }).message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendVerification = async () => {
    const inputEmail = typeof formData.email === "string" ? formData.email.trim() : "";
    const savedEmail = safeStorageGetItem("local", "auth:verificationEmail")?.trim() || "";
    const targetEmail = inputEmail || savedEmail;

    if (!targetEmail || isResendingVerification) {
      if (!targetEmail) setServerError("인증 메일을 보낼 이메일을 먼저 입력해 주세요.");
      return;
    }

    setIsResendingVerification(true);
    try {
      const response = await authApi.resendVerification(targetEmail);
      if (response.success) {
        safeStorageSetItem("local", "auth:verificationEmail", targetEmail);
      }
      // A problem-contract body drives the copy; the upstream `message`
      // field is never rendered.
      const normalizedResend = normalizeApiError(
        { response: { status: 200, data: response } },
        { locale: "ko-KR", operation: "mutation" },
      );
      setServerError(
        normalizedResend.verified
          ? normalizedResend.message
          : (response.success
            ? "인증 이메일을 재발송했습니다. 메일함을 확인해 주세요."
            : "인증 이메일 재발송에 실패했어요."),
      );
    } catch {
      setServerError("네트워크 오류가 발생했어요. 다시 시도해 주세요.");
    } finally {
      setIsResendingVerification(false);
    }
  };

  const handleKakao = () => {
    authApi.kakaoLogin();
  };

  const isBusy = isLoading || isNavigationPending;

  return (
    <LoginView
      data-component={LOGIN_BASE}
      formData={formData}
      errors={errors}
      serverError={serverError}
      emailVerificationRequired={emailVerificationRequired}
      isResendingVerification={isResendingVerification}
      isBusy={isBusy}
      rememberId={rememberId}
      autoLogin={autoLogin}
      onFieldChange={handleChange}
      onRememberIdChange={setRememberId}
      onAutoLoginChange={setAutoLogin}
      onSubmit={handleSubmit}
      onResendVerification={handleResendVerification}
      onKakao={handleKakao}
    />
  );
};

export default LoginPage;
