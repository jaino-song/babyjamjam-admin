"use client";

import { useState, useCallback, useMemo } from "react";
import { CheckCircle, AlertTriangle, Pencil } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ParsedVoucherPriceItem } from "@/hooks/useVoucherPriceImageParsing";
import { PriceEditModal } from "./PriceEditModal";
import { isBlockedRow, isReadableAmount, isWarningOfRow } from "./voucher-price-row";
import { cn } from "@/lib/utils";

interface ParsedDataPreviewProps {
  /** Caller-context canonical value for this node. */
  "data-component": string;

  data: ParsedVoucherPriceItem[];
  warnings: string[];
  onDataChange?: (updatedData: ParsedVoucherPriceItem[], editedIndex: number) => void;
}

// 가격 문자열을 숫자로 변환
function parsePrice(price: string): number {
  return parseInt(price.replace(/[,원\s]/g, ""), 10) || 0;
}

// 숫자를 포맷팅된 문자열로 변환
function formatPrice(price: string | number): string {
  const num = typeof price === "string" ? parsePrice(price) : price;
  return num.toLocaleString("ko-KR");
}

// 읽을 수 없는 금액은 파싱된 원문 그대로 보여준다
function displayPrice(price: string): string {
  return isReadableAmount(price) ? `${formatPrice(price)}원` : price;
}

// 수정 모달은 앞자리 숫자만 읽으므로("1500천" → 1500), 읽을 수 없는 금액은 비워서 넘긴다
function toEditableRow(item: ParsedVoucherPriceItem): ParsedVoucherPriceItem {
  const editable = (price: string) => (isReadableAmount(price) ? price : "");
  return {
    ...item,
    fullPrice: editable(item.fullPrice),
    grant: editable(item.grant),
    actualPrice: editable(item.actualPrice),
  };
}

// 단일 행의 수학적 검증
function validateRow(item: ParsedVoucherPriceItem): boolean {
  const fullPrice = parsePrice(item.fullPrice);
  const grant = parsePrice(item.grant);
  const actualPrice = parsePrice(item.actualPrice);
  return fullPrice === grant + actualPrice;
}

