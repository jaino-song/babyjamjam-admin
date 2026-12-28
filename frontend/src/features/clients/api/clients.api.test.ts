import { api } from "@/lib/api/client";
import { clientsApi } from "./clients.api";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), patch: jest.fn() } }));

describe("clientsApi.confirmBooking", () => {
  it("patches the confirmation endpoint without booking data and returns the response", async () => {
    const response = { data: { id: 75, bookingConfirmedAt: "2026-10-13T00:00:00.000Z", serviceStatus: "waiting" } };
    jest.mocked(api.patch).mockResolvedValue(response);
    await expect(clientsApi.confirmBooking(75)).resolves.toBe(response);
    expect(api.patch).toHaveBeenCalledWith("/clients/75/confirm-booking", {});
  });

  it("propagates failures to the caller", async () => {
    const failure = new Error("refused");
    jest.mocked(api.patch).mockRejectedValue(failure);
    await expect(clientsApi.confirmBooking(75)).rejects.toBe(failure);
  });
});

describe("clientsApi.terminateService", () => {
  it("PATCHes the termination endpoint with explicit confirmation and the optional reason", async () => {
    const response = { data: { id: 75, serviceStatus: "terminated" } };
    jest.mocked(api.patch).mockResolvedValueOnce(response);

    await expect(clientsApi.terminateService(75, { confirmTermination: true, reason: "Requested" })).resolves.toBe(response);

    expect(api.patch).toHaveBeenCalledWith("/clients/75/terminate", { confirmTermination: true, reason: "Requested" });
  });
});

describe("clientsApi.list", () => {
  it("sends tab=record_incomplete for the 기록 미완료 tab", async () => {
    const response = { data: { data: [], total: 0, page: 1, limit: 20, totalPages: 0 } };
    jest.mocked(api.get).mockResolvedValueOnce(response);

    await expect(clientsApi.list({ page: 1, limit: 20, tab: "record_incomplete" })).resolves.toBe(response);

    expect(api.get).toHaveBeenCalledWith("/clients?page=1&limit=20&tab=record_incomplete");
  });
});
