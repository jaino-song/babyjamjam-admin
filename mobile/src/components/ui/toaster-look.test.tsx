import { act, renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server.node";

import { DEFAULT_TOASTER_LOOK, setToasterLook, useToasterLook } from "./toaster-look";

afterEach(() => {
  act(() => setToasterLook(null));
});

it("starts with bar, publishes card to each subscriber, and resets with null", () => {
  const first = renderHook(() => useToasterLook());
  const second = renderHook(() => useToasterLook());

  expect(DEFAULT_TOASTER_LOOK).toBe("bar");
  expect(first.result.current).toBe("bar");
  expect(second.result.current).toBe("bar");

  act(() => setToasterLook("card"));
  expect(first.result.current).toBe("card");
  expect(second.result.current).toBe("card");

  act(() => setToasterLook(null));
  expect(first.result.current).toBe("bar");
  expect(second.result.current).toBe("bar");
});

it("renders the default bar on the server even when the client look is card", () => {
  function Look() {
    return <span>{useToasterLook()}</span>;
  }

  setToasterLook("card");
  expect(renderToString(<Look />)).toBe("<span>bar</span>");
});
