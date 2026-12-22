"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import type { OutOfPocketPriceInfo } from "@babyjamjam/shared";
import { api } from "@/lib/api/client";
import voucherJson from "@/components/app/messages/templates/json/voucher.json";

export const VOUCHER_TYPES: readonly string[] = Object.freeze(
  Array.from(
    new Set(
      Object.values(voucherJson.voucherOptions as Record<string, Record<string, unknown>>).flatMap(
        (category) => Object.keys(category),
      ),
    ),
  ),
);

// Types
export interface BankAccountInfo {
  area: string;
  bankName: string;
  accNum: string;
}

export interface VoucherPriceInfo {
  id: number;
  type: string | null;
  duration: string;
  fullPrice: string | null;
  grant: string | null;
  actualPrice: string | null;
}

export interface ContractVoucherPriceInfo {
  type: string | null;
  duration: string | null;
  fullPrice: string | null;
  grant: string | null;
  actualPrice: string | null;
  year: number;
}

export interface AreaTemplate {
  id: string;
  areaId: string;
  templateId: string;
  templateName: string | null;
}

// Query keys - centralized for consistency
export const voucherQueryKeys = {
  bankAccountInfos: ["bank-account-infos"] as const,
  voucherPriceInfosRoot: ["voucher-price-infos"] as const,
  voucherPriceInfos: (type: string, year?: number) => ["voucher-price-infos", type, year] as const,
  allVoucherPriceInfos: (year?: number) => ["voucher-price-infos", "all", year] as const,
  voucherYears: ["voucher-years"] as const,
  outOfPocketPriceInfos: ["out-of-pocket-price-infos"] as const,
  areaTemplates: ["area-templates"] as const,
};

// The client dialog in the header reads these on every page, so a malformed answer must not reach render.
function requireList<T>(data: unknown, isItem: (item: unknown) => boolean): T[] {
  if (!Array.isArray(data) || !data.every(isItem)) throw new Error("Voucher response is not a valid list");
  return data as T[];
}

// Hooks
export function useBankAccountInfos() {
  return useQuery<BankAccountInfo[]>({
    queryKey: voucherQueryKeys.bankAccountInfos,
    queryFn: async () => {
      const { data } = await api.get("/bank-account-infos");
      return data as BankAccountInfo[];
    },
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24, // 24 hours
  });
}

export function useVoucherPriceInfos(type: string, year?: number) {
  return useQuery<VoucherPriceInfo[]>({
    queryKey: voucherQueryKeys.voucherPriceInfos(type, year),
    queryFn: async () => {
      const { data } = await api.get("/voucher-price-infos/type", {
        params: { type, year },
      });
      return requireList<VoucherPriceInfo>(data, (row) => typeof row === "object" && row !== null);
    },
    enabled: !!type,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24, // 24 hours
  });
}

export function useAllVoucherPriceInfos(year?: number) {
  return useQuery<ContractVoucherPriceInfo[]>({
    queryKey: voucherQueryKeys.allVoucherPriceInfos(year),
    queryFn: async () => {
      const { data } = await api.get("/voucher-price-infos/contract-view", {
        params: { year },
      });
      return data as ContractVoucherPriceInfo[];
    },
    enabled: year !== undefined,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24, // 24 hours
  });
}

export function useVoucherYears() {
  return useQuery<number[]>({
    queryKey: voucherQueryKeys.voucherYears,
    queryFn: async () => {
      const { data } = await api.get("/voucher-price-infos/years");
      return requireList<number>(data, Number.isInteger);
    },
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24, // 24 hours
  });
}

export function useOutOfPocketPriceInfos() {
  return useQuery<OutOfPocketPriceInfo[]>({
    queryKey: voucherQueryKeys.outOfPocketPriceInfos,
    queryFn: async () => {
      const { data } = await api.get("/out-of-pocket-price-infos");
      return data as OutOfPocketPriceInfo[];
    },
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24,
  });
}

export function useAllVoucherPrices(year?: number) {
  const queries = useQueries({
    queries: VOUCHER_TYPES.map((type) => ({
      queryKey: voucherQueryKeys.voucherPriceInfos(type, year),
      queryFn: async () => {
        const { data } = await api.get("/voucher-price-infos/type", {
          params: { type, year },
        });
        return (data as VoucherPriceInfo[]).map((row) => ({ ...row, type: row.type ?? type }));
      },
      enabled: year !== undefined,
      staleTime: Infinity,
      gcTime: 1000 * 60 * 60 * 24,
    })),
  });

  return {
    data: queries.flatMap((q) => q.data ?? []),
    isLoading: queries.some((q) => q.isLoading),
    isPaused: queries.some((q) => q.isPaused && q.data === undefined),
    isFetching: queries.some((q) => q.isFetching),
    isError: queries.some((q) => q.isError),
    // True when every voucher type holds data, also when all of them are empty: the list is completely known.
    isDataComplete: queries.every((q) => q.data !== undefined),
    // True while a voucher type that has no data and failed before is being fetched again.
    isRetryingFailed: queries.some((q) => q.data === undefined && q.isFetching && q.errorUpdateCount > 0),
    // Retries only the sub-queries that failed; the ones that loaded keep their cache.
    refetch: () => Promise.all(queries.filter((q) => q.isError).map((q) => q.refetch())),
  };
}

export function useAreaTemplates() {
  return useQuery<AreaTemplate[]>({
    queryKey: voucherQueryKeys.areaTemplates,
    queryFn: async () => {
      const { data } = await api.get("/area-templates");
      return data as AreaTemplate[];
    },
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24, // 24 hours
  });
}
