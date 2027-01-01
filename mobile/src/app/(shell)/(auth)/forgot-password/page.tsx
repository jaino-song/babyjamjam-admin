"use client";


import { useState } from "react";
import { ForgotPasswordView } from "@/components/auth/forgot-password-view";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";

import { authApi } from "@/services/api";
import { forgotPasswordSchema } from "@/lib/validations/auth";

/** Canonical data-component base for the /forgot-password route. */
const FORGOT_PASSWORD_BASE = "mobile_auth_forgot-password";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFieldError(null);
    setError(null);

    const result = forgotPasswordSchema.safeParse({ email });
    if (!result.success) {
      // Local Zod issue copy is authored by this repo's schema — render as-is.
      setFieldError(result.error.issues[0]?.message || "유효한 이메일을 입력해주세요.");
      return;
    }

    setIsLoading(true);
    try {
      const response = await authApi.forgotPassword(email);
      if (response.success) {
        setIsSuccess(true);
      } else {
        // The upstream `message` field is never rendered; locally authored
        // copy covers the unverified outcome.
        setError("요청 처리에 실패했어요. 다시 시도해 주세요.");
      }
    } catch (err) {
      console.error("Forgot password error:", summarizeErrorForLog(err));
      // Shared problem contract resolution — upstream internals are never
      // rendered; the normalized message is already safe copy.
      setError(normalizeApiError(err, { locale: "ko-KR", operation: "mutation" }).message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <ForgotPasswordView
      data-component={FORGOT_PASSWORD_BASE}
      isSuccess={isSuccess}
      email={email}
      fieldError={fieldError}
      error={error}
      isLoading={isLoading}
      onEmailChange={(e) => {
        setEmail(e.target.value);
        if (fieldError) setFieldError(null);
      }}
      onSubmit={handleSubmit}
    />
  );
}
