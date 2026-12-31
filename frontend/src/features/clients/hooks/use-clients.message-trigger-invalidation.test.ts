import { useMutation, useQueryClient } from "@tanstack/react-query";
import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { serviceRecordKeys } from "@/features/service-records/hooks/keys";
import { clientKeys } from "./keys";
import { useCreateClient, useDeleteClient, useUpdateClient } from "./use-clients";

jest.mock("@tanstack/react-query", () => ({
  useMutation: jest.fn((options) => options),
  useQuery: jest.fn(),
  useQueryClient: jest.fn(),
}));

describe("client mutation message job invalidation", () => {
  const invalidateQueries = jest.fn();
  const refetchQueries = jest.fn();
  const setQueriesData = jest.fn();
  const setQueryData = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    document.cookie = "selected_branch_id=branch-a; path=/";
    (useMutation as jest.Mock).mockImplementation((options) => options);
    (useQueryClient as jest.Mock).mockReturnValue({
      getQueryCache: () => ({ findAll: () => [] }),
      invalidateQueries,
      refetchQueries,
      setQueriesData,
      setQueryData,
    });
  });

  it("invalidates upcoming jobs after creating a client", async () => {
    const mutation = useCreateClient() as unknown as { onSuccess: () => Promise<void> };

    await mutation.onSuccess();

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: clientKeys.all,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: messageTriggerKeys.upcoming(),
    });
  });

  it("invalidates upcoming jobs and refetches service records after updating a client", async () => {
    const mutation = useUpdateClient() as unknown as {
      onMutate: () => { branchId: string | null };
      onSuccess: (
        client: { id: number },
        variables: { id: number },
        context: { branchId: string | null },
      ) => Promise<void>;
    };

    await mutation.onSuccess({ id: 42 }, { id: 42 }, mutation.onMutate());

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: clientKeys.all,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: messageTriggerKeys.upcoming(),
    });
    expect(setQueryData).toHaveBeenCalledWith(
      clientKeys.detail(42, "branch-a"),
      { id: 42 },
    );
    expect(refetchQueries).toHaveBeenCalledWith({
      queryKey: serviceRecordKeys.clientOverview(42),
    });
  });

  // Deletion invalidates from `onSettled` rather than `onSuccess` so the cache is
  // reconciled after a failed optimistic removal too.
  it("invalidates upcoming jobs after deleting a client", async () => {
    const mutation = useDeleteClient() as unknown as { onSettled: () => Promise<void> };

    await mutation.onSettled();

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: clientKeys.all,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: messageTriggerKeys.upcoming(),
    });
  });
});
