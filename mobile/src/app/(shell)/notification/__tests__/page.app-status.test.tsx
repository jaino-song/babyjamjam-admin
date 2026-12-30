import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";

import NotificationPage from "../page";
import { api } from "@/lib/api/client";
import { settingsApi } from "@/services/api";

let mockPwaEnabled = true;
jest.mock("@/lib/notification-config", () => ({
  NOTIFICATION_EMAIL_ENABLED: true,
  get PWA_NOTIFICATIONS_ENABLED() {
    return mockPwaEnabled;
  },
}));
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: { id: "user-1", email: "owner@example.com", role: "staff" } }),
}));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => null }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), post: jest.fn() } }));
jest.mock("@/services/api", () => ({
  settingsApi: { getNotificationPreferences: jest.fn(), updateNotificationPreferences: jest.fn() },
}));

const apiGet = jest.mocked(api.get);
const apiPost = jest.mocked(api.post);
const getPreferences = jest.mocked(settingsApi.getNotificationPreferences);

const APP_ROW = '[data-component="mobile_notification_settings_content_card_scroll_channel-section_app-row"]';
const NOT_SUPPORTED = "이 브라우저는 앱 알림을 지원하지 않아요.";
const OFF = "앱에서 중요한 업무 알림을 받지 않아요.";
const ON = "앱에서 중요한 업무 알림을 받고 있습니다.";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function subscription(endpoint = "https://push.example.test/user-1") {
  return {
    endpoint,
    getKey: () => new Uint8Array([1, 2, 3]).buffer,
    unsubscribe: jest.fn().mockResolvedValue(true),
  };
}

const getRegistration = jest.fn();
const register = jest.fn();
const requestPermission = jest.fn();
let readyPromise: Promise<unknown> = new Promise(() => {});

function installBrowser() {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration,
      register,
      get ready() {
        return readyPromise;
      },
    },
  });
  Object.defineProperty(window, "PushManager", { configurable: true, value: function PushManager() {} });
  Object.defineProperty(window, "Notification", {
    configurable: true,
    value: Object.assign(function Notification() {}, { permission: "default", requestPermission }),
  });
}

function uninstallBrowser() {
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(window, "PushManager");
  Reflect.deleteProperty(window, "Notification");
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><NotificationPage /></QueryClientProvider>);
  return { client, ...view };
}

const appRow = () => document.querySelector(APP_ROW) as HTMLElement;
const subscribeCalls = () => apiPost.mock.calls.filter(([url]) => url === "/notifications/subscribe");

beforeEach(() => {
  jest.resetAllMocks();
  mockPwaEnabled = true;
  readyPromise = new Promise(() => {});
  installBrowser();
  apiGet.mockResolvedValue({ data: { publicKey: "AQID" } });
  apiPost.mockResolvedValue({ data: {} });
  getPreferences.mockResolvedValue({ emailNotificationsEnabled: true } as never);
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  uninstallBrowser();
  jest.restoreAllMocks();
});

