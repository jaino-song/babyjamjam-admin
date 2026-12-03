/** @jest-environment node */

const mockScope = {
  setLevel: jest.fn(),
  setTag: jest.fn(),
  setContext: jest.fn(),
  setFingerprint: jest.fn(),
};

jest.mock("@sentry/nextjs", () => ({
  withScope: (callback: (scope: typeof mockScope) => void) => callback(mockScope),
  captureException: jest.fn(),
}));

import { captureServiceRecordError } from "./capture-service-record-error";

it("reports server failures without browser-only tags or state", () => {
  expect(typeof window).toBe("undefined");
  expect(captureServiceRecordError(new TypeError("Failed to fetch"), {
    operation: "context",
    method: "GET",
    path: "/api/service-record/[Filtered]/context",
  })).toBe(true);

  expect(mockScope.setTag).toHaveBeenCalledWith("runtime", "server");
  expect(mockScope.setTag).toHaveBeenCalledWith("error_kind", "network");
  expect(mockScope.setTag).toHaveBeenCalledWith("error_name", "TypeError");
  expect(mockScope.setTag.mock.calls.map(([key]) => key)).not.toContain("client_online");
  expect(mockScope.setTag.mock.calls.map(([key]) => key)).not.toContain("page_visibility");
  expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", expect.objectContaining({
    runtime: "server",
    errorKind: "network",
    errorName: "TypeError",
    errorDetail: "Failed to fetch",
    online: null,
    visibility: null,
  }));
});

it("replaces unlisted names and details on the server", () => {
  const error = Object.assign(new TypeError("Fake private fetch detail"), { name: "FakePrivateError" });
  expect(captureServiceRecordError(error, {
    operation: "context",
    method: "GET",
    path: "/api/service-record/[Filtered]/context",
  })).toBe(true);

  expect(mockScope.setTag).toHaveBeenLastCalledWith("error_name", "other");
  expect(mockScope.setContext).toHaveBeenLastCalledWith("serviceRecord", expect.objectContaining({
    runtime: "server",
    errorKind: "network",
    errorName: "other",
    errorDetail: "unrecognized",
  }));
});
