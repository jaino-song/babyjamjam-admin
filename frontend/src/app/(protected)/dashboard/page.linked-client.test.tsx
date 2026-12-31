import { Suspense, use, useEffect, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";

import { useClient } from "@/hooks/useClients";
import { useDashboardDue, type DashboardDue } from "@/hooks/useDashboardStats";
import type { Client } from "@/lib/client/types";
import Dashboard from "./page";

const mockReplace = jest.fn();
let mockSearchParams = new URLSearchParams();
jest.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace: mockReplace }),
  useSearchParams: () => mockSearchParams,
  redirect: jest.fn(),
}));
// With `holdNavigations()`, the router's navigation is a transition that stays pending (as Next's
// does while it works) until `settleNavigations` runs: `router.replace` called inside the page's
// transition parks a suspended update in this gate. The search params are not touched by it: the
// tests move the URL themselves, and keep the very same params object when Next would not produce
// a new one. A suspended transition needs awaited `act` calls, so those tests use `press`/`show`.
// Without it `router.replace` is a plain mock and the transition ends with the click.
let holdNavigation: ((gate: Promise<void> | null) => void) | undefined;
let openGates: Array<() => void> = [];
function NavigationGate() {
  const [gate, setGate] = useState<Promise<void> | null>(null);
  useEffect(() => {
    holdNavigation = setGate;
    return () => {
      if (holdNavigation === setGate) holdNavigation = undefined;
    };
  }, []);
  if (gate) use(gate);
  return null;
}
const holdNavigations = () => mockReplace.mockImplementation(() => {
  holdNavigation?.(new Promise<void>((open) => openGates.push(open)));
});
const settleNavigations = () => act(async () => {
  openGates.splice(0).forEach((open) => open());
});
// The page itself, rendered as is, next to the gate.
const DashboardPage = () => (
  <>
    <Suspense fallback={null}><NavigationGate /></Suspense>
    <Dashboard />
  </>
);
jest.mock("@/hooks/useDashboardStats", () => ({ useDashboardDue: jest.fn() }));
jest.mock("@/hooks/useClients", () => ({ useClient: jest.fn() }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "test" }) }));
// The panel itself is covered by ClientDetailPanel.unresolved.test; here only what the page hands it.
jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
  ClientDetailPanel: ({ client: selected, unresolved, stableGeometry, trailing }: {
    client: Client | null;
    unresolved?: { state: string; clientId: number; onRetry: () => void; isRetrying: boolean };
    stableGeometry?: boolean;
    trailing: React.ReactNode;
  }) => (
    <div
      data-testid="detail-panel"
      data-client={selected?.name ?? ""}
      data-state={unresolved?.state ?? ""}
      data-requested-id={unresolved?.clientId ?? ""}
      data-retrying={String(unresolved?.isRetrying ?? "")}
      data-stable={String(Boolean(stableGeometry))}
    >
      {unresolved ? <button type="button" onClick={unresolved.onRetry}>다시 시도</button> : null}
      {trailing}
    </div>
  ),
}));

const base: Client = {
  id: 1, name: "목록 고객", birthday: null, dueDate: null, birthDate: null,
  address: null, phone: null, primaryEmployee: null, secondaryEmployee: null,
  type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
  startDate: null, endDate: null, careCenter: null, voucherClient: false,
  breastPump: false, serviceStatus: "active", eDocId: null, hasSigned: false,
  bookingConfirmedAt: null, documentStatus: null,
};
type DueQuery = ReturnType<typeof useDashboardDue>;
type ClientQuery = ReturnType<typeof useClient>;

function dueData(rows: Client[]): NonNullable<DueQuery["data"]> {
  const first: DashboardDue = {
    asOf: "2026-06-10", windowBusinessDays: 3,
    stats: { activeClients: rows.length, contractsNotSent: 0, contractsPendingSignature: 0, upcomingThisMonth: 0, upcomingNextMonth: 0 },
    counts: { starting: 0, ending: rows.length, total: rows.length },
    data: rows.map((row) => ({ ...row, due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 } })),
    total: rows.length, page: 1, limit: 50, totalPages: rows.length ? 1 : 0,
  };
  return { pages: [first], pageParams: [1] };
}

const refetch = jest.fn();
let lookup: Partial<Omit<ClientQuery, "data">> & { data?: Client | "" };
const PENDING: typeof lookup = { isPending: true, isLoading: true, isFetching: true, fetchStatus: "fetching" };

