"use client";
import { normalizeApiError } from "@babyjamjam/shared";
import { useSearchParams } from "next/navigation";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useAllClients } from "@/hooks/useClients";
import { parsePositiveIntQueryParam } from "@/lib/query-params";
import { GREETING_TEMPLATE_ID, NewMessageForm } from "@/components/app/messages/NewMessageForm";

export default function NewMessagePage() {
  const searchParams = useSearchParams();
  const initialBody = searchParams.get("body") ?? "";
  const initialTemplateId = searchParams.get("template") ?? GREETING_TEMPLATE_ID;
  const initialClientId = parsePositiveIntQueryParam(searchParams.get("clientId"));
  const {
    data: allClients,
    isError: isClientsError,
    error: clientsError,
    refetch: refetchClients,
    isFetching: isClientsFetching,
  } = useAllClients();
  const clientsNormalizedError = clientsError
    ? normalizeApiError(clientsError, { operation: "read", locale: "ko-KR" })
    : null;
  const showClientsError = isClientsError && Boolean(clientsNormalizedError) && !clientsNormalizedError?.suppress;
  const initialClient = initialClientId === null
    ? null
    : allClients?.find((candidate) => candidate.id === initialClientId) ?? null;
  const routeSeedKey = `${initialBody}\u0000${initialTemplateId}\u0000${initialClientId ?? ""}`;

  return (
    <>
      {showClientsError ? (
        <div className="px-4 pt-4">
          <Alert
            variant="warning"
            role="status"
            aria-live="polite"
            data-component="mobile_messages_new_page_clients-read-error"
          >
            <AlertTitle>고객 목록을 새로 불러오지 못했어요</AlertTitle>
            <AlertDescription>
              <p>{clientsNormalizedError?.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => void refetchClients()}
                disabled={isClientsFetching}
              >
                다시 시도
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      <NewMessageForm
        key={routeSeedKey}
        initialBody={initialBody}
        initialTemplateId={initialTemplateId}
        initialClient={initialClient}
      />
    </>
  );
}
