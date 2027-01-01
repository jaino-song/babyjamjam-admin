"use client";


import { useEffect, useState } from "react";
import { LogoutView } from "@/components/app/logout/logout-view";
import { resetAuthorityState } from "@/lib/auth/authority-state";
import { getCurrentPushEndpoint } from "@/lib/notifications/push-endpoint";
import { logout } from "./actions";

export default function LogoutPage() {
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const performLogout = async () => {
            const pushEndpoint = await getCurrentPushEndpoint();
            await resetAuthorityState();
            const result = await logout(pushEndpoint);

            if (result.success) {
                // Hard navigation: destroys the React Query cache and Next.js
                // Router Cache so the next account never sees this one's data.
                window.location.replace("/login");
            } else {
                // Server action already normalizes failures through the
                // problem contract; render its copy verbatim.
                setError(result.error || "로그아웃 중 오류가 발생했어요.");
                // Still redirect to login after a short delay even on error
                setTimeout(() => {
                    window.location.replace("/login");
                }, 2000);
            }
        };

        performLogout();
    }, []);

    return <LogoutView error={error} />;
}
