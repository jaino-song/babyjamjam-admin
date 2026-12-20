import type { clientsApi } from "../api/clients.api";
import type { useTerminateService } from "../hooks/use-clients";

type AssertAssignable<Expected, Actual extends Expected> = Actual;
type TerminationConfirmation = { confirmTermination: true };

export type TerminationApiArgs = AssertAssignable<
    [number, TerminationConfirmation],
    Parameters<typeof clientsApi.terminateService>
>;
export type TerminationHookVariables = AssertAssignable<
    { id: number; dto: TerminationConfirmation },
    Parameters<ReturnType<typeof useTerminateService>["mutateAsync"]>[0]
>;
