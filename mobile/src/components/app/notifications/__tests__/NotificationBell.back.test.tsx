import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { resetBackClosesLayerForTests } from "@/hooks/use-back-closes-layer";
import type { Notification } from "@/hooks/usePushNotification";
import type { Client } from "@/lib/client/types";

import { NotificationBell } from "../NotificationBell";

const mockPush = jest.fn();
const mockClient: Client = {
  id: 1,
  name: "테스트 고객",
  address: "",
  phone: "",
  type: "A",
  duration: 30,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: "2026-01-20",
  endDate: "2026-02-20",
  careCenter: false,
  voucherClient: true,
  birthday: null,
  serviceStatus: "waiting",
  bookingConfirmedAt: null,
  breastPump: false,
  eDocId: null,
  documentStatus: null,
  primaryEmployee: null,
  secondaryEmployee: null,
  hasSigned: false,
  dueDate: null,
  birthDate: null,
};

const notification: Notification = {
  id: 1,
  title: "알림 제목",
  body: "알림 내용",
  data: { url: "/clients/filtered?filter=starting-soon" },
  sentAt: "2026-01-20T10:00:00.000Z",
  readAt: null,
  isRead: true,
};

let mockNotification = notification;
let mockDeletePending = false;

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/lib/notification-config", () => ({ PWA_NOTIFICATIONS_ENABLED: false }));

jest.mock("@/hooks/usePushNotification", () => ({
  usePushNotification: () => ({ isSupported: true, isSubscribed: true, permission: "granted" }),
  useUnreadCount: () => ({ data: 0 }),
  useNotifications: () => ({ data: [mockNotification] }),
  useMarkAsRead: () => ({ mutate: jest.fn() }),
  useMarkAllAsRead: () => ({ mutate: jest.fn() }),
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({}),
  useFilteredClients: () => ({ data: [mockClient] }),
  useDeleteClient: () => ({ isPending: mockDeletePending }),
}));

// The form's own fields and requests are covered by its tests. Its open prop is controlled here.
jest.mock("../../clients/ClientFormDialog", () => ({
  ClientFormDialog: ({ open }: { open: boolean }) => open && <div data-testid="client-edit-form" />,
}));

