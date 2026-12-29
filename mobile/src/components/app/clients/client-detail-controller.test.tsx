import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { Client } from "@/lib/client/types";
import { fetchClient, useClient, useDeleteClient } from "@/hooks/useClients";
import { shouldRetryQuery } from "@/lib/queryClient";
import { eformsignApi } from "@/services/api";
import { useClientDetailController } from "./client-detail-controller";
import type { DetailTabId } from "./client-detail";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/hooks/useClients", () => ({
  clientQueryKeys: {
    all: ["clients"],
    lists: () => ["clients", "list"],
    details: () => ["clients", "detail"],
    detail: (id: number) => ["clients", "detail", id],
  },
  fetchClient: jest.fn(),
  useClient: jest.fn(),
  useDeleteClient: jest.fn(),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [] }),
}));

let mockHistoryHasMore = false;
let mockHistoryPaused = false;
let mockHistoryHasData = true;
jest.mock("@/hooks/useClientMessageHistory", () => ({
  useClientMessageHistory: () => ({
    notificationLogs: [],
    hasMore: mockHistoryHasMore,
    isLoading: false,
    isPaused: mockHistoryPaused,
    hasData: mockHistoryHasData,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));

jest.mock("@/stores/form-store", () => ({
  useFormStore: (selector: (state: { prefillFromContract: jest.Mock }) => unknown) =>
    selector({ prefillFromContract: jest.fn() }),
}));

jest.mock("@/components/app/ui/MobileTwoButtonModal", () => ({
  MobileTwoButtonModal: () => null,
}));

jest.mock("@/hooks/use-toast", () => ({
  toast: jest.fn(),
  useToast: () => ({ toast: jest.fn() }),
}));

jest.mock("@/hooks/use-send-client-receipt", () => ({
  useSendClientReceipt: () => ({ isSending: false, sendReceipt: jest.fn() }),
}));

jest.mock("@/hooks/useServiceRecords", () => ({
  fetchClientServiceRecords: jest.fn(),
  resetServiceRecordLink: jest.fn(),
  useClientServiceRecords: () => ({ data: undefined, isError: false, isLoading: false }),
}));

jest.mock("@/components/app/clients/client-detail", () => ({
  ClientDetailContent: () => null,
}));

jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn(), getLinkConfirmations: jest.fn().mockResolvedValue([]) },
}));

const mockedFetchClient = jest.mocked(fetchClient);
const mockedUseClient = jest.mocked(useClient);
const mockedUseDeleteClient = jest.mocked(useDeleteClient);

function makeClient(id: number): Client {
  return {
    id,
    name: `고객 ${id}`,
    birthday: null,
    dueDate: null,
    birthDate: null,
    address: null,
    phone: null,
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: null,
    fullPrice: null,
    grant: null,
    actualPrice: null,
    startDate: null,
    endDate: null,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: "active",
    bookingConfirmedAt: null,
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
  };
}

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

// The app-wide retry policy (queryClient.ts) with no waiting between attempts.
function createAppPolicyWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function hasDataComponent(node: ReactNode, expected: string): boolean {
  return Children.toArray(node).some((child) => {
    if (!isValidElement(child)) return false;
    return (child.props as { "data-component"?: string })["data-component"] === expected
      || hasDataComponent((child.props as { children?: ReactNode }).children, expected);
  });
}

function getClientDetailProps(node: ReactNode): {
  onDelete: (id: number) => void;
  onClientUpdated: (client: Client) => void;
  onContractVoided?: () => void;
} | null {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue;
    const props = child.props as {
      onDelete?: (id: number) => void;
      onClientUpdated?: (client: Client) => void;
      onContractVoided?: () => void;
      children?: ReactNode;
    };
    if (props.onDelete && props.onClientUpdated) {
      return {
        onDelete: props.onDelete,
        onClientUpdated: props.onClientUpdated,
        onContractVoided: props.onContractVoided,
      };
    }
    const nested = getClientDetailProps(props.children);
    if (nested) return nested;
  }
  return null;
}

function findDetailContentKey(node: ReactNode): string | null {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue;
    const props = child.props as { onDelete?: unknown; onClientUpdated?: unknown; children?: ReactNode };
    if (props.onDelete && props.onClientUpdated) return String(child.key);
    const nested = findDetailContentKey(props.children);
    if (nested !== null) return nested;
  }
  return null;
}

function findHasMoreNotificationLogs(node: ReactNode): boolean | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue;
    const props = child.props as { hasMoreNotificationLogs?: boolean; children?: ReactNode };
    if (props.hasMoreNotificationLogs !== undefined) return props.hasMoreNotificationLogs;
    const nested = findHasMoreNotificationLogs(props.children);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function findNotificationLogsLoading(node: ReactNode): boolean | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue;
    const props = child.props as { isNotificationLogsLoading?: boolean; children?: ReactNode };
    if (props.isNotificationLogsLoading !== undefined) return props.isNotificationLogsLoading;
    const nested = findNotificationLogsLoading(props.children);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

