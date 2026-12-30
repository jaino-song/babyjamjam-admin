"use client";

import { Flag, Link2, Palette, Save } from "lucide-react";
import { useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";

import { SlidingCard } from "@/components/app/mobile-redesign/sliding-card";
import {
  SettingsListCard,
  SettingsListItem,
  SettingsSwitchSkeleton,
} from "@/components/app/mobile-redesign/settings/SettingsListCard";
import { PolicyInfoRows } from "@/components/app/mobile-redesign/settings/PolicyInfoRows";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { StatusPill } from "@/components/app/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { getRibbonConfig, updateRibbonConfig, type RibbonConfig } from "@/lib/api/website-admin";
import { useToast } from "@/hooks/use-toast";

import "@/components/app/mobile-redesign/redesign.css";

const PAGE_BASE = "mobile_website-admin_page";
const SLIDING_BASE = `${PAGE_BASE}_screen_content_sliding-card`;
const LIST_BASE = `${SLIDING_BASE}_stage_list-pane_website-admin-list`;
const DETAIL_BASE = `${SLIDING_BASE}_stage_detail-pane_body_ribbon`;
const RIBBON_ID = "ribbon";

/** Inert placeholders for controls that are skeleton-covered and disabled until the saved config loads. */
const PENDING_RIBBON_VALUES: RibbonConfig = {
  enabled: false,
  message: "",
  backgroundColor: "#FFFFFF",
  textColor: "#FFFFFF",
  linkText: "",
  linkHref: "",
  linkColor: "#FFFFFF",
};

export const DEFAULT_RIBBON_CONFIG: RibbonConfig = {
  enabled: false,
  message: "",
  backgroundColor: "#004AAD",
  textColor: "#FFFFFF",
  linkText: "",
  linkHref: "",
  linkColor: "#FFB27B",
};

/** Same box as the real values so the ribbon frame never changes size while the config loads. */
const PENDING_INFO_VALUES_CLASS =
  "[&_[data-slot=info-row-value]]:rounded-[calc(4px*var(--glint-ui-scale,1))] [&_[data-slot=info-row-value]]:bg-[var(--skeleton-bg)] [&_[data-slot=info-row-value]]:text-transparent [&_[data-slot=info-row-value]]:[animation:bjj-skeleton-pulse_var(--skeleton-pulse-duration)_ease-in-out_infinite]";
/** One box for the header status: the pending skeleton and the loaded badge share these exact dimensions. */
const STATUS_SHELL_CLASS = "box-border !h-[calc(1.5rem*var(--glint-ui-scale,1))] !w-[calc(52px*var(--glint-ui-scale,1))] !min-w-[calc(52px*var(--glint-ui-scale,1))] !justify-center !px-0 !py-0 !rounded-[calc(999px*var(--glint-ui-scale,1))]";
/** Fixed preview viewport: colours and padding only; it never scrolls and never changes size. */
const PREVIEW_VIEWPORT_CLASS = "flex h-[calc(72px*var(--glint-ui-scale,1))] overflow-hidden px-3 py-2 text-[calc(0.72rem*var(--glint-ui-scale,1))] font-semibold";
/** The content frame fills the viewport's inner box in every phase; a long saved message scrolls inside it. */
const PREVIEW_CONTENT_FRAME_CLASS = "flex min-h-0 min-w-0 flex-1 overflow-y-auto";
/** Centres short text and lets long text start at the top of the scroll frame (auto margins collapse on overflow). */
const PREVIEW_CONTENT_TEXT_CLASS = "m-auto flex min-w-0 max-w-full flex-wrap items-center justify-center gap-2 text-center [overflow-wrap:anywhere]";
/** One block-level box for the header status so the skeleton and the loaded badge never sit in an inline line box. */
const HEADER_STATUS_OWNER_CLASS = "flex h-[calc(1.5rem*var(--glint-ui-scale,1))] items-center";
/** One block-level box for the hero switch: the skeleton and the real switch share this exact height. */
const HERO_TRAILING_CLASS = "flex h-[calc(23.4px*var(--glint-ui-scale,1))] shrink-0 items-center";
/** Failed load: same box, but static — no pulse, so nothing still looks like it is loading. */
const UNAVAILABLE_INFO_VALUES_CLASS =
  "[&_[data-slot=info-row-value]]:rounded-[calc(4px*var(--glint-ui-scale,1))] [&_[data-slot=info-row-value]]:bg-[var(--skeleton-bg)] [&_[data-slot=info-row-value]]:opacity-60 [&_[data-slot=info-row-value]]:text-transparent";

/**
 * Keeps the real control (border, size, label association) mounted and lays a skeleton over
 * its value, so only the waiting value changes when the saved config arrives.
 */
type RibbonPhase = "pending" | "unavailable" | "ready";

function RibbonValueSlot({
  "data-component": dataComponent,
  phase,
  skeletonClassName,
  className,
  children,
}: {
  "data-component": string;
  phase: RibbonPhase;
  skeletonClassName: string;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div data-component={dataComponent} data-state={phase} className={`relative ${className ?? "min-w-0 flex-1"}`}>
      {children}
      {phase === "pending" ? <Skeleton data-component={`${dataComponent}_skeleton`} aria-hidden="true" className={`pointer-events-none absolute ${skeletonClassName}`} /> : null}
      {phase === "unavailable" ? <span data-component={`${dataComponent}_unavailable`} data-slot="unavailable-value" aria-hidden="true" className={`pointer-events-none absolute bg-[var(--skeleton-bg)] opacity-60 ${skeletonClassName}`} /> : null}
    </div>
  );
}

const TEXT_SKELETON_CLASS = "left-[14px] right-[14px] top-1/2 h-4 -translate-y-1/2 rounded-[4px]";

function DetailContent({ children, trailing }: { children: ReactNode; trailing?: ReactNode }): ReactElement {
  return (
    <div data-component={DETAIL_BASE} data-source-component="DetailContent" className="flex flex-col gap-[calc(18px*var(--glint-ui-scale,1))]">
      <section data-component={`${DETAIL_BASE}_hero`} className="flex items-center gap-[calc(12px*var(--glint-ui-scale,1))]">
        <span data-component={`${DETAIL_BASE}_hero_icon`} className="flex h-[calc(46px*var(--glint-ui-scale,1))] w-[calc(46px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[calc(14px*var(--glint-ui-scale,1))] bg-v3-primary-light text-v3-primary" aria-hidden="true">
          <Flag className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" strokeWidth={2.25} />
        </span>
        <span data-component={`${DETAIL_BASE}_hero_copy`} className="flex min-w-0 flex-1 flex-col gap-[calc(4px*var(--glint-ui-scale,1))]">
          <span className="flex items-center justify-between gap-[calc(8px*var(--glint-ui-scale,1))]">
            <h2 data-component={`${DETAIL_BASE}_hero_copy_title`} className="text-[calc(0.94rem*var(--glint-ui-scale,1))] font-bold leading-[calc(1.25rem*var(--glint-ui-scale,1))] text-v3-dark">리본 배너</h2>
            {trailing ? <span data-component={`${DETAIL_BASE}_hero_copy_trailing`} className={HERO_TRAILING_CLASS}>{trailing}</span> : null}
          </span>
          <p data-component={`${DETAIL_BASE}_hero_copy_description`} className="text-[calc(0.7rem*var(--glint-ui-scale,1))] leading-[calc(1.05rem*var(--glint-ui-scale,1))] text-v3-text-muted">홈페이지 상단에 표시되는 알림 리본을 관리합니다.</p>
        </span>
      </section>
      {children}
    </div>
  );
}

function ColorField({
  id,
  label,
  value,
  phase,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  phase: RibbonPhase;
  onChange: (value: string) => void;
}): ReactElement {
  const pending = phase !== "ready";
  return (
    <div data-component={`${DETAIL_BASE}_colors_${id}`} className="flex min-w-0 flex-1 flex-col gap-1.5">
      <Label htmlFor={`${id}-text`} className="text-[calc(0.68rem*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted">{label}</Label>
      <div className="flex min-w-0 items-center gap-2">
        <RibbonValueSlot data-component={`${DETAIL_BASE}_colors_${id}_picker-slot`} phase={phase} className="h-11 w-11 shrink-0" skeletonClassName="inset-1 rounded-[8px]">
          <Input id={`${id}-color`} type="color" value={pending ? "#ffffff" : value} disabled={pending} onChange={(event) => onChange(event.target.value)} aria-label={`${label} 선택`} data-component={`${DETAIL_BASE}_colors_${id}_picker-slot_picker`} className="h-11 w-11 shrink-0 cursor-pointer rounded-[12px] border-[1.5px] border-input bg-white p-1" />
        </RibbonValueSlot>
        <RibbonValueSlot data-component={`${DETAIL_BASE}_colors_${id}_input-slot`} phase={phase} skeletonClassName={TEXT_SKELETON_CLASS}>
          <Input id={`${id}-text`} variant="v3" value={pending ? "" : value} disabled={pending} onChange={(event) => onChange(event.target.value)} aria-label={`${label} 코드`} data-component={`${DETAIL_BASE}_colors_${id}_input-slot_input`} className="min-w-0 px-2.5 font-mono text-[0.75rem]" />
        </RibbonValueSlot>
      </div>
    </div>
  );
}

function stopClick(event: React.SyntheticEvent): void {
  event.stopPropagation();
}

export function WebsiteAdminPage(): ReactElement {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const didPushDetailRef = useRef(false);
  const selectedId = params.get("item");
  const ribbonQuery = useQuery({ queryKey: ["settings", "ribbon-config"], queryFn: getRibbonConfig });
  const [draft, setDraft] = useState<Partial<RibbonConfig>>({});
  // The saved config is the only source of truth: until it arrives (or if it never does) there is
  // nothing to edit, so the form never starts from a made-up default and a save can never send one.
  const savedConfig = ribbonQuery.data;
  const isConfigReady = savedConfig !== undefined;
  const isConfigPending = !isConfigReady && !ribbonQuery.isError;
  const isConfigFailed = !isConfigReady && ribbonQuery.isError;
  // A failed load keeps every value slot's box but goes static until a retry starts.
  const configPhase: RibbonPhase = isConfigReady ? "ready" : isConfigFailed ? "unavailable" : "pending";
  const form = useMemo<RibbonConfig>(() => ({ ...(savedConfig ?? PENDING_RIBBON_VALUES), ...draft }), [savedConfig, draft]);
  const isDirty = Object.keys(draft).length > 0;
  const updateField = <K extends keyof RibbonConfig>(key: K, value: RibbonConfig[K]) => {
    if (!isConfigReady) return;
    setDraft((current) => ({ ...current, [key]: value }));
  };
  const saveMutation = useMutation({
    mutationFn: updateRibbonConfig,
    onSuccess: (data, submitted) => {
      queryClient.setQueryData(["settings", "ribbon-config"], data);
      // Fields stay editable while a save is in flight: drop only the edits this submission
      // carried, so anything typed after it was sent is kept as an unsaved draft.
      setDraft((current) => {
        const remaining: Partial<RibbonConfig> = {};
        for (const key of Object.keys(current) as Array<keyof RibbonConfig>) {
          if (current[key] !== submitted[key]) Object.assign(remaining, { [key]: current[key] });
        }
        return remaining;
      });
      toast({ variant: "success", description: "리본 배너 설정을 저장했어요" });
    },
    onError: () => toast({ variant: "destructive", description: "리본 배너 설정을 저장하지 못했어요" }),
  });
  const openDetail = () => {
    router.push("/website-admin?item=ribbon", { scroll: false });
    didPushDetailRef.current = true;
  };
  const closeDetail = () => {
    if (didPushDetailRef.current) router.back();
    else router.replace("/website-admin", { scroll: false });
  };
  const toggleFromList = (enabled: boolean) => {
    if (!savedConfig || saveMutation.isPending) return;
    saveMutation.mutate({ ...savedConfig, enabled });
  };
  const saveDetail = () => {
    if (!isConfigReady || !isDirty || saveMutation.isPending) return;
    saveMutation.mutate(form);
  };
  const retryLoad = () => void ribbonQuery.refetch();
  const detail = selectedId === RIBBON_ID ? (
    <DetailContent trailing={isConfigReady
      ? <Switch id="website-ribbon-enabled" aria-label="리본 배너 활성화" checked={form.enabled} onCheckedChange={(value) => updateField("enabled", value)} className="[--v3-ui-scale:var(--glint-ui-scale,1)]" />
      : <SettingsSwitchSkeleton data-component={`${DETAIL_BASE}_hero_copy_trailing_switch_skeleton`} unavailable={isConfigFailed} label={isConfigFailed ? "리본 배너 상태를 불러오지 못했어요" : "리본 배너 상태를 불러오는 중"} />}>
      <Separator />
      {isConfigFailed ? <QueryErrorState dataComponent={`${DETAIL_BASE}_load-error`} size="inline" title="리본 배너 설정을 불러오지 못했습니다" description="저장된 설정을 확인하기 전에는 수정하거나 저장할 수 없어요." onRetry={retryLoad} isRetrying={ribbonQuery.isFetching} /> : null}
      <label data-component={`${DETAIL_BASE}_message_field`} className="flex flex-col gap-1.5"><Label htmlFor="website-ribbon-message" className="text-[calc(0.7rem*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted">메시지</Label><RibbonValueSlot data-component={`${DETAIL_BASE}_message_field_slot`} phase={configPhase} className="w-full" skeletonClassName={TEXT_SKELETON_CLASS}><Input id="website-ribbon-message" variant="v3" value={form.message} disabled={!isConfigReady} onChange={(event) => updateField("message", event.target.value)} placeholder={isConfigReady ? "리본에 표시할 메시지를 입력하세요" : undefined} data-component={`${DETAIL_BASE}_message_field_slot_input`} /></RibbonValueSlot></label>
      <div data-component={`${DETAIL_BASE}_colors`} className="flex flex-col gap-3"><div className="flex items-center gap-2 text-[calc(0.68rem*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"><Palette className="h-4 w-4" />색상</div><div className="flex gap-2"><ColorField id="background-color" label="배경" value={form.backgroundColor} phase={configPhase} onChange={(value) => updateField("backgroundColor", value)} /><ColorField id="text-color" label="텍스트" value={form.textColor} phase={configPhase} onChange={(value) => updateField("textColor", value)} /></div><ColorField id="link-color" label="링크" value={form.linkColor} phase={configPhase} onChange={(value) => updateField("linkColor", value)} /></div>
      <div data-component={`${DETAIL_BASE}_link`} className="flex flex-col gap-3"><div className="flex items-center gap-2 text-[calc(0.68rem*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"><Link2 className="h-4 w-4" />링크 (선택)</div><label className="flex flex-col gap-1.5"><Label htmlFor="website-ribbon-link-text" className="text-[calc(0.68rem*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted">링크 문구</Label><RibbonValueSlot data-component={`${DETAIL_BASE}_link_text_slot`} phase={configPhase} className="w-full" skeletonClassName={TEXT_SKELETON_CLASS}><Input id="website-ribbon-link-text" variant="v3" value={form.linkText} disabled={!isConfigReady} onChange={(event) => updateField("linkText", event.target.value)} placeholder={isConfigReady ? "자세히 보기" : undefined} data-component={`${DETAIL_BASE}_link_text_slot_input`} /></RibbonValueSlot></label><label className="flex flex-col gap-1.5"><Label htmlFor="website-ribbon-link-href" className="text-[calc(0.68rem*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted">링크 주소</Label><RibbonValueSlot data-component={`${DETAIL_BASE}_link_href_slot`} phase={configPhase} className="w-full" skeletonClassName={TEXT_SKELETON_CLASS}><Input id="website-ribbon-link-href" variant="v3" value={form.linkHref} disabled={!isConfigReady} onChange={(event) => updateField("linkHref", event.target.value)} placeholder={isConfigReady ? "https://..." : undefined} data-component={`${DETAIL_BASE}_link_href_slot_input`} /></RibbonValueSlot></label></div>
      <section data-component={`${DETAIL_BASE}_preview`} data-state={configPhase} className="overflow-hidden rounded-[calc(12px*var(--glint-ui-scale,1))] border border-v3-border"><div className="px-3 py-2 text-[calc(0.62rem*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted">미리보기</div><div data-component={`${DETAIL_BASE}_preview_ribbon`} className={PREVIEW_VIEWPORT_CLASS} style={isConfigReady ? { backgroundColor: form.backgroundColor, color: form.textColor } : undefined}><div data-component={`${DETAIL_BASE}_preview_ribbon_content`} role="region" aria-label="리본 미리보기" tabIndex={isConfigReady ? 0 : undefined} className={PREVIEW_CONTENT_FRAME_CLASS}><span className={PREVIEW_CONTENT_TEXT_CLASS}>{isConfigReady ? <>{form.message || "리본 배너 메시지"}{form.linkText ? <span style={{ color: form.linkColor }} className="underline">{form.linkText}</span> : null}</> : isConfigFailed ? <span data-component={`${DETAIL_BASE}_preview_ribbon_content_unavailable`} data-slot="unavailable-value" aria-hidden="true" className="h-[calc(0.72rem*1.5*var(--glint-ui-scale,1))] w-[calc(160px*var(--glint-ui-scale,1))] max-w-full rounded-[4px] bg-[var(--skeleton-bg)] opacity-60" /> : <Skeleton data-component={`${DETAIL_BASE}_preview_ribbon_content_skeleton`} aria-hidden="true" className="h-[calc(0.72rem*1.5*var(--glint-ui-scale,1))] w-[calc(160px*var(--glint-ui-scale,1))] max-w-full rounded-[4px]" />}</span></div></div></section>
      <div data-component={`${DETAIL_BASE}_info_values`} aria-busy={isConfigPending || undefined} data-state={configPhase} className={isConfigReady ? undefined : isConfigFailed ? UNAVAILABLE_INFO_VALUES_CLASS : PENDING_INFO_VALUES_CLASS}><PolicyInfoRows data-component={`${DETAIL_BASE}_info_values_info`} boundedValues title="안내" rows={[{ id: "enabled", label: "현재 상태", value: isConfigReady ? (form.enabled ? "활성" : "비활성") : "\u00A0" }, { id: "message", label: "메시지", value: isConfigReady ? (form.message || "미입력") : "\u00A0" }, { id: "link", label: "링크", value: isConfigReady ? (form.linkHref || "없음") : "\u00A0" }]} /></div>
      <Button type="button" variant="v3" size="lg" width="lg" loading={saveMutation.isPending} loadingLabel="저장 중" disabled={!isConfigReady || !isDirty || saveMutation.isPending} onClick={saveDetail} data-component={`${DETAIL_BASE}_save`}><Save className="h-4 w-4" />설정 저장</Button>
    </DetailContent>
  ) : null;

  const list = <SettingsListCard data-component={LIST_BASE} title="홈페이지 관리" count={1} subtitle="홈페이지에 노출되는 콘텐츠와 설정을 관리합니다.">
    <SettingsListItem data-component={`${LIST_BASE}_item-ribbon`} icon={Flag} title="리본 배너" subtitle="홈페이지 상단 알림 리본 설정" isSelected={selectedId === RIBBON_ID} onSelect={openDetail} control={<span onClick={stopClick} onPointerDown={stopClick} className="flex h-[calc(23.4px*var(--glint-ui-scale,1))] items-center">{isConfigReady ? <Switch data-component={`${LIST_BASE}_item-ribbon_switch`} thumbDataComponent={`${LIST_BASE}_item-ribbon_switch_thumb`} aria-label="리본 배너 활성화" checked={savedConfig.enabled} disabled={saveMutation.isPending} onCheckedChange={toggleFromList} className="[--v3-ui-scale:var(--glint-ui-scale,1)]" /> : <SettingsSwitchSkeleton data-component={`${LIST_BASE}_item-ribbon_switch_skeleton`} unavailable={isConfigFailed} label={isConfigFailed ? "리본 배너 상태를 불러오지 못했어요" : "리본 배너 상태를 불러오는 중"} />}</span>} />
    {isConfigFailed ? <QueryErrorState dataComponent={`${LIST_BASE}_load-error`} size="inline" title="리본 배너 설정을 불러오지 못했습니다" onRetry={retryLoad} isRetrying={ribbonQuery.isFetching} /> : null}
    {isConfigReady && ribbonQuery.isError ? <QueryErrorState dataComponent={`${LIST_BASE}_refresh-error`} size="inline" title="최신 정보를 불러오지 못했습니다" onRetry={retryLoad} isRetrying={ribbonQuery.isFetching} /> : null}
  </SettingsListCard>;

  return <section data-component={PAGE_BASE} data-slot="messages-page" data-page="website-admin" className="messages-page flex min-h-0 w-full flex-1"><div data-component={`${PAGE_BASE}_screen`} className="relative flex min-h-0 w-full flex-1 overflow-hidden"><div data-component={`${PAGE_BASE}_screen_content`} data-slot="messages-content" className="shell-content relative min-h-0 flex-1 flex-col gap-[calc(8px*var(--glint-ui-scale,1))] !overflow-hidden"><SlidingCard data-component={SLIDING_BASE} open={selectedId === RIBBON_ID} onBack={closeDetail} backLabel="홈페이지 관리" detailKey={selectedId} list={list} detail={detail} detailHeaderTrailing={selectedId === RIBBON_ID ? (isConfigPending || isConfigFailed
    ? <span data-component={`${SLIDING_BASE}_stage_detail-pane_header_status`} data-state={isConfigPending ? "pending" : "unavailable"} className={HEADER_STATUS_OWNER_CLASS}>{isConfigFailed ? <span data-component={`${SLIDING_BASE}_stage_detail-pane_header_status_unavailable`} data-slot="unavailable-value" role="img" aria-label="리본 배너 상태를 불러오지 못했어요" className={`block bg-[var(--skeleton-bg)] opacity-60 ${STATUS_SHELL_CLASS}`} /> : <Skeleton data-component={`${SLIDING_BASE}_stage_detail-pane_header_status_skeleton`} role="status" aria-label="리본 배너 상태를 불러오는 중" className={STATUS_SHELL_CLASS} />}</span>
    : <span data-component={`${SLIDING_BASE}_stage_detail-pane_header_status`} data-state="ready" className={HEADER_STATUS_OWNER_CLASS}><StatusPill data-component={`${SLIDING_BASE}_stage_detail-pane_header_status_pill`} variant={form.enabled ? "success" : "neutral"} className={`!text-[calc(0.62rem*var(--glint-ui-scale,1))] ${STATUS_SHELL_CLASS}`}>{form.enabled ? "활성" : "비활성"}</StatusPill></span>) : null} /></div></div></section>;
}
