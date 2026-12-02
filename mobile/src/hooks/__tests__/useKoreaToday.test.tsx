import { runInThisContext } from "node:vm";
import { act, cleanup, renderHook } from "@testing-library/react";

import { isoDateInKorea } from "@/lib/date/business-days";
import { useKoreaToday } from "../useKoreaToday";

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-06-10T14:59:00Z") });
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("keeps the first Date until Korea midnight and refreshes every midnight", () => {
  const { result, rerender } = renderHook(useKoreaToday);
  const first = result.current;
  expect(first.toISOString()).toBe("2026-06-10T14:59:00.000Z");
  expect(isoDateInKorea(first)).toBe("2026-06-10");

  rerender();
  expect(result.current).toBe(first);
  act(() => {
    jest.advanceTimersByTime(30_000);
  });
  expect(result.current).toBe(first);

  act(() => {
    jest.advanceTimersByTime(90_000);
  });
  const second = result.current;
  expect(second).not.toBe(first);
  expect(isoDateInKorea(second)).toBe("2026-06-11");

  act(() => {
    jest.advanceTimersByTime(24 * 60 * 60 * 1000);
  });
  expect(result.current).not.toBe(second);
  expect(isoDateInKorea(result.current)).toBe("2026-06-12");
});

it.each(["visibilitychange", "focus"])("checks for a new Korea day on %s", (eventName) => {
  jest.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const target = eventName === "visibilitychange" ? document : window;
  const { result } = renderHook(useKoreaToday);
  const first = result.current;

  jest.setSystemTime(new Date("2026-06-10T14:59:30Z"));
  act(() => {
    target.dispatchEvent(new Event(eventName));
  });
  expect(result.current).toBe(first);

  jest.setSystemTime(new Date("2026-06-10T15:01:00Z"));
  act(() => {
    target.dispatchEvent(new Event(eventName));
  });
  expect(result.current).not.toBe(first);
  expect(result.current.toISOString()).toBe("2026-06-10T15:01:00.000Z");
  expect(isoDateInKorea(result.current)).toBe("2026-06-11");
});

it("removes the midnight timer and both event handlers on unmount", () => {
  const addVisibilityListener = jest.spyOn(document, "addEventListener");
  const removeVisibilityListener = jest.spyOn(document, "removeEventListener");
  const addFocusListener = jest.spyOn(window, "addEventListener");
  const removeFocusListener = jest.spyOn(window, "removeEventListener");
  const { unmount } = renderHook(useKoreaToday);
  const visibilityHandler = addVisibilityListener.mock.calls.find(([type]) => type === "visibilitychange")?.[1];
  const focusHandler = addFocusListener.mock.calls.find(([type]) => type === "focus")?.[1];
  expect(visibilityHandler).toEqual(expect.any(Function));
  expect(focusHandler).toEqual(expect.any(Function));

  unmount();

  expect(jest.getTimerCount()).toBe(0);
  expect(removeVisibilityListener).toHaveBeenCalledWith("visibilitychange", visibilityHandler);
  expect(removeFocusListener).toHaveBeenCalledWith("focus", focusHandler);
  expect(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  }).not.toThrow();
});

it("checks a new Korea day only when visibility changes to visible", () => {
  const visibility = jest.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const { result } = renderHook(useKoreaToday);
  const first = result.current;

  jest.setSystemTime(new Date("2026-06-10T15:01:00Z"));
  visibility.mockReturnValue("hidden");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(result.current).toBe(first);

  visibility.mockReturnValue("visible");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(isoDateInKorea(result.current)).toBe("2026-06-11");
});

it("refreshes at Korea midnight with the process time zone set to UTC", () => {
  // Jest's process.env is a copy. Node's real environment changes the runtime time zone.
  const nodeProcess = runInThisContext("process") as NodeJS.Process;
  const previousZone = nodeProcess.env.TZ;
  try {
    nodeProcess.env.TZ = "UTC";
    expect(new Date("2026-06-12T15:30:00Z").getHours()).toBe(15);

    jest.setSystemTime(new Date("2026-06-12T14:59:00Z"));
    const { result } = renderHook(useKoreaToday);
    const beforeMidnight = result.current;
    expect(isoDateInKorea(beforeMidnight)).toBe("2026-06-12");

    act(() => jest.advanceTimersByTime(60_000));
    const afterMidnight = result.current;
    expect(afterMidnight).not.toBe(beforeMidnight);
    expect(isoDateInKorea(afterMidnight)).toBe("2026-06-13");

    act(() => jest.advanceTimersByTime(9 * 60 * 60 * 1000));
    expect(result.current).toBe(afterMidnight);
  } finally {
    if (previousZone === undefined) delete nodeProcess.env.TZ;
    else nodeProcess.env.TZ = previousZone;
  }
});
