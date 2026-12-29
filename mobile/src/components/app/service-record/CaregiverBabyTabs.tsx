"use client";

import { useLayoutEffect, useRef } from "react";
import type { ServiceRecordLinkCaseSummary } from "@babyjamjam/shared/types/service-record";
import { Check } from "lucide-react";

import { Tabs, TabsList, TabsTrigger } from "@/components/app/ui/tabs";
import { caregiverBundleBabyLabel } from "@/lib/service-records/baby-display";

import styles from "./CaregiverBabyTabs.module.css";

interface CaregiverBabyTabsProps {
    "data-component": string;
    cases: ServiceRecordLinkCaseSummary[];
    selected: string;
    caregiver: string | undefined;
    panelId: string;
    disabled: boolean;
    onSelect: (caseId: string) => void;
}

export function CaregiverBabyTabs({
    "data-component": base, cases, selected, caregiver, panelId, disabled, onSelect,
}: CaregiverBabyTabsProps) {
    const list = useRef<HTMLDivElement>(null);
    const activeTab = useRef<HTMLButtonElement>(null);

    useLayoutEffect(() => {
        const tab = activeTab.current;
        const viewport = list.current;
        if (!tab || !viewport) return;
        const bounds = viewport.getBoundingClientRect();
        const item = tab.getBoundingClientRect();
        if (item.left < bounds.left + 16) viewport.scrollLeft += item.left - bounds.left - 16;
        else if (item.right > bounds.right - 16) viewport.scrollLeft += item.right - bounds.right + 16;
    }, [selected, cases.length]);

    return (
        <Tabs value={selected} activationMode="manual" onValueChange={onSelect}
            data-component={base} data-source-component="CaregiverBabyTabs">
            <TabsList
                ref={list}
                aria-label="아기별 제공기록지"
                data-component={`${base}_list`}
                data-slot="case-list"
                className={styles.caseList}
            >
                {cases.map((item) => {
                    const tab = `${base}_list_case-${item.rank}`;
                    const active = item.caseId === selected;
                    const { submittedSessions, totalSessions } = item.progress;

                    return (
                        <TabsTrigger
                            key={item.caseId}
                            ref={active ? activeTab : undefined}
                            id={`${panelId}-case-${item.rank}`}
                            value={item.caseId}
                            disabled={disabled}
                            aria-controls={panelId}
                            data-component={tab}
                            data-slot="case-tab"
                            className={styles.caseTab}
                        >
                            <BabyPortrait alternate={item.rank % 2 === 0} />
                            <span className="min-w-0">
                                <span data-slot="case-label" className={styles.caseLabel}>
                                    <span data-component={`${tab}_name`} data-slot="case-name" className={styles.caseName}>
                                        {caregiverBundleBabyLabel(item)}
                                    </span>
                                    {active && (
                                        <span className={styles.selectedMark} data-slot="selected-mark" aria-hidden="true">
                                            <Check size={11} strokeWidth={3.2} />
                                        </span>
                                    )}
                                </span>
                                {caregiver && (
                                    <span data-component={`${tab}_caregiver`} data-slot="caregiver" className={styles.caregiver}>
                                        {caregiver} 관리사
                                    </span>
                                )}
                            </span>
                            <span data-component={`${tab}_progress`} data-slot="case-progress" className={styles.caseProgress}>
                                <span className="sr-only">{submittedSessions}회 제출, 전체 {totalSessions}회</span>
                                <span aria-hidden="true"><b>{submittedSessions}</b> / {totalSessions}회차</span>
                            </span>
                        </TabsTrigger>
                    );
                })}
            </TabsList>
        </Tabs>
    );
}

// The two portraits come from the approved mockup. Their colors repeat for larger households.
function BabyPortrait({ alternate }: { alternate: boolean }) {
    return (
        <svg data-slot="portrait" className={styles.portrait} data-alternate={alternate || undefined}
            aria-hidden="true" viewBox="0 0 88 88">
            <circle cx="44" cy="44" r="44" fill="var(--portrait-tint)" />
            <g transform={alternate ? "rotate(7 44 44)" : "rotate(-7 44 44)"} stroke="var(--portrait-ink)"
                strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5">
                <path d="M19 44C19 12 68 12 69 44C78 41 79 58 68 57C64 78 24 78 20 57C9 58 10 41 19 44Z" fill="#fffaf3" />
                <path d="M20 41C18 12 68 10 68 41Q44 32 20 41Z" fill="var(--portrait-edge)" />
                {alternate ? (
                    <path d="M44 20Q30 21 31 10Q43 10 44 20Q47 8 58 9Q57 20 44 20Z" fill="#7fd8b1" strokeWidth="2" />
                ) : (
                    <path d="M47 19C41 23 36 17 40 12C33 13 32 23 39 24C43 25 46 23 47 19Z" fill="#ffda7b" strokeWidth="2" />
                )}
                <path d="M18 37Q44 28 70 37L69 44Q44 36 19 44Z" fill="var(--portrait-fill)" />
                <g fill="#ffbbad" stroke="none">
                    <ellipse cx="28" cy="56" rx="4.6" ry="2.8" />
                    <ellipse cx="60" cy="56" rx="4.6" ry="2.8" />
                </g>
                <g stroke="#403941" fill="none">
                    <path d={alternate ? "M30 52q3-5 6 0m16 0q3-5 6 0" : "M30 50q3 4 6 0m16 0q3 4 6 0"} />
                    <path d="M41 57q3 3.5 6 0" strokeWidth="2.1" />
                </g>
            </g>
        </svg>
    );
}
