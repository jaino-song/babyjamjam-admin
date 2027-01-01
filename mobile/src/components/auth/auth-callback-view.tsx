import { LoadingState } from "@/components/app/ui/LoadingState";

interface AuthCallbackViewProps {
  /** Canonical data-component base for the surface that renders this view. */
  "data-component": string;
  error: string | null;
  onReturnToLogin: () => void;
}

/** OAuth callback surface: a failure message with a way back, else the loading state. */
export function AuthCallbackView({
  "data-component": dataComponent,
  error,
  onReturnToLogin,
}: AuthCallbackViewProps) {
  if (error) {
    return (
      <div data-component={dataComponent} data-slot="auth-callback-page" className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-destructive">{error}</p>
        <button
          data-component={`${dataComponent}_login-button`}
          className="text-sm text-muted-foreground cursor-pointer hover:underline"
          onClick={onReturnToLogin}
        >
          로그인 페이지로 돌아가기
        </button>
      </div>
    );
  }

  return (
    <div data-component={dataComponent} data-slot="auth-callback-page" className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 px-6 text-center">
      <LoadingState label="로그인 중" size="lg" data-component={`${dataComponent}_loading`} />
    </div>
  );
}
