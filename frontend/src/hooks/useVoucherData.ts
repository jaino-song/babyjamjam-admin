"use client";

import { useQuery } from "@tanstack/react-query";
import type { OutOfPocketPriceInfo } from "@babyjamjam/shared";
import { api } from "@/lib/api/client";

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
  year?: number;
}

export interface AreaTemplate {
  id: string;
  areaId: string;
  templateId: string;
  templateName: string | null;
}

export interface AvailableClientArea {
  id: string;
  name: string;
  koreanName: string;
}

// Query keys - centralized for consistency
export const voucherQueryKeys = {
  bankAccountInfos: ["bank-account-infos"] as const,
  voucherPriceInfosRoot: ["voucher-price-infos"] as const,
  voucherPriceInfos: (type: string, year?: number) => ["voucher-price-infos", type, year] as const,
  allVoucherPriceInfos: (year: number) => ["all-voucher-price-infos", year] as const,
  voucherYears: ["voucher-years"] as const,
  outOfPocketPriceInfos: ["out-of-pocket-price-infos"] as const,
  areaTemplates: ["area-templates"] as const,
  availableClientAreas: ["area-templates", "available-areas"] as const,
};

// Plain digits or comma-grouped digits: the only two forms the price table stores.
const VOUCHER_AMOUNT_PATTERN = /^(\d+|\d{1,3}(,\d{3})+)$/;

function isVoucherAmount(value: unknown): boolean {
  return value === null || (typeof value === "string" && VOUCHER_AMOUNT_PATTERN.test(value));
}

function isVoucherPriceRow(row: unknown): boolean {
  if (typeof row !== "object" || row === null) return false;
  const { id, type, duration, fullPrice, grant, actualPrice, year } = row as Record<string, unknown>;
  return (id === undefined || Number.isFinite(id))
    && (type === null || typeof type === "string")
    && (duration === null || (typeof duration === "string" && /^\d+$/.test(duration)))
    && isVoucherAmount(fullPrice)
    && isVoucherAmount(grant)
    && isVoucherAmount(actualPrice)
    && (year === undefined || Number.isInteger(year));
}

// One invalid item fails the whole query: a partial or coerced list would read as real prices.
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
      return requireList<VoucherPriceInfo>(data, isVoucherPriceRow);
    },
    enabled: !!type,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24, // 24 hours
  });
}

export function useAllVoucherPriceInfos(year: number) {
  return useQuery<VoucherPriceInfo[]>({
    queryKey: voucherQueryKeys.allVoucherPriceInfos(year),
    queryFn: async () => {
      const { data } = await api.get("/voucher-price-infos/type", {
        params: { year },
      });
      return requireList<VoucherPriceInfo>(data, isVoucherPriceRow);
    },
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

export function useAvailableClientAreas() {
  return useQuery<AvailableClientArea[]>({
    queryKey: voucherQueryKeys.availableClientAreas,
    queryFn: async () => {
      const { data } = await api.get("/area-templates/available-areas");
      return data as AvailableClientArea[];
    },
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60 * 24, // 24 hours
  });
}
