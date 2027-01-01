"use client";

import type { ServiceRecordHouseholdResetResult } from "@babyjamjam/shared/utils";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type MouseEvent,
} from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "use-debounce";
import { summarizeErrorForLog, normalizeApiError } from "@babyjamjam/shared";
import {
    Workflow,
    Users,
    Calendar,
    CalendarDays,
    Plus,
    Clock,
    UserCheck,
    AlertTriangle,
    MoreVertical,
    Pencil,
    RotateCcw,
    Trash2,
    FileSignature,
    CalendarCheck,
    Send,
} from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useActiveBranchId } from "@/features/system-templates/branch-context";
import {
    useClientDirectory,
    useClientListSummary,
    useDeleteClient,
    useClient,
} from "@/features/clients/hooks/use-clients";
import { useSendClientReceipt } from "@/features/clients/hooks/use-send-client-receipt";
import { SendClientReceiptDialog } from "@/components/app/clients/SendClientReceiptDialog";
import { useResetServiceRecordHousehold } from "@/features/service-records/hooks/use-service-records";
import { useToast } from "@/hooks/use-toast";
import type { Client } from "@/lib/client/types";
import { canEditServiceRecordSchedule, type ClientListTab } from "@/features/clients/types";
import {
    getClientBadgeAvatarClassName,
    getClientAvatarBadge,
    getClientBadges,
    prioritizeClientBadges,
} from "@/lib/client/badges";
import {
    CLIENT_FORM_STEPPER_STEPS,
    ClientFormDialog,
    ClientFormPanel,
} from "@/components/app/clients/ClientFormDialog";
import { MaternityContractDialog } from "@/components/app/clients/MaternityContractDialog";
import { canCreateNewContractDocument } from "@/components/app/contracts/ContractClientSelector";
import { ServiceRecordMissingStatMini } from "@/components/app/clients/ServiceRecordMissingStatMini";
import { ClientDetailPanel, type ClientDetailTabKey } from "@/components/app/clients/ClientDetailPanel";
import { getClientDisplayLabel } from "@/components/app/clients/client-display";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { PeriodMismatchIndicator } from "@/components/app/ui/period-mismatch-indicator";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { StaleDataNotice } from "@/components/app/ui/StaleDataNotice";
import { AutomationStatusNotice } from "@/components/app/ui/automation-status-notice";
import { NotificationOneButtonModal } from "@/components/app/ui/NotificationOneButtonModal";
import { ClientDetailModal } from "@/components/app/clients/ClientDetailModal";
import { ServiceRecordLinkResetResultModal, ServiceRecordLinkResetScope } from "@/components/app/clients/ServiceRecordLinkResetResultModal";
import { ServiceRecordScheduleDialog } from "@/components/app/service-record/ServiceRecordScheduleDialog";
import { useLocale } from "@/providers/LocaleProvider";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import { t } from "@/lib/i18n/translations";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
    StatsBar,
    SplitLayout,
    ListPanel,
    DetailPanel,
    InfoCard,
    ClientListStatus,
    AnimatedSlotList,
    AnimatedSlotListItemContent,
    HeaderActionButton,
    EmptyState,
    PageSection,
    ListEmptyState,
    SectionNav,
    SteppedWizardStepper,
} from "@/components/app/v3";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { settingsApi, type ClientRegistrationPolicy } from "@/services/api";

const FILTER_CHIPS: Array<{ label: string; value: ClientListTab }> = [
    { label: "전체", value: "all" },
    { label: "예약 전", value: "pre_booking" },
    { label: "대기", value: "waiting" },
    { label: "교체 요청", value: "replacement_requested" },
    { label: "진행중", value: "active" },
    { label: "기록 미완료", value: "record_incomplete" },
    { label: "완료", value: "completed" },
    { label: "중단", value: "terminated" },
];

const CLIENT_SECTIONS = [
    { id: "list", label: "고객 목록", icon: Users },
    { id: "automation", label: "자동화", icon: Workflow },
] as const;

type ClientSectionId = (typeof CLIENT_SECTIONS)[number]["id"];

interface ClientCreateEntry {
    action: HTMLButtonElement;
    scrollPositions: Array<{ element: HTMLElement; top: number; left: number }>;
}

type PendingCreateDiscardAction =
    | { type: "filter"; filter: ClientListTab }
    | { type: "select"; client: Client }
    | { type: "back" }
    | { type: "close" }
    | { type: "section"; section: ClientSectionId };

type ClientAutomationItem = {
    id: "eformsign-auto-client-registration";
    title: string;
    subtitle: string;
    icon: typeof FileSignature;
};

const CLIENT_AUTOMATION_ITEMS: readonly ClientAutomationItem[] = [
    {
        id: "eformsign-auto-client-registration",
        title: "전자문서 자동 고객 등록",
        subtitle: "eformsign 계약서가 도착하면 고객 정보가 자동으로 등록됩니다.",
        icon: FileSignature,
    },
];

