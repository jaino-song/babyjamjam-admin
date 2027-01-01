"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";
import { authApi } from "@/services/api";
import { VerifyEmailView } from "@/components/auth/verify-email-view";
import { safeStorageGetItem, safeStorageSetItem } from "@/lib/safe-storage";

/** Canonical data-component base for the /verify-email route. */
const VERIFY_EMAIL_BASE = "mobile_auth_verify-email";

/** Problem-contract copy when verified; locally authored copy otherwise. */
function verifiedOrCopy(payload: unknown, fallback: string): string {
  const normalized = normalizeApiError(
    { response: { status: 200, data: payload } },
    { locale: "ko-KR", operation: "mutation" },
  );
  return normalized.verified ? normalized.message : fallback;
}

export default function VerifyEmailPage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const token = searchParams.get("token");

    const [status, setStatus] = useState<"loading" | "success" | "error" | "no-token">(
        token ? "loading" : "no-token"
    );
    const [message, setMessage] = useState<string>("");
    const [resendEmail, setResendEmail] = useState("");
    const [resendLoading, setResendLoading] = useState(false);
    const [resendMessage, setResendMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

    useEffect(() => {
        const queryEmail = searchParams.get("email")?.trim() || "";
        const savedEmail = safeStorageGetItem("local", "auth:verificationEmail")?.trim() || "";
        const initialEmail = queryEmail || savedEmail;
        if (initialEmail) {
            setResendEmail(initialEmail);
        }
    }, [searchParams]);

    useEffect(() => {
        if (!token) return;

        const verifyEmail = async () => {
            try {
                const response = await authApi.verifyEmail(token);

                if (response.success) {
                    setStatus("success");
                    // The upstream `message` field is never rendered.
                    setMessage(verifiedOrCopy(response, "이메일 인증이 완료되었습니다."));
                } else {
                    setStatus("error");
                    setMessage(verifiedOrCopy(response, "이메일 인증에 실패했어요."));
                }
            } catch (err) {
                console.error("Email verification error:", summarizeErrorForLog(err));
                setStatus("error");
                setMessage("네트워크 오류가 발생했어요. 다시 시도해 주세요.");
            }
        };

        verifyEmail();
    }, [token]);

    const handleResend = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!resendEmail.trim()) return;

        setResendLoading(true);
        setResendMessage(null);

        try {
            const response = await authApi.resendVerification(resendEmail);
            if (response.success) {
                safeStorageSetItem("local", "auth:verificationEmail", resendEmail.trim());
            }
            setResendMessage({
                type: response.success ? "success" : "error",
                // The upstream `message` field is never rendered.
                text: verifiedOrCopy(response, response.success
                    ? "인증 이메일이 재발송되었습니다."
                    : "재발송에 실패했어요."),
            });
        } catch (err) {
            console.error("Resend verification error:", summarizeErrorForLog(err));
            setResendMessage({
                type: "error",
                text: "네트워크 오류가 발생했어요.",
            });
        } finally {
            setResendLoading(false);
        }
    };

    return (
        <VerifyEmailView
            data-component={VERIFY_EMAIL_BASE}
            status={status}
            message={message}
            resendEmail={resendEmail}
            resendLoading={resendLoading}
            resendMessage={resendMessage}
            onResendEmailChange={setResendEmail}
            onResend={handleResend}
            onLogin={() => router.push("/login")}
        />
    );
}