beforeEach(() => {
  jest.clearAllMocks();
  mockSearchParams = new URLSearchParams();
  openGates = [];
  mockReplace.mockReset();
  jest.mocked(useDashboardDue).mockImplementation(() => ({
    data: dueData([base]), isError: false, isLoading: false, isFetching: false, refetch: jest.fn(),
  }) as unknown as DueQuery);
  lookup = PENDING;
  jest.mocked(useClient).mockImplementation(() => ({ ...lookup, refetch }) as unknown as ClientQuery);
});

const panel = () => screen.getByTestId("detail-panel");
const NEUTRAL = "항목을 선택하면 상세 정보가 표시됩니다";
const MENU = { name: "고객 상세 메뉴" };
// An aria-hidden element has no accessible name, so the reserved slot is found by its data-component.
const menuSlot = () => {
  const slots = document.querySelectorAll<HTMLElement>('[data-component="desktop_dashboard_client-detail_panel_menu"]');
  expect(slots).toHaveLength(1);
  return slots[0];
};
// Unresolved: no accessible trigger or content, only an invisible, disabled, aria-hidden slot that keeps the layout.
const expectMenuVisible = () => {
  const trigger = screen.getByRole("button", MENU);
  expect(trigger).toBeEnabled();
  expect(trigger).not.toHaveAttribute("aria-hidden");
  expect(trigger).not.toHaveClass("invisible");
};
const expectMenuHidden = () => {
  expect(screen.queryByRole("button", MENU)).not.toBeInTheDocument();
  expect(screen.queryByText("고객 상세 보기")).not.toBeInTheDocument();
  const slot = menuSlot();
  expect(slot).toBeDisabled();
  expect(slot).toHaveAttribute("aria-hidden", "true");
  expect(slot).toHaveAttribute("tabindex", "-1");
  expect(slot).toHaveClass("invisible");
};

it("keeps the neutral message only when no client was requested", () => {
  render(<DashboardPage />);
  expect(screen.getByText(NEUTRAL)).toBeVisible();
  expect(screen.queryByTestId("detail-panel")).not.toBeInTheDocument();
});

it("hands one panel the requested id while the client is unknown, with the menu locked and nothing replaced", () => {
  mockSearchParams = new URLSearchParams("clientId=99");
  render(<DashboardPage />);

  expect(panel()).toHaveAttribute("data-state", "pending");
  expect(panel()).toHaveAttribute("data-requested-id", "99");
  expect(panel()).toHaveAttribute("data-client", "");
  expect(panel()).toHaveAttribute("data-stable", "true");
  expect(screen.queryByText(NEUTRAL)).not.toBeInTheDocument();
  expect(useClient).toHaveBeenCalledWith(99);
  expectMenuHidden();
  fireEvent.click(menuSlot());
  expect(screen.queryByText("고객 상세 보기")).not.toBeInTheDocument();
  expect(mockReplace).not.toHaveBeenCalled();
});

it("keeps the same panel instance from pending to resolved so the frame is not remounted", () => {
  mockSearchParams = new URLSearchParams("clientId=99");
  const { rerender } = render(<DashboardPage />);
  const pending = panel();
  const reservedSlot = menuSlot();

  lookup = { isSuccess: true, isFetching: false, fetchStatus: "idle", data: { ...base, id: 99, name: "연결 고객" } };
  rerender(<DashboardPage />);

  expect(panel()).toBe(pending);
  expect(menuSlot()).toBe(reservedSlot);
  expect(panel()).toHaveAttribute("data-client", "연결 고객");
  expect(panel()).toHaveAttribute("data-state", "");
  expectMenuVisible();
  expect(mockReplace).not.toHaveBeenCalled();
});

describe.each<readonly [string, object, string]>([
  ["403 over cached data", { isError: true, error: { response: { status: 403 } }, fetchStatus: "idle", dataUpdatedAt: 100 }, "denied"],
  ["404 over cached data", { isError: true, error: { response: { status: 404 } }, fetchStatus: "idle", dataUpdatedAt: 100 }, "missing"],
  ["empty success", { isSuccess: true, data: "", isFetching: false, fetchStatus: "idle", dataUpdatedAt: 150 }, "missing"],
])("a remembered selection does not mask a final answer: %s", (_label, answer, state) => {
  it("shows the answer instead of the remembered client, and the client again once it resolves", () => {
    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = { isSuccess: true, isFetching: false, fetchStatus: "idle", dataUpdatedAt: 100, data: { ...base, id: 99, name: "연결 고객" } };
    const { rerender } = render(<DashboardPage />);
    const kept = panel();
    expect(kept).toHaveAttribute("data-client", "연결 고객");

    // A later answer for the same link, still holding the earlier data, is final.
    lookup = { ...answer, ...(state === "missing" && "data" in answer ? {} : { data: { ...base, id: 99, name: "연결 고객" } }) } as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expect(panel()).toBe(kept);
    expect(panel()).toHaveAttribute("data-state", state);
    expect(panel()).toHaveAttribute("data-client", "");
    expectMenuHidden();
    expect(mockReplace).not.toHaveBeenCalled();

    lookup = { isSuccess: true, isFetching: false, fetchStatus: "idle", dataUpdatedAt: 200, data: { ...base, id: 99, name: "연결 고객" } };
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "연결 고객");
    expect(panel()).toHaveAttribute("data-state", "");
  });
});