function ClientAutomationSection() {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data: policy, isLoading } = useQuery({
        queryKey: ["settings", "client-registration-policy"],
        queryFn: settingsApi.getClientRegistrationPolicy,
    });
    const [selectedAutomationId, setSelectedAutomationId] = useState<ClientAutomationItem["id"] | null>(null);
    const updatePolicy = useMutation({
        mutationFn: settingsApi.updateClientRegistrationPolicy,
        onMutate: async ({ clientAutoRegistration }: { clientAutoRegistration?: boolean }) => {
            await queryClient.cancelQueries({ queryKey: ["settings", "client-registration-policy"] });
            const previous = queryClient.getQueryData<ClientRegistrationPolicy>(["settings", "client-registration-policy"]);
            queryClient.setQueryData<ClientRegistrationPolicy>(["settings", "client-registration-policy"], (current) =>
                current && clientAutoRegistration !== undefined ? { ...current, clientAutoRegistration } : current,
            );
            return { previous };
        },
        onError: (_error, _variables, context) => {
            if (context?.previous) queryClient.setQueryData(["settings", "client-registration-policy"], context.previous);
            // Registered problem message (verified) or locally authored copy — the
            // mutation outcome is surfaced, never silently swallowed.
            const normalized = normalizeApiError(_error, { locale: "ko-KR", operation: "mutation" });
            toast({ variant: "destructive", description: normalized.verified ? normalized.message : "고객 자동 등록 설정을 저장하지 못했어요" });
        },
        onSuccess: (saved) => queryClient.setQueryData(["settings", "client-registration-policy"], saved),
        onSettled: async () => { await queryClient.invalidateQueries({ queryKey: ["settings", "client-registration-policy"] }); },
    });
    const selectedAutomation =
        CLIENT_AUTOMATION_ITEMS.find((item) => item.id === selectedAutomationId) ?? null;
    const selectedAutomationEnabled = selectedAutomation ? policy?.clientAutoRegistration === true : false;

    return (
        <section
            data-component="desktop_clients_page_sections_section-content_automation-section"
            className="flex h-full min-h-0 flex-1 flex-col"
        >
            <SplitLayout data-component="desktop_clients_page_sections_section-content_automation-section_split-layout"
                hasSelection={selectedAutomation !== null}
                onBack={() => setSelectedAutomationId(null)}
            >
                <ListPanel data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_list-panel"
                    title="고객 자동화"
                    subtitle="고객 등록과 문서 흐름을 자동화합니다."
                >
                    <div
                        data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_list-panel_content"
                        className="space-y-2"
                    >
                        <AnimatedSlotList<ClientAutomationItem>
                            items={CLIENT_AUTOMATION_ITEMS}
                            isLoading={false}
                            className="space-y-2"
                            getItemKey={(item) => item.id}
                            itemVariant="card"
                            getSlotState={({ item }) => ({
                                isActive: item?.id === selectedAutomationId,
                                isInteractive: Boolean(item),
                            })}
                            onSlotClick={(item) => setSelectedAutomationId(item.id)}
                            render={({ item }) => {
                                if (!item) return null;

                                return (
                                    <AnimatedSlotListItemContent
                                        data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_list-panel_content_item"
                                        icon={item.icon}
                                        iconContainerClassName="text-v3-primary"
                                        title={item.title}
                                        subtitle={item.subtitle}
                                        status={(
                                            <Switch
                                                data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_list-panel_content_item_toggle"
                                                aria-label={`${item.title} 사용`}
                                                checked={policy?.clientAutoRegistration === true}
                                                disabled={isLoading || updatePolicy.isPending}
                                                onClick={(event) => event.stopPropagation()}
                                                onCheckedChange={(checked) => updatePolicy.mutate({ clientAutoRegistration: checked })}
                                                className="ml-auto shrink-0"
                                            />
                                        )}
                                    />
                                );
                            }}
                        />
                    </div>
                </ListPanel>

                {selectedAutomation ? (
                    <DetailPanel data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_detail-panel"
                        compactBackLabel="자동화 목록으로 돌아가기"
                        title={selectedAutomation.title}
                        subtitle={selectedAutomation.subtitle}
                    >
                        <InfoCard
                            data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_detail-panel_info-card"
                            title="자동화 안내"
                        >
                            <AutomationStatusNotice
                                data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_detail-panel_info-card_notice"
                                enabled={selectedAutomationEnabled}
                                automation={policy?.automation}
                            />
                        </InfoCard>
                    </DetailPanel>
                ) : (
                    <DetailPanel data-component="desktop_clients_page_sections_section-content_automation-section_split-layout_detail-panel-empty"
                        overlay={(
                            <ListEmptyState
                                icon={Workflow}
                                message="왼쪽 목록에서 자동화 항목을 선택해 주세요."
                                className="flex-none min-h-0"
                            />
                        )}
                    >
                        {null}
                    </DetailPanel>
                )}
            </SplitLayout>
        </section>
    );
}

