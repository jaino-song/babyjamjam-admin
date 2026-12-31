import { act, renderHook, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { useAllVoucherPriceInfos, useAllVoucherPrices, useVoucherPriceInfos, useVoucherPriceTables, useVoucherYears, voucherQueryKeys, VOUCHER_TYPES, type ContractVoucherPriceInfo } from "../useVoucherData";

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
  },
}));

const mockedApiGet = api.get as jest.MockedFunction<typeof api.get>;

const PRICE_ROW = {
  id: 1,
  type: "A통합1형",
  duration: "10",
  fullPrice: "1464000",
  grant: "1000000",
  actualPrice: "464000",
  year: 2026,
};

function createWrapper(queryClient: QueryClient) {
  return function HookWrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("useVoucherData contract price reads", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    mockedApiGet.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });
  });

  afterEach(() => {
    queryClient.clear();
  });

  it("reads the voucher years as a list", async () => {
    mockedApiGet.mockResolvedValue({ data: [2027, 2026] });
    const { result } = renderHook(() => useVoucherYears(), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.data).toEqual([2027, 2026]));
  });

  it.each([{}, ["2027", "2026"], [{ year: 2027 }]])("reports an error for malformed voucher years: %j", async (data) => {
    mockedApiGet.mockResolvedValue({ data });
    const { result } = renderHook(() => useVoucherYears(), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it.each([{}, [null]])("reports an error for malformed voucher prices: %j", async (data) => {
    mockedApiGet.mockResolvedValue({ data });
    const { result } = renderHook(() => useVoucherPriceInfos("A통합1형", 2026), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("reads voucher prices by type and year, an empty list included", async () => {
    mockedApiGet.mockResolvedValue({ data: [] });
    const { result } = renderHook(() => useVoucherPriceInfos("A통합1형", 2026), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(mockedApiGet).toHaveBeenCalledWith("/voucher-price-infos/type", { params: { type: "A통합1형", year: 2026 } });
  });

  it("reads several tables in the order asked, each cached as the single read", async () => {
    mockedApiGet.mockImplementation(async (_url, config) => ({
      data: [{ ...PRICE_ROW, ...(config as { params: { type: string; year: number } }).params }],
    }));
    const wrapper = createWrapper(queryClient);
    const { result } = renderHook(
      () => useVoucherPriceTables([{ type: "A통합1형", year: 2027 }, { type: "B가-1형", year: 2026 }]),
      { wrapper },
    );

    await waitFor(() => expect(result.current.every((table) => table.isSuccess)).toBe(true));
    expect(result.current.map((table) => table.data?.[0])).toEqual([
      expect.objectContaining({ type: "A통합1형", year: 2027 }),
      expect.objectContaining({ type: "B가-1형", year: 2026 }),
    ]);

    const single = renderHook(() => useVoucherPriceInfos("B가-1형", 2026), { wrapper });
    expect(single.result.current.data).toEqual(result.current[1]!.data);
    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });

  it("reads every year's rows of a type without sending a year, and checks each row", async () => {
    const rows = [
      { ...PRICE_ROW, id: 1, year: 2025, fullPrice: "1,464,000", grant: "1,000,000", actualPrice: "464,000" },
      { ...PRICE_ROW, id: 2, year: 2026 },
    ];
    mockedApiGet.mockResolvedValueOnce({ data: rows.map((row) => ({ ...row })) });
    const { result } = renderHook(() => useVoucherPriceInfos("A통합1형"), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.data).toEqual(rows));
    expect(mockedApiGet).toHaveBeenCalledWith("/voucher-price-infos/type", { params: { type: "A통합1형", year: undefined } });

    queryClient.clear();
    mockedApiGet.mockResolvedValueOnce({ data: [rows[1], { ...rows[0], grant: "1,00" }] });
    const bad = renderHook(() => useVoucherPriceInfos("A통합1형"), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(bad.result.current.isError).toBe(true));
    expect(bad.result.current.data).toBeUndefined();
  });

  it.each([
    ["an empty object", {}],
    ["a numeric fullPrice", { ...PRICE_ROW, fullPrice: 1464000 }],
    ["a decimal actualPrice", { ...PRICE_ROW, actualPrice: "1234.5" }],
    ["a numeric duration", { ...PRICE_ROW, duration: 10 }],
    ["a badly grouped grant", { ...PRICE_ROW, grant: "1,00" }],
    ["an empty amount", { ...PRICE_ROW, grant: "" }],
    ["a spaced amount", { ...PRICE_ROW, fullPrice: " 1464000" }],
    ["a numeric type", { ...PRICE_ROW, type: 1 }],
    ["a string year", { ...PRICE_ROW, year: "2026" }],
    ["a non-numeric id", { ...PRICE_ROW, id: "1" }],
    ["a non-digit duration", { ...PRICE_ROW, duration: "10일" }],
    ["an overlong first amount group", { ...PRICE_ROW, fullPrice: "1234,567" }],
  ])("rejects a price row by type with %s", async (_label, row) => {
    mockedApiGet.mockResolvedValue({ data: [row] });
    const { result } = renderHook(() => useVoucherPriceInfos("A통합1형", 2026), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("accepts a price row by type without an id", async () => {
    const row: Partial<typeof PRICE_ROW> = { ...PRICE_ROW };
    delete row.id;
    mockedApiGet.mockResolvedValue({ data: [{ ...row }] });
    const { result } = renderHook(() => useVoucherPriceInfos("A통합1형", 2026), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([row]);
  });

  it("returns well-formed price rows by type unchanged", async () => {
    const rows = [
      { ...PRICE_ROW, fullPrice: "2,136,000", grant: "1,000,000", actualPrice: "1,136,000" },
      { ...PRICE_ROW, id: 2, duration: "15", fullPrice: null, grant: null, actualPrice: null },
      { ...PRICE_ROW, id: 3, type: null, duration: null },
      { ...PRICE_ROW, id: 4, year: 2026 },
    ];
    mockedApiGet.mockResolvedValue({ data: rows.map((row) => ({ ...row })) });
    const { result } = renderHook(() => useVoucherPriceInfos("A통합1형", 2026), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(rows);
  });

  it.each([
    ["null", null],
    ["an empty object", {}],
    ["a numeric amount", { ...PRICE_ROW, grant: 1000000 }],
  ])("fails only the affected type of all prices for a row that is %s", async (_label, row) => {
    const [badType, goodType] = VOUCHER_TYPES;
    mockedApiGet.mockImplementation(async (_url, config) => {
      const { type } = (config as { params: { type: string } }).params;
      if (type === badType) return { data: [row] };
      return { data: type === goodType ? [{ ...PRICE_ROW, type: goodType }] : [] };
    });
    const { result } = renderHook(() => useAllVoucherPrices(2026), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.isError).toBe(true);
    expect(result.current.isDataComplete).toBe(false);
    expect(queryClient.getQueryState(voucherQueryKeys.voucherPriceInfos(badType, 2026))?.status).toBe("error");
    expect(queryClient.getQueryData(voucherQueryKeys.voucherPriceInfos(badType, 2026))).toBeUndefined();
    expect(result.current.data).toEqual([{ ...PRICE_ROW, type: goodType }]);
  });

  it.each(["the type hook", "the all-prices hook"])(
    "keeps each hook's own type for a row without one when %s loads first",
    async (first) => {
      const requestedType = VOUCHER_TYPES[0];
      mockedApiGet.mockImplementation(async (_url, config) => {
        const { type } = (config as { params: { type: string } }).params;
        return { data: type === requestedType ? [{ ...PRICE_ROW, type: null }] : [] };
      });
      const wrapper = createWrapper(queryClient);
      const renderByType = () => renderHook(() => useVoucherPriceInfos(requestedType, 2026), { wrapper });
      const renderAll = () => renderHook(() => useAllVoucherPrices(2026), { wrapper });

      let byType: ReturnType<typeof renderByType>;
      let all: ReturnType<typeof renderAll>;
      if (first === "the type hook") {
        byType = renderByType();
        await waitFor(() => expect(byType.result.current.isSuccess).toBe(true));
        all = renderAll();
      } else {
        all = renderAll();
        await waitFor(() => expect(all.result.current.isDataComplete).toBe(true));
        byType = renderByType();
      }
      await waitFor(() => expect(all.result.current.isDataComplete).toBe(true));
      await waitFor(() => expect(byType.result.current.isSuccess).toBe(true));

      expect(byType.result.current.data).toEqual([{ ...PRICE_ROW, type: null }]);
      expect(all.result.current.data).toEqual([{ ...PRICE_ROW, type: requestedType }]);
    },
  );

  it.each([
    ["an empty object", {}],
    ["a numeric amount", { ...PRICE_ROW, actualPrice: 464000 }],
  ])("rejects a contract-view row with %s", async (_label, row) => {
    mockedApiGet.mockResolvedValue({ data: [row] });
    const { result } = renderHook(() => useAllVoucherPriceInfos(2026), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("returns a well-formed contract-view row without an id unchanged", async () => {
    const row: ContractVoucherPriceInfo = {
      type: "A통합1형",
      duration: "10",
      fullPrice: "2,136,000",
      grant: "1,000,000",
      actualPrice: "1,136,000",
      year: 2025,
    };
    mockedApiGet.mockResolvedValue({ data: [{ ...row }] });
    const { result } = renderHook(() => useAllVoucherPriceInfos(2025), { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.data).toEqual([row]));
  });

  it("uses the year-scoped contract-view read endpoint", async () => {
    const contractPrice: ContractVoucherPriceInfo = {
      type: "A통합1형",
      duration: null,
      fullPrice: "2196000",
      grant: null,
      actualPrice: "2196000",
      year: 2026,
    };

    mockedApiGet.mockResolvedValue({
      data: [contractPrice],
    });

    const { result } = renderHook(() => useAllVoucherPriceInfos(2026), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.data).toEqual([contractPrice]));

    expect(mockedApiGet).toHaveBeenCalledWith("/voucher-price-infos/contract-view", {
      params: { year: 2026 },
    });
    expect(result.current.data?.[0]).not.toHaveProperty("id");
  });

  it("does not request a contract price table without a resolved year", () => {
    renderHook(() => useAllVoucherPriceInfos(), {
      wrapper: createWrapper(queryClient),
    });

    expect(mockedApiGet).not.toHaveBeenCalled();
  });

  it("reports paused when offline with no price data", () => {
    mockedApiGet.mockResolvedValue({ data: [] });
    onlineManager.setOnline(false);
    try {
      const { result } = renderHook(() => useAllVoucherPrices(2026), { wrapper: createWrapper(queryClient) });
      expect(result.current.isPaused).toBe(true);
      expect(result.current.isLoading).toBe(false);
      expect(mockedApiGet).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("does not report paused for online prices", async () => {
    mockedApiGet.mockResolvedValue({ data: [] });
    const { result } = renderHook(() => useAllVoucherPrices(2026), { wrapper: createWrapper(queryClient) });
    expect(result.current.isPaused).toBe(false);
    await waitFor(() => expect(result.current.isDataComplete).toBe(true));
    expect(result.current.isPaused).toBe(false);
  });

  it("does not report paused for a disabled year even offline", () => {
    onlineManager.setOnline(false);
    try {
      const { result } = renderHook(() => useAllVoucherPrices(), { wrapper: createWrapper(queryClient) });
      expect(result.current.isPaused).toBe(false);
      expect(mockedApiGet).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("does not report paused during an offline refetch with cached empty data", async () => {
    mockedApiGet.mockResolvedValue({ data: [] });
    VOUCHER_TYPES.forEach((type) => queryClient.setQueryData(voucherQueryKeys.voucherPriceInfos(type, 2026), []));
    onlineManager.setOnline(false);
    try {
      const { result } = renderHook(() => useAllVoucherPrices(2026), { wrapper: createWrapper(queryClient) });
      act(() => { void queryClient.refetchQueries({ queryKey: ["voucher-price-infos"] }); });
      await waitFor(() => expect(queryClient.getQueryState(voucherQueryKeys.voucherPriceInfos(VOUCHER_TYPES[0], 2026))?.fetchStatus).toBe("paused"));
      expect(result.current.isPaused).toBe(false);
      expect(result.current.isDataComplete).toBe(true);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
