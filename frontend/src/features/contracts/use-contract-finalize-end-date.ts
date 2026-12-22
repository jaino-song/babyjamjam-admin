"use client";

import { useQuery } from "@tanstack/react-query";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import type { ServiceRecordOverview } from "@/features/service-records/types";
import { isBranchContextAligned } from "@/features/system-templates/branch-context";

export function normalizeFinalizeEndDate(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const input = value.trim();
  const dateOnly = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(input)?.[1];
  if (!dateOnly || dateOnly.startsWith("0000") || Number.isNaN(Date.parse(input))) return null;

  // Check the calendar day without converting an offset timestamp to another day.
  const day = new Date(`${dateOnly}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === dateOnly ? dateOnly : null;
}

function latestLockedDate(overview: ServiceRecordOverview): string | null {
  let latest: string | null = null;
  const sessions = [...(overview.record?.sessions ?? []), ...overview.assignments.flatMap(({ sessions }) => sessions)];
  for (const session of sessions) {
    if (session.locked !== true) continue;
    const date = normalizeFinalizeEndDate(session.serviceDate);
    if (date && (!latest || date > latest)) latest = date;
  }
  return latest;
}

async function loadLatestServiceDate(clientId: number, branchId: string | null, signal: AbortSignal) {
  const assertScope = () => {
    if (signal.aborted || !isBranchContextAligned(branchId)) throw new Error("Service record lookup is no longer in scope");
  };
  const getOverview = async (caseId?: string) => {
    assertScope();
    const { data } = await serviceRecordsApi.getClientOverview(clientId, ...(caseId ? [caseId] : []));
    assertScope();
    return data;
  };

  const overview = await getOverview();
  const unboundDate = normalizeFinalizeEndDate(overview.latestUnboundSubmittedServiceDate);
  const rootUnboundDate = unboundDate === overview.latestUnboundSubmittedServiceDate ? unboundDate : null;
  const cases = overview.cases ?? [];
  const activeCaseIds = [...new Set(cases.filter(({ retired }) => !retired).map(({ caseId }) => caseId))];
  const selectedCaseId = overview.record?.id;
  // A summary-only overview has no selected case. Its assignments cannot stand in for case details.
  const initialDate = cases.length === 0 || (selectedCaseId !== undefined && activeCaseIds.includes(selectedCaseId))
    ? latestLockedDate(overview)
    : null;
  const otherDates = await Promise.all(activeCaseIds.filter((id) => id !== selectedCaseId).map(async (id) => {
    const detail = await getOverview(id);
    if (detail.cases?.some(({ caseId, retired }) => caseId === id && retired)) return null;
    if (detail.record && detail.record.id !== id) throw new Error("Service record case changed");
    return latestLockedDate(detail);
  }));
  return [initialDate, ...otherDates].reduce(
    (latest, date) => date && (!latest || date > latest) ? date : latest,
    rootUnboundDate,
  );
}

/** Undefined while pending, null when there is no usable submitted date. */
export function useContractFinalizeEndDate({ branchId, clientId, documentId, openingId }: {
  branchId: string | null;
  clientId: number | null;
  documentId: string;
  openingId: string | null;
}): string | null | undefined {
  const enabled = openingId !== null && clientId !== null && isBranchContextAligned(branchId);
  const query = useQuery({
    queryKey: ["contract-finalize-end-date", branchId, clientId, documentId, openingId],
    queryFn: ({ signal }) => {
      if (clientId === null) throw new Error("clientId is required");
      return loadLatestServiceDate(clientId, branchId, signal);
    },
    enabled,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  if (!enabled || query.isError) return null;
  return query.data;
}
