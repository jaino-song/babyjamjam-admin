"use client";

import { useState, type ReactNode } from "react";
import {
    DAY_PAGES,
    REVIEW_SECTIONS,
    getWizardProgress,
    resolvePlannedDates,
} from "@babyjamjam/service-record-ui";

import { ServiceRecordStepHeader } from "@/components/app/v3/ServiceRecordStepHeader";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { DEFAULT_PROVIDER_NAME, ProviderInfo } from "@/components/service-record/provider-info";
import { Skeleton } from "@/components/ui/skeleton";
import { verifiedServiceRecordBabyLabel } from "@/lib/service-records/baby-display";

import { ServiceRecordGuide } from "../guide";
import type { MobileServiceRecordWizardProps } from "../ServiceRecordWizard";
import { DayPageStep } from "./DayPageStep";
import {
    DONE_TITLE,
    INVALID_COPY,
    INVALID_TITLE,
    LOAD_FAILED_AFTER_WRITE_COPY,
    LOAD_FAILED_COPY,
    LOADING_COPY,
    SCREEN_TITLE,
    WRONG_LINK_COPY,
} from "./ids";
import { OverviewStep } from "./OverviewStep";
import { PhoneStep } from "./PhoneStep";
import { ReviewStep } from "./ReviewStep";
import { useServiceDateFieldState } from "./serviceDateFieldState";
import { useHeaderFieldState, usePhoneFieldState } from "./fieldInteractionState";
import { ServiceInfoStep } from "./ServiceInfoStep";

const SOURCE_COMPONENT = "MobileServiceRecordScreen";

/**
 * What the mobile page drives: the wrapper's props without the administrator-only
 * ones (`adminMode`, `readOnly`, `headerErrors`, `changedSessionIndexes`,
 * `onOpenServiceDateEditor`, and the `admin*` / `serviceDate*` / `overviewSupplemental`
 * slots). The screen renders `ProviderInfo` and `SignaturePad` itself.
 */
export type MobileServiceRecordScreenProps = Omit<
    MobileServiceRecordWizardProps,
    "adminMode" | "readOnly" | "headerErrors" | "changedSessionIndexes" | "onOpenServiceDateEditor" | "slots"
> & {
    slots?: MobileServiceRecordWizardProps["slots"];
};

/** A screen with no step of its own (loading / invalid / done): the root supplies the body. */
function StatusBody({ "data-component": dataComponent, children }: { "data-component": string; children: ReactNode }) {
    return (
        <div
            data-component={dataComponent}
            className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-10 text-center"
        >
            {children}
        </div>
    );
}

/**
 * The loading body: a placeholder shaped like the step that follows (title, two help
 * lines, a labelled field and the action button), so the layout does not jump when it
 * resolves. The copy is for assistive technology only; the shapes carry the state.
 */
function LoadingBody({ "data-component": dataComponent }: { "data-component": string }) {
    return (
        <div
            data-component={dataComponent}
            role="status"
            aria-label={LOADING_COPY}
            aria-busy="true"
            className="flex min-w-0 flex-1 flex-col px-4 pb-6 pt-5"
        >
            <span className="sr-only">{LOADING_COPY}</span>
            <Skeleton aria-hidden="true" className="mb-3 h-[22px] w-3/5 rounded-lg bg-v3-dim-white" />
            <Skeleton aria-hidden="true" className="mb-2 h-3 w-[90%] rounded-lg bg-v3-dim-white" />
            <Skeleton aria-hidden="true" className="mb-6 h-3 w-[70%] rounded-lg bg-v3-dim-white" />
            <Skeleton aria-hidden="true" className="mb-2.5 h-3.5 w-[28%] rounded-lg bg-v3-dim-white" />
            <Skeleton aria-hidden="true" className="mb-4 h-[50px] w-full rounded-xl bg-v3-dim-white" />
            <Skeleton aria-hidden="true" className="h-[46px] w-full rounded-full bg-v3-dim-white" />
        </div>
    );
}

function WizardBody({ "data-component": base, panel, children }: {
    "data-component": string;
    panel?: { id: string; labelId: string };
    children: ReactNode;
}) {
    if (!panel) return <>{children}</>;
    return (
        <div id={panel.id} role="tabpanel" aria-labelledby={panel.labelId} tabIndex={0}
            data-component={base} data-slot="case-panel" className="flex min-w-0 flex-1 flex-col">
            {children}
        </div>
    );
}

/**
 * The mobile service-record flow on m.admin's design system. It renders the same
 * screens, copy and callbacks as the shared `ServiceRecordWizard` does for the public
 * (non-admin, editable) flow (SRW:677-1053). Each step renders its own body and
 * sticky action bar, so this root is the `min-h-dvh` column that holds them.
 */
