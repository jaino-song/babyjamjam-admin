import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { useAllVoucherPriceInfos, useVoucherPriceInfos, useVoucherYears } from "../useVoucherData";

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
  },
}));

const mockedGet = jest.mocked(api.get);

function renderWithClient<T>(hook: () => T) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

async function settle(hook: () => { isPending: boolean; isError: boolean; data: unknown }, response: unknown) {
  mockedGet.mockResolvedValue({ data: response } as never);
  const { result } = renderWithClient(hook);
  await waitFor(() => expect(result.current.isPending).toBe(false));
  return result.current;
}

const validRow = {
  id: 1,
  type: "A가1형",
  duration: "10",
  fullPrice: "1424000",
  grant: "1201000",
  actualPrice: "223000",
  year: 2026,
};

const invalidResponses: Array<[string, unknown]> = [
  ["a row without any field", [{}]],
  ["a null row", [null]],
  ["a numeric fullPrice", [{ ...validRow, fullPrice: 1424000 }]],
  ["a decimal actualPrice", [{ ...validRow, actualPrice: "1234.5" }]],
  ["a numeric duration", [{ ...validRow, duration: 10 }]],
  ["one bad row among good rows", [validRow, { ...validRow, id: 2, grant: 1 }]],
  ["a numeric grant", [{ ...validRow, grant: 1201000 }]],
  ["a numeric actualPrice", [{ ...validRow, actualPrice: 223000 }]],
  ["an empty amount", [{ ...validRow, fullPrice: "" }]],
  ["an amount with a space", [{ ...validRow, grant: " 1201000" }]],
  ["an amount with a currency sign", [{ ...validRow, actualPrice: "223000원" }]],
  ["a wrongly grouped amount", [{ ...validRow, fullPrice: "14,24000" }]],
  ["a missing amount field", [{ ...validRow, grant: undefined }]],
  ["a duration that is not digits", [{ ...validRow, duration: "10일" }]],
  ["an empty duration", [{ ...validRow, duration: "" }]],
  ["a numeric type", [{ ...validRow, type: 1 }]],
  ["a non-numeric id", [{ ...validRow, id: "1" }]],
  ["a null id", [{ ...validRow, id: null }]],
  ["a non-finite id", [{ ...validRow, id: Number.NaN }]],
  ["a text year", [{ ...validRow, year: "2026" }]],
  ["a fractional year", [{ ...validRow, year: 2026.5 }]],
  ["a response that is an object", {}],
  ["a response that is null", null],
];

const validRows = [
  { id: 1, type: "A가1형", duration: "5", fullPrice: "2,136,000", grant: "1,500,000", actualPrice: "636,000", year: 2025 },
  { id: 2, type: null, duration: "10", fullPrice: null, grant: null, actualPrice: null, year: 2026 },
  { id: 3, type: "A통합1형", duration: null, fullPrice: "0", grant: "999", actualPrice: "1,000" },
  { ...validRow, id: 4 },
];

const rowWithoutId = {
  type: "A가1형",
  duration: "10",
  fullPrice: "1424000",
  grant: "1201000",
  actualPrice: "223000",
  year: 2026,
};

beforeEach(() => {
  mockedGet.mockReset();
});

describe("useVoucherYears", () => {
  it.each<[string, unknown]>([
    ["an object", {}],
    ["a list of text years", ["2027", "2026"]],
    ["a list of objects", [{ year: 2027 }]],
    ["null", null],
  ])("fails when the year list is %s", async (_label, response) => {
    const result = await settle(() => useVoucherYears(), response);

    expect(result.isError).toBe(true);
    expect(result.data).toBeUndefined();
  });

  it("returns a list of integer years unchanged", async () => {
    const result = await settle(() => useVoucherYears(), [2025, 2026, 2027]);

    expect(result.isError).toBe(false);
    expect(result.data).toStrictEqual([2025, 2026, 2027]);
  });
});

describe("useVoucherPriceInfos", () => {
  it.each(invalidResponses)("fails on %s", async (_label, response) => {
    const result = await settle(() => useVoucherPriceInfos("A가1형", 2026), response);

    expect(result.isError).toBe(true);
    expect(result.data).toBeUndefined();
  });

  it("accepts comma amounts, null amounts, a null type and a year, and returns the rows unchanged", async () => {
    const response = copyRows(validRows);

    const result = await settle(() => useVoucherPriceInfos("A가1형", 2026), response);

    expect(result.isError).toBe(false);
    expect(result.data).toStrictEqual(validRows);
  });

  it("asks for every year when no year is given and returns their rows", async () => {
    const response = [validRow, { ...validRow, id: 2, year: 2027 }];

    const result = await settle(() => useVoucherPriceInfos("A가1형"), copyRows(response));

    expect(mockedGet).toHaveBeenCalledWith("/voucher-price-infos/type", { params: { type: "A가1형", year: undefined } });
    expect(result.data).toStrictEqual(response);
  });

  it("fails on one bad row of any year when no year is given", async () => {
    const result = await settle(
      () => useVoucherPriceInfos("A가1형"),
      [validRow, { ...validRow, id: 2, year: 2027, grant: 1 }],
    );

    expect(result.isError).toBe(true);
    expect(result.data).toBeUndefined();
  });

  it("accepts a row without id", async () => {
    const result = await settle(() => useVoucherPriceInfos("A가1형", 2026), copyRows([rowWithoutId]));

    expect(result.isError).toBe(false);
    expect(result.data).toStrictEqual([rowWithoutId]);
  });
});

describe("useAllVoucherPriceInfos", () => {
  it.each(invalidResponses)("fails on %s", async (_label, response) => {
    const result = await settle(() => useAllVoucherPriceInfos(2026), response);

    expect(result.isError).toBe(true);
    expect(result.data).toBeUndefined();
  });

  it("returns valid rows unchanged", async () => {
    const response = copyRows(validRows);

    const result = await settle(() => useAllVoucherPriceInfos(2026), response);

    expect(result.isError).toBe(false);
    expect(result.data).toStrictEqual(validRows);
  });

  it("accepts a row without id", async () => {
    const result = await settle(() => useAllVoucherPriceInfos(2026), copyRows([rowWithoutId]));

    expect(result.isError).toBe(false);
    expect(result.data).toStrictEqual([rowWithoutId]);
  });
});

// A copy, so that a hook that rewrote the response in place could not pass the comparison.
function copyRows<T>(rows: T): T {
  return JSON.parse(JSON.stringify(rows)) as T;
}