export function ParsedDataPreview({
  "data-component": dataComponent,
  data,
  warnings,
  onDataChange,
}: ParsedDataPreviewProps) {
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const handleStartEdit = useCallback((index: number) => {
    setEditingIndex(index);
    setModalOpen(true);
  }, []);

  const handleCloseModal = useCallback(() => {
    setModalOpen(false);
    setEditingIndex(null);
  }, []);

  const handleSaveEdit = useCallback((updatedItem: ParsedVoucherPriceItem) => {
    if (editingIndex === null || !onDataChange) return;

    const newData = [...data];
    newData[editingIndex] = updatedItem;
    onDataChange(newData, editingIndex);
  }, [editingIndex, data, onDataChange]);

  // 데스크톱 모달은 item 객체가 바뀔 때마다 입력값을 되돌리므로 행이 같으면 같은 객체를 넘긴다
  const editingRow = editingIndex !== null ? data[editingIndex] : null;
  const modalItem = useMemo(() => (editingRow ? toEditableRow(editingRow) : null), [editingRow]);

  if (data.length === 0) {
    return (
      <Alert className="bg-warning/10 border-warning/30 text-warning">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>
          파싱된 데이터가 없습니다. 이미지를 확인해주세요.
        </AlertDescription>
      </Alert>
    );
  }

  // 목록에 경고가 없는 차단 행도 배지의 경고 수에 넣는다
  const badgeCount =
    warnings.length +
    data.filter((item, index) => isBlockedRow(item) && !warnings.some((warning) => isWarningOfRow(warning, index)))
      .length;

  return (
    <TooltipProvider>
      <div data-component={dataComponent}>
        {/* 경고 메시지 */}
        {warnings.length > 0 && (
          <Alert className="mb-4 bg-warning/10 border-warning/30 text-warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              <p className="font-semibold mb-1">검증 경고 ({warnings.length}건)</p>
              <ul className="list-disc pl-4 space-y-0.5">
                {warnings.map((warning, index) => (
                  <li key={index} className="text-sm">{warning}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}

        {/* 요약 정보 */}
        <div className="mb-4 flex gap-2 flex-wrap">
          <Badge variant="outline" className="gap-1.5">
            <CheckCircle className="h-3.5 w-3.5" />
            총 {data.length}개 항목
          </Badge>
          {badgeCount === 0 ? (
            <Badge variant="outline" className="gap-1.5 border-success/50 text-success">
              <CheckCircle className="h-3.5 w-3.5" />
              검증 통과
            </Badge>
          ) : (
            <Badge variant="outline" className="gap-1.5 border-warning/50 text-warning">
              <AlertTriangle className="h-3.5 w-3.5" />
              {badgeCount}개 경고
            </Badge>
          )}
        </div>

        {/* 데이터 카드 목록: 좁은 화면에서는 금액 세 개를 한 줄에 늘어놓을 수 없다 */}
        {/* role="list": Safari는 list-style이 없는 ul을 목록으로 읽지 않는다 */}
        <ul role="list" className="grid grid-cols-1 gap-2 text-sm" data-component={`${dataComponent}_list`}>
          {data.map((item, index) => {
            const isBlocked = isBlockedRow(item);
            const isValid = !isBlocked && validateRow(item);
            const amounts = [
              ["서비스가격", item.fullPrice],
              ["정부지원금", item.grant],
              ["본인부담금", item.actualPrice],
            ] as const;

            return (
              <li
                key={`voucher-row-${index}`}
                className={cn(
                  "min-w-0 rounded-2xl border px-4 py-3 opacity-0 animate-fade-in transition-colors",
                  !isValid && "bg-warning/10 hover:bg-warning/20",
                  isValid && "hover:bg-muted/50"
                )}
                style={{ animationDelay: `${index * 30}ms` }}
                data-component={`${dataComponent}_list_row`}
              >
                <div className="flex items-center gap-2" data-slot="header">
                  <p className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 font-medium">
                    <span className="min-w-0 [overflow-wrap:anywhere]" data-slot="type">{item.type}</span>
                    <span className="whitespace-nowrap" data-slot="duration">{item.duration}일</span>
                  </p>
                  {isValid ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-flex shrink-0" data-slot="status">
                          <CheckCircle className="h-4 w-4 text-success" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        <p>가격 계산 일치</p>
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-flex shrink-0" data-slot="status">
                          <AlertTriangle className="h-4 w-4 text-warning" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        <p>
                          {isBlocked
                            ? "읽지 못했거나 올바르지 않은 값이 있는 행이 있어요. 해당 행을 수정하거나 이미지를 다시 올려 주세요"
                            : "가격 계산 불일치: 서비스가격 ≠ 정부지원금 + 본인부담금"}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {onDataChange && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      aria-label="수정"
                      onClick={() => handleStartEdit(index)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                <dl className="mt-2 grid grid-cols-1 gap-1">
                  {amounts.map(([label, value]) => (
                    <div key={label} className="flex items-baseline justify-between gap-3">
                      <dt className="shrink-0 text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{displayPrice(value)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            );
          })}
        </ul>

        {/* 수식 설명 */}
        <p className="text-xs text-muted-foreground mt-2">
          * 검증 수식: 서비스가격 = 정부지원금 + 본인부담금
        </p>

        {/* 가격 수정 모달 */}
        <PriceEditModal
          data-component={`${dataComponent}_edit-modal`}
          key={modalOpen && editingIndex !== null ? `price-edit-${editingIndex}` : "price-edit-closed"}
          open={modalOpen}
          item={modalItem}
          onClose={handleCloseModal}
          onSave={handleSaveEdit}
        />
      </div>
    </TooltipProvider>
  );
}
