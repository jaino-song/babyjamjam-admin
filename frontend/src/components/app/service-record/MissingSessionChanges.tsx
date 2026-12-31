import { ArrowRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MissingSessionPreview } from "@/features/service-records/api/missing-session.api";

export function formatMissingSessionDate(iso: string) {
    const date = new Date(`${iso}T00:00:00Z`);
    const weekday = new Intl.DateTimeFormat("ko-KR", { weekday: "short", timeZone: "UTC" }).format(date);
    return `${date.getUTCMonth() + 1}월 ${date.getUTCDate()}일(${weekday})`;
}

export function MissingSessionChanges({
    "data-component": root,
    insertion,
    preview = false,
}: {
    "data-component": string;
    insertion: Pick<MissingSessionPreview, "serviceDate" | "sessionIndex" | "moves">;
    preview?: boolean;
}) {
    return (
        <Table data-component={root} data-source-component="MissingSessionChanges" aria-label="회차 번호 변경" className="text-v3-dark">
            <TableHeader data-component={`${root}_header`}>
                <TableRow>
                    <TableHead scope="col">서비스 제공일</TableHead>
                    <TableHead scope="col">변경 전</TableHead>
                    <TableHead scope="col" className="w-7"><span className="sr-only">변경 방향</span></TableHead>
                    <TableHead scope="col">변경 후</TableHead>
                </TableRow>
            </TableHeader>
            <TableBody data-component={`${root}_rows`}>
                {[
                    { serviceDate: insertion.serviceDate, from: null, to: insertion.sessionIndex },
                    ...insertion.moves.toSorted((left, right) => left.from - right.from),
                ].map(({ serviceDate, from, to }) => (
                    <TableRow key={serviceDate} data-component={`${root}_rows_row`} className={from === null ? "bg-v3-primary-light" : undefined}>
                        <TableCell className="py-2.5">{formatMissingSessionDate(serviceDate)}</TableCell>
                        <TableCell className="py-2.5">{from === null ? "—" : `${from}회차`}</TableCell>
                        <TableCell className="p-0"><ArrowRight aria-hidden="true" className="mx-auto size-4 text-v3-text-muted" /></TableCell>
                        <TableCell className="py-2.5">
                            <span className="flex flex-wrap items-center justify-center gap-1 font-semibold">
                                {to}회차
                                {from === null ? <Badge data-component={`${root}_rows_row_status`} variant={preview ? "warning" : "info"}>{preview ? "미제출" : "삽입"}</Badge> : null}
                            </span>
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}