describe("NotificationBell layer history", () => {
  const screenPath = "/dashboard";
  const previousPath = "/clients";
  const pageState = { page: true };
  const filterDialogName = "7일 내 서비스 시작 예정";
  const approvalName = "고객을 삭제하시겠습니까?";
  let entries: Array<{ state: unknown; path: string }>;
  let position: number;
  let pendingTraversals: number[];
  let events: string[];
  let pushSpy: jest.SpyInstance;
  let goSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    resetBackClosesLayerForTests();
    mockNotification = notification;
    mockDeletePending = false;
    events = [];
    mockPush.mockReset().mockImplementation((url: string) => events.push(`push ${url}`));

    entries = [{ state: null, path: previousPath }, { state: pageState, path: screenPath }];
    position = 1;
    pendingTraversals = [];
    window.history.replaceState(pageState, "", screenPath);
    const pushState = window.history.pushState.bind(window.history);
    pushSpy = jest.spyOn(window.history, "pushState").mockImplementation((state: unknown, title: string, url) => {
      pushState(state, title, url);
      entries.splice(position + 1, entries.length, { state, path: window.location.pathname });
      position += 1;
      events.push("pushState");
    });
    goSpy = jest.spyOn(window.history, "go").mockImplementation((offset) => {
      if (offset === undefined) throw new Error("Expected a history traversal offset");
      pendingTraversals.push(offset);
      events.push(`go ${offset}`);
    });
  });

  afterEach(() => {
    cleanup();
    resetBackClosesLayerForTests();
    pushSpy.mockRestore();
    goSpy.mockRestore();
    window.history.replaceState(null, "", "/");
    jest.useRealTimers();
  });

  function advance(offset: number) {
    position += offset;
    const entry = entries[position];
    if (!entry) throw new Error(`Traversal went past the test history at ${position}`);
    window.history.replaceState(entry.state, "", entry.path);
    events.push("popstate");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state: entry.state })); });
  }

  function flushTimers() {
    act(() => { jest.runAllTimers(); });
  }

  function completeTraversal() {
    const offset = pendingTraversals.shift();
    if (offset === undefined) throw new Error("No traversal to complete");
    advance(offset);
    flushTimers();
  }

  function openPopover() {
    fireEvent.click(screen.getByTestId("notification-bell"));
    expect(screen.getByTestId("notification-popover")).toBeVisible();
  }

  function openFilterDialog() {
    openPopover();
    fireEvent.click(screen.getByText(notification.title));
    expect(screen.queryByTestId("notification-popover")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: filterDialogName })).toBeVisible();
    flushTimers();
    expect(events).toEqual(["pushState", "pushState"]);
  }

  function expectBackLeavesPage() {
    expect(window.location.pathname).toBe(screenPath);
    expect(window.history.state).toEqual(pageState);
    expect(pendingTraversals).toEqual([]);
    advance(-1);
    expect(window.location.pathname).toBe(previousPath);
    expect(pendingTraversals).toEqual([]);
  }

  it.each(["Back", "Close"])("swaps the popover for a dialog that %s closes on the same page", (control) => {
    render(<NotificationBell />);
    openFilterDialog();

    if (control === "Back") {
      advance(-1);
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    }
    flushTimers();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    completeTraversal();

    expect(events).toEqual(control === "Back"
      ? ["pushState", "pushState", "popstate", "go -1", "popstate"]
      : ["pushState", "pushState", "go -2", "popstate"]);
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expectBackLeavesPage();
  });

  it("navigates once after the popover release delivers its popstate", () => {
    const url = "/employees/123";
    mockNotification = { ...notification, data: { url } };
    render(<NotificationBell />);
    openPopover();

    fireEvent.click(screen.getByText(notification.title));
    expect(screen.queryByTestId("notification-popover")).not.toBeInTheDocument();
    flushTimers();
    expect(mockPush).not.toHaveBeenCalled();
    expect(events).toEqual(["pushState", "go -1"]);

    completeTraversal();
    expect(window.history.state).toEqual(pageState);
    expect(mockPush.mock.calls).toEqual([[url]]);
    expect(events).toEqual(["pushState", "go -1", "popstate", `push ${url}`]);
  });

  it.each(["Back", "bell", "outside tap"])("closes only the popover with %s", (control) => {
    render(<><button type="button">Outside</button><NotificationBell /></>);
    openPopover();
    flushTimers();

    if (control === "Back") {
      advance(-1);
    } else if (control === "bell") {
      fireEvent.click(screen.getByTestId("notification-bell"));
    } else {
      fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    }
    flushTimers();
    expect(screen.queryByTestId("notification-popover")).not.toBeInTheDocument();

    if (control !== "Back") completeTraversal();
    expect(events).toEqual(control === "Back" ? ["pushState", "popstate"] : ["pushState", "go -1", "popstate"]);
    expectBackLeavesPage();
  });

  it("catches outside taps at every width while the popover is open", () => {
    const outsideTapCatcher = () => document.body.querySelector(":scope > .fixed.inset-0.top-16");
    render(<NotificationBell />);
    expect(outsideTapCatcher()).not.toBeInTheDocument();
    openPopover();

    const catcher = outsideTapCatcher();
    if (!catcher) throw new Error("Expected the notification popover's outside-tap catcher");
    expect(catcher).toHaveClass("bg-black/30", "backdrop-blur-[4px]");
    expect(catcher).toHaveClass("sm:bg-transparent", "sm:backdrop-blur-none");
    expect(catcher).not.toHaveClass("sm:hidden");

    fireEvent.click(catcher);
    expect(screen.queryByTestId("notification-popover")).not.toBeInTheDocument();
    expect(outsideTapCatcher()).not.toBeInTheDocument();
    flushTimers();
    completeTraversal();
    expectBackLeavesPage();
  });

  it("expands a notification without a URL and Back still closes the popover", () => {
    mockNotification = { ...notification, data: null };
    render(<NotificationBell />);
    openPopover();

    const item = screen.getByRole("button", { name: new RegExp(notification.title) });
    fireEvent.click(item);
    expect(item).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(notification.body)).toBeVisible();

    advance(-1);
    flushTimers();
    expect(screen.queryByTestId("notification-popover")).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
    expect(events).toEqual(["pushState", "popstate"]);
    expectBackLeavesPage();
  });

  it("closes the client detail on Back and keeps the filter dialog open", () => {
    render(<NotificationBell />);
    openFilterDialog();

    fireEvent.click(screen.getByText(mockClient.name));
    const detail = screen.getByRole("dialog", { name: mockClient.name });
    expect(detail).toBeVisible();

    advance(-1);
    flushTimers();
    expect(detail).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: filterDialogName })).toBeVisible();
    expect(events).toEqual(["pushState", "pushState", "pushState", "popstate"]);
    expect(goSpy).not.toHaveBeenCalled();
  });

  it.each(["수정", "삭제"])("swaps details for %s and leaves the list open when Back closes it", (action) => {
    render(<NotificationBell />);
    openFilterDialog();

    fireEvent.click(screen.getByText(mockClient.name));
    const detail = screen.getByRole("dialog", { name: mockClient.name });
    fireEvent.click(within(detail).getByRole("button", { name: action }));
    const replacement = action === "수정"
      ? screen.getByTestId("client-edit-form")
      : screen.getByRole("dialog", { name: approvalName });
    expect(replacement).toBeInTheDocument();
    expect(detail).not.toBeInTheDocument();
    flushTimers();
    expect(events).toEqual(["pushState", "pushState", "pushState", "pushState"]);

    advance(-1);
    expect(replacement).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: filterDialogName })).toBeVisible();
    completeTraversal();
    expect(events.slice(4)).toEqual(["popstate", "go -1", "popstate"]);

    advance(-1);
    completeTraversal();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(goSpy.mock.calls).toEqual([[-1], [-1]]);
    expect(pushSpy).toHaveBeenCalledTimes(4);
    expectBackLeavesPage();
  });

  it("restores the delete approval entry while cancel is disabled", () => {
    mockDeletePending = true;
    const { rerender } = render(<NotificationBell />);
    openFilterDialog();

    fireEvent.click(screen.getByText(mockClient.name));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    const approval = screen.getByRole("dialog", { name: approvalName });
    expect(within(approval).getByRole("button", { name: "취소" })).toBeDisabled();
    flushTimers();

    advance(-1);
    expect(approval).toBeVisible();
    completeTraversal();
    expect(goSpy.mock.calls).toEqual([[1]]);
    expect(pushSpy).toHaveBeenCalledTimes(4);

    mockDeletePending = false;
    rerender(<NotificationBell />);
    advance(-1);
    expect(approval).not.toBeInTheDocument();
    completeTraversal();
    expect(goSpy.mock.calls).toEqual([[1], [-1]]);
    expect(screen.getByRole("dialog", { name: filterDialogName })).toBeVisible();
  });
});
