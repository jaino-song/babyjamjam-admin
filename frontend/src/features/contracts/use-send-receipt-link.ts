"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { useToast } from "@/hooks/use-toast";
import { describeReceiptLinkError } from "@/lib/receipt-link";
import { eformsignApi } from "@/services/api";

/** Books the "서비스 종료 안내" receipt-link SMS for a contract and reports the outcome in a toast. */
export function useSendReceiptLink({ onSent }: { onSent: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    /** `clientId`, when the caller knows it, makes the server refuse a contract linked to anyone else. */
    mutationFn: ({ documentId, clientId }: { documentId: string; clientId?: number }) =>
      clientId === undefined
        ? eformsignApi.sendReceiptLink(documentId)
        : eformsignApi.sendReceiptLink(documentId, { clientId }),
    onSuccess: (result) => {
      onSent();
      // 방금 만든 대기 job이 알림 발송 목록에 바로 보이게 한다. 고객 id를 모르는 화면도 있어
      // client-history는 prefix로 무효화한다.
      void queryClient.invalidateQueries({ queryKey: messageTriggerKeys.upcoming() });
      void queryClient.invalidateQueries({ queryKey: [...messageTriggerKeys.all, "client-history"] });
      toast({
        variant: "success",
        title: "서비스 종료 안내 발송 예약",
        description: `${result.clientName} 산모님께 1분 내 발송됩니다. 링크는 30일간 유효합니다.`,
      });
    },
    onError: (error) => {
      toast({
        variant: "destructive",
        title: "영수증 문자를 보내지 못했습니다",
        // Reason-code/problem-contract mapper output is policy-safe copy.
        description: describeReceiptLinkError(error),
      });
    },
  });
}