export function MobileServiceRecordScreen({
    "data-component": root,
    screen,
    phone,
    phoneError,
    phoneFieldError,
    phoneNotice,
    context,
    header,
    day,
    pageIdx,
    draft,
    editing,
    clientSignature,
    busy,
    sessionLocked,
    sessionNeedsReview,
    isRecordFinalized,
    lockedDays,
    nextOpenDay,
    openDays,
    defaultDate,
    onPhoneChange,
    onSubmitPhone,
    onBack,
    onHeaderChange,
    onDeliveryTypeChange,
    onSaveHeader,
    onOpenDay,
    onFieldChange,
    onToggleMulti,
    onSignatureChange,
    onNextPage,
    onOpenSubmitModal,
    onEditSection,
    slots,
    onAddMissingSession,
    onRemoveBlank,
    onOpenDateSheet,
    onDeleteSession,
    serviceDateError,
    invalidReason,
    onRetryLoad,
    loadFailedAfterWrite,
    bundle,
}: MobileServiceRecordScreenProps) {
    const child = (suffix: string) => `${root}_${suffix}`;
    const bodyRoot = bundle?.panel ? child("case-panel") : root;
    const bodyChild = (suffix: string) => `${bodyRoot}_${suffix}`;
    // The how-to guide opens by itself over a first-time service-info step (no saved header on the
    // server: `context.header`, not the page's `header` state, which always carries `deliveryType`),
    // and from 사용방법 on the overview. Closing it ends the automatic opening for this mount.
    const [guideDismissed, setGuideDismissed] = useState(false);
    const [guideRequested, setGuideRequested] = useState(false);
    const guideOpen = context != null && ((screen === "overview" && guideRequested)
        || (screen === "service" && !guideDismissed && context.header == null));
    const closeGuide = () => {
        setGuideDismissed(true);
        setGuideRequested(false);
    };
    const currentDayPage = DAY_PAGES[pageIdx] ?? DAY_PAGES[0];
    const { currentServiceDate } = resolvePlannedDates({
        context, day, adminMode: false, draft, defaultDate,
    });
    // The service-date field's state outlives the day pages (SRW:529-536), so it lives here.
    const dateState = useServiceDateFieldState({ currentServiceDate, day });
    // Phone and header interaction state also lives at wizard level (SRW:523-528), so it survives history navigation.
    const phoneState = usePhoneFieldState(phone);
    const headerState = useHeaderFieldState(header);
    const progress = getWizardProgress(screen === "load-failed" ? "invalid" : screen, pageIdx);
    const verified = screen === "service" || screen === "overview" || screen === "day" || screen === "done";
    const babyLabel = bundle?.label ?? (verified ? verifiedServiceRecordBabyLabel(context) : null);
    const title = babyLabel ? `${babyLabel} 제공기록지` : SCREEN_TITLE;
    const dayPageTitle = babyLabel && REVIEW_SECTIONS[pageIdx]?.id === "baby"
        ? `${babyLabel} 기록` : currentDayPage.title;

    const doneLabel = bundle && !bundle.allComplete ? "이 아기 기록 제출 완료" : "최종 제출 완료";
    const crumbs = (
        <>
            {screen === "phone" && <>1단계 · <b>본인 확인</b></>}
            {screen === "service" && <>2단계 · <b>서비스 기본정보</b></>}
            {screen === "overview" && <>3단계 · <b>일자별 기록</b></>}
            {screen === "day" && <><b>{day}회차</b> · {dayPageTitle} ({pageIdx + 1}/{DAY_PAGES.length})</>}
            {screen === "done" && <b>{doneLabel}</b>}
        </>
    );

    return (
        <div
            data-component={root}
            data-source-component={SOURCE_COMPONENT}
            className="flex min-h-dvh min-w-0 flex-col bg-white"
        >
            <ServiceRecordStepHeader
                data-component={child("top-bar")}
                title={title}
                meta={(
                    <ProviderInfo
                        data-component={child("top-bar_meta_provider-name")}
                        providerName={(verified ? context?.org?.name : undefined) ?? DEFAULT_PROVIDER_NAME}
                    />
                )}
                crumbs={crumbs}
                progress={progress / 100}
                indeterminate={screen === "loading"}
            />
            {bundle?.picker}
            {bundle?.draftWarning}
            <WizardBody panel={bundle?.panel} data-component={child("case-panel")}>
                {screen === "loading" && <LoadingBody data-component={bodyChild("body_loading")} />}

                {screen === "invalid" && (
                    <StatusBody data-component={bodyChild("body")}>
                        <div data-component={bodyChild("body_invalid-center")} className="flex flex-col gap-2">
                            <div data-component={bodyChild("body_invalid-center_title")} className="text-xl font-bold text-v3-dark">
                                {INVALID_TITLE}
                            </div>
                            <p className="text-base text-v3-text-muted">{invalidReason === "not_found" ? WRONG_LINK_COPY : INVALID_COPY}</p>
                            <p className="text-base text-v3-text-muted" data-component={bodyChild("body_invalid-center_recovery")}>
                                받으신 문자에서 링크를 다시 열어 주세요. 계속 열리지 않으면 문자를 보낸 지점에 문의해 주세요.
                            </p>
                        </div>
                    </StatusBody>
                )}

                {screen === "load-failed" && (
                    <StatusBody data-component={bodyChild("body")}>
                        <QueryErrorState
                            dataComponent={bodyChild("body_load-failed")}
                            description={loadFailedAfterWrite ? LOAD_FAILED_AFTER_WRITE_COPY : LOAD_FAILED_COPY}
                            onRetry={() => onRetryLoad?.()}
                        />
                    </StatusBody>
                )}

                {screen === "phone" && (
                    <PhoneStep
                        data-component={bodyRoot}
                        phone={phone}
                        phoneError={phoneError}
                        phoneFieldError={phoneFieldError}
                        phoneNotice={phoneNotice}
                        busy={busy}
                        onPhoneChange={onPhoneChange}
                        onSubmitPhone={onSubmitPhone}
                        fieldState={phoneState}
                    />
                )}

                {screen === "service" && context && (
                    <ServiceInfoStep
                        data-component={bodyRoot}
                        babyLabel={babyLabel}
                        context={context}
                        header={header}
                        busy={busy}
                        onBack={onBack}
                        onHeaderChange={onHeaderChange}
                        onDeliveryTypeChange={onDeliveryTypeChange}
                        onSaveHeader={onSaveHeader}
                        fieldState={headerState}
                    />
                )}

                {screen === "overview" && context && (
                    <OverviewStep
                        data-component={bodyRoot}
                        context={context}
                        day={day}
                        draft={draft}
                        defaultDate={defaultDate}
                        lockedDays={lockedDays}
                        nextOpenDay={nextOpenDay}
                        openDays={openDays}
                        isRecordFinalized={isRecordFinalized}
                        readOnly={bundle?.readOnly}
                        onAddMissingSession={onAddMissingSession}
                        onOpenDay={onOpenDay}
                        onOpenGuide={() => setGuideRequested(true)}
                    />
                )}

                {/* One element type per page kind and no key on pageIdx: the input pages stay mounted while the page index moves between them. */}
                {screen === "day" && (currentDayPage.confirmation ? (
                    <ReviewStep
                        data-component={bodyRoot}
                        babyLabel={babyLabel}
                        context={context}
                        day={day}
                        pageIdx={pageIdx}
                        draft={draft}
                        editing={editing}
                        clientSignature={clientSignature}
                        busy={busy}
                        sessionLocked={sessionLocked}
                        sessionNeedsReview={sessionNeedsReview}
                        defaultDate={defaultDate}
                        onBack={onBack}
                        onSignatureChange={onSignatureChange}
                        onOpenSubmitModal={onOpenSubmitModal}
                        onEditSection={onEditSection}
                        onOpenDateSheet={onOpenDateSheet}
                        onDeleteSession={onDeleteSession}
                        serviceDateError={serviceDateError}
                    />
                ) : (
                    <DayPageStep
                        data-component={bodyRoot}
                        title={dayPageTitle}
                        context={context}
                        day={day}
                        pageIdx={pageIdx}
                        draft={draft}
                        editing={editing}
                        isRecordFinalized={isRecordFinalized}
                        sessionLocked={sessionLocked}
                        defaultDate={defaultDate}
                        onBack={onBack}
                        onFieldChange={onFieldChange}
                        onToggleMulti={onToggleMulti}
                        onNextPage={onNextPage}
                        onRemoveBlank={onRemoveBlank}
                        dateState={dateState}
                        onOpenDateSheet={onOpenDateSheet}
                        serviceDateError={serviceDateError}
                    />
                ))}

                {screen === "done" && (
                    <StatusBody data-component={bodyChild("body")}>
                        <div data-component={bodyChild("body_done-center")} className="flex flex-col items-center gap-3">
                            <span data-component={bodyChild("body_done-center_icon")} aria-hidden="true" className="text-5xl">✅</span>
                            <h2 data-component={bodyChild("body_done-center_title")} className="text-xl font-bold text-v3-dark">
                                {bundle && !bundle.allComplete ? `${bundle.label}의 모든 회차를 제출했어요` : DONE_TITLE}
                            </h2>
                        </div>
                    </StatusBody>
                )}
            </WizardBody>
            <ServiceRecordGuide data-component={child("guide")} open={guideOpen} onClose={closeGuide} />
            {slots?.submitModal}
            {slots?.serviceDateSheet}
            {slots?.deleteModal}
            {slots?.errorNotification}
        </div>
    );
}
