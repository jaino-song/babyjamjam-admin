import { act, renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server.node";

import { DEFAULT_TOASTER_LOOK, setToasterLook, useToasterLook } from "./toaster-look";

afterEach(() => {
  act(() => setToasterLook(null));
});

it("starts with card, publishes bar to each subscriber, and resets with null", () => {
  const first = renderHook(() => useToasterLook());
  const second = renderHook(() => useToasterLook());

  expect(DEFAULT_TOASTER_LOOK).toBe("card");
  expect(first.result.current).toBe("card");
  expect(second.result.current).toBe("card");

  act(() => setToasterLook("bar"));
  expect(first.result.current).toBe("bar");
  expect(second.result.current).toBe("bar");

  act(() => setToasterLook(null));
  expect(first.result.current).toBe("card");
  expect(second.result.current).toBe("card");
});

it("renders the default card on the server even when the client look is bar", () => {
  function Look() {
    return <span>{useToasterLook()}</span>;
  }

  setToasterLook("bar");
  expect(renderToString(<Look />)).toBe("<span>card</span>");
});