it("keeps a remembered client through a transient failure of its lookup", () => {
  mockSearchParams = new URLSearchParams("clientId=99");
  lookup = { isSuccess: true, isFetching: false, fetchStatus: "idle", dataUpdatedAt: 100, data: { ...base, id: 99, name: "연결 고객" } };
  const { rerender } = render(<DashboardPage />);
  lookup = {
    isError: true, error: { response: { status: 500 } }, fetchStatus: "idle", dataUpdatedAt: 100,
    data: { ...base, id: 99, name: "연결 고객" },
  } as unknown as typeof lookup;
  rerender(<DashboardPage />);
  expect(panel()).toHaveAttribute("data-client", "연결 고객");
});

describe("a rejected link stays rejected until a fresh answer names the client", () => {
  const cached = { ...base, id: 99, name: "연결 고객" };
  const resolved = { isSuccess: true, isFetching: false, fetchStatus: "idle", dataUpdatedAt: 100, data: cached } as typeof lookup;
  const fresh = { ...resolved, dataUpdatedAt: 200 } as typeof lookup;

  it.each<readonly [string, object, string]>([
    ["403", { isError: true, error: { response: { status: 403 } }, fetchStatus: "idle", dataUpdatedAt: 100, data: cached }, "denied"],
    ["404", { isError: true, error: { response: { status: 404 } }, fetchStatus: "idle", dataUpdatedAt: 100, data: cached }, "missing"],
  ])("a later 500 or a refetch in flight after a %s does not bring the cached client back", (_label, answer, state) => {
    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = resolved;
    const { rerender } = render(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "연결 고객");

    lookup = answer as typeof lookup;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", state);

    const later = [
      { isError: true, error: { response: { status: 500 } }, fetchStatus: "idle", dataUpdatedAt: 100, data: cached },
      { isError: true, error: { response: { status: 500 } }, isFetching: true, fetchStatus: "fetching", dataUpdatedAt: 100, data: cached },
    ];
    for (const next of later) {
      lookup = next as unknown as typeof lookup;
      rerender(<DashboardPage />);
      expect(panel()).toHaveAttribute("data-state", state);
      expect(panel()).toHaveAttribute("data-client", "");
      expectMenuHidden();
    }

    lookup = fresh;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "연결 고객");
    expect(panel()).toHaveAttribute("data-state", "");
    expectMenuVisible();
  });

  it("keeps an empty answer while a background fetch runs, and until the client comes back", () => {
    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = resolved;
    const { rerender } = render(<DashboardPage />);

    lookup = { isSuccess: true, data: "", isFetching: false, fetchStatus: "idle", dataUpdatedAt: 150 };
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "missing");

    // The refetch starts while the stale cached client is still the latest success for the key.
    lookup = { isSuccess: true, data: "", isFetching: true, fetchStatus: "fetching", dataUpdatedAt: 150 };
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "missing");
    expect(panel()).toHaveAttribute("data-client", "");

    lookup = fresh;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "연결 고객");
  });

  const denied403 = { isError: true, error: { response: { status: 403 } }, fetchStatus: "idle", dataUpdatedAt: 100, data: cached };
  const failed500 = { isError: true, error: { response: { status: 500 } }, fetchStatus: "idle", dataUpdatedAt: 100, data: cached };
  const expectLocked = (state = "denied") => {
    expect(panel()).toHaveAttribute("data-state", state);
    expect(panel()).toHaveAttribute("data-client", "");
    expectMenuHidden();
  };
  const other = (id: number, patch: object) => ({ ...patch, data: { ...cached, id, name: `고객 ${id}` } }) as unknown as typeof lookup;

  it("keeps client 99 denied after another client's rejection and a later 500", () => {
    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = resolved;
    const { rerender } = render(<DashboardPage />);
    lookup = denied403 as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expectLocked();

    mockSearchParams = new URLSearchParams("clientId=7");
    lookup = other(7, { ...denied403, dataUpdatedAt: 120 });
    rerender(<DashboardPage />);
    expectLocked();

    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = failed500 as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expectLocked();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("keeps the denial through a cached success that is fetching, then a 500", () => {
    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = resolved;
    const { rerender } = render(<DashboardPage />);
    lookup = denied403 as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expectLocked();

    lookup = { ...resolved, isFetching: true, fetchStatus: "fetching" } as typeof lookup;
    rerender(<DashboardPage />);
    expectLocked();

    lookup = failed500 as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expectLocked();
  });

  it("lifts the denial only for a success newer than the one recorded", () => {
    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = resolved;
    const { rerender } = render(<DashboardPage />);
    lookup = denied403 as unknown as typeof lookup;
    rerender(<DashboardPage />);

    lookup = { ...resolved, dataUpdatedAt: 90 } as typeof lookup;
    rerender(<DashboardPage />);
    expectLocked();
    lookup = resolved;
    rerender(<DashboardPage />);
    expectLocked();

    lookup = fresh;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "연결 고객");
    expect(panel()).toHaveAttribute("data-state", "");
    expectMenuVisible();
  });

  it("restores only the client that was answered afresh and keeps the other denied", () => {
    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = resolved;
    const { rerender } = render(<DashboardPage />);
    lookup = denied403 as unknown as typeof lookup;
    rerender(<DashboardPage />);

    mockSearchParams = new URLSearchParams("clientId=7");
    lookup = other(7, { ...denied403, dataUpdatedAt: 120 });
    rerender(<DashboardPage />);
    expectLocked();

    mockSearchParams = new URLSearchParams("clientId=99");
    lookup = fresh;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "연결 고객");
    expect(panel()).toHaveAttribute("data-state", "");

    mockSearchParams = new URLSearchParams("clientId=7");
    lookup = other(7, { ...failed500, dataUpdatedAt: 120 });
    rerender(<DashboardPage />);
    expectLocked();
  });

  it("keeps looking up a denied client that the list shows again, and keeps it locked until a new answer", () => {
    mockSearchParams = new URLSearchParams("clientId=1");
    jest.mocked(useDashboardDue).mockImplementation(() => ({
      data: dueData([]), isError: false, isLoading: false, isFetching: false, refetch: jest.fn(),
    }) as unknown as DueQuery);
    lookup = { isError: true, error: { response: { status: 403 } }, fetchStatus: "idle", dataUpdatedAt: 100 } as unknown as typeof lookup;
    const { rerender } = render(<DashboardPage />);
    expectLocked();

    jest.mocked(useDashboardDue).mockImplementation(() => ({
      data: dueData([base]), isError: false, isLoading: false, isFetching: false, refetch: jest.fn(),
    }) as unknown as DueQuery);
    lookup = { isError: true, error: { response: { status: 500 } }, fetchStatus: "idle", dataUpdatedAt: 100 } as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expect(useClient).toHaveBeenLastCalledWith(1);
    expectLocked();

    lookup = { isSuccess: true, isFetching: false, fetchStatus: "idle", dataUpdatedAt: 300, data: base } as typeof lookup;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "목록 고객");
    expect(panel()).toHaveAttribute("data-state", "");
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe("clicking a client that was rejected earlier, while another client is shown", () => {
  const denied = { ...base, id: 2, name: "거절 고객" };
  const shown = { ...base, id: 3, name: "열린 고객" };
  const ok = (client: Client, dataUpdatedAt = 100) =>
    ({ isSuccess: true, isFetching: false, fetchStatus: "idle", dataUpdatedAt, data: client }) as unknown as typeof lookup;
  const deniedAnswer = { isError: true, error: { response: { status: 403 } }, fetchStatus: "idle", dataUpdatedAt: 100 } as unknown as typeof lookup;
  let answers: Record<number, typeof lookup>;

  // Opens A (denied), then B, so the page has recorded A's denial while B is on screen.
  function openBWithADenied() {
    // A is not on the loaded pages while its link is opened, and shows up in the list afterwards.
    let rows = [shown];
    // The query hands out the same pages until its rows change, as a real cache does.
    let cachedRows: Client[] | undefined;
    let cachedData: ReturnType<typeof dueData> | undefined;
    jest.mocked(useDashboardDue).mockImplementation(() => {
      if (cachedRows !== rows) {
        cachedRows = rows;
        cachedData = dueData(rows);
      }
      return { data: cachedData, isError: false, isLoading: false, isFetching: false, refetch: jest.fn() } as unknown as DueQuery;
    });
    answers = { 2: deniedAnswer, 3: ok(shown) };
    jest.mocked(useClient).mockImplementation((id: number) => ({ ...(answers[id] ?? {}), refetch }) as unknown as ClientQuery);
    mockSearchParams = new URLSearchParams("clientId=2");
    const view = render(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "denied");
    rows = [denied, shown];
    mockSearchParams = new URLSearchParams("clientId=3");
    view.rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    mockReplace.mockClear();
    return { ...view, setRows: (next: Client[]) => { rows = next; } };
  }
  const clickRow = (name: string) => fireEvent.click(screen.getByText(name).closest("button") ?? screen.getByText(name));
  // Awaited variants for navigations held by `holdNavigations()`.
  const press = (name: string) => act(async () => { clickRow(name); });
  const showUrl = (rerender: (ui: React.ReactElement) => void) => act(async () => { rerender(<DashboardPage />); });
  const expectHidden = () => {
    expect(panel()).toHaveAttribute("data-client", "");
    expectMenuHidden();
  };

  it("hides every detail and the menu at the click, before the URL moves, and keeps A out until a newer answer", () => {
    const { rerender } = openBWithADenied();

    clickRow("거절 고객");
    expect(mockReplace).toHaveBeenCalledWith("/dashboard?clientId=2", { scroll: false });
    // The search params have not changed yet: neither A nor B may be shown.
    expectHidden();
    expect(screen.queryByText("고객 상세 보기")).not.toBeInTheDocument();
    rerender(<DashboardPage />);
    expectHidden();

    // The URL commits; a cached older success for A and a refetch in flight do not bring it back.
    mockSearchParams = new URLSearchParams("clientId=2");
    answers[2] = ok(denied, 90);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "denied");
    expectHidden();
    answers[2] = { ...ok(denied, 100), isFetching: true, fetchStatus: "fetching" } as typeof lookup;
    rerender(<DashboardPage />);
    expectHidden();

    // Only a new successful answer for A shows it, even though its due row (an older copy) is listed.
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    expect(panel()).toHaveAttribute("data-state", "");
    expectMenuVisible();
  });

  it("keeps A hidden when its URL never commits, and when the answer fails", () => {
    const { rerender } = openBWithADenied();
    clickRow("거절 고객");
    for (let i = 0; i < 3; i += 1) {
      rerender(<DashboardPage />);
      expectHidden();
    }
    mockSearchParams = new URLSearchParams("clientId=2");
    answers[2] = { isError: true, error: { response: { status: 500 } }, fetchStatus: "idle", dataUpdatedAt: 100 } as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expectHidden();
  });

  it("shows an ordinary client at once when switching quickly from the rejected one, and re-selecting A hides it again", () => {
    const { rerender } = openBWithADenied();
    clickRow("거절 고객");
    expectHidden();

    clickRow("열린 고객");
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();

    clickRow("거절 고객");
    expectHidden();
    rerender(<DashboardPage />);
    expectHidden();

    // The URL is already A and A is still rejected: selecting it again changes nothing visible.
    mockSearchParams = new URLSearchParams("clientId=2");
    rerender(<DashboardPage />);
    mockReplace.mockClear();
    clickRow("거절 고객");
    expect(mockReplace).not.toHaveBeenCalled();
    expectHidden();
  });

  it("does not let a late answer for the rejected A replace a newer click on B while the URL still names A", () => {
    const { rerender } = openBWithADenied();
    mockSearchParams = new URLSearchParams("clientId=2");
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "denied");
    mockReplace.mockClear();

    clickRow("열린 고객");
    expect(mockReplace).toHaveBeenCalledWith("/dashboard?clientId=3", { scroll: false });
    // A's new success arrives before the navigation to B commits.
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    rerender(<DashboardPage />);
    // B is what the user chose last: A is not opened, however fresh its answer is.
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");

    mockSearchParams = new URLSearchParams("clientId=3");
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();
  });

  it("keeps the fresh payload when the recovered row is clicked again, and yields to a changed list row", () => {
    const { rerender, setRows } = openBWithADenied();
    clickRow("거절 고객");
    mockSearchParams = new URLSearchParams("clientId=2");
    rerender(<DashboardPage />);
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    mockReplace.mockClear();

    clickRow("거절 고객");
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    expectMenuVisible();
    expect(mockReplace).not.toHaveBeenCalled();

    // Now the list delivers a different row for A: the list answer takes over again.
    setRows([{ ...denied, name: "거절 고객 (목록 갱신)" }, shown]);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (목록 갱신)");
    expectMenuVisible();
  });

  // A is recovered with a fresher payload than its (older) list row; the list then keeps A unchanged.
  function recoverA() {
    const view = openBWithADenied();
    clickRow("거절 고객");
    mockSearchParams = new URLSearchParams("clientId=2");
    // The answer cached when the URL catches up is rejected; the new lookup's answer is what shows A.
    view.rerender(<DashboardPage />);
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    view.rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    return view;
  }

  it("keeps the fresh payload through A > B > A while the list row is unchanged", () => {
    const { rerender } = recoverA();
    clickRow("열린 고객");
    mockSearchParams = new URLSearchParams("clientId=3");
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");

    clickRow("거절 고객");
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    mockSearchParams = new URLSearchParams("clientId=2");
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    expectMenuVisible();
  });

  it("keeps the fresh payload when an unrelated list change moves A's row with equal contents", () => {
    const { rerender, setRows } = recoverA();
    setRows([{ ...shown, id: 4, name: "새 고객" }, { ...denied }, { ...shown }]);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    expectMenuVisible();

    clickRow("열린 고객");
    mockSearchParams = new URLSearchParams("clientId=3");
    rerender(<DashboardPage />);
    clickRow("거절 고객");
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
  });

  it("retires the recovered payload for good once A's list data changes, even if it changes back", () => {
    const { rerender, setRows } = recoverA();
    setRows([{ ...denied, name: "거절 고객 (목록 갱신)" }, shown]);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (목록 갱신)");

    setRows([denied, shown]);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객");
  });

  it("retires the recovered payload when an unlisted A is rejected again", () => {
    const { rerender, setRows } = openBWithADenied();
    // A is not on the loaded pages: it is reached only through its URL and looked up.
    setRows([shown]);
    mockSearchParams = new URLSearchParams("clientId=2");
    rerender(<DashboardPage />);
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");

    answers[2] = { isError: true, error: { response: { status: 404 } }, fetchStatus: "idle", dataUpdatedAt: 400 } as unknown as typeof lookup;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "missing");
    expectHidden();

    // A stale cached success does not bring the old payload back after a list change either.
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    setRows([denied, shown]);
    rerender(<DashboardPage />);
    expectHidden();
  });

  it("starts a new lookup for a rejected click once its URL is current, and rejects the answer cached at that moment", () => {
    const { rerender } = openBWithADenied();
    clickRow("거절 고객");
    expect(refetch).not.toHaveBeenCalled();

    // A's earlier success is cached, newer than the recorded rejection, when the URL catches up.
    mockSearchParams = new URLSearchParams("clientId=2");
    answers[2] = ok({ ...denied, name: "거절 고객 (캐시)" }, 500);
    rerender(<DashboardPage />);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(panel()).toHaveAttribute("data-state", "denied");
    expectHidden();

    // That cached answer stays rejected; only a settled success newer than it shows A.
    rerender(<DashboardPage />);
    expectHidden();
    answers[2] = { ...ok(denied, 500), isFetching: true, fetchStatus: "fetching" } as typeof lookup;
    rerender(<DashboardPage />);
    expectHidden();
    answers[2] = ok({ ...denied, name: "거절 고객 (새 조회)" }, 600);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (새 조회)");
    expectMenuVisible();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("looks up again when the rejected client already in the URL is clicked, even over a cached success", () => {
    const { rerender } = openBWithADenied();
    mockSearchParams = new URLSearchParams("clientId=2");
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "denied");
    expect(refetch).not.toHaveBeenCalled();
    mockReplace.mockClear();

    clickRow("거절 고객");
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    expectHidden();

    // The query settles on a success that is not newer than the rejection: still rejected, and a third click retries.
    answers[2] = ok(denied, 100);
    rerender(<DashboardPage />);
    expectHidden();
    clickRow("거절 고객");
    expect(refetch).toHaveBeenCalledTimes(2);
    expectHidden();
  });

  it("lets a later click on the client already in the URL replace a pending navigation to a rejected one", async () => {
    const { rerender } = openBWithADenied();
    holdNavigations();
    await press("거절 고객");
    expect(mockReplace).toHaveBeenLastCalledWith("/dashboard?clientId=2", { scroll: false });
    mockReplace.mockClear();

    await press("열린 고객");
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/dashboard?clientId=3", { scroll: false });
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();

    // The earlier navigation still shows up once, with a fresh answer for A, before the URL returns
    // to B; the navigation is still pending.
    mockSearchParams = new URLSearchParams("clientId=2");
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    await showUrl(rerender);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();
    await showUrl(rerender);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expect(refetch).not.toHaveBeenCalled();

    mockSearchParams = new URLSearchParams("clientId=3");
    await showUrl(rerender);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();

    // The navigation settles: the earlier click is over, and a later link to A is independent.
    await settleNavigations();
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    answers[2] = deniedAnswer;
    mockSearchParams = new URLSearchParams("clientId=2");
    await showUrl(rerender);
    expectHidden();
    answers[2] = ok({ ...denied, name: "거절 고객 (새 조회)" }, 400);
    await showUrl(rerender);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (새 조회)");
    expectMenuVisible();
  });

  it("does not open A from a request that was already running when A was clicked again", () => {
    const { rerender } = openBWithADenied();
    mockSearchParams = new URLSearchParams("clientId=2");
    answers[2] = { ...deniedAnswer, isFetching: true, fetchStatus: "fetching" } as typeof lookup;
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-state", "denied");

    // The click's refetch joins the request that is running (it has no data to cancel).
    clickRow("거절 고객");
    expect(refetch).toHaveBeenCalledTimes(1);
    expectHidden();

    // That request answers: it did not start from the click, so it does not open A, and a new one starts.
    answers[2] = ok({ ...denied, name: "거절 고객 (진행 중이던 조회)" }, 300);
    rerender(<DashboardPage />);
    expectHidden();
    expect(refetch).toHaveBeenCalledTimes(2);
    rerender(<DashboardPage />);
    expectHidden();
    expect(refetch).toHaveBeenCalledTimes(2);

    answers[2] = ok({ ...denied, name: "거절 고객 (새 조회)" }, 400);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (새 조회)");
    expectMenuVisible();
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  describe("with a second ordinary client", () => {
    const other = { ...base, id: 4, name: "다른 고객" };
    function openWithOther() {
      const view = openBWithADenied();
      view.setRows([denied, shown, other]);
      answers[4] = ok(other);
      view.rerender(<DashboardPage />);
      return view;
    }

    it("keeps the rejected A hidden when an earlier click's URL lands before A's", () => {
      const { rerender } = openWithOther();
      clickRow("다른 고객");
      expect(panel()).toHaveAttribute("data-client", "다른 고객");
      clickRow("거절 고객");
      expectHidden();

      mockSearchParams = new URLSearchParams("clientId=4");
      rerender(<DashboardPage />);
      expectHidden();
      rerender(<DashboardPage />);
      expectHidden();

      mockSearchParams = new URLSearchParams("clientId=2");
      answers[2] = ok(denied, 90);
      rerender(<DashboardPage />);
      expectHidden();
    });

    it("keeps the last ordinary click shown while the rejected A's URL passes through", () => {
      const { rerender } = openWithOther();
      clickRow("거절 고객");
      clickRow("다른 고객");
      expect(panel()).toHaveAttribute("data-client", "다른 고객");

      mockSearchParams = new URLSearchParams("clientId=2");
      rerender(<DashboardPage />);
      expect(panel()).toHaveAttribute("data-client", "다른 고객");
      expectMenuVisible();

      mockSearchParams = new URLSearchParams("clientId=4");
      rerender(<DashboardPage />);
      expect(panel()).toHaveAttribute("data-client", "다른 고객");
      expectMenuVisible();
    });

    it.each([[true], [false]])("follows a later independent link once a superseding choice is settled (A's URL lands: %s)", async (lands) => {
      const { rerender } = openWithOther();
      holdNavigations();
      await press("거절 고객");
      await press("열린 고객");
      if (lands) {
        mockSearchParams = new URLSearchParams("clientId=2");
        await showUrl(rerender);
        expect(panel()).toHaveAttribute("data-client", "열린 고객");
        mockSearchParams = new URLSearchParams("clientId=3");
      }
      // When A's URL never lands, the URL keeps its very same search params object.
      await showUrl(rerender);
      expect(panel()).toHaveAttribute("data-client", "열린 고객");
      await settleNavigations();
      expect(panel()).toHaveAttribute("data-client", "열린 고객");

      // A link opened from elsewhere is not the held choice.
      mockSearchParams = new URLSearchParams("clientId=4");
      await showUrl(rerender);
      expect(panel()).toHaveAttribute("data-client", "다른 고객");
      expectMenuVisible();
    });
  });

  it.each([[true], [false]])("follows a later independent link to the superseded rejected A after B committed (A's URL lands: %s)", async (lands) => {
    const { rerender } = openBWithADenied();
    holdNavigations();
    // A is clicked, then B replaces it before A's URL lands.
    await press("거절 고객");
    await press("열린 고객");
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    if (lands) {
      mockSearchParams = new URLSearchParams("clientId=2");
      await showUrl(rerender);
      expect(panel()).toHaveAttribute("data-client", "열린 고객");
      expectMenuVisible();
      // B commits through new search params; the navigation has not settled yet.
      mockSearchParams = new URLSearchParams("clientId=3");
    }
    // When A's URL never lands, the URL keeps its very same B search params object throughout.
    await showUrl(rerender);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();

    // The navigation settles with B in the URL.
    await settleNavigations();
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();

    // A notification link to A: B is not held, A shows only once its lookup succeeds.
    mockSearchParams = new URLSearchParams("clientId=2");
    await showUrl(rerender);
    expectHidden();
    answers[2] = ok({ ...denied, name: "거절 고객 (최신)" }, 300);
    await showUrl(rerender);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (최신)");
    expect(panel()).toHaveAttribute("data-state", "");
    expectMenuVisible();
  });

  it("does not let the recovered payload mask a newer lookup answer when A has no list row", () => {
    const { rerender, setRows } = openBWithADenied();
    setRows([shown]);
    mockSearchParams = new URLSearchParams("clientId=2");
    rerender(<DashboardPage />);
    answers[2] = ok({ ...denied, name: "거절 고객 (복구)" }, 300);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (복구)");

    answers[2] = ok({ ...denied, name: "거절 고객 (더 최신)" }, 400);
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "거절 고객 (더 최신)");
    expectMenuVisible();
  });

  it("keeps selecting a client that was never rejected exactly as before", () => {
    const { rerender } = openBWithADenied();
    clickRow("열린 고객");
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    rerender(<DashboardPage />);
    expect(panel()).toHaveAttribute("data-client", "열린 고객");
    expectMenuVisible();
  });
});