export default function ClientsPage() {
    const locale = useLocale();
    const authUserQuery = useGetAuthUser();
    const canManageBranchFeatures = canManageBranchFromAuthQuery(authUserQuery);
    const router = useRouter();
    const searchParams = useSearchParams();
    const activeBranchId = useActiveBranchId();
    const clientIdParam = searchParams.get("id");
    const shouldOpenClientFormFromUrl = searchParams.get("openClientForm") === "1";

    const [selectedClient, setSelectedClient] = useState<Client | null>(null);
    const [isCreatingClient, setIsCreatingClient] = useState(false);
    const [isCreateFormDirty, setIsCreateFormDirty] = useState(false);
    const [pendingCreateDiscard, setPendingCreateDiscard] = useState<PendingCreateDiscardAction | null>(null);
    const [urlSelectionSuppressed, setUrlSelectionSuppressed] = useState(false);
    const [formDialogOpen, setFormDialogOpen] = useState(false);
    const [editingClient, setEditingClient] = useState<Client | null>(null);
    const pendingEditReadRef = useRef<object | null>(null);
    const [maternityContractClient, setMaternityContractClient] = useState<Client | null>(null);
    const [deleteTargetClientId, setDeleteTargetClientId] = useState<number | null>(null);
    const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null);
    const [resetLinkTarget, setResetLinkTarget] = useState<{ clientId: number; branchId: string | null } | null>(null);
    const [resetLinkResult, setResetLinkResult] = useState<(ServiceRecordHouseholdResetResult & { branchId: string | null }) | null>(null);
    const resetLinkInFlight = useRef(false);
    const { reset: resetHousehold, review, discard } = useResetServiceRecordHousehold(resetLinkTarget?.branchId === activeBranchId ? resetLinkTarget.clientId : null);
    const [isResettingLink, setIsResettingLink] = useState(false);
    const [serviceRecordScheduleClient, setServiceRecordScheduleClient] = useState<Client | null>(null);
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [searchQuery, setSearchQuery] = useState("");
    const [activeFilter, setActiveFilter] = useState<ClientListTab>("all");
    const [activeSection, setActiveSection] = useState<ClientSectionId>("list");
    const [clientFormActiveStep, setClientFormActiveStep] = useState(0);
    const [tabRequest, setTabRequest] = useState<{ clientId: number; tab: ClientDetailTabKey; nonce: number; caseId?: string } | null>(null);
    const tabRequestNonce = useRef(0);
    const [detailModalOpen, setDetailModalOpen] = useState(false);
    const [previousClientIdParam, setPreviousClientIdParam] = useState(clientIdParam);

    // Resolve a new URL selection before committing the detail panel and its receipt action.
    if (previousClientIdParam !== clientIdParam) {
        setPreviousClientIdParam(clientIdParam);
        setTabRequest(request => request?.clientId === Number(clientIdParam) ? request : null);
        if (clientIdParam) {
            setSelectedClient(null);
            setUrlSelectionSuppressed(false);
        }
    }

    const [debouncedSearchQuery] = useDebounce(searchQuery.trim(), 300);
    const isSearchSettled = searchQuery.trim() === debouncedSearchQuery;
    const directory = useClientDirectory({
        search: debouncedSearchQuery || undefined,
        tab: activeFilter,
        limit: 20,
    });
    // The stats bar describes the whole branch: searching the list must not change or reload it.
    const listSummary = useClientListSummary();
    const deleteClient = useDeleteClient();
    const previousBranchIdRef = useRef<string | null | undefined>(undefined);
    const createdClientSelectionRef = useRef<Client | null>(null);
    const clientDetailRef = useRef<HTMLDivElement>(null);
    const createEntryRef = useRef<ClientCreateEntry | null>(null);
    const restoreCreateEntryRef = useRef<ClientCreateEntry | null>(null);
    const discardCloseFocusRef = useRef<HTMLButtonElement | null>(null);

    const effectiveClientIdParam = urlSelectionSuppressed ? null : clientIdParam;
    const effectiveOpenClientForm = urlSelectionSuppressed ? false : shouldOpenClientFormFromUrl;

    const {
        data: clientFromParam,
        isBranchContextReady: isClientDetailBranchContextReady,
        isError: isClientFromParamError,
        isFetching: isClientFromParamFetching,
        refetch: refetchClientFromParam,
    } = useClient(selectedClient?.id ?? Number(effectiveClientIdParam ?? 0));

    const clients = useMemo(
        () => isSearchSettled && directory.isBranchContextReady ? directory.clients : [],
        [directory.clients, directory.isBranchContextReady, isSearchSettled],
    );
    const matchedTotal = isSearchSettled && directory.isBranchContextReady && directory.data !== undefined
        ? directory.matchedTotal
        : null;
    const summary = listSummary.isBranchContextReady ? listSummary.data : undefined;
    const selectedClientFromList = useMemo(
        () => {
            if (!selectedClient) return null;
            const listedClient = clients.find((client) => client.id === selectedClient.id);
            if (listedClient && listedClient.bookingConfirmedAt == null && selectedClient.bookingConfirmedAt != null) {
                return { ...listedClient, bookingConfirmedAt: selectedClient.bookingConfirmedAt, serviceStatus: selectedClient.serviceStatus };
            }
            return listedClient ?? selectedClient;
        },
        [clients, selectedClient]
    );
    const clientFromParamList = useMemo(() => {
        if (!effectiveClientIdParam) return null;

        const parsedClientId = Number(effectiveClientIdParam);
        if (!Number.isFinite(parsedClientId)) return null;

        return clients.find((client) => client.id === parsedClientId) ?? null;
    }, [clients, effectiveClientIdParam]);
    const isBranchScopeStable = previousBranchIdRef.current === undefined
        || previousBranchIdRef.current === activeBranchId;
    const activeSelectedClient = directory.isBranchContextReady
        && isClientDetailBranchContextReady
        && isBranchScopeStable
        ? selectedClientFromList ?? (effectiveClientIdParam ? clientFromParamList ?? clientFromParam ?? null : null)
        : null;
    // A deep-linked client whose own query failed with nothing cached: the detail slot must say
    // the load failed instead of the "select a client" placeholder (which reads as "nothing here").
    // Loading and paused (offline) keep the placeholder; there is no loading state for this slot.
    const isDeepLinkedClientLoadFailed = Boolean(effectiveClientIdParam)
        && isClientDetailBranchContextReady
        && isClientFromParamError
        && clientFromParam === undefined
        && activeSelectedClient === null;
    const panelFormClient = formDialogOpen ? null : editingClient;
    const shouldShowClientFormPanel = isCreatingClient || effectiveOpenClientForm || panelFormClient !== null;
    useLayoutEffect(() => {
        const entry = restoreCreateEntryRef.current;
        if (shouldShowClientFormPanel || !entry) return;

        restoreCreateEntryRef.current = null;
        for (const { element, top, left } of entry.scrollPositions) {
            element.scrollTop = top;
            element.scrollLeft = left;
        }
        entry.action.focus({ preventScroll: true });
    }, [shouldShowClientFormPanel]);

    const receiptClientId = activeSection === "list" && !shouldShowClientFormPanel
        ? activeSelectedClient?.id ?? null
        : null;
    const receipt = useSendClientReceipt(
        activeBranchId,
        receiptClientId,
        clientFromParam?.id === receiptClientId ? clientFromParam?.copaymentReceivedDate : undefined,
    );

    const isDirectoryInitialLoading = !isSearchSettled || directory.isInitialLoading;
    const isSummaryInitialLoading = listSummary.isInitialLoading;
    const stats = {
        thisMonthCount: summary?.dueDate.thisMonth ?? "—",
        nextMonthCount: summary?.dueDate.nextMonth ?? "—",
        activeCount: summary?.byTab.active ?? "—",
        pendingCount: summary?.byTab.waiting ?? "—",
        endingSoonCount: summary?.serviceEnd.count ?? "—",
    };
    const clearClientSelectionSources = useCallback(() => {
        pendingEditReadRef.current = null;
        setEditingClient(null);
        setFormDialogOpen(false);
        setTabRequest(null);
        createdClientSelectionRef.current = null;
        createEntryRef.current = null;
        restoreCreateEntryRef.current = null;
        setSelectedClient(null);
        setIsCreatingClient(false);
        setClientFormActiveStep(0);
        if (clientIdParam || shouldOpenClientFormFromUrl) {
            setUrlSelectionSuppressed(true);
            router.replace("/clients");
        }
    }, [clientIdParam, router, shouldOpenClientFormFromUrl]);
    useEffect(() => {
        if (urlSelectionSuppressed && !clientIdParam && !shouldOpenClientFormFromUrl) {
            setUrlSelectionSuppressed(false);
        }
    }, [clientIdParam, shouldOpenClientFormFromUrl, urlSelectionSuppressed]);
    useEffect(() => {
        const previousBranchId = previousBranchIdRef.current;
        if (previousBranchId !== undefined && previousBranchId !== null && previousBranchId !== activeBranchId) {
            clearClientSelectionSources();
            setIsCreateFormDirty(false);
            setPendingCreateDiscard(null);
        }
        previousBranchIdRef.current = activeBranchId;
    }, [activeBranchId, clearClientSelectionSources]);

    const applySectionChange = (nextSection: ClientSectionId) => {
        setActiveSection(nextSection);
        if (nextSection === "automation") {
            clearClientSelectionSources();
            setIsCreateFormDirty(false);
            setPendingCreateDiscard(null);
        }
    };

    const handleSectionSelect = (sectionId: string) => {
        if (formDialogOpen || pendingCreateDiscard !== null) return;

        const nextSection = CLIENT_SECTIONS.find((section) => section.id === sectionId)?.id;
        if (!nextSection || nextSection === activeSection) return;

        if (shouldShowClientFormPanel && isCreateFormDirty) {
            setPendingCreateDiscard({ type: "section", section: nextSection });
            return;
        }

        applySectionChange(nextSection);
    };

    const handleAddNew = (event?: MouseEvent<HTMLButtonElement>) => {
        if (formDialogOpen || pendingCreateDiscard !== null) return;
        if (shouldShowClientFormPanel) return;

        const action = event?.currentTarget;
        if (action) {
            const listScroll = action
                .closest('[data-slot="list-panel"]')
                ?.querySelector<HTMLElement>('[data-slot="list-panel-content"]');
            const detailScroll = clientDetailRef.current
                ?.querySelector<HTMLElement>('[data-slot="detail-panel-scroll-content"]');
            const scrollPositions = [listScroll, detailScroll].flatMap(element =>
                element ? [{ element, top: element.scrollTop, left: element.scrollLeft }] : [],
            );
            createEntryRef.current = { action, scrollPositions };
        }
        pendingEditReadRef.current = null;
        setClientFormActiveStep(0);
        setIsCreatingClient(true);
    };

    const handleSelectServiceRecordMissingClient = (clientId: number, caseId?: string): boolean => {
        if (formDialogOpen || pendingCreateDiscard !== null) return false;
        if (shouldShowClientFormPanel && isCreateFormDirty) return false;
        createEntryRef.current = null;
        pendingEditReadRef.current = null;
        setEditingClient(null);
        setActiveSection("list");
        setIsCreatingClient(false);
        setClientFormActiveStep(0);
        setIsCreateFormDirty(false);
        setUrlSelectionSuppressed(false);
        // The URL owns selection, including when it already names this client.
        setSelectedClient(null);
        setTabRequest({ clientId, tab: "service-records", nonce: ++tabRequestNonce.current, caseId });
        router.replace(`/clients?id=${clientId}`);
        return true;
    };

    const applyClientSelection = (client: Client) => {
        setTabRequest(null);
        setActiveSection("list");
        clearClientSelectionSources();
        setSelectedClient(client);
        setIsCreateFormDirty(false);
        setPendingCreateDiscard(null);
    };

    const handleSelectClient = (client: Client) => {
        if (formDialogOpen || pendingCreateDiscard !== null) return;

        if (shouldShowClientFormPanel && isCreateFormDirty) {
            setPendingCreateDiscard({ type: "select", client });
            return;
        }

        applyClientSelection(client);
    };

    const handleEdit = async (client: Client) => {
        const read = {};
        pendingEditReadRef.current = read;
        const result = await refetchClientFromParam();
        if (pendingEditReadRef.current !== read) return;
        pendingEditReadRef.current = null;
        if (!result.isSuccess || result.data.id !== client.id) {
            toast({ variant: "destructive", description: "고객 정보를 불러오지 못했어요. 다시 시도해 주세요." });
            return;
        }
        setEditingClient(result.data);
        setFormDialogOpen(true);
        setClientFormActiveStep(0);
    };

    const handleDeleteRequest = (id: number) => {
        setDeleteTargetClientId(id);
    };

    const handleResetServiceRecordLinkConfirm = async () => {
        if (!resetLinkTarget || resetLinkTarget.branchId !== activeBranchId || !review.scope || resetLinkInFlight.current) return;

        resetLinkInFlight.current = true;
        setIsResettingLink(true);
        try {
            const result = await resetHousehold(resetLinkTarget.clientId, review.scope);
            discard();
            if (!result) {
                setResetLinkTarget(null);
                toast({ variant: "destructive",
                    description: "배정이 변경되었어요. 재설정할 제공기록지를 다시 확인해 주세요",
                });
                return;
            }

            setResetLinkTarget(null);
            setResetLinkResult({ ...result, branchId: activeBranchId });
        } catch {
            toast({
                description: "제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요",
                variant: "destructive",
            });
        } finally {
            resetLinkInFlight.current = false;
            setIsResettingLink(false);
        }
    };

    const handleServiceRecordScheduleSaved = async () => {
        // The client form reads the toggles and dates from the client query.
        await queryClient.invalidateQueries({ queryKey: ["clients"] });
    };

    const handleCopyResetServiceRecordLink = async (serviceRecordUrl: string) => {
        try {
            await navigator.clipboard.writeText(serviceRecordUrl);
            toast({ variant: "success", description: "제공기록지 링크를 복사했어요" });
        } catch {
            toast({
                description: "링크를 복사하지 못했어요. 링크를 직접 선택해 복사해 주세요",
                variant: "destructive",
            });
        }
    };

    const handleDeleteConfirm = async () => {
        if (deleteTargetClientId === null) return;

        const clientId = deleteTargetClientId;
        setDeleteTargetClientId(null);

        try {
            await deleteClient.mutateAsync(clientId);
            setSelectedClient((currentClient) => (
                currentClient?.id === clientId ? null : currentClient
            ));
        } catch (err) {
            console.error("Failed to delete client:", summarizeErrorForLog(err));
            // Registered problem message (verified) or locally authored copy —
            // upstream body messages are never rendered.
            const normalized = normalizeApiError(err, { locale: "ko-KR", operation: "mutation" });
            setDeleteErrorMessage(
                normalized.verified ? normalized.message : "고객 삭제에 실패했어요. 다시 시도해 주세요.",
            );
        }
    };

    const applyFilterChange = (nextFilter: ClientListTab) => {
        setActiveFilter(nextFilter);
        clearClientSelectionSources();
        setIsCreateFormDirty(false);
        setPendingCreateDiscard(null);
    };

    const handleBookingConfirmed = (booking: Pick<Client, "id" | "bookingConfirmedAt" | "serviceStatus">) => {
        setSelectedClient((currentClient) => {
            const snapshot = currentClient ?? activeSelectedClient;
            return snapshot?.id === booking.id
                ? { ...snapshot, bookingConfirmedAt: booking.bookingConfirmedAt, serviceStatus: booking.serviceStatus }
                : currentClient;
        });
    };

    const handleFilterChange = (nextFilter: string) => {
        if (formDialogOpen || pendingCreateDiscard !== null) return;

        const normalizedFilter = FILTER_CHIPS.find((item) => item.value === nextFilter)?.value;
        if (!normalizedFilter || normalizedFilter === activeFilter) return;

        if (shouldShowClientFormPanel && isCreateFormDirty) {
            setPendingCreateDiscard({ type: "filter", filter: normalizedFilter });
            return;
        }

        applyFilterChange(normalizedFilter);
    };

    const handleCompactBack = () => {
        if (formDialogOpen || pendingCreateDiscard !== null) return;

        if (shouldShowClientFormPanel) {
            if (isCreateFormDirty) {
                setPendingCreateDiscard({ type: "back" });
                return;
            }

            if (!isCreatingClient) {
                handleClientFormPanelClose();
                return;
            }
        }

        clearClientSelectionSources();
    };

    const handleFormDialogClose = () => {
        setFormDialogOpen(false);
        setEditingClient(null);

        if (shouldOpenClientFormFromUrl) {
            router.replace("/clients");
        }
    };

    const handleClientFormDialogSuccess = (client: Client) => {
        setSelectedClient((currentClient) => {
            if (!currentClient || currentClient.id === client.id) {
                return client;
            }

            return currentClient;
        });
        setEditingClient((currentClient) => (
            currentClient?.id === client.id ? client : currentClient
        ));
    };
    const handleMaternityContractSuccess = async () => {
        await queryClient.invalidateQueries({ queryKey: ["clients"] });
    };

    const handleCreateFormDirtyChange = useCallback((dirty: boolean) => {
        setIsCreateFormDirty(dirty);
    }, []);

    const handleFormPanelBeforeClose = useCallback(() => {
        if (!isCreateFormDirty) return true;

        setPendingCreateDiscard({ type: "close" });
        return false;
    }, [isCreateFormDirty]);

    const handleClientFormPanelClose = () => {
        const createdClient = createdClientSelectionRef.current;
        createdClientSelectionRef.current = null;
        setIsCreatingClient(false);
        setEditingClient(null);
        setClientFormActiveStep(0);
        setIsCreateFormDirty(false);
        setPendingCreateDiscard(null);

        if (createdClient) {
            setSelectedClient(createdClient);
            if (clientIdParam || shouldOpenClientFormFromUrl) {
                setUrlSelectionSuppressed(true);
                router.replace("/clients");
            }
            return;
        }

        if (panelFormClient) return;
        if (isCreatingClient) {
            restoreCreateEntryRef.current = createEntryRef.current;
            createEntryRef.current = null;
            return;
        }
        clearClientSelectionSources();
    };

    const handleClientFormPanelSuccess = (client: Client) => {
        createdClientSelectionRef.current = client;
        createEntryRef.current = null;
        setTabRequest(null);
        setIsCreatingClient(false);
        setSelectedClient(client);
        setClientFormActiveStep(0);
        setIsCreateFormDirty(false);
        setPendingCreateDiscard(null);
    };

    const handleDiscardCreateDraft = () => {
        if (pendingCreateDiscard === null) return;

        const action = pendingCreateDiscard;
        setPendingCreateDiscard(null);
        setIsCreateFormDirty(false);

        if (action.type === "filter") {
            applyFilterChange(action.filter);
            return;
        }
        if (action.type === "section") {
            applySectionChange(action.section);
            return;
        }

        if (action.type === "close") {
            discardCloseFocusRef.current = createEntryRef.current?.action ?? null;
            handleClientFormPanelClose();
            return;
        }
        setIsCreatingClient(false);
        setClientFormActiveStep(0);
        if (action.type === "select") {
            setActiveSection("list");
            clearClientSelectionSources();
            setSelectedClient(action.client);
            return;
        }

        clearClientSelectionSources();
    };

    const handleDetailModalClose = () => {
        setDetailModalOpen(false);
        if (clientIdParam) {
            router.replace("/clients");
        }
    };

    const isDirectoryUnavailable = directory.isBranchContextUnavailable;
    const isDirectoryInitialError = isSearchSettled && directory.isInitialError;
    const isDirectoryRefreshError = isSearchSettled && directory.hasStaleData;
    // The matched count only: "89명" for the whole branch, "검색 결과 8명" while a search is applied.
    const knownListCount = matchedTotal !== null && !isDirectoryInitialError
        ? debouncedSearchQuery ? `검색 결과 ${matchedTotal}명` : `${matchedTotal}명`
        : undefined;
    const isListCountLoading = knownListCount === undefined && isDirectoryInitialLoading
        && !isDirectoryUnavailable && !isDirectoryInitialError;
    const listScopeSubtitle = knownListCount ?? (isListCountLoading ? undefined : "—");
    const listSubHeader = isDirectoryRefreshError ? (
        <StaleDataNotice
            dataComponent="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_cached-data-error"
            message="새로 불러오지 못해 최근에 확인된 목록을 표시하고 있어요"
        />
    ) : undefined;

    return (
        <PageSection name="desktop_clients_page">
            {listSummary.isInitialError ? (
                <Alert variant="destructive" data-component="desktop_clients_page_summary_error">
                    <AlertTitle>고객 요약을 불러오지 못했어요</AlertTitle>
                    <AlertDescription>
                        현재 지점의 출산 예정일과 서비스 종료 수치를 확인할 수 없어요.
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-component="desktop_clients_page_summary_error_retry"
                            className="mt-3"
                            onClick={() => void listSummary.refetch()}
                        >
                            다시 시도
                        </Button>
                    </AlertDescription>
                </Alert>
            ) : null}
            <StatsBar
                name="desktop_clients_page" density="responsive-square" showDocumentJobs="always" overflow="scroll"
                isLoading={isSummaryInitialLoading}
                trailing={<ServiceRecordMissingStatMini name="desktop_clients_page" density="responsive-square" onSelectClient={handleSelectServiceRecordMissingClient} />}
                items={[
                    { icon: Calendar, value: stats.thisMonthCount, label: "이번 달 출산 예정", counter: "명" },
                    { icon: CalendarDays, value: stats.nextMonthCount, label: "다음 달 출산 예정", counter: "명", colorIndex: 1 },
                    { icon: UserCheck, value: stats.activeCount, label: "서비스 진행중", counter: "명", colorIndex: 2 },
                    { icon: Clock, value: stats.pendingCount, label: "서비스 대기중", counter: "명", colorIndex: 1 },
                    { icon: AlertTriangle, value: stats.endingSoonCount, label: "서비스 종료 예정", counter: "명", colorIndex: 3 },
                ]}
            />

            <div
                data-component="desktop_clients_page_sections"
                data-slot="clients-sections"
                className="flex flex-1 min-h-0 flex-col gap-4 lg:flex-row lg:items-stretch"
            >
                <SectionNav
                    data-component="desktop_clients_page_sections_section-nav"
                    items={CLIENT_SECTIONS}
                    activeId={activeSection}
                    onSelect={handleSectionSelect}
                />

                <div
                    data-component="desktop_clients_page_sections_section-content"
                    className="flex min-h-0 min-w-0 flex-1 flex-col"
                >
                    {activeSection === "list" ? (
                        <section
                            data-component="desktop_clients_page_sections_section-content_list-section"
                            className="flex min-h-0 flex-1 flex-col [&_[data-slot=split-layout-panel]]:animate-none"
                        >
                            <SplitLayout data-component="desktop_clients_page_sections_section-content_list-section_split-layout"
                                hasSelection={shouldShowClientFormPanel || !!activeSelectedClient || isDeepLinkedClientLoadFailed}
                                onBack={handleCompactBack}
                            >
                <ListPanel data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel"
                    title="고객 목록"
                    subtitle={listScopeSubtitle}
                    isSubtitleLoading={isListCountLoading}
                    tabs={FILTER_CHIPS}
                    activeTab={activeFilter}
                    onTabChange={handleFilterChange}
                    searchValue={searchQuery}
                    onSearchChange={setSearchQuery}
                    searchPlaceholder={t(locale, "clients.search-placeholder")}
                    isLoading={isDirectoryInitialLoading}
                    subHeader={!isDirectoryUnavailable && !isDirectoryInitialError ? listSubHeader : undefined}
                    headerActions={
                        <HeaderActionButton
                            icon={Plus}
                            label={t(locale, "clients.add")}
                            onClick={handleAddNew}
                            data-testid="add-client-button"
                            data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_top-area_header_actions_add"
                            className={
                                shouldShowClientFormPanel
                                    ? "max-w-full shrink-0 whitespace-nowrap bg-v3-primary text-white hover:bg-v3-primary"
                                    : undefined
                            }
                        />
                    }
                    emptyState={!isDirectoryInitialLoading && !isDirectoryUnavailable && directory.isSuccessfulEmpty ? (
                        <ListEmptyState icon={Users} message={t(locale, "clients.no-data")} />
                    ) : undefined}
                >
                    <div
                        data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_content"
                        className="space-y-2"
                    >
	                        {isDirectoryUnavailable ? (
	                            <Alert variant="info" data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_unavailable">
	                                <AlertTitle>고객 목록을 확인할 수 없어요</AlertTitle>
	                                <AlertDescription>현재 지점 정보를 확인한 뒤 다시 시도해 주세요.</AlertDescription>
	                            </Alert>
	                        ) : isDirectoryInitialError ? (
	                            <Alert
	                                variant="destructive"
	                                data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_error"
	                            >
	                                <AlertTitle>고객 목록을 불러오지 못했어요</AlertTitle>
	                                <AlertDescription>
	                                    잠시 후 다시 시도해 주세요.
	                                    <Button
	                                        type="button"
	                                        variant="outline"
	                                        size="sm"
	                                        data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_error_retry"
	                                        className="mt-3"
	                                        aria-label="고객 목록 다시 시도"
	                                        onClick={() => void directory.refetch()}
	                                    >
	                                        다시 시도
	                                    </Button>
	                                </AlertDescription>
	                            </Alert>
	                        ) : (
	                        <AnimatedSlotList<Client>
	                                    items={clients}
	                                    isLoading={isDirectoryInitialLoading}
	                                    loadingCount={10}
	                                    fetchingMoreCount={3}
	                                    className="space-y-2"
	                                    itemVariant="card"
	                                    slotClassName="animate-none!"
	                                    getSlotState={({ item, isLoading }) => ({
	                                        isActive: !isLoading && item?.id === activeSelectedClient?.id,
	                                        isInteractive: !isLoading && Boolean(item),
	                                    })}
	                                    onSlotClick={(client) => handleSelectClient(client)}
	                                    hasMore={Boolean(directory.hasNextPage && !directory.isNextPageError)}
	                                    onLoadMore={() => void directory.fetchNextPage()}
	                                    isFetchingMore={directory.isFetchingNextPage}
	                                    render={({ item: client }) => {
	                                        if (!client) return null;
	                                        const clientBadges = getClientBadges(client);
	                                        const sortedClientBadges = prioritizeClientBadges(clientBadges);
	                                        const avatarClientBadge = getClientAvatarBadge(clientBadges);

	                                        return (
	                                            <AnimatedSlotListItemContent
	                                                data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_content_item"
	                                                icon={Users}
	                                                iconContainerClassName={getClientBadgeAvatarClassName(avatarClientBadge)}
	                                                title={client.name}
	                                                subtitle={
	                                                    <>
	                                                        {client.phone ? <span>{formatKoreanPhoneNumber(client.phone)}</span> : null}
	                                                        {client.address ? (
	                                                            <span className="truncate">
	                                                                {client.address.split(" ")[1] || client.address}
	                                                            </span>
	                                                        ) : null}
	                                                    </>
	                                                }
                                                    status={client.servicePeriodMismatch === true ? (
                                                        <PeriodMismatchIndicator data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_content_item_status_period-mismatch-warning" />
                                                    ) : sortedClientBadges.length > 0 ? (
                                                        <ClientListStatus
                                                            data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_content_item_status_badges"
                                                            badges={sortedClientBadges}
                                                            formatLabel={getClientDisplayLabel}
                                                        />
                                                    ) : undefined}
			                                            />
	                                        );
	                                    }}
	                                />
                        )}
                        {directory.isNextPageError ? (
                            <Alert variant="warning" data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_next-page-error">
                                <AlertTitle>고객 목록을 더 불러오지 못했어요</AlertTitle>
                                <AlertDescription>
                                    현재 {clients.length}명까지 표시하고 있어요. 마지막 페이지인지 확인하지 못했어요.
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_next-page-error_retry"
                                        className="mt-3"
                                        aria-label="고객 목록 더 불러오기 다시 시도"
                                        onClick={() => void directory.fetchNextPage()}
                                    >
                                        다시 시도
                                    </Button>
                                </AlertDescription>
                            </Alert>
                        ) : null}
	                        </div>
	                </ListPanel>

                <>
                {shouldShowClientFormPanel ? (
                    <ClientFormPanel
                        data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-panel_form-panel"
                        client={panelFormClient}
                        onClose={handleClientFormPanelClose}
                        onBeforeClose={handleFormPanelBeforeClose}
                        onDirtyChange={handleCreateFormDirtyChange}
                        onSuccess={handleClientFormPanelSuccess}
                        activeStep={clientFormActiveStep}
                        onActiveStepChange={setClientFormActiveStep}
                        renderLayout={({ content, footer }) => (
                            <DetailPanel data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-panel-form"
                                compactBackLabel="고객 목록으로 돌아가기"
                                title={panelFormClient ? t(locale, "clients.form.edit-title") : t(locale, "clients.form.add-title")}
                                subtitle={
                                    panelFormClient
                                        ? "기본 정보, 담당 인력, 서비스 조건을 한 번에 수정합니다."
                                        : "고객의 기본 정보와 서비스 조건을 단계별로 입력합니다."
                                }
                                stepper={
                                    <SteppedWizardStepper
                                        steps={CLIENT_FORM_STEPPER_STEPS}
                                        currentStep={clientFormActiveStep}
                                    />
                                }
                                footer={footer}
                            >
                                {content}
                            </DetailPanel>
                        )}
                    />
                ) : null}
                {/* Preserve the detail tab and its selected record case during in-place creation. */}
                {activeSelectedClient && (!shouldShowClientFormPanel || isCreatingClient) ? (
                    <div
                        key={activeSelectedClient.id}
                        ref={clientDetailRef}
                        data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection"
                        className="h-full min-h-0"
                        hidden={shouldShowClientFormPanel}
                    >
                        <ClientDetailPanel
                            client={activeSelectedClient}
                            tabRequest={tabRequest?.clientId === activeSelectedClient.id ? tabRequest : null}
                            dataComponentPrefix="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel"
                            messageHistoryDataComponentPrefix="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_message-history"
                            compactBackLabel="고객 목록으로 돌아가기"
                            onBookingConfirmed={handleBookingConfirmed}
                            onCreateContract={
                                canCreateNewContractDocument(activeSelectedClient)
                                    ? () => setMaternityContractClient(activeSelectedClient)
                                    : undefined
                            }
                            trailing={
                                // Avoid overlapping Radix modal layers when an action opens a dialog.
                                <DropdownMenu modal={false}>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            aria-label="고객 작업 메뉴 열기"
                                            className="focus-visible:ring-0 focus-visible:ring-offset-0"
                                        >
                                            <MoreVertical className="h-5 w-5 text-v3-text-muted" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="min-w-[140px]">
                                        <DropdownMenuItem onClick={() => void handleEdit(activeSelectedClient)} className="gap-2">
                                            <Pencil className="w-4 h-4" />
                                            {t(locale, "common.edit")}
                                        </DropdownMenuItem>
                                        {canCreateNewContractDocument(activeSelectedClient) && (
                                            <DropdownMenuItem
                                                data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_header_menu_create-maternity-contract"
                                                onClick={() => setMaternityContractClient(activeSelectedClient)}
                                                className="gap-2"
                                            >
                                                <FileSignature className="w-4 h-4" />
                                                서비스 계약서 생성
                                            </DropdownMenuItem>
                                        )}
                                        <DropdownMenuItem
                                            data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_header_menu_send-copayment-receipt"
                                            onClick={receipt.open}
                                            className="gap-2"
                                        >
                                            <Send className="w-4 h-4" />
                                            본인부담금 영수증 발송
                                        </DropdownMenuItem>
                                        {canManageBranchFeatures && (
                                            <DropdownMenuItem
                                                asChild
                                                data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_header_menu_view-service-record"
                                            >
                                                <a
                                                    href={`/service-record-admin/${encodeURIComponent(String(activeSelectedClient.id))}`}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="w-full"
                                                >
                                                    <FileSignature className="w-4 h-4" />
                                                    제공기록지 보기
                                                </a>
                                            </DropdownMenuItem>
                                        )}
                                        {canManageBranchFeatures && canEditServiceRecordSchedule(activeSelectedClient) && (
                                            <DropdownMenuItem
                                                data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_header_menu_edit-service-record-schedule"
                                                onClick={() => setServiceRecordScheduleClient(activeSelectedClient)}
                                                className="gap-2"
                                            >
                                                <CalendarCheck className="w-4 h-4" />
                                                제공기록지 일정 변경
                                            </DropdownMenuItem>
                                        )}
                                        {canManageBranchFeatures && (
                                            <DropdownMenuItem
                                                data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_header_menu_reset-service-record-link"
                                                onClick={() => setResetLinkTarget({ clientId: activeSelectedClient.id, branchId: activeBranchId })}
                                                className="gap-2"
                                            >
                                                <RotateCcw className="w-4 h-4" />
                                                제공기록지 링크 재설정
                                            </DropdownMenuItem>
                                        )}
                                        <DropdownMenuItem
                                            data-component="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_header_menu_delete"
                                            onClick={() => handleDeleteRequest(activeSelectedClient.id)}
                                            variant="destructive"
                                            className="gap-2"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                            {t(locale, "common.delete")}
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            }
                        />
                    </div>
                ) : !shouldShowClientFormPanel && isDeepLinkedClientLoadFailed ? (
                    <QueryErrorState
                        dataComponent="desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_load-error"
                        size="panel"
                        title="고객 정보를 불러오지 못했습니다"
                        onRetry={() => void refetchClientFromParam()}
                        isRetrying={isClientFromParamFetching}
                    />
                ) : !shouldShowClientFormPanel ? (
                    <EmptyState
                        icon={Users}
                        message="고객을 선택하면 상세 정보가 표시됩니다"
                    />
                ) : null}
                </>
                            </SplitLayout>
                        </section>
                    ) : (
                        <ClientAutomationSection />
                    )}
                </div>
            </div>

                <ClientDetailModal
                    open={detailModalOpen}
                    onClose={handleDetailModalClose}
                    client={activeSelectedClient}
                    onEdit={(client) => void handleEdit(client)}
                    onDelete={handleDeleteRequest}
                />

            {receipt.dialog ? (
                <SendClientReceiptDialog
                    data-component="desktop_clients_page_receipt-send-dialog"
                    dialog={receipt.dialog}
                />
            ) : null}

            <ClientFormDialog
                data-component="desktop_clients_page_form-dialog"
                open={formDialogOpen}
                onClose={handleFormDialogClose}
                client={editingClient ?? null}
                onSuccess={handleClientFormDialogSuccess}
            />

            {maternityContractClient ? (
                <MaternityContractDialog
                    data-component="desktop_clients_page_maternity-contract-dialog"
                    open
                    client={maternityContractClient}
                    onClose={() => {
                        setMaternityContractClient(null);
                    }}
                    onSuccess={() => void handleMaternityContractSuccess()}
                />
            ) : null}

            <TwoButtonModal
                open={resetLinkTarget !== null && resetLinkTarget.branchId === activeBranchId}
                onOpenChange={(open) => {
                    if (!open && !isResettingLink) {
                        discard();
                        setResetLinkTarget(null);
                    }
                }}
                data-component="desktop_clients_page_modals_reset-service-record-link-approval"
                title="제공기록지 링크를 재설정하시겠습니까?"
                description="아기마다 재설정할 수 있는 제공기록지 링크를 모두 재설정해요. 메시지는 발송되지 않아요."
                isDescriptionVisuallyHidden={false}
                approvalLabel="링크 재설정"
                pendingLabel="재설정 중"
                isPending={isResettingLink}
                approvalDisabled={!review.scope?.plan.requests.length}
                onApprove={() => void handleResetServiceRecordLinkConfirm()}
            >
                <ServiceRecordLinkResetScope
                    data-component="desktop_clients_page_modals_reset-service-record-link-approval_body_scope"
                    loading={review.loading}
                    scope={review.scope}
                />
            </TwoButtonModal>

            <ServiceRecordLinkResetResultModal
                data-component="desktop_clients_page_modals_reset-service-record-link-result"
                open={resetLinkResult !== null && resetLinkResult.branchId === activeBranchId}
                household={resetLinkResult?.branchId === activeBranchId ? resetLinkResult : null}
                onClose={() => setResetLinkResult(null)}
                onCopy={(serviceRecordUrl) => void handleCopyResetServiceRecordLink(serviceRecordUrl)}
            />

            {serviceRecordScheduleClient ? (
                <ServiceRecordScheduleDialog
                    data-component="desktop_clients_page_service-record-schedule-dialog"
                    open
                    onOpenChange={(open) => {
                        if (!open) setServiceRecordScheduleClient(null);
                    }}
                    clientId={serviceRecordScheduleClient.id}
                    clientName={serviceRecordScheduleClient.name}
                    onSaved={handleServiceRecordScheduleSaved}
                />
            ) : null}

            <TwoButtonModal
                open={deleteTargetClientId !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteTargetClientId(null);
                }}
                data-component="desktop_clients_page_modals_delete-approval"
                title={t(locale, "clients.delete-confirm")}
                description="삭제한 고객은 목록에서 사라지고 복구할 수 없어요."
                approvalLabel={t(locale, "common.delete")}
                pendingLabel="삭제 중"
                approvalVariant="destructive"
                isPending={deleteClient.isPending}
                onApprove={() => void handleDeleteConfirm()}
            />

            <TwoButtonModal
                open={pendingCreateDiscard !== null}
                onOpenChange={(open) => {
                    if (!open) setPendingCreateDiscard(null);
                }}
                data-component="desktop_clients_page_modals_create-discard-approval"
                title="작성 중인 고객 정보를 버리시겠습니까?"
                description="입력한 내용은 저장되지 않습니다."
                approvalLabel="버리기"
                onCloseAutoFocus={(event) => {
                    const action = discardCloseFocusRef.current;
                    discardCloseFocusRef.current = null;
                    if (!action?.isConnected) return;
                    event.preventDefault();
                    action.focus({ preventScroll: true });
                }}
                onApprove={handleDiscardCreateDraft}
            />

            <NotificationOneButtonModal
                open={deleteErrorMessage !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteErrorMessage(null);
                }}
                data-component="desktop_clients_page_modals_delete-error-notification"
                title="고객을 삭제하지 못했습니다."
                description={deleteErrorMessage ?? ""}
                isDescriptionVisuallyHidden={false}
                onAcknowledge={() => setDeleteErrorMessage(null)}
            />
        </PageSection>
    );
}
