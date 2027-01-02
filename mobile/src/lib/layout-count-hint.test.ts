import { renderHook } from "@testing-library/react";
import { createElement } from "react";
import { renderToString } from "react-dom/server.node";

import {
  readLayoutCountHint,
  rememberLayoutCount,
  useLayoutCountHint,
  useSelectedBranchScope,
} from "./layout-count-hint";

const key = "example:branch";
const storageKey = "bjj:layout-count:example:branch";

beforeEach(() => {
  window.localStorage.clear();
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

afterEach(() => {
  jest.restoreAllMocks();
  window.localStorage.clear();
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

it("round-trips counts, including zero", () => {
  expect(readLayoutCountHint(key)).toBeNull();
  rememberLayoutCount(key, 2);
  expect(readLayoutCountHint(key)).toBe(2);
  rememberLayoutCount(key, 0);
  expect(readLayoutCountHint(key)).toBe(0);
});

it("ignores a null key", () => {
  rememberLayoutCount(null, 2);
  expect(window.localStorage).toHaveLength(0);
  expect(readLayoutCountHint(null)).toBeNull();
});

it.each(["abc", "-1", "1.5", "", "100"])("rejects a stored value of %j", (stored) => {
  window.localStorage.setItem(storageKey, stored);
  expect(readLayoutCountHint(key)).toBeNull();
});

it.each([-1, 1.5, NaN, Infinity])("ignores an invalid count of %s", (count) => {
  rememberLayoutCount(key, 2);
  rememberLayoutCount(key, count);
  expect(readLayoutCountHint(key)).toBe(2);
});

it("caps the stored count at 99", () => {
  rememberLayoutCount(key, 100);
  expect(window.localStorage.getItem(storageKey)).toBe("99");
  expect(readLayoutCountHint(key)).toBe(99);
});

it("skips writing the same stored count", () => {
  rememberLayoutCount(key, 2);
  const setItem = jest.spyOn(Storage.prototype, "setItem");
  rememberLayoutCount(key, 2);
  expect(setItem).not.toHaveBeenCalled();
});

it("reads the stored count on a client render", () => {
  rememberLayoutCount(key, 2);
  const { result } = renderHook(() => useLayoutCountHint(key));
  expect(result.current).toBe(2);
});

it("renders the null branch of the layout hint on the server", () => {
  rememberLayoutCount(key, 2);
  function Hint() {
    const count = useLayoutCountHint(key);
    return createElement("span", null, count ?? "no hint");
  }
  expect(renderToString(createElement(Hint))).toBe("<span>no hint</span>");
});

it("reads the selected branch cookie on the client", () => {
  const branch = "example-branch";
  document.cookie = `selected_branch_id=${branch}; path=/`;
  const { result } = renderHook(useSelectedBranchScope);
  expect(result.current).toBe(branch);
});

it("returns null without a selected branch cookie", () => {
  const { result } = renderHook(useSelectedBranchScope);
  expect(result.current).toBeNull();
});
