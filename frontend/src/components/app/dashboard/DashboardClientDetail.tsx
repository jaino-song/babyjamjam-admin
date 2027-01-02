"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";

import { ClientDetailPanel } from "@/components/app/clients/ClientDetailPanel";
import type { ClientDetailUnresolved } from "@/components/app/clients/ClientDetailUnresolvedContent";
import { ClientFormDialog } from "@/components/app/clients/ClientFormDialog";
import { useClientDetailActions } from "@/components/app/clients/useClientDetailActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useClient } from "@/features/clients/hooks/use-clients";
import { useToast } from "@/hooks/use-toast";
import type { Client } from "@/lib/client/types";

interface DashboardClientDetailProps {
  client: Client | null;
  unresolved?: ClientDetailUnresolved;
  onBookingConfirmed: (booking: Pick<Client, "id" | "bookingConfirmedAt" | "serviceStatus">) => void;
  onDeleted: (clientId: number) => void;
}

/** The /clients detail panel, with the same menu and contract action, inside the dashboard. */
export function DashboardClientDetail({ client, unresolved, onBookingConfirmed, onDeleted }: DashboardClientDetailProps) {
  const { toast } = useToast();
  const clientId = client?.id ?? null;
  const { data: freshClient, refetch } = useClient(clientId ?? 0);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const pendingEditRead = useRef<object | null>(null);

  // An edit read that answers after another client was chosen must not open its form.
  useEffect(() => () => { pendingEditRead.current = null; }, [clientId]);

  const handleEdit = async (target: Client) => {
    const read = {};
    pendingEditRead.current = read;
    const result = await refetch();
    if (pendingEditRead.current !== read) return;
    pendingEditRead.current = null;
    if (!result.isSuccess || result.data.id !== target.id) {
      toast({ variant: "destructive", description: "고객 정보를 불러오지 못했어요. 다시 시도해 주세요." });
      return;
    }
    setEditingClient(result.data);
  };

  const actions = useClientDetailActions({
    client,
    menuName: "desktop_dashboard_client-detail_panel_header_menu",
    dialogName: "desktop_dashboard_client-detail",
    receiptClientId: clientId,
    savedReceivedDate: freshClient && freshClient.id === clientId ? freshClient.copaymentReceivedDate : undefined,
    onEdit: (target) => void handleEdit(target),
    onDeleted,
    leadingItem: client ? (
      <DropdownMenuItem asChild className="gap-2">
        <Link href={`/clients?id=${client.id}`}>
          <ExternalLink className="w-4 h-4" />
          고객 페이지에서 보기
        </Link>
      </DropdownMenuItem>
    ) : undefined,
  });

  return (
    <>
      <ClientDetailPanel
        client={client}
        unresolved={unresolved}
        dataComponentPrefix="desktop_dashboard_client-detail_panel"
        messageHistoryDataComponentPrefix="desktop_dashboard_client-detail_panel_message-history"
        idPrefix="dashboard-client-detail"
        tabsAriaLabel="고객 상세 정보"
        onBookingConfirmed={onBookingConfirmed}
        onCreateContract={actions.onCreateContract}
        trailing={actions.menu}
      />
      {actions.dialogs}
      <ClientFormDialog
        data-component="desktop_dashboard_client-detail_form-dialog"
        open={editingClient !== null}
        onClose={() => setEditingClient(null)}
        client={editingClient}
      />
    </>
  );
}
