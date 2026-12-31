"use client";


import { useCallback, useEffect, useState } from "react";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Building2 } from "lucide-react";
import { AuthPanel } from "@/components/auth/auth-panel";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { SelectableItemFrame } from "@/components/ui/selectable-item";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { FooterNavigation } from "@/components/ui/footer-navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { getRoleLabel } from "@/lib/constants/roles";
import { resetAuthorityState } from "@/lib/auth/authority-state";
import { getCurrentPushEndpoint } from "@/lib/notifications/push-endpoint";
import { appendSafeReturnPath, getSafeReturnPathFromSearchParams } from "@/lib/auth/safe-return-path";
import { logout } from "@/app/logout/actions";
import { getUserBranches, setCurrentBranch } from "./actions";
interface Branch {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    role: string;
}

const BRANCHES_PER_PAGE = 5;

export default function SelectBranchPage() {
    const router = useRouter();
    const queryClient = useQueryClient(), returnPath = getSafeReturnPathFromSearchParams(useSearchParams());
    const [branches, setBranches] = useState<Branch[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selectionError, setSelectionError] = useState<string | null>(null);
    const [selecting, setSelecting] = useState<string | null>(null);
    const [loggingOut, setLoggingOut] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);

    const handleLogout = useCallback(async () => {
        if (loggingOut || selecting) return;

        setLoggingOut(true);
        try {
            const pushEndpoint = await getCurrentPushEndpoint();
            await resetAuthorityState(queryClient);
            const result = await logout(pushEndpoint);
            if (!result.success) {
                // Server action already normalizes failures through the problem contract.
                setError(result.error || "로그아웃에 실패했어요.");
                setLoggingOut(false);
                return;
            }

            router.replace("/login");
        } catch (err) {
            console.error("[Select Branch] Error logging out:", summarizeErrorForLog(err));
            // Registered problem message (verified) or locally authored copy.
            const normalized = normalizeApiError(err, { locale: "ko-KR", operation: "mutation" });
            setError(normalized.verified ? normalized.message : "로그아웃에 실패했어요.");
            setLoggingOut(false);
        }
    }, [loggingOut, selecting, queryClient, router]);

    const handleSelectBranch = useCallback(async (branchId: string): Promise<boolean> => {
        setSelectionError(null);
        setSelecting(branchId);

        try {
            // Branch is part of the authority namespace. Clear before the
            // server action so old-branch requests/drafts cannot survive a
            // failed or successful switch, including a failed server action.
            await resetAuthorityState(queryClient);
            const result = await setCurrentBranch(branchId);

            if (!result.success) {
                // Server action already normalizes failures through the problem contract.
                setSelectionError(result.error || "지점 선택에 실패했어요.");
                setSelecting(null);
                return false;
            }

            router.replace(returnPath || "/dashboard");
            return true;
        } catch (err) {
            console.error("[Select Branch] Error selecting branch:", summarizeErrorForLog(err));
            // Registered problem message (verified) or locally authored copy.
            const normalized = normalizeApiError(err, { locale: "ko-KR", operation: "mutation" });
            setSelectionError(normalized.verified ? normalized.message : "지점 선택에 실패했어요.");
            setSelecting(null);
            return false;
        }
    }, [returnPath, router, queryClient]);

    const loadBranches = useCallback(async () => {
        let keepLoadingForNavigation = false;
        try {
            const result = await getUserBranches();

            if (!result.success) {
                // Server action already normalizes failures through the problem contract.
                setError(result.error || "지점 목록을 불러오는데 실패했어요.");
                return;
            }

            setBranches(result.branches || []);
            setCurrentPage(1);

            // If user has only one branch AND is not an owner, auto-select it
            // Owners should always see the selection screen to explicitly choose
            const isOwner = result.branches?.some(org => org.role === 'owner');
            if (result.branches?.length === 1 && !isOwner) {
                const org = result.branches[0];
                keepLoadingForNavigation = await handleSelectBranch(org.id);
                return;
            }

        } catch (err) {
            console.error("[Select Branch] Error fetching branches:", summarizeErrorForLog(err));
            // Registered problem message (verified) or locally authored copy.
            const normalized = normalizeApiError(err, { locale: "ko-KR", operation: "mutation" });
            setError(normalized.verified ? normalized.message : "지점 목록을 불러오는데 실패했어요.");
        } finally {
            if (!keepLoadingForNavigation) {
                setLoading(false);
            }
        }
    }, [handleSelectBranch]);

    useEffect(() => {
        loadBranches();
    }, [loadBranches]);

    const handleRetry = useCallback(() => {
        setError(null);
        setLoading(true);
        void loadBranches();
    }, [loadBranches]);

    if (loading) {
        // Neutral frame: header, list and pagination reserve the ready chooser's
        // exact geometry with inert, text-free placeholders so nothing is
        // revealed (or moved) while branches / redirects are still unknown.
        return (
            <AuthPanel
                disableAnimation
                dataComponents={{
                    container: "desktop_select-branch",
                    card: "desktop_select-branch_container",
                    header: "desktop_select-branch_header",
                    title: "desktop_select-branch_title",
                    subtitle: "desktop_select-branch_subtitle",
                    content: "desktop_select-branch_content",
                }}
                containerClassName="!h-full min-h-0 items-center overflow-hidden py-0 md:py-0"
                className="h-[70vh] overflow-hidden gap-5 !p-5 sm:!p-6 [&_[data-component='select-branch-title']]:!text-[1.72rem] md:[&_[data-component='select-branch-title']]:!text-[1.5rem] [&_[data-component='select-branch-subtitle']]:!max-w-[30ch] [&_[data-component='select-branch-subtitle']]:!text-[0.82rem] md:[&_[data-component='select-branch-subtitle']]:!text-[0.76rem]"
                contentClassName="min-h-0 flex-1 gap-5"
                headerPlaceholderSubtitle="지점을 선택해 주세요."
                headerPlaceholder
            >
                <div key="branch-list" data-component="desktop_select-branch_list" data-slot="branch-list" className="-mx-1 -my-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 py-1">
                    <div className="sr-only">
                        <LoadingState data-component="desktop_select-branch_list_loading" label="지점 불러오는 중" />
                    </div>
                </div>
                <div key="pagination" data-component="desktop_select-branch_content_pagination" data-slot="pagination" aria-hidden="true" inert className="invisible mt-auto">
                    <FooterNavigation
                        dataComponent="desktop_select-branch_content_pagination_navigation"
                        prevDataComponent="desktop_select-branch_content_pagination_navigation_prev"
                        nextDataComponent="desktop_select-branch_content_pagination_navigation_next"
                        positionDataComponent="desktop_select-branch_content_pagination_navigation_position"
                        positionLabel={"\u00a0"}
                        positionClassName="min-w-[8ch] text-center"
                        prevLabel={"\u00a0"}
                        nextLabel={"\u00a0"}
                        prevVariant="outline"
                        nextVariant="outline"
                        prevDisabled
                        nextDisabled
                        onPrev={() => undefined}
                        onNext={() => undefined}
                        prevClassName="w-1/4 min-w-[96px] justify-self-start"
                        nextClassName="w-1/4 min-w-[96px] justify-self-end"
                    />
                </div>
            </AuthPanel>
        );
    }

    if (error) {
        return (
            <AuthPanel
                disableAnimation
                dataComponents={{
                    container: "desktop_select-branch",
                    card: "desktop_select-branch_container",
                    header: "desktop_select-branch_header",
                    title: "desktop_select-branch_title",
                    subtitle: "desktop_select-branch_subtitle",
                    content: "desktop_select-branch_content",
                }}
                containerClassName="!h-full min-h-0 items-center overflow-hidden py-0 md:py-0"
                className="h-[70vh] overflow-hidden gap-5 !p-5 sm:!p-6 [&_[data-component='select-branch-title']]:!text-[1.72rem] md:[&_[data-component='select-branch-title']]:!text-[1.5rem] [&_[data-component='select-branch-subtitle']]:!max-w-[30ch] [&_[data-component='select-branch-subtitle']]:!text-[0.82rem] md:[&_[data-component='select-branch-subtitle']]:!text-[0.76rem]"
                contentClassName="min-h-0 flex-1 gap-5"
                title="지점을 불러오지 못했습니다"
                subtitle="권한 확인 또는 다시 로그인이 필요할 수 있습니다."
            >
                <div data-component="desktop_select-branch_error" className="flex flex-col items-center gap-4 text-center">
                    <p className="rounded-full bg-destructive/10 px-3 py-1 text-sm font-semibold text-destructive">
                        {error}
                    </p>
                    <div data-component="desktop_select-branch_error_actions" data-slot="error-actions" className="flex gap-3">
                        <Button data-component="desktop_select-branch_error_actions_retry" data-slot="retry" onClick={handleRetry}>
                            다시 시도
                        </Button>
                        <Button
                            data-component="desktop_select-branch_error_actions_login"
                            data-slot="login"
                            variant="outline"
                            onClick={() => router.push(appendSafeReturnPath("/login", returnPath))}
                        >
                            로그인 페이지로 돌아가기
                        </Button>
                    </div>
                </div>
            </AuthPanel>
        );
    }

    if (branches.length === 0) {
        return (
            <AuthPanel
                disableAnimation
                dataComponents={{
                    container: "desktop_select-branch",
                    card: "desktop_select-branch_container",
                    header: "desktop_select-branch_header",
                    title: "desktop_select-branch_title",
                    subtitle: "desktop_select-branch_subtitle",
                    content: "desktop_select-branch_content",
                }}
                containerClassName="!h-full min-h-0 items-center overflow-hidden py-0 md:py-0"
                className="h-[70vh] overflow-hidden gap-5 !p-5 sm:!p-6 [&_[data-component='select-branch-title']]:!text-[1.72rem] md:[&_[data-component='select-branch-title']]:!text-[1.5rem] [&_[data-component='select-branch-subtitle']]:!max-w-[30ch] [&_[data-component='select-branch-subtitle']]:!text-[0.82rem] md:[&_[data-component='select-branch-subtitle']]:!text-[0.76rem]"
                contentClassName="min-h-0 flex-1 gap-5"
                title="접근 가능한 지점이 없습니다"
                subtitle="관리자에게 지점 접근 권한을 요청한 뒤 다시 시도해 주세요."
            >
                <div data-component="desktop_select-branch_empty-state" className="flex flex-col items-center gap-6 text-center">
                    <div data-component="desktop_select-branch_empty-state_icon" className="flex h-16 w-16 items-center justify-center rounded-full bg-v3-primary/8 text-v3-primary">
                        <Building2 className="h-8 w-8" />
                    </div>
                    <div data-component="desktop_select-branch_empty-state_copy">
                        <p className="text-sm text-v3-text-muted">
                            권한이 부여되면 이 페이지를 새로고침하세요.
                        </p>
                    </div>
                    <div data-component="desktop_select-branch_empty-state_actions" data-slot="empty-actions" className="flex gap-3">
                        <Button data-component="desktop_select-branch_empty-state_actions_refresh" data-slot="refresh" onClick={() => window.location.reload()}>
                            새로고침
                        </Button>
                        <Button
                            data-component="desktop_select-branch_empty-state_actions_logout"
                            data-slot="logout"
                            variant="outline"
                            onClick={handleLogout}
                            loading={loggingOut}
                            loadingLabel="로그아웃 중"
                            disabled={loggingOut}
                        >
                            로그아웃
                        </Button>
                    </div>
                </div>
            </AuthPanel>
        );
    }

    const getRoleBadgeVariant = (role: string) => {
        switch (role) {
            case "owner":
                return "secondary";
            case "admin":
                return "default";
            default:
                return "outline";
        }
    };

    const totalPages = Math.max(1, Math.ceil(branches.length / BRANCHES_PER_PAGE));
    const pageStartIndex = (currentPage - 1) * BRANCHES_PER_PAGE;
    const paginatedBranches = branches.slice(
        pageStartIndex,
        pageStartIndex + BRANCHES_PER_PAGE,
    );



    return (
        <AuthPanel
            disableAnimation
            dataComponents={{
                container: "desktop_select-branch",
                card: "desktop_select-branch_container",
                header: "desktop_select-branch_header",
                title: "desktop_select-branch_title",
                subtitle: "desktop_select-branch_subtitle",
                content: "desktop_select-branch_content",
            }}
            containerClassName="!h-full min-h-0 items-center overflow-hidden py-0 md:py-0"
            className="h-[70vh] overflow-hidden gap-5 !p-5 sm:!p-6 [&_[data-component='select-branch-title']]:!text-[1.72rem] md:[&_[data-component='select-branch-title']]:!text-[1.5rem] [&_[data-component='select-branch-subtitle']]:!max-w-[30ch] [&_[data-component='select-branch-subtitle']]:!text-[0.82rem] md:[&_[data-component='select-branch-subtitle']]:!text-[0.76rem]"
            contentClassName="min-h-0 flex-1 gap-5"
            title="지점 선택"
            subtitle="지점을 선택해 주세요."
        >
            {selectionError && (
                <Alert data-component="desktop_select-branch_content_selection-error" variant="destructive">
                    <AlertDescription data-component="desktop_select-branch_content_selection-error_description">
                        {selectionError}
                    </AlertDescription>
                </Alert>
            )}
            <div key="branch-list" data-component="desktop_select-branch_list" data-slot="branch-list" className="-mx-1 -my-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 py-1">
                {paginatedBranches.map((org) => (
                    <SelectableItemFrame key={org.id} asChild isSelected={false} isInteractive>
                        <Button
                            data-component="desktop_select-branch_list_card"
                            className="h-auto min-h-0 w-full shrink-0 justify-start p-0 text-left font-normal"
                            type="button"
                            variant="ghost"
                            aria-label={`${org.name} 지점 선택`}
                            aria-busy={selecting ? "true" : undefined}
                            disabled={Boolean(selecting)}
                            onClick={() => !selecting && handleSelectBranch(org.id)}
                        >
                            <span className="block w-full p-4">
                                <span data-component="desktop_select-branch_list_card-row" className="flex items-center justify-between gap-4">
                                    <span data-component="desktop_select-branch_list_card-row_main" className="flex items-center gap-3">
                                        <Avatar className="h-11 w-11 rounded-[18px] bg-[linear-gradient(180deg,hsl(214,100%,34%),hsl(214,92%,28%))] ring-1 ring-v3-primary/15">
                                            <AvatarFallback className="rounded-[18px] bg-transparent text-primary-foreground">
                                                <Building2 className="w-5 h-5" />
                                            </AvatarFallback>
                                        </Avatar>
                                        <span data-component="desktop_select-branch_list_card-row_main_text" className="flex min-w-0 flex-col gap-1">
                                            <span className="text-base font-semibold tracking-[-0.02em] text-v3-dark">
                                                {org.name}
                                            </span>
                                            {org.description && (
                                                <span className="text-sm leading-5 text-v3-text-muted">
                                                    {org.description}
                                                </span>
                                            )}
                                        </span>
                                    </span>
                                    {selecting === org.id ? (
                                        <LoadingState data-component="desktop_select-branch_list_card-row_spinner" label="지점 선택 중" size="sm" inline />
                                    ) : (
                                        <Badge
                                            variant={getRoleBadgeVariant(org.role)}
                                            className="px-2.5 py-1 text-[0.72rem] font-semibold"
                                        >
                                            {getRoleLabel(org.role)}
                                        </Badge>
                                    )}
                                </span>
                            </span>
                        </Button>
                    </SelectableItemFrame>
                ))}
            </div>
            <div key="pagination" data-component="desktop_select-branch_content_pagination" data-slot="pagination" className="mt-auto">
                <FooterNavigation
                    dataComponent="desktop_select-branch_content_pagination_navigation"
                    prevDataComponent="desktop_select-branch_content_pagination_navigation_prev"
                    nextDataComponent="desktop_select-branch_content_pagination_navigation_next"
                    positionDataComponent="desktop_select-branch_content_pagination_navigation_position"
                    positionLabel={`${currentPage} / ${totalPages}`}
                    positionClassName="min-w-[8ch] text-center"
                    prevVariant="outline"
                    nextVariant="outline"
                    prevDisabled={currentPage === 1 || Boolean(selecting)}
                    nextDisabled={currentPage === totalPages || Boolean(selecting)}
                    onPrev={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                    onNext={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
                    prevClassName="w-1/4 min-w-[96px] justify-self-start"
                    nextClassName="w-1/4 min-w-[96px] justify-self-end"
                />
            </div>
        </AuthPanel>
    );
}
