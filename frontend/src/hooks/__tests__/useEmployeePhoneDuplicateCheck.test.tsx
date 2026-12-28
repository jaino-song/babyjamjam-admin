import { act, renderHook } from "@testing-library/react";

import { api } from "@/lib/api/client";
import { useEmployeePhoneDuplicateCheck } from "../useEmployeePhoneDuplicateCheck";

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
  },
}));

const mockApiGet = api.get as jest.MockedFunction<typeof api.get>;

// The mocked request is already settled, so act() can flush it without a time
// limit. waitFor() would race its 1s timeout against a busy CI worker.
const flushPhoneCheck = () => act(async () => {});

describe("useEmployeePhoneDuplicateCheck", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("checks a complete employee phone number", async () => {
    mockApiGet.mockResolvedValue({ data: { exists: true } });

    const { result } = renderHook(() =>
      useEmployeePhoneDuplicateCheck({ phone: "010-0000-6621" }),
    );

    await flushPhoneCheck();

    expect(result.current.lastCheckedPhoneDigits).toBe("01000006621");

    expect(mockApiGet).toHaveBeenCalledWith("/employees/check-phone", {
      params: { phone: "01000006621" },
      signal: expect.any(AbortSignal),
    });
    expect(result.current.isPhoneDuplicate).toBe(true);
    expect(result.current.isPhoneCheckReady).toBe(false);
  });

  it("marks a unique employee phone number as ready", async () => {
    mockApiGet.mockResolvedValue({ data: { exists: false } });

    const { result } = renderHook(() =>
      useEmployeePhoneDuplicateCheck({ phone: "010-1234-5678" }),
    );

    await flushPhoneCheck();

    expect(result.current.isPhoneCheckReady).toBe(true);

    expect(result.current.isPhoneDuplicate).toBe(false);
    expect(result.current.hasPhoneDuplicateCheckFailed).toBe(false);
  });

  it("does not check an incomplete phone number", () => {
    const { result } = renderHook(() =>
      useEmployeePhoneDuplicateCheck({ phone: "010-1234" }),
    );

    expect(mockApiGet).not.toHaveBeenCalled();
    expect(result.current.isPhoneCheckReady).toBe(false);
  });

  it("accepts an unchanged employee phone while editing", () => {
    const { result } = renderHook(() =>
      useEmployeePhoneDuplicateCheck({
        phone: "010-0000-6621",
        originalPhone: "01000006621",
      }),
    );

    expect(mockApiGet).not.toHaveBeenCalled();
    expect(result.current.isUsingOriginalPhone).toBe(true);
    expect(result.current.isPhoneCheckReady).toBe(true);
  });
});