describe("app notification row while support and subscription are being checked", () => {
  it("waits on the description and switch, finishes unsubscribed when no registration exists, and then allows enabling", async () => {
    const lookup = deferred<undefined>();
    getRegistration.mockReturnValue(lookup.promise);
    renderPage();

    // Frame stays: icon, channel name, switch area. Only description + switch state wait.
    const row = appRow();
    const title = within(row).getByText("앱 알림");
    expect(row.querySelector('[data-slot="trigger-icon"]')).toBeInTheDocument();
    expect(row.querySelector('[data-slot="notification-row-control"]')).toHaveAttribute("data-state", "pending");
    expect(row.querySelector('[data-slot="trigger-meta"] [data-slot="skeleton"]')).toBeInTheDocument();
    expect(within(row).getByRole("status", { name: "앱 알림 상태를 불러오는 중" })).toBeInTheDocument();
    expect(within(row).queryByText(NOT_SUPPORTED)).not.toBeInTheDocument();
    expect(within(row).queryByText(OFF)).not.toBeInTheDocument();
    expect(within(row).queryByText(ON)).not.toBeInTheDocument();
    expect(within(row).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(row).queryByRole("alert")).not.toBeInTheDocument();

    // Pending controls do nothing: no permission prompt, no subscribe request.
    fireEvent.click(within(row).getByRole("status", { name: "앱 알림 상태를 불러오는 중" }));
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribeCalls()).toHaveLength(0);

    // The lookup settles with no registration; the page must not wait for `serviceWorker.ready`.
    await waitFor(() => expect(getRegistration).toHaveBeenCalledTimes(1));
    await act(async () => lookup.resolve(undefined));

    expect(await within(row).findByText(OFF)).toBeInTheDocument();
    expect(appRow()).toBe(row);
    expect(within(row).getByText("앱 알림")).toBe(title);
    const toggle = within(row).getByRole("switch", { name: "앱 알림 설정" });
    expect(toggle).toBeEnabled();
    expect(toggle).not.toBeChecked();
    expect(within(row).queryByText(NOT_SUPPORTED)).not.toBeInTheDocument();
    expect(subscribeCalls()).toHaveLength(0);

    // Loaded and eligible: enabling asks once, subscribes once.
    const registration = { pushManager: { subscribe: jest.fn().mockResolvedValue(subscription()) } };
    requestPermission.mockResolvedValue("granted");
    register.mockResolvedValue({ scope: "/" });
    readyPromise = Promise.resolve(registration);
    fireEvent.click(toggle);
    await waitFor(() => expect(subscribeCalls()).toHaveLength(1));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(subscribeCalls()[0][1]).toMatchObject({ endpoint: "https://push.example.test/user-1" });
    expect(await within(row).findByText(ON)).toBeInTheDocument();
    expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).toBeChecked();
  });

  it("keeps enabling locked until the VAPID key arrives, then enables with one prompt", async () => {
    const key = deferred<{ data: { publicKey: string } }>();
    apiGet.mockImplementation((url: string) =>
      url === "/notifications/vapid-key" ? (key.promise as never) : (Promise.resolve({ data: {} }) as never));
    getRegistration.mockResolvedValue(undefined);
    renderPage();

    const row = appRow();
    expect(await within(row).findByText(OFF)).toBeInTheDocument();
    const toggle = within(row).getByRole("switch", { name: "앱 알림 설정" });
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(within(row).queryByText(NOT_SUPPORTED)).not.toBeInTheDocument();

    await act(async () => key.resolve({ data: { publicKey: "AQID" } }));
    await waitFor(() => expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).toBeEnabled());
    expect(appRow()).toBe(row);
    expect(within(row).getByText(OFF)).toBeInTheDocument();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("reports a failed VAPID key as a retryable error without calling it unsupported, and recovers", async () => {
    let keyAttempts = 0;
    apiGet.mockImplementation((url: string) => {
      if (url !== "/notifications/vapid-key") return Promise.resolve({ data: {} }) as never;
      keyAttempts += 1;
      return (keyAttempts === 1
        ? Promise.reject(new Error("key unavailable"))
        : Promise.resolve({ data: { publicKey: "AQID" } })) as never;
    });
    getRegistration.mockResolvedValue(undefined);
    renderPage();

    const row = appRow();
    const alert = await within(row).findByRole("alert");
    expect(alert).toHaveTextContent("앱 알림 설정 정보를 불러오지 못했어요");
    expect(within(row).queryByText(NOT_SUPPORTED)).not.toBeInTheDocument();
    expect(within(row).queryByText(OFF)).not.toBeInTheDocument();
    const toggle = within(row).getByRole("switch", { name: "앱 알림 설정" });
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribeCalls()).toHaveLength(0);

    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(await within(row).findByText(OFF)).toBeInTheDocument();
    expect(keyAttempts).toBe(2);
    expect(within(row).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).toBeEnabled();
  });

  it("keeps the key error and its busy retry in place while a retried key request is pending", async () => {
    const retry = deferred<{ data: { publicKey: string } }>();
    let keyAttempts = 0;
    apiGet.mockImplementation((url: string) => {
      if (url !== "/notifications/vapid-key") return Promise.resolve({ data: {} }) as never;
      keyAttempts += 1;
      return (keyAttempts === 1 ? Promise.reject(new Error("key unavailable")) : retry.promise) as never;
    });
    getRegistration.mockResolvedValue(undefined);
    renderPage();

    const row = appRow();
    const alert = await within(row).findByRole("alert");
    // The alert is owned by the row's metadata slot.
    expect(alert).toHaveAttribute(
      "data-component",
      "mobile_notification_settings_content_card_scroll_channel-section_app-row_info_meta_key-error",
    );
    expect(row.querySelector('[data-slot="trigger-meta"]')).toContainElement(alert);

    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(keyAttempts).toBe(2));

    // Retry pending: same alert, busy retry, no ordinary off copy, switch still locked.
    expect(within(row).getByRole("alert")).toBe(alert);
    expect(within(alert).getByRole("button")).toBeDisabled();
    expect(within(row).queryByText(OFF)).not.toBeInTheDocument();
    expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).toBeDisabled();

    await act(async () => retry.resolve({ data: { publicKey: "AQID" } }));
    expect(await within(row).findByText(OFF)).toBeInTheDocument();
    expect(within(row).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).toBeEnabled();
  });

  it("returns to the retryable key error when a retried key request fails again", async () => {
    const retry = deferred<{ data: { publicKey: string } }>();
    let keyAttempts = 0;
    apiGet.mockImplementation((url: string) => {
      if (url !== "/notifications/vapid-key") return Promise.resolve({ data: {} }) as never;
      keyAttempts += 1;
      return (keyAttempts === 1 ? Promise.reject(new Error("key unavailable")) : retry.promise) as never;
    });
    getRegistration.mockResolvedValue(undefined);
    renderPage();

    const row = appRow();
    fireEvent.click(within(await within(row).findByRole("alert")).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(keyAttempts).toBe(2));
    await act(async () => retry.reject(new Error("still unavailable")));

    await waitFor(() => expect(within(within(row).getByRole("alert")).getByRole("button", { name: "다시 시도" })).toBeEnabled());
    expect(within(row).queryByText(OFF)).not.toBeInTheDocument();
    expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).toBeDisabled();
  });

  it("keeps turning an existing subscription off available while the VAPID key fails", async () => {
    apiGet.mockImplementation((url: string) =>
      url === "/notifications/vapid-key"
        ? (Promise.reject(new Error("key unavailable")) as never)
        : (Promise.resolve({ data: {} }) as never));
    const existing = subscription("https://push.example.test/existing");
    getRegistration.mockResolvedValue({ pushManager: { getSubscription: jest.fn().mockResolvedValue(existing) } });
    renderPage();

    const row = appRow();
    expect(await within(row).findByText(ON)).toBeInTheDocument();
    expect(within(row).queryByRole("alert")).not.toBeInTheDocument();
    const toggle = within(row).getByRole("switch", { name: "앱 알림 설정" });
    expect(toggle).toBeEnabled();

    readyPromise = Promise.resolve({ pushManager: { getSubscription: jest.fn().mockResolvedValue(existing) } });
    fireEvent.click(toggle);
    await waitFor(() => expect(existing.unsubscribe).toHaveBeenCalledTimes(1));
    // Now off: enabling again needs the key, so the retryable key error takes over.
    expect(await within(row).findByRole("alert")).toHaveTextContent("앱 알림 설정 정보를 불러오지 못했어요");
    expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).not.toBeChecked();
  });

  it("keeps a registered subscription bound to the current account and shows it as on", async () => {
    const lookup = deferred<unknown>();
    getRegistration.mockReturnValue(lookup.promise);
    renderPage();
    expect(within(appRow()).queryByText(OFF)).not.toBeInTheDocument();

    const existing = subscription("https://push.example.test/existing");
    await act(async () => lookup.resolve({ pushManager: { getSubscription: jest.fn().mockResolvedValue(existing) } }));

    expect(await within(appRow()).findByText(ON)).toBeInTheDocument();
    expect(within(appRow()).getByRole("switch", { name: "앱 알림 설정" })).toBeChecked();
    expect(subscribeCalls()).toHaveLength(1);
    expect(subscribeCalls()[0][1]).toMatchObject({ endpoint: "https://push.example.test/existing" });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("ends a rejected registration lookup in an explicit failure with a retry, never as unsupported or off", async () => {
    getRegistration.mockRejectedValueOnce(new Error("sw unavailable"));
    renderPage();

    const row = appRow();
    const alert = await within(row).findByRole("alert");
    expect(alert).toHaveTextContent("앱 알림 상태를 확인하지 못했어요");
    expect(within(row).queryByText(NOT_SUPPORTED)).not.toBeInTheDocument();
    expect(within(row).queryByText(OFF)).not.toBeInTheDocument();
    expect(row.querySelector('[data-slot="trigger-meta"] [data-slot="skeleton"]')).not.toBeInTheDocument();
    // One explanation only: the alert, not a second copy of the hook's error text.
    expect(within(row).queryByText("알림 상태를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.")).not.toBeInTheDocument();

    // The unknown subscription is not drawn as an off switch: the same control slot shows an unavailable marker.
    const control = row.querySelector('[data-slot="notification-row-control"]') as HTMLElement;
    expect(control).toHaveAttribute("data-state", "unavailable");
    expect(within(row).queryByRole("switch")).not.toBeInTheDocument();
    const marker = within(control).getByRole("img", { name: "앱 알림 상태를 확인할 수 없음" });
    fireEvent.click(marker);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribeCalls()).toHaveLength(0);

    getRegistration.mockResolvedValueOnce(undefined);
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(await within(row).findByText(OFF)).toBeInTheDocument();
    expect(getRegistration).toHaveBeenCalledTimes(2);
    expect(within(row).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(row).queryByRole("img", { name: "앱 알림 상태를 확인할 수 없음" })).not.toBeInTheDocument();
    expect(control).toHaveAttribute("data-state", "ready");
    expect(within(row).getByRole("switch", { name: "앱 알림 설정" })).toBeEnabled();
  });

  it("reports a browser without push support only after the probe, not while it is unknown", async () => {
    Reflect.deleteProperty(window, "PushManager");
    renderPage();

    expect(await within(appRow()).findByText(NOT_SUPPORTED)).toBeInTheDocument();
    expect(getRegistration).not.toHaveBeenCalled();
    expect(within(appRow()).getByRole("switch", { name: "앱 알림 설정" })).toBeDisabled();
  });

  it("keeps the operator-disabled notice with no waiting state when the feature flag is off", async () => {
    mockPwaEnabled = false;
    renderPage();

    const row = appRow();
    expect(within(row).getByText("앱 알림은 현재 비활성화되어 있습니다.")).toBeInTheDocument();
    expect(row.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
    const toggle = within(row).getByRole("switch", { name: "앱 알림 설정" });
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(getRegistration).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribeCalls()).toHaveLength(0);
  });
});