describe("useClientDetailController", () => {
  it("invalidates the document and both lists and reloads manual client state after void outcomes", async () => {
    const linked: Client = { ...makeClient(1), eDocId: "doc-1", documentStatus: "requested", hasSigned: true };
    mockedFetchClient.mockResolvedValue(linked);
    jest.mocked(eformsignApi.getDocument).mockRejectedValue(new Error("not needed for this handler test"));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useClientDetailController({ client: linked, dataComponent: "mobile_clients_detail-sheet_detail" }), { wrapper });
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
    mockedFetchClient.mockClear();
    mockedFetchClient.mockResolvedValue({ ...linked, documentStatus: "voided", hasSigned: false });
    await act(async () => getClientDetailProps(result.current.detail)?.onContractVoided?.());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["eformsign-docs", "document", "doc-1"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["clients", "list"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["eformsign-documents"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
    await waitFor(() => expect(result.current.detailClient?.documentStatus).toBe("voided"));
    expect(mockedFetchClient).toHaveBeenCalledWith(1);
  });
  beforeEach(() => {
    jest.clearAllMocks();
    mockHistoryHasMore = false;
    mockHistoryPaused = false;
    mockHistoryHasData = true;
    mockedFetchClient.mockResolvedValue(makeClient(1));
    mockedUseClient.mockReturnValue({ data: undefined } as ReturnType<typeof useClient>);
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync: jest.fn(),
    } as unknown as ReturnType<typeof useDeleteClient>);
  });

  it("opens basic information for selected rows and selection changes", async () => {
    const first: Client = {
      ...makeClient(1),
    };
    const second = { ...first, id: 2 };
    mockedFetchClient.mockImplementation(async (id) => id === 1 ? first : second);
    const { result, rerender } = renderHook(
      ({ client }) => useClientDetailController({ client, dataComponent: "mobile_clients_detail-sheet_detail" }),
      { wrapper: createWrapper(), initialProps: { client: first } },
    );
    expect(result.current.detailSheetTab).toBe("basic");
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
    act(() => result.current.setDetailSheetTab("contracts"));
    rerender({ client: second });
    await waitFor(() => expect(result.current.detailClient?.id).toBe(2));
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
    expect(result.current.detailSheetTab).toBe("basic");
  });

  it("defaults to basic again after closing and reopening without initialTab", async () => {
    const client = makeClient(1);
    const initialProps: { client: Client | null } = { client };
    const { result, rerender } = renderHook(
      ({ client }: { client: Client | null }) => useClientDetailController({
        client, dataComponent: "mobile_clients_detail-sheet_detail",
      }),
      { wrapper: createWrapper(), initialProps },
    );
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
    act(() => result.current.setDetailSheetTab("serviceRecords"));
    expect(result.current.detailSheetTab).toBe("serviceRecords");
    rerender({ client: null });
    expect(result.current.detailSheetTab).toBe("basic");
    rerender({ client });
    expect(result.current.detailSheetTab).toBe("basic");
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
  });

  it("uses initialTab for selected rows and resets, without resetting an unchanged identity", async () => {
    mockedFetchClient.mockImplementation(async (id) => makeClient(id));
    const { result, rerender } = renderHook(
      ({ client, initialTab }: { client: Client | null; initialTab: "basic" | "serviceRecords" }) =>
        useClientDetailController({ client, initialTab, dataComponent: "mobile_clients_detail-sheet_detail" }),
      { wrapper: createWrapper(), initialProps: { client: makeClient(1), initialTab: "serviceRecords" } },
    );
    expect(result.current.detailSheetTab).toBe("serviceRecords");
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
    act(() => result.current.setDetailSheetTab("contracts"));
    rerender({ client: makeClient(1), initialTab: "basic" });
    expect(result.current.detailSheetTab).toBe("contracts");
    rerender({ client: makeClient(2), initialTab: "serviceRecords" });
    expect(result.current.detailSheetTab).toBe("serviceRecords");
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
    rerender({ client: null, initialTab: "basic" });
    expect(result.current.detailSheetTab).toBe("basic");
    rerender({ client: makeClient(2), initialTab: "serviceRecords" });
    expect(result.current.detailSheetTab).toBe("serviceRecords");
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
  });

  it("uses initialTab when a URL-selected client arrives from the query", async () => {
    mockedFetchClient.mockImplementation(() => new Promise<Client>(() => {}));
    const { result, rerender } = renderHook(
      () => useClientDetailController({ clientId: 7, initialTab: "serviceRecords", dataComponent: "mobile_clients_detail-sheet_detail" }),
      { wrapper: createWrapper() },
    );
    expect(result.current.detailSheetTab).toBe("serviceRecords");
    act(() => result.current.setDetailSheetTab("contracts"));
    mockedUseClient.mockReturnValue({ data: makeClient(7) } as ReturnType<typeof useClient>);
    rerender();
    expect(result.current.detailClient?.id).toBe(7);
    expect(result.current.detailSheetTab).toBe("serviceRecords");
  });

  it("opens basic information for a URL-selected client", async () => {
    const client: Client = {
      ...makeClient(7),
    };
    mockedUseClient.mockReturnValue({ data: client } as ReturnType<typeof useClient>);
    mockedFetchClient.mockResolvedValue(client);
    const { result } = renderHook(
      () => useClientDetailController({ clientId: client.id, dataComponent: "mobile_clients_detail-sheet_detail" }),
      { wrapper: createWrapper() },
    );
    await waitFor(() => expect(result.current.detailClient?.id).toBe(7));
    await waitFor(() => expect(result.current.isDetailRefreshing).toBe(false));
    expect(result.current.detailSheetTab).toBe("basic");
  });

  it("does not let a stale fresh response for a previous selection replace the current client", async () => {
    let resolveA!: (client: Client) => void;
    let resolveB!: (client: Client) => void;
    mockedFetchClient.mockImplementation((id) => new Promise<Client>((resolve) => {
      if (id === 1) resolveA = resolve;
      else resolveB = resolve;
    }));
    const clientA = makeClient(1);
    const clientB = makeClient(2);
    const { result, rerender } = renderHook(
      ({ client }: { client: Client | null }) => useClientDetailController({
        client,
        dataComponent: "mobile_clients_detail-sheet_detail",
      }),
      { initialProps: { client: clientA }, wrapper: createWrapper() },
    );

    rerender({ client: clientB });
    await act(async () => {
      resolveA({ ...clientA, name: "오래된 고객" });
      await Promise.resolve();
    });
    expect(result.current.detailClient?.id).toBe(2);

    await act(async () => {
      resolveB({ ...clientB, name: "최신 고객" });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.detailClient?.name).toBe("최신 고객"));
  });

  it.each([true, false])("forwards the history truncation signal (hasMore=%s) to the detail content", (hasMore) => {
    mockHistoryHasMore = hasMore;
    const { result } = renderHook(
      () => useClientDetailController({
        client: makeClient(1),
        dataComponent: "mobile_clients_detail-sheet_detail",
      }),
      { wrapper: createWrapper() },
    );

    expect(findHasMoreNotificationLogs(result.current.detail)).toBe(hasMore);
  });

  it.each([
    ["paused with no data (offline first load)", true, false, true],
    ["paused over cached history", true, true, false],
    ["settled", false, true, false],
  ])("treats history that is %s as loading only when there is nothing to show", (_name, paused, hasData, expected) => {
    mockHistoryPaused = paused;
    mockHistoryHasData = hasData;
    const { result } = renderHook(
      () => useClientDetailController({
        client: makeClient(1),
        dataComponent: "mobile_clients_detail-sheet_detail",
      }),
      { wrapper: createWrapper() },
    );

    expect(findNotificationLogsLoading(result.current.detail)).toBe(expected);
  });

  it.each([
    ["a 500 (4 calls)", { response: { status: 500 } }, 4],
    ["a 404 (1 call)", { response: { status: 404 } }, 1],
  ])("loads the contract document under the app-wide retry policy: %s", async (_name, error, calls) => {
    const getDocument = jest.mocked(eformsignApi.getDocument);
    getDocument.mockRejectedValue(error);
    // The fresh detail response must keep the document id, or the document query is disabled mid-retry.
    mockedFetchClient.mockResolvedValue({ ...makeClient(1), eDocId: "doc-1" });
    const { result } = renderHook(
      () => useClientDetailController({
        client: { ...makeClient(1), eDocId: "doc-1" },
        dataComponent: "mobile_clients_detail-sheet_detail",
      }),
      { wrapper: createAppPolicyWrapper() },
    );

    await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(calls));
    // Give any extra (non-policy) retry a chance to show up before asserting the exact count.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(getDocument).toHaveBeenCalledTimes(calls);
    expect(result.current.detailClient?.id).toBe(1);
  });

  it.each([
    ["a 500", { response: { status: 500 } }, 4],
    ["a 404", { response: { status: 404 } }, 1],
  ])("loads link confirmations for the contracts tab with the shared retry policy: %s", async (_name, error, calls) => {
    const getLinkConfirmations = jest.mocked(eformsignApi.getLinkConfirmations);
    getLinkConfirmations.mockClear().mockRejectedValue(error);
    const { result } = renderHook(
      () => useClientDetailController({ client: makeClient(7), dataComponent: "mobile_clients_detail-sheet_detail" }),
      { wrapper: createAppPolicyWrapper() },
    );
    expect(getLinkConfirmations).not.toHaveBeenCalled();
    act(() => result.current.setDetailSheetTab("contracts"));
    await waitFor(() => expect(getLinkConfirmations).toHaveBeenCalledTimes(calls));
    expect(getLinkConfirmations).toHaveBeenCalledWith(7);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(getLinkConfirmations).toHaveBeenCalledTimes(calls);
    getLinkConfirmations.mockResolvedValue([]);
  });

  it("preserves the selected tab when a same-client fresh response completes", async () => {
    const client = makeClient(1);
    let resolveFresh!: (next: Client) => void;
    mockedFetchClient.mockImplementation(() => new Promise<Client>((resolve) => {
      resolveFresh = resolve;
    }));
    const { result } = renderHook(
      () => useClientDetailController({ client, dataComponent: "mobile_clients_detail-sheet_detail" }),
      { wrapper: createWrapper() },
    );

    act(() => result.current.setDetailSheetTab("contracts"));
    await act(async () => {
      resolveFresh({ ...client, name: "새 이름" });
      await Promise.resolve();
    });

    expect(result.current.detailSheetTab).toBe("contracts");
    expect(result.current.detailClient?.name).toBe("새 이름");
  });

  it("closes the caller-owned detail after a successful delete", async () => {
    const client = makeClient(1);
    const onClientDeleted = jest.fn();
    const mutateAsync = jest.fn().mockResolvedValue(undefined);
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync,
    } as unknown as ReturnType<typeof useDeleteClient>);
    const { result } = renderHook(
      () => useClientDetailController({
        client,
        dataComponent: "mobile_clients_detail-sheet_detail",
        onClientDeleted,
      }),
      { wrapper: createWrapper() },
    );

    const clientDetailProps = getClientDetailProps(result.current.detail);
    expect(clientDetailProps).not.toBeNull();
    act(() => clientDetailProps?.onDelete(client.id));
    const deleteModal = result.current.deleteModal as ReactElement<{
      description: string;
      onConfirm: () => Promise<void>;
    }>;
    expect(deleteModal.props.description).toBe("삭제한 고객은 목록에서 사라지고 복구할 수 없어요. 고객을 삭제하시겠어요?");

    await act(async () => {
      await deleteModal.props.onConfirm();
    });

    expect(mutateAsync).toHaveBeenCalledWith(client.id);
    expect(onClientDeleted).toHaveBeenCalledWith(client.id);
    expect(result.current.detailClient).toBeNull();
  });

  it("keeps the detail open when delete fails", async () => {
    const client = makeClient(1);
    const onClientDeleted = jest.fn();
    const mutateAsync = jest.fn().mockRejectedValue(new Error("delete failed"));
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync,
    } as unknown as ReturnType<typeof useDeleteClient>);
    const { result } = renderHook(
      () => useClientDetailController({
        client,
        dataComponent: "mobile_clients_detail-sheet_detail",
        onClientDeleted,
      }),
      { wrapper: createWrapper() },
    );

    const clientDetailProps = getClientDetailProps(result.current.detail);
    act(() => clientDetailProps?.onDelete(client.id));
    const deleteModal = result.current.deleteModal as ReactElement<{ onConfirm: () => Promise<void> }>;
    await act(async () => {
      await deleteModal.props.onConfirm();
    });

    expect(onClientDeleted).not.toHaveBeenCalled();
    expect(result.current.detailClient?.id).toBe(client.id);
  });

  it("invalidates an open delete confirmation before identity-reset effects run", async () => {
    mockedFetchClient.mockImplementation(() => new Promise<Client>(() => {}));
    const mutateAsync = jest.fn().mockResolvedValue(undefined);
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync,
    } as unknown as ReturnType<typeof useDeleteClient>);
    type ModalProps = { open: boolean; onConfirm: () => Promise<void> };
    const transitionModals: ModalProps[] = [];
    const client = makeClient(1);
    const { result, rerender } = renderHook(
      ({ clientId }: { clientId: number }) => {
        const controller = useClientDetailController({
          client,
          clientId,
          dataComponent: "mobile_clients_detail-sheet_detail",
        });
        // Observe the committed modal before passive effects clear the old target.
        useLayoutEffect(() => {
          if (clientId === 2 && controller.deleteTargetClientId === 1) {
            transitionModals.push((controller.deleteModal as ReactElement<ModalProps>).props);
          }
        }, [clientId, controller]);
        return controller;
      },
      { initialProps: { clientId: 1 }, wrapper: createWrapper() },
    );

    act(() => getClientDetailProps(result.current.detail)?.onDelete(1));
    const oldModal = result.current.deleteModal as ReactElement<ModalProps>;
    expect(oldModal.props.open).toBe(true);
    rerender({ clientId: 2 });
    expect(transitionModals).toHaveLength(1);

    await act(async () => {
      await transitionModals[0].onConfirm();
      await oldModal.props.onConfirm();
    });

    expect(transitionModals[0].open).toBe(false);
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("does not close a newer URL detail when an earlier delete completes", async () => {
    mockedFetchClient.mockImplementation(async (id) => makeClient(id));
    let resolveDelete!: () => void;
    const mutateAsync = jest.fn(() => new Promise<void>((resolve) => {
      resolveDelete = resolve;
    }));
    const onClientDeleted = jest.fn();
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync,
    } as unknown as ReturnType<typeof useDeleteClient>);
    const client = makeClient(1);
    const { result, rerender } = renderHook(
      ({ clientId }: { clientId: number }) => useClientDetailController({
        client: clientId === 1 ? client : null,
        clientId,
        dataComponent: "mobile_clients_detail-sheet_detail",
        onClientDeleted,
      }),
      { initialProps: { clientId: 1 }, wrapper: createWrapper() },
    );

    const clientDetailProps = getClientDetailProps(result.current.detail);
    act(() => clientDetailProps?.onDelete(client.id));
    const deleteModal = result.current.deleteModal as ReactElement<{ onConfirm: () => Promise<void> }>;
    const completion = deleteModal.props.onConfirm();
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith(client.id));

    rerender({ clientId: 2 });
    await waitFor(() => expect(result.current.detailClient?.id).toBe(2));
    await act(async () => {
      resolveDelete();
      await completion;
    });

    expect(onClientDeleted).not.toHaveBeenCalled();
    expect(result.current.detailClient?.id).toBe(2);
  });

  it("clears an old URL-selected client and exposes a retryable error for the new identity", async () => {
    const requests = new Map<number, {
      resolve: (client: Client) => void;
      reject: (error: Error) => void;
    }>();
    mockedFetchClient.mockImplementation((id) => new Promise<Client>((resolve, reject) => {
      requests.set(id, { resolve, reject });
    }));
    const dataComponent = "mobile_clients_detail-sheet_detail";
    const { result, rerender } = renderHook(
      ({ clientId }: { clientId: number }) => useClientDetailController({
        client: null,
        clientId,
        dataComponent,
      }),
      { initialProps: { clientId: 1 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(requests.has(1)).toBe(true));
    rerender({ clientId: 2 });
    await waitFor(() => expect(requests.has(2)).toBe(true));
    await waitFor(() => expect(result.current.detailClient).toBeNull());
    expect(result.current.isDetailRefreshing).toBe(true);
    expect(hasDataComponent(result.current.detail, `${dataComponent}_fresh-loading`)).toBe(true);
    expect(hasDataComponent(result.current.detail, `${dataComponent}_pending`)).toBe(true);

    await act(async () => {
      requests.get(2)?.reject(new Error("not found"));
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.detailRefreshError).toBe(true));
    expect(result.current.detailClient).toBeNull();
    expect(hasDataComponent(result.current.detail, `${dataComponent}_fresh-error`)).toBe(true);
    expect(hasDataComponent(result.current.detail, `${dataComponent}_pending`)).toBe(false);
    expect(hasDataComponent(result.current.detail, `${dataComponent}_fresh-loading`)).toBe(false);

    await act(async () => {
      requests.get(1)?.resolve(makeClient(1));
      await Promise.resolve();
    });
    expect(result.current.detailClient).toBeNull();
  });

  it("does not seed the new URL identity from a mismatched cached query result", async () => {
    const staleClient = makeClient(1);
    let resolveFresh!: (client: Client) => void;
    mockedUseClient.mockImplementation(() => ({ data: staleClient }) as ReturnType<typeof useClient>);
    mockedFetchClient.mockImplementation((id) => id === 2
      ? new Promise<Client>((resolve) => {
        resolveFresh = resolve;
      })
      : new Promise<Client>(() => {}));
    const { result, rerender } = renderHook(
      ({ clientId }: { clientId: number }) => useClientDetailController({
        client: null,
        clientId,
        dataComponent: "mobile_clients_detail-sheet_detail",
      }),
      { initialProps: { clientId: 1 }, wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.detailClient?.id).toBe(1));
    rerender({ clientId: 2 });
    await waitFor(() => expect(result.current.detailClient).toBeNull());
    expect(result.current.isDetailRefreshing).toBe(true);

    await act(async () => {
      resolveFresh(makeClient(2));
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.detailClient?.id).toBe(2));
  });

  it("does not let a pending fresh response overwrite an edited client", async () => {
    let resolveFresh!: (client: Client) => void;
    mockedFetchClient.mockImplementation(() => new Promise<Client>((resolve) => {
      resolveFresh = resolve;
    }));
    const client = makeClient(1);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(
      () => useClientDetailController({ client, dataComponent: "mobile_clients_detail-sheet_detail" }),
      { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> },
    );

    await waitFor(() => expect(resolveFresh).toBeDefined());
    const clientDetailProps = getClientDetailProps(result.current.detail);
    expect(clientDetailProps).not.toBeNull();
    act(() => clientDetailProps?.onClientUpdated({ ...client, name: "편집된 고객" }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
    expect(result.current.detailClient?.name).toBe("편집된 고객");
    expect(result.current.isDetailRefreshing).toBe(false);

    await act(async () => {
      resolveFresh({ ...client, name: "오래된 새로고침 응답" });
      await Promise.resolve();
    });
    expect(result.current.detailClient?.name).toBe("편집된 고객");
  });

  it("ignores a late edit callback from the previous URL identity", () => {
    const clientA = makeClient(1);
    mockedFetchClient.mockImplementation(() => new Promise<Client>(() => {}));
    const onClientUpdated = jest.fn();
    const { result, rerender } = renderHook(
      ({ clientId }: { clientId: number }) => useClientDetailController({
        client: clientId === clientA.id ? clientA : null,
        clientId,
        dataComponent: "mobile_clients_detail-sheet_detail",
        onClientUpdated,
      }),
      { initialProps: { clientId: clientA.id }, wrapper: createWrapper() },
    );
    const staleDetailProps = getClientDetailProps(result.current.detail);

    rerender({ clientId: 2 });
    act(() => staleDetailProps?.onClientUpdated({ ...clientA, name: "오래된 수정" }));

    expect(onClientUpdated).not.toHaveBeenCalled();
    expect(result.current.detailClient).toBeNull();
  });
});

describe("useClientDetailController detail without an in-flow refresh loader", () => {
  const dataComponent = "mobile_clients_detail-sheet_detail";
  const REFRESH_STATUS = { name: "고객 정보 새로고침 중" };
  const PENDING_LABELS = ["이름", "생년월일", "출산 예정일", "연락처", "주소"];
  type Controller = ReturnType<typeof useClientDetailController>;
  type Requests = Array<{ resolve: (client: Client) => void; reject: (error: Error) => void }>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockHistoryHasMore = false;
    mockHistoryPaused = false;
    mockHistoryHasData = true;
    mockedFetchClient.mockResolvedValue(makeClient(1));
    mockedUseClient.mockReturnValue({ data: undefined } as ReturnType<typeof useClient>);
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync: jest.fn(),
    } as unknown as ReturnType<typeof useDeleteClient>);
  });

  function deferFetches(): Requests {
    const requests: Requests = [];
    mockedFetchClient.mockImplementation(() => new Promise<Client>((resolve, reject) => {
      requests.push({ resolve, reject });
    }));
    return requests;
  }

  function mountDetail(options: Parameters<typeof useClientDetailController>[0]) {
    const latest: { controller: Controller | null } = { controller: null };
    function Probe() {
      const controller = useClientDetailController(options);
      useLayoutEffect(() => {
        latest.controller = controller;
      });
      return <>{controller.detail}</>;
    }
    const view = render(<Probe />, { wrapper: createWrapper() });
    return { ...view, latest };
  }

  function expectNoRefreshUi(container: HTMLElement) {
    expect(container.querySelector('[data-slot="loading-state"]')).toBeNull();
    expect(container.querySelector('[data-source-component="LoadingState"]')).toBeNull();
    expect(container.querySelector('[data-slot="spinner"]')).toBeNull();
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(container.querySelector('[data-component$="_pending"]')).toBeNull();
  }

  it("renders the spinner-free pending detail and status on the first no-data commit, before any effect runs", () => {
    deferFetches();
    const snapshot = { html: "", fetchCalls: -1 };
    function FirstCommitProbe() {
      const controller = useClientDetailController({ clientId: 7, dataComponent });
      // Layout effects run before passive effects: the fetch effect has not started yet.
      useLayoutEffect(() => {
        snapshot.html = document.body.innerHTML;
        snapshot.fetchCalls = mockedFetchClient.mock.calls.length;
      }, []);
      return <>{controller.detail}</>;
    }
    render(<FirstCommitProbe />, { wrapper: createWrapper() });

    expect(snapshot.fetchCalls).toBe(0);
    expect(snapshot.html).toContain('role="status"');
    expect(snapshot.html).toContain('aria-label="고객 정보 새로고침 중"');
    expect(snapshot.html).toMatch(/class="sr-only"/);
    for (const label of PENDING_LABELS) expect(snapshot.html).toContain(label);
    expect(snapshot.html).toContain('data-slot="skeleton"');
    expect(snapshot.html).not.toContain('data-slot="spinner"');
    expect(snapshot.html).not.toContain("loading-state");
    expect(snapshot.html).not.toContain("<button");
    expect(snapshot.html).not.toContain("고객 7");
  });

  it("shows fixed labels with value-only skeletons, no actions and no fake client for a no-data basic detail", async () => {
    deferFetches();
    const { container } = mountDetail({ clientId: 7, dataComponent });
    await waitFor(() => expect(mockedFetchClient).toHaveBeenCalledWith(7));

    const pending = container.querySelector(`[data-component="${dataComponent}_pending"]`) as HTMLElement;
    expect(pending).not.toBeNull();
    const labels = Array.from(pending.querySelectorAll(".info-row-label")).map((node) => node.textContent);
    expect(labels).toEqual(PENDING_LABELS);
    expect(within(pending).getByText("고객 정보")).toBeInTheDocument();
    // One title skeleton in the header plus one value skeleton per row; labels are never skeletons.
    expect(pending.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1 + PENDING_LABELS.length);
    for (const value of Array.from(pending.querySelectorAll(".info-row-value"))) {
      expect(value.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      expect(value).toHaveAttribute("aria-busy", "true");
    }
    expect(within(pending).queryAllByRole("button")).toHaveLength(0);
    expect(pending.textContent).not.toContain("고객 7");
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status", REFRESH_STATUS)).toHaveClass("sr-only");
    expect(container.querySelector('[data-slot="spinner"]')).toBeNull();
    expect(container.querySelector('[data-source-component="LoadingState"]')).toBeNull();
  });

  it.each([
    ["contracts", "계약서 정보"],
    ["message", "알림 발송"],
    ["serviceRecords", "제공기록지"],
  ] as const)("shows only the header and the %s tab label, not basic fields, when that tab is initial", async (initialTab, tabLabel) => {
    deferFetches();
    const { container } = mountDetail({ clientId: 7, initialTab, dataComponent });
    await waitFor(() => expect(mockedFetchClient).toHaveBeenCalledWith(7));

    const pending = container.querySelector(`[data-component="${dataComponent}_pending"]`) as HTMLElement;
    expect(within(pending).getByText(tabLabel)).toBeInTheDocument();
    expect(pending.querySelector(`[data-component="${dataComponent}_pending_header"]`)).not.toBeNull();
    for (const label of ["고객 정보", ...PENDING_LABELS]) expect(within(pending).queryByText(label)).not.toBeInTheDocument();
    expect(within(pending).queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("status", REFRESH_STATUS)).toHaveClass("sr-only");
  });

  it("refreshes a matching client in place: content stays, only an sr-only status is added, then it resolves", async () => {
    const requests = deferFetches();
    const client = makeClient(1);
    const { container, latest } = mountDetail({ client, dataComponent });
    await waitFor(() => expect(requests).toHaveLength(1));

    expect(latest.controller?.isDetailRefreshing).toBe(true);
    expect(getClientDetailProps(latest.controller?.detail)).not.toBeNull();
    expect(latest.controller?.detailClient?.id).toBe(1);
    expect(screen.getByRole("status", REFRESH_STATUS)).toHaveClass("sr-only");
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expectNoRefreshUi(container);

    await act(async () => {
      requests[0].resolve({ ...client, name: "새 이름" });
      await Promise.resolve();
    });
    expect(latest.controller?.detailClient?.name).toBe("새 이름");
    expect(screen.queryByRole("status", REFRESH_STATUS)).not.toBeInTheDocument();
    expectNoRefreshUi(container);
  });

  it("keeps a matching client's content through a refresh failure and a retry, never showing a loader", async () => {
    const requests = deferFetches();
    const { container, latest } = mountDetail({ client: makeClient(1), dataComponent });
    await waitFor(() => expect(requests).toHaveLength(1));

    await act(async () => {
      requests[0].reject(new Error("refresh failed"));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("고객 정보를 불러오지 못했습니다.");
    expect(getClientDetailProps(latest.controller?.detail)).not.toBeNull();
    expect(screen.queryByRole("status", REFRESH_STATUS)).not.toBeInTheDocument();
    expectNoRefreshUi(container);

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(screen.getByRole("status", REFRESH_STATUS)).toHaveClass("sr-only");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expectNoRefreshUi(container);

    await act(async () => {
      requests[1].resolve({ ...makeClient(1), name: "복구된 고객" });
      await Promise.resolve();
    });
    expect(latest.controller?.detailClient?.name).toBe("복구된 고객");
    expect(screen.queryByRole("status", REFRESH_STATUS)).not.toBeInTheDocument();
    expectNoRefreshUi(container);
  });

  it("shows no pending UI and no status on a terminal no-data error, and retry brings the pending state back", async () => {
    const requests = deferFetches();
    const { container, latest } = mountDetail({ clientId: 7, dataComponent });
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(container.querySelector('[data-component$="_pending"]')).not.toBeNull();

    await act(async () => {
      requests[0].reject(new Error("not found"));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("고객 정보를 불러오지 못했습니다.");
    expect(container.querySelector('[data-component$="_pending"]')).toBeNull();
    expect(screen.queryAllByRole("status")).toHaveLength(0);
    expect(latest.controller?.detailClient).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(container.querySelector('[data-component$="_pending"]')).not.toBeNull();
    expect(screen.getByRole("status", REFRESH_STATUS)).toBeInTheDocument();

    await act(async () => {
      requests[1].resolve(makeClient(7));
      await Promise.resolve();
    });
    expect(latest.controller?.detailClient?.id).toBe(7);
    expect(container.querySelector('[data-component$="_pending"]')).toBeNull();
    expect(screen.queryAllByRole("status")).toHaveLength(0);
  });

  it("shows no pending UI and no status after a successful delete while the id is still supplied", async () => {
    const requests = deferFetches();
    const mutateAsync = jest.fn().mockResolvedValue(undefined);
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync,
    } as unknown as ReturnType<typeof useDeleteClient>);
    const { container, latest } = mountDetail({ clientId: 1, dataComponent });
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(container.querySelector('[data-component$="_pending"]')).not.toBeNull();

    await act(async () => {
      requests[0].resolve(makeClient(1));
      await Promise.resolve();
    });
    expect(latest.controller?.detailClient?.id).toBe(1);
    act(() => getClientDetailProps(latest.controller?.detail)?.onDelete(1));
    const modal = latest.controller?.deleteModal as ReactElement<{ onConfirm: () => Promise<void> }>;
    await act(async () => {
      await modal.props.onConfirm();
    });

    expect(mutateAsync).toHaveBeenCalledWith(1);
    expect(latest.controller?.detailClient).toBeNull();
    expect(container.querySelector('[data-component$="_pending"]')).toBeNull();
    expect(screen.queryAllByRole("status")).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it("never shows the previous client while a new URL identity is pending", async () => {
    const requests: Map<number, Requests[number]> = new Map();
    mockedFetchClient.mockImplementation((id) => new Promise<Client>((resolve, reject) => {
      requests.set(id, { resolve, reject });
    }));
    const latest: { controller: Controller | null } = { controller: null };
    function Probe({ clientId }: { clientId: number }) {
      const controller = useClientDetailController({ client: null, clientId, dataComponent });
      useLayoutEffect(() => {
        latest.controller = controller;
      });
      return <>{controller.detail}</>;
    }
    const view = render(<Probe clientId={1} />, { wrapper: createWrapper() });
    await waitFor(() => expect(requests.has(1)).toBe(true));
    await act(async () => {
      requests.get(1)?.resolve(makeClient(1));
      await Promise.resolve();
    });
    expect(latest.controller?.detailClient?.id).toBe(1);

    view.rerender(<Probe clientId={2} />);
    await waitFor(() => expect(requests.has(2)).toBe(true));
    expect(latest.controller?.detailClient).toBeNull();
    expect(getClientDetailProps(latest.controller?.detail)).toBeNull();
    expect(view.container.querySelector('[data-component$="_pending"]')).not.toBeNull();
    expect(screen.getByRole("status", REFRESH_STATUS)).toHaveClass("sr-only");
    expect(view.container.textContent).not.toContain("고객 1");
  });
  describe("first commit of a new identity, before any effect", () => {
    type Commit = {
      detailClientId: number | null;
      tab: DetailTabId;
      pending: boolean;
      error: boolean;
      status: boolean;
      html: string;
    };

    function mountIdentityProbe(initial: Parameters<typeof useClientDetailController>[0]) {
      const commits: Commit[] = [];
      const latest: { controller: Controller | null } = { controller: null };
      function Probe(props: Parameters<typeof useClientDetailController>[0]) {
        const controller = useClientDetailController(props);
        // Layout effects run after the commit and before any passive effect (identity reset, fetch).
        useLayoutEffect(() => {
          latest.controller = controller;
          commits.push({
            detailClientId: controller.detailClient?.id ?? null,
            tab: controller.detailSheetTab,
            pending: hasDataComponent(controller.detail, `${dataComponent}_pending`),
            error: hasDataComponent(controller.detail, `${dataComponent}_fresh-error`),
            status: hasDataComponent(controller.detail, `${dataComponent}_fresh-loading`),
            html: document.body.innerHTML,
          });
        });
        return <>{controller.detail}</>;
      }
      const view = render(<Probe {...initial} />, { wrapper: createWrapper() });
      return {
        commits,
        latest,
        container: view.container,
        rerenderWith: (next: Parameters<typeof useClientDetailController>[0]) => {
          const before = commits.length;
          view.rerender(<Probe {...next} />);
          return commits[before];
        },
      };
    }

    it.each([
      ["a row only", (id: number) => ({ client: makeClient(id) })],
      ["a row with the same URL id", (id: number) => ({ client: makeClient(id), clientId: id })],
    ])("opens a row for a new id with its detail and no pending state on the first commit (%s)", async (_label, options) => {
      const requests = deferFetches();
      const { latest, container, rerenderWith } = mountIdentityProbe({ ...options(1), dataComponent });
      await waitFor(() => expect(requests).toHaveLength(1));

      const first = rerenderWith({ ...options(2), dataComponent });
      expect(first.detailClientId).toBe(2);
      expect(first.pending).toBe(false);
      expect(first.html).not.toContain('data-slot="skeleton"');
      expect(first.html).not.toContain("_pending");
      await waitFor(() => expect(requests).toHaveLength(2));
      expect(latest.controller?.detailClient?.id).toBe(2);
      expect(container.querySelector('[data-component$="_pending"]')).toBeNull();
    });

    it("never carries the previous tab or error into a new no-data identity's first commit", async () => {
      const requests = deferFetches();
      const { latest, rerenderWith } = mountIdentityProbe({ clientId: 1, dataComponent });
      await waitFor(() => expect(requests).toHaveLength(1));
      await act(async () => {
        requests[0].resolve(makeClient(1));
        await Promise.resolve();
      });
      act(() => latest.controller?.setDetailSheetTab("serviceRecords"));
      expect(latest.controller?.detailSheetTab).toBe("serviceRecords");

      const first = rerenderWith({ clientId: 2, dataComponent });
      expect(first.detailClientId).toBeNull();
      expect(first.tab).toBe("basic");
      expect(first.pending).toBe(true);
      expect(first.html).toContain("이름");
      expect(first.html).not.toContain("service-records");
      await waitFor(() => expect(requests).toHaveLength(2));

      await act(async () => {
        requests[1].reject(new Error("not found"));
        await Promise.resolve();
      });
      expect(latest.controller?.detailRefreshError).toBe(true);

      const third = rerenderWith({ clientId: 3, dataComponent });
      expect(third.error).toBe(false);
      expect(third.pending).toBe(true);
      expect(third.status).toBe(true);
    });

    it("uses the initial tab, not the previous identity's tab, for a new no-data identity", async () => {
      const requests = deferFetches();
      const { latest, rerenderWith } = mountIdentityProbe({ clientId: 1, initialTab: "contracts", dataComponent });
      await waitFor(() => expect(requests).toHaveLength(1));
      act(() => latest.controller?.setDetailSheetTab("message"));

      const first = rerenderWith({ clientId: 2, initialTab: "contracts", dataComponent });
      expect(first.tab).toBe("contracts");
      expect(first.html).toContain("계약서 정보");
      expect(first.html).not.toContain("알림 발송");
      expect(first.html).not.toContain("생년월일");
    });
  });

  it("does not leave a client pending when its delete finishes after another client was selected", async () => {
    const requests = deferFetches();
    let finishDelete: () => void = () => undefined;
    const mutateAsync = jest.fn(() => new Promise<void>((resolve) => {
      finishDelete = resolve;
    }));
    mockedUseDeleteClient.mockReturnValue({
      isPending: false,
      mutateAsync,
    } as unknown as ReturnType<typeof useDeleteClient>);
    const latest: { controller: Controller | null } = { controller: null };
    function Probe({ clientId }: { clientId: number }) {
      const controller = useClientDetailController({ clientId, dataComponent });
      useLayoutEffect(() => {
        latest.controller = controller;
      });
      return <>{controller.detail}</>;
    }
    const view = render(<Probe clientId={1} />, { wrapper: createWrapper() });
    await waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => {
      requests[0].resolve(makeClient(1));
      await Promise.resolve();
    });
    act(() => getClientDetailProps(latest.controller?.detail)?.onDelete(1));
    const modal = latest.controller?.deleteModal as ReactElement<{ onConfirm: () => Promise<void> }>;
    let deletion: Promise<void> = Promise.resolve();
    act(() => {
      deletion = modal.props.onConfirm();
    });
    expect(mutateAsync).toHaveBeenCalledWith(1);

    view.rerender(<Probe clientId={2} />);
    await waitFor(() => expect(requests).toHaveLength(2));
    await act(async () => {
      finishDelete();
      await deletion;
    });

    view.rerender(<Probe clientId={1} />);
    expect(view.container.querySelector('[data-component$="_pending"]')).toBeNull();
    expect(screen.queryAllByRole("status")).toHaveLength(0);
    expect(latest.controller?.detailClient).toBeNull();
    expect(mockedFetchClient.mock.calls.filter(([id]) => id === 1)).toHaveLength(1);
  });

  it("names the pending detail with lowercase paths, keeps room for the action row and tab bar, and has no control", async () => {
    deferFetches();
    const { container } = mountDetail({ clientId: 7, initialTab: "serviceRecords", dataComponent });
    await waitFor(() => expect(mockedFetchClient).toHaveBeenCalledWith(7));

    const pendingNames = Array.from(container.querySelectorAll("[data-component]"))
      .map((node) => node.getAttribute("data-component") as string)
      .filter((name) => name.startsWith(`${dataComponent}_pending`));
    expect(pendingNames.length).toBeGreaterThan(5);
    for (const name of pendingNames) expect(name).toMatch(/^[a-z0-9_-]+$/);
    expect(pendingNames).toEqual(expect.arrayContaining([
      `${dataComponent}_pending_header_title-group_name_skeleton`,
      `${dataComponent}_pending_actions`,
      `${dataComponent}_pending_tabs`,
      `${dataComponent}_pending_tab-panel_service-records`,
      `${dataComponent}_pending_tab-panel_service-records_card`,
    ]));
    const pending = container.querySelector(`[data-component="${dataComponent}_pending"]`) as HTMLElement;
    const order = Array.from(pending.children).map((node) => node.getAttribute("data-component"));
    expect(order).toEqual([
      `${dataComponent}_pending_header`,
      `${dataComponent}_pending_actions`,
      `${dataComponent}_pending_tabs`,
      `${dataComponent}_pending_tab-panel_service-records`,
    ]);
    expect(pending.querySelector(`[data-component="${dataComponent}_pending_tabs"]`)).toHaveAttribute("aria-hidden", "true");
    expect(within(pending).queryAllByRole("button")).toHaveLength(0);
    expect(pending.querySelectorAll("button, a, input, [tabindex]")).toHaveLength(0);
  });
  it("keys the content by opening: stable through refresh and retry, new when the same client is reopened", async () => {
    const requests = deferFetches();
    const client = makeClient(1);
    const latest: { controller: Controller | null } = { controller: null };
    function Probe({ id, row }: { id: number | null; row: Client | null }) {
      const controller = useClientDetailController({ client: row, clientId: id, dataComponent });
      useLayoutEffect(() => {
        latest.controller = controller;
      });
      return <>{controller.detail}</>;
    }
    const { rerender } = render(<Probe id={1} row={client} />, { wrapper: createWrapper() });
    await waitFor(() => expect(requests).toHaveLength(1));
    const firstKey = findDetailContentKey(latest.controller?.detail);
    expect(firstKey).not.toBeNull();

    await act(async () => {
      requests[0].reject(new Error("offline"));
      await Promise.resolve();
    });
    act(() => latest.controller?.retryDetail());
    await waitFor(() => expect(requests).toHaveLength(2));
    await act(async () => {
      requests[1].resolve({ ...client, name: "새 이름" });
      await Promise.resolve();
    });
    expect(findDetailContentKey(latest.controller?.detail)).toBe(firstKey);

    rerender(<Probe id={null} row={null} />);
    rerender(<Probe id={1} row={client} />);
    expect(findDetailContentKey(latest.controller?.detail)).not.toBe(firstKey);
  });

  it("marks the cold-link tab spacer with its own slot", async () => {
    deferFetches();
    const { container } = mountDetail({ clientId: 7, dataComponent });
    await waitFor(() => expect(mockedFetchClient).toHaveBeenCalledWith(7));
    const spacer = container.querySelector(`[data-component="${dataComponent}_pending_tabs_spacer"]`);
    expect(spacer).toHaveClass("filter-pill");
    expect(spacer).toHaveAttribute("data-slot", "detail-tab-pending");
  });
});
