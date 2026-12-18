import { act, renderHook, waitFor } from "@testing-library/react";
import { Children, isValidElement, useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { Client } from "@/lib/client/types";
import { fetchClient, useClient, useDeleteClient } from "@/hooks/useClients";
import { shouldRetryQuery } from "@/lib/queryClient";
import { eformsignApi } from "@/services/api";
import { useClientDetailController } from "./client-detail-controller";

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

    await act(async () => {
      requests.get(2)?.reject(new Error("not found"));
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.detailRefreshError).toBe(true));
    expect(result.current.detailClient).toBeNull();
    expect(hasDataComponent(result.current.detail, `${dataComponent}_fresh-error`)).toBe(true);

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
