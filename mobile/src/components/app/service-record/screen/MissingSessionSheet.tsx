"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatServiceDate } from "./ServiceDateSheet";

import type { MissingSessionMode, MissingSessionPlan } from "../missing-session";

interface MissingSessionSheetProps {
    "data-component": string;
    plan: MissingSessionPlan;
    mode: MissingSessionMode;
    day: number;
    holidayLabel: string;
    busy: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}

export function MissingSessionSheet({
    "data-component": root, plan, mode, day, holidayLabel, busy, onCancel, onConfirm,
}: MissingSessionSheetProps) {
    const { sessionIndex: index, serviceDate, moves } = plan;
    const date = formatServiceDate(serviceDate, true);
    const undo = mode === "undo";
    const reorder = mode === "form" && moves.length > 0;
    const [holiday, setHoliday] = useState(!undo && plan.requiresHolidayConfirmation);
    const [title, description, button] = holiday ? [
        `${date}에 근무하셨나요?`,
        `${holidayLabel}은 기본 서비스 제공일이 아니에요. 정말 ${index}회차 제공기록을 이 날짜에 기록할까요?`,
        moves.length ? "계속하기" : "이 날짜에 작성하기",
    ] : undo ? [
        "추가한 회차를 삭제할까요?",
        moves.length ? `${date}에 추가한 ${index}회차를 삭제하면 이후 회차가 하나씩 앞으로 당겨져요.`
            : `${date}에 추가한 ${index}회차만 삭제돼요.`,
        "추가된 회차 삭제",
    ] : reorder ? [
        "회차 순서가 바뀌어요",
        `${date}은 ${formatServiceDate(moves[0].serviceDate, true)}보다 앞선 날짜예요. 작성 중인 ${day}회차가 ${index}회차로 바뀌고, 기존 ${index}회차`
            + (moves.length > 1 ? "부터 이후 기록은 한 회차씩 밀려요." : `는 ${index + 1}회차가 돼요.`),
        `${index}회차로 입력하기`,
    ] : [
        "빠진 기록을 추가할까요?",
        `${date}의 기록을 ${index}회차로 추가할까요? 기존의 ${index}회차와 그 이후로 등록된 회차들은 하나씩 밀려요.`,
        `${index}회차로 추가하기`,
    ];
    const helper = undo ? "다른 회차의 제공일과 기록 내용, 서명은 유지돼요."
        : reorder ? "확인하면 회차 번호가 바로 바뀌어요. 입력 중인 내용과 기존 기록, 서명은 유지돼요."
        : "추가하면 회차 번호가 바로 바뀌어요. 기록은 나중에 작성할 수 있어요. 기존 제공일과 기록 내용, 서명은 유지돼요.";
    return (
        <Sheet open onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
            <SheetContent side="bottom" data-component={root} data-source-component="MissingSessionSheet"
                overlayClassName="z-[200]" className="z-[201] max-h-[93dvh] overflow-y-auto rounded-t-[28px] p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-v3-dark">
                <div aria-hidden="true" className="mx-auto h-1 w-9 shrink-0 rounded-full bg-v3-border" />
                <SheetHeader data-component={`${root}_header`} className="px-0" aria-live="polite">
                    <SheetTitle className="text-2xl font-bold">{title}</SheetTitle>
                    <SheetDescription className="text-base text-v3-text-muted">{description}</SheetDescription>
                </SheetHeader>
                {!holiday && <div>
                    <div data-component={`${root}_preview`} className="mb-3 overflow-hidden rounded-xl border border-v3-border text-center">
                        <table className="w-full table-fixed [&_td]:py-3 [&_th]:py-3">
                            <thead className="bg-v3-dim-white text-sm"><tr><th>제공일</th><th>현재</th><th>변경 후</th></tr></thead>
                            <tbody>
                                <tr className={undo ? "bg-red-50 font-bold text-v3-burgundy" : "bg-v3-primary-light font-bold text-v3-primary"}>
                                    <td>{date}</td>
                                    <td>{undo ? `${index}회차` : reorder ? <>{day}회차<small className="block text-xs">작성 중</small></> : "미작성"}</td>
                                    <td>{undo ? "삭제" : `${index}회차`}</td>
                                </tr>
                                {moves.map((move) => <tr key={move.from}>
                                    <td>{formatServiceDate(move.serviceDate, true)}</td><td>{move.from}회차</td><td>{move.to}회차</td>
                                </tr>)}
                            </tbody>
                        </table>
                    </div>
                    <p className="text-sm text-v3-text-muted">{helper}</p>
                </div>}
                <Button data-component={`${root}_confirm`} type="button" variant={undo ? "destructive" : "v3"}
                    className="h-auto min-h-12 w-full rounded-full text-base" disabled={busy}
                    onClick={() => holiday && moves.length ? setHoliday(false) : onConfirm()}>{button}</Button>
                <Button data-component={`${root}_cancel`} type="button" variant="v3-outline"
                    className="h-auto min-h-12 w-full text-base" disabled={busy} onClick={onCancel}>
                    {undo ? "돌아가기" : "날짜 다시 선택"}
                </Button>
            </SheetContent>
        </Sheet>
    );
}
