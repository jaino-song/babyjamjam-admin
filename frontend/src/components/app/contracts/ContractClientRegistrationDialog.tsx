"use client";

import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ClientFormDialog } from "@/components/app/clients/ClientFormDialog";
import { useContractClientCandidate } from "@/hooks/useEformsignDocuments";
import { useToast } from "@/hooks/use-toast";
import { contractCandidateToClientPrefill } from "@/lib/client/contract-client-prefill";

interface ContractClientRegistrationDialogProps {
  "data-component": string;
  /** The unlinked contract whose customer is registered. */
  documentId: string;
  onClose: () => void;
}

/** The client form, filled in from a contract that no client owns yet. */
export function ContractClientRegistrationDialog({
  "data-component": dataComponent,
  documentId,
  onClose,
}: ContractClientRegistrationDialogProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data, isSuccess, isError } = useContractClientCandidate(documentId);
  const prefill = useMemo(() => (data ? contractCandidateToClientPrefill(data) : undefined), [data]);

  useEffect(() => {
    if (!isError) return;
    toast({
      variant: "destructive",
      title: "계약 정보를 불러오지 못했어요",
      description: "고객 정보를 직접 입력해 주세요",
    });
  }, [isError, toast]);

  return (
    <ClientFormDialog
      data-component={dataComponent}
      open={isSuccess || isError}
      onClose={onClose}
      prefill={prefill}
      notice={isError
        ? "계약서에서 정보를 불러오지 못했습니다. 계약서의 전화번호와 동일하게 입력해야 자동 연결됩니다."
        : "전화번호를 변경하면 이 계약서와 자동 연결되지 않을 수 있습니다."}
      onSuccess={() => {
        onClose();
        void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] });
        void queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
      }}
    />
  );
}