it("never shows the previously selected client while another link is pending", () => {
  mockSearchParams = new URLSearchParams("clientId=1");
  const { rerender } = render(<DashboardPage />);
  expect(panel()).toHaveAttribute("data-client", "목록 고객");

  mockSearchParams = new URLSearchParams("clientId=99");
  lookup = PENDING;
  rerender(<DashboardPage />);
  expect(panel()).toHaveAttribute("data-client", "");
  expect(panel()).toHaveAttribute("data-state", "pending");

  // Cached data for a different identity is never adopted either.
  lookup = { isSuccess: true, isFetching: false, fetchStatus: "idle", data: { ...base, id: 5, name: "다른 고객" } };
  rerender(<DashboardPage />);
  expect(panel()).toHaveAttribute("data-client", "");
  expect(mockReplace).not.toHaveBeenCalled();
});

describe.each<readonly [string, object, string]>([
  ["403", { isError: true, error: { response: { status: 403 } }, fetchStatus: "idle" }, "denied"],
  ["404", { isError: true, error: { response: { status: 404 } }, fetchStatus: "idle" }, "missing"],
  ["empty success", { isSuccess: true, data: "", fetchStatus: "idle" }, "missing"],
  ["500", { isError: true, error: { response: { status: 500 } }, fetchStatus: "idle" }, "error"],
])("answer: %s", (_label, result, state) => {
  it("hands the answer to the kept panel and retains the link", () => {
    mockSearchParams = new URLSearchParams("clientId=99&view=all");
    lookup = result as unknown as typeof lookup;
    render(<DashboardPage />);

    expect(panel()).toHaveAttribute("data-state", state);
    expect(panel()).toHaveAttribute("data-client", "");
    expect(screen.queryByText(NEUTRAL)).not.toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

it("retries the lookup once and reports its progress", () => {
  mockSearchParams = new URLSearchParams("clientId=99");
  lookup = ({ isError: true, error: { response: { status: 500 } }, isFetching: false, fetchStatus: "idle" }) as unknown as typeof lookup;
  const { rerender } = render(<DashboardPage />);
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  expect(refetch).toHaveBeenCalledTimes(1);

  lookup = ({ isError: true, error: { response: { status: 500 } }, isFetching: true, fetchStatus: "fetching" }) as unknown as typeof lookup;
  rerender(<DashboardPage />);
  expect(panel()).toHaveAttribute("data-retrying", "true");
});

it("still drops a link that cannot name a client", () => {
  mockSearchParams = new URLSearchParams("clientId=abc");
  render(<DashboardPage />);
  act(() => undefined);
  expect(mockReplace).toHaveBeenCalledWith("/dashboard", { scroll: false });
  expect(screen.getByText(NEUTRAL)).toBeVisible();
});
