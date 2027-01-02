import { LoadingState } from "@/components/app/ui/LoadingState";

interface LogoutViewProps {
  error: string | null;
}

/** Logout surface: the failure copy with the redirect notice, else the loading state. */
export function LogoutView({ error }: LogoutViewProps) {
  if (error) {
    return (
      <div data-component="mobile_logout_page" className="flex flex-col items-center justify-center h-screen gap-4">
        <p className="text-destructive">{error}</p>
        <p className="text-sm text-muted-foreground">
          잠시 후 로그인 페이지로 이동합니다...
        </p>
      </div>
    );
  }

  return (
    <div data-component="mobile_logout_page" className="flex flex-col items-center justify-center h-screen gap-4">
      <LoadingState label="로그아웃 중" size="lg" data-component="mobile_logout_page_loading" />
    </div>
  );
}
