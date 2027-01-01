import { refreshApplicationSession } from "@/lib/auth/session-refresh";

import { documentJobsService } from "./document-jobs";

jest.mock("@/lib/auth/session-refresh", () => ({
  getApplicationSessionRefreshGeneration: () => 1,
  refreshApplicationSession: jest.fn(),
}));

const branchId = "branch-1";
const jobId = "e9226841-8628-41b2-85c3-d3e716dc7500";
const signal = new AbortController().signal;
const originalFetch = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn();
  document.cookie = `selected_branch_id=${branchId}; path=/`;
  jest.mocked(refreshApplicationSession).mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

it.each([
  ["retry", () => documentJobsService.retry(branchId, jobId, signal)],
  ["cancel", () => documentJobsService.cancel(branchId, jobId, signal)],
  ["recovery/open", () => documentJobsService.open(branchId, jobId, signal)],
  ["recovery/verify", () => documentJobsService.verify(branchId, jobId, "3", signal)],
] as const)("refreshes authentication without replaying %s", async (action, call) => {
  const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
    status: 401, json: async () => ({ code: "AUTH_REFRESH_REQUIRED" }),
  } as Response);
  await expect(call()).rejects.toMatchObject({ status: 401 });
  expect(refreshApplicationSession).toHaveBeenCalledWith(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(`/api/eformsign-docs/jobs/${jobId}/${action}`, expect.objectContaining({
    method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", signal,
    headers: expect.objectContaining({ "x-expected-branch-id": branchId }),
  }));
});

it("refuses to mutate after the selected branch changes", async () => {
  const fetchMock = jest.spyOn(global, "fetch");
  document.cookie = "selected_branch_id=branch-2; path=/";
  await expect(documentJobsService.open(branchId, jobId, signal)).rejects.toMatchObject({ status: 403 });
  expect(fetchMock).not.toHaveBeenCalled();
});
