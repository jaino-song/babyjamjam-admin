"use client";

import type { ReactNode } from "react";

import {
    formatShortDate,
    resolvePlannedDates,
    type ServiceRecordWizardProps,
    type ServiceRecordWizardSlots,
} from "@babyjamjam/service-record-ui";

import { DayCard, DayCardGrid, StickyActionBar, type DayCardState } from "@/components/app/ui/service-record";

import { ADMIN_MODE } from "./DayPageStep";
import {
    OVERVIEW_HELP_COPY,
    OVERVIEW_HELP_READONLY_COPY,
    OVERVIEW_TITLE,
} from "./ids";
import { getAdminSessionStatus } from "./sessionStatus";

const SOURCE_COMPONENT = "OverviewStep";

export function getOverviewActionComponents(root: string): { bar: string; actions: string } {
    const bar = `${root}_body_overview-bar`;
    return { bar, actions: `${bar}_leading_overview-actions` };
}

export type OverviewStepProps = Pick<
    ServiceRecordWizardProps,
    | "data-component"
    | "day"
    | "draft"
    | "readOnly"
    | "changedSessionIndexes"
    | "defaultDate"
    | "lockedDays"
    | "onOpenDay"
> & {
    adminEditedSessionIndexes?: ReadonlySet<number>;
    overviewNotice?: ReactNode;
    /** The step only renders with a loaded context (SRW:813). */
    context: NonNullable<ServiceRecordWizardProps["context"]>;
    serviceDateDisplay?: ServiceRecordWizardSlots["serviceDateDisplay"];
    /** Rendered under the day grid (SRW:852). */
    overviewSupplemental?: ServiceRecordWizardSlots["overviewSupplemental"];
    /** Basic-information/history controls shown when no edits are pending. */
    adminConfirmAction?: ServiceRecordWizardSlots["adminConfirmAction"];
    /** 수정 취소 / 수정 확정: the sticky bar's actions (SRW:853). */
    adminCommitActions?: ServiceRecordWizardSlots["adminCommitActions"];
};

/**
 * The day overview of the admin editor (SRW:813-877 with `adminMode`). There is no back
 * button, as in the shared wizard, and no public start / schedule-change buttons
 * (SRW:863). It renders its body and sticky action bar as siblings, so the parent must be
 * the screen's `min-h-dvh` column.
 */
export function OverviewStep({
    "data-component": root,
    context,
    day,
    draft,
    readOnly = false,
    changedSessionIndexes,
    adminEditedSessionIndexes,
    defaultDate,
    lockedDays,
    onOpenDay,
    serviceDateDisplay,
    overviewNotice,
    overviewSupplemental,
    adminConfirmAction,
    adminCommitActions,
}: OverviewStepProps) {
    const child = (suffix: string) => `${root}_${suffix}`;
    const actionComponents = getOverviewActionComponents(root);
    const adminEditing = ADMIN_MODE && !readOnly; // SRW:575
    const { displayDateForSession } = resolvePlannedDates({ context, day, adminMode: ADMIN_MODE, draft, defaultDate });

    return (
        <>
            <div
                data-component={child("body")}
                data-source-component={SOURCE_COMPONENT}
                className="flex min-w-0 flex-1 flex-col gap-[calc(14px*var(--glint-ui-scale,1))] px-[calc(16px*var(--glint-ui-scale,1))] pb-[calc(24px*var(--glint-ui-scale,1))] pt-[calc(16px*var(--glint-ui-scale,1))]"
            >
                <div
                    data-component={child("body_overview-title")}
                    className="text-[calc(20px*var(--glint-ui-scale,1))] leading-[calc(28px*var(--glint-ui-scale,1))] font-bold text-v3-dark"
                >
                    {OVERVIEW_TITLE}
                </div>
                <p
                    data-component={child("body_overview-help")}
                    className="text-[calc(16px*var(--glint-ui-scale,1))] text-v3-text-muted"
                >
                    {readOnly ? OVERVIEW_HELP_READONLY_COPY : OVERVIEW_HELP_COPY}
                </p>
                {overviewNotice}
                <DayCardGrid data-component={child("body_day-grid")}>
                    {Array.from({ length: context.totalSessions }, (_, index) => index + 1).map((sessionIndex) => {
                        const session = context.sessions.find((row) => row.sessionIndex === sessionIndex);
                        const done = lockedDays.has(sessionIndex);
                        const changed = Boolean(changedSessionIndexes?.has(sessionIndex));
                        const serviceDate = displayDateForSession(sessionIndex, session);
                        const adminEdited = Boolean(adminEditedSessionIndexes?.has(sessionIndex));
                        const state: DayCardState = changed ? "changed" : adminEdited || done ? "done" : "readonly";
                        const unsubmitted = Boolean(session?.serviceDate && !session.clientSignature && !session.clientSignedAt);
                        const status = getAdminSessionStatus({ pending: changed, adminEdited, done, adminEditing, unsubmitted });
                        return (
                            <DayCard
                                key={sessionIndex}
                                data-component={child("body_day-grid_day")}
                                data-slot="day"
                                state={state}
                                dateLabel={serviceDateDisplay?.({
                                    "data-component": child("body_day-grid_day_date-display"),
                                    sessionIndex,
                                    serviceDate,
                                }) ?? formatShortDate(serviceDate)}
                                title={<span data-component={child("body_day-grid_day_number")}>{sessionIndex}</span>}
                                statusLabel={status.label}
                                statusTone={status.tone}
                                onClick={() => onOpenDay(sessionIndex, done)}
                            />
                        );
                    })}
                </DayCardGrid>
                {overviewSupplemental}
            </div>
            {adminConfirmAction || adminCommitActions ? (
                <StickyActionBar
                    data-component={actionComponents.bar}
                    leading={adminConfirmAction ? (
                        // `contents`: the bar lays the buttons out, the wrapper is only the hook (SRW:858).
                        <div data-component={actionComponents.actions} data-slot="overview-actions" className="contents">
                            {adminConfirmAction}
                        </div>
                    ) : undefined}
                >
                    {adminCommitActions ? (
                        <div data-component={child("body_overview-commit")} data-slot="overview-commit" className="contents">
                            {adminCommitActions}
                        </div>
                    ) : null}
                </StickyActionBar>
            ) : null}
        </>
    );
}
