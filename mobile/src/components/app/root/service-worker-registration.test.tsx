import { render } from "@testing-library/react";

import {
  registerOfflineServiceWorker,
  ServiceWorkerRegistration,
} from "@/components/app/root/service-worker-registration";

function mockRegistration() {
  const register = jest.fn().mockResolvedValue({});
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { register },
  });
  return register;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  jest.restoreAllMocks();
});

describe("ServiceWorkerRegistration", () => {
  it("registers the worker at the root scope on mount in production", () => {
    const register = mockRegistration();
    jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "production" });

    render(<ServiceWorkerRegistration />);

    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  });

  it("skips worker registration on mount in the test environment", () => {
    const register = mockRegistration();

    render(<ServiceWorkerRegistration />);

    expect(register).not.toHaveBeenCalled();
  });
});

it("registers the worker at the root scope in production", () => {
  const register = mockRegistration();

  registerOfflineServiceWorker("production");

  expect(register).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
});

it.each(["development", "test"])("skips registration in %s", (nodeEnv) => {
  const register = mockRegistration();

  registerOfflineServiceWorker(nodeEnv);

  expect(register).not.toHaveBeenCalled();
});

it("handles a rejected registration without logging or an unhandled rejection", async () => {
  const register = mockRegistration();
  register.mockRejectedValueOnce(new Error("registration failed"));
  const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
  const unhandledRejection = jest.fn();
  process.on("unhandledRejection", unhandledRejection);

  try {
    registerOfflineServiceWorker("production");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(register).toHaveBeenCalledTimes(1);
    expect(unhandledRejection).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", unhandledRejection);
  }
});

it("handles browsers without service workers", () => {
  expect("serviceWorker" in navigator).toBe(false);
  expect(() => registerOfflineServiceWorker("production")).not.toThrow();
});
