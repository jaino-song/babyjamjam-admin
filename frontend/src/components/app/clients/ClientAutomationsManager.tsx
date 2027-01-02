"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { normalizeApiError } from "@babyjamjam/shared";
import { CalendarCheck, FileSignature, Workflow, type LucideIcon } from "lucide-react";

import {
    CONTRACT_AUTO_FINALIZE_TITLE,
    ContractAutoFinalizeDetailPanel,
    ContractAutoFinalizeSwitch,
    useContractAutoFinalizeRule,
} from "@/components/app/contracts/ContractAutomationsManager";
import { AutomationStatusNotice } from "@/components/app/ui/automation-status-notice";
import {
    AnimatedSlotList,
    AnimatedSlotListItemContent,
    DetailPanel,
    InfoCard,
    ListEmptyState,
    ListPanel,
    SplitLayout,
} from "@/components/app/v3";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { settingsApi, type ClientRegistrationPolicy } from "@/services/api";

type ClientAutomationItem = {
    id: "eformsign-auto-client-registration" | "contract-auto-finalize";
    title: string;
    subtitle: string;
    icon: LucideIcon;
};

const REGISTRATION_ITEM: ClientAutomationItem = {
    id: "eformsign-auto-client-registration",
    title: "전자문서 자동 고객 등록",
    subtitle: "eformsign 계약서가 도착하면 고객 정보가 자동으로 등록됩니다.",
    icon: FileSignature,
};

interface ClientAutomationsManagerProps {
    dataComponent: string;
}

/** The rules that register clients from contracts and complete contracts after their end date. */
export function ClientAutomationsManager({ dataComponent }: ClientAutomationsManagerProps) {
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
    const finalizeRule = useContractAutoFinalizeRule();
    const items: ClientAutomationItem[] = [
        REGISTRATION_ITEM,
        {
            id: "contract-auto-finalize",
            title: CONTRACT_AUTO_FINALIZE_TITLE,
            subtitle: finalizeRule.summary,
            icon: CalendarCheck,
        },
    ];
    const selectedAutomation =
        items.find((item) => item.id === selectedAutomationId) ?? null;

    return (
        <section
            data-component={dataComponent}
            className="flex h-full min-h-0 flex-1 flex-col"
        >
            <SplitLayout data-component={`${dataComponent}_split-layout`}
                hasSelection={selectedAutomation !== null}
                onBack={() => setSelectedAutomationId(null)}
            >
                <ListPanel data-component={`${dataComponent}_split-layout_list-panel`}
                    title="고객 자동화"
                    subtitle="고객 등록과 문서 흐름을 자동화합니다."
                >
                    <div
                        data-component={`${dataComponent}_split-layout_list-panel_content`}
                        className="space-y-2"
                    >
                        <AnimatedSlotList<ClientAutomationItem>
                            items={items}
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
                                        data-component={`${dataComponent}_split-layout_list-panel_content_item`}
                                        icon={item.icon}
                                        iconContainerClassName="text-v3-primary"
                                        title={item.title}
                                        subtitle={item.subtitle}
                                        status={item.id === "contract-auto-finalize" ? (
                                            <ContractAutoFinalizeSwitch rule={finalizeRule} />
                                        ) : (
                                            <Switch
                                                data-component={`${dataComponent}_split-layout_list-panel_content_item_toggle`}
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

                {selectedAutomation?.id === "contract-auto-finalize" ? (
                    <ContractAutoFinalizeDetailPanel
                        rule={finalizeRule}
                        dataComponent={`${dataComponent}_contract-auto-finalize`}
                        compactBackLabel="자동화 목록으로 돌아가기"
                    />
                ) : selectedAutomation ? (
                    <DetailPanel data-component={`${dataComponent}_split-layout_detail-panel`}
                        compactBackLabel="자동화 목록으로 돌아가기"
                        title={selectedAutomation.title}
                        subtitle={selectedAutomation.subtitle}
                    >
                        <InfoCard
                            data-component={`${dataComponent}_split-layout_detail-panel_info-card`}
                            title="자동화 안내"
                        >
                            <AutomationStatusNotice
                                data-component={`${dataComponent}_split-layout_detail-panel_info-card_notice`}
                                enabled={policy?.clientAutoRegistration === true}
                                automation={policy?.automation}
                            />
                        </InfoCard>
                    </DetailPanel>
                ) : (
                    <DetailPanel data-component={`${dataComponent}_split-layout_detail-panel-empty`}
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