describe("email row refresh for the same account", () => {
  it("keeps the existing description while the saved preference is re-fetched", async () => {
    mockPwaEnabled = false;
    const { client } = renderPage();
    const emailRow = () => document.querySelector('[data-component$="_email-row"]') as HTMLElement;
    expect(await within(emailRow()).findByText("owner@example.com로 주요 알림을 받습니다.")).toBeInTheDocument();

    const refresh = deferred<{ emailNotificationsEnabled: boolean }>();
    getPreferences.mockReturnValue(refresh.promise as never);
    let refetching!: Promise<unknown>;
    act(() => {
      refetching = client.refetchQueries({ queryKey: ["settings", "notification-preferences", "user-1"] });
    });

    // Wait for the refetch render itself (switch locks while fetching) before judging the description.
    await waitFor(() => expect(within(emailRow()).getByRole("switch", { name: "이메일 알림 설정" })).toBeDisabled());
    expect(getPreferences).toHaveBeenCalledTimes(2);
    expect(within(emailRow()).getByText("owner@example.com로 주요 알림을 받습니다.")).toBeInTheDocument();
    expect(within(emailRow()).queryByRole("status")).not.toBeInTheDocument();

    await act(async () => {
      refresh.resolve({ emailNotificationsEnabled: true });
      await refetching;
    });
    await waitFor(() => expect(within(emailRow()).getByRole("switch", { name: "이메일 알림 설정" })).toBeEnabled());
    expect(within(emailRow()).getByText("owner@example.com로 주요 알림을 받습니다.")).toBeInTheDocument();
  });
});
