"use client";


import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { summarizeErrorForLog, normalizeApiError, getResetPasswordErrorMessage } from "@babyjamjam/shared";
import { authApi } from "@/services/api";
import { resetPasswordSchema, checkPasswordStrength, type ResetPasswordFormData } from "@/lib/validations/auth";
import { ResetPasswordView } from "@/components/auth/reset-password-view";

/** Canonical data-component base for the /reset-password route. */
const RESET_PASSWORD_BASE = "mobile_auth_reset-password";

export default function ResetPasswordPage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const token = searchParams.get("token");

    const [formData, setFormData] = useState<Partial<ResetPasswordFormData>>({
        newPassword: "",
        confirmPassword: "",
    });
    const [error, setError] = useState<string | null>(null);
    const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
    const [isLoading, setIsLoading] = useState(false);
    const [isSuccess, setIsSuccess] = useState(false);

    const passwordStrength = checkPasswordStrength(formData.newPassword || "");

    const handleChange = (field: keyof ResetPasswordFormData) => (e: React.ChangeEvent<HTMLInputElement>) => {
        setFormData((prev) => ({ ...prev, [field]: e.target.value }));
        if (fieldErrors[field]) {
            setFieldErrors((prev) => {
                const newErrors = { ...prev };
                delete newErrors[field];
                return newErrors;
            });
        }
        setError(null);
    };

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setError(null);
        setFieldErrors({});

        if (!token) {
            setError("유효하지 않은 비밀번호 재설정 링크예요.");
            return;
        }

        // Validate with Zod
        const result = resetPasswordSchema.safeParse(formData);
        if (!result.success) {
            const errors: Record<string, string> = {};
            result.error.issues.forEach((issue) => {
                const field = issue.path[0] as string;
                if (!errors[field]) {
                    errors[field] = issue.message;
                }
            });
            setFieldErrors(errors);
            return;
        }

        setIsLoading(true);

        try {
            const response = await authApi.resetPassword(token, result.data.newPassword);

            if (response.success) {
                setIsSuccess(true);
            } else {
                // The upstream `message` field is never rendered; locally
                // authored copy covers the unverified outcome.
                setError("비밀번호 재설정에 실패했어요.");
            }
        } catch (err) {
            console.error("Reset password error:", summarizeErrorForLog(err));
            const errorData = err && typeof err === "object" && "response" in err
                ? (err as { response?: { data?: { code?: unknown } } }).response?.data
                : undefined;
            // Registered-code copy first (shared mapper), then the problem
            // contract; upstream internals are never rendered.
            const normalized = normalizeApiError(err, { locale: "ko-KR", operation: "mutation" });
            setError(
                getResetPasswordErrorMessage(errorData?.code)
                ?? (normalized.verified ? normalized.message : null)
                ?? "네트워크 오류가 발생했어요. 다시 시도해 주세요.",
            );
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <ResetPasswordView
            data-component={RESET_PASSWORD_BASE}
            state={!token ? "invalid" : isSuccess ? "success" : "form"}
            formData={formData}
            fieldErrors={fieldErrors}
            error={error}
            isLoading={isLoading}
            passwordRequirements={passwordStrength.requirements}
            onFieldChange={handleChange}
            onDismissError={() => setError(null)}
            onSubmit={handleSubmit}
            onRetry={() => router.push("/forgot-password")}
            onLogin={() => router.push("/login")}
        />
    );
}
