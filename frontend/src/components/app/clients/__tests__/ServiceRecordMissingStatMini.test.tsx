import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ServiceRecordMissingStatMini } from "../ServiceRecordMissingStatMini";
import type { ServiceRecordMissingClients } from "@/features/clients/types/service-record-missing";

let mockData: ServiceRecordMissingClients | undefined;
let mockError: Error | null;
let mockFetchStatus: "idle" | "fetching" | "paused";
const mockRefetch = jest.fn();
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useServiceRecordMissingClients: () => ({
    data: mockData,
    error: mockError,
    fetchStatus: mockFetchStatus,
    isFetching: mockFetchStatus === "fetching",
    isLoading: mockData === undefined && mockError === null && mockFetchStatus === "fetching",
    refetch: mockRefetch,
  }),
}));

const items = [
  { clientId: 42, clientName: "두번째 고객", primaryEmployeeName: "김관리", unwrittenThroughSessionIndex: 3 },
  { clientId: 21, clientName: "첫번째 고객", primaryEmployeeName: "박관리", unwrittenThroughSessionIndex: 2 },
];
const trigger = () => screen.getByLabelText("제공기록지 미작성 고객 보기");
const row = () => screen.getByRole("button", { name: "두번째 고객 제공기록지 보기" });

beforeEach(() => {
  mockData = { count: 2, items };
  mockError = null;
  mockFetchStatus = "idle";
  mockRefetch.mockReset();
});

it("keeps the same card, icon and label through pending, zero and a late nonzero count", () => {
  mockData = undefined;
  mockFetchStatus = "fetching";
  const cardView = <ServiceRecordMissingStatMini name="desktop_clients_page" density="responsive-square" onSelectClient={() => true} />;
  const { rerender } = render(cardView);
  const card = trigger();
  expect(card).toHaveAttribute("aria-busy", "true");
  const icon = card.querySelector<SVGSVGElement>('[data-slot="stat-mini-icon"] svg');
  const label = within(card).getByText("기록지 미작성");
  expect(icon).toBeInTheDocument();
  expect(card).toBeDisabled();

  mockData = { count: 0, items: [] };
  mockFetchStatus = "idle";
  rerender(<ServiceRecordMissingStatMini name="desktop_clients_page" density="responsive-square" onSelectClient={() => true} />);
  expect(trigger()).toBe(card);
  expect(card).toHaveTextContent("0명");
  expect(card).toBeDisabled();

  mockData = { count: 2, items };
  rerender(<ServiceRecordMissingStatMini name="desktop_clients_page" density="responsive-square" onSelectClient={() => true} />);
  expect(trigger()).toBe(card);
  expect(card).toContainElement(icon);
  expect(card).toContainElement(label);
  expect(card).toHaveTextContent("2명기록지 미작성");
  expect(card).toBeEnabled();
});

it("shows a disabled, nonbusy dash when the branch query is idle without data", () => {
  mockData = undefined;
  render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  const card = trigger();

  expect(card).toBeDisabled();
  expect(card).not.toHaveAttribute("aria-busy");
  expect(card).toHaveTextContent("—");
  expect(within(card).getByText("기록지 미작성")).toBeVisible();
  expect(card.querySelector('[data-slot="stat-mini-icon"] svg')).toBeInTheDocument();
});

it.each([
  ["online", "empty"],
  ["online", "rows"],
  ["online", "error"],
  ["offline", "empty"],
  ["offline", "rows"],
  ["offline", "error"],
] as const)("keeps the dialog through an %s uncached retry that ends with %s", (connection, outcome) => {
  mockData = undefined;
  mockError = new Error("failed");
  const props = { name: "desktop_clients_page", onSelectClient: () => true };
  const { rerender } = render(<ServiceRecordMissingStatMini {...props} />);
  const card = trigger();

  expect(card).toHaveTextContent("—");
  expect(card).not.toHaveTextContent("0명");
  fireEvent.click(card);
  const dialog = screen.getByRole("dialog", { name: "제공기록지 미작성" });
  const close = within(dialog).getByRole("button", { name: "제공기록지 미작성 닫기" });
  const alert = within(dialog).getByRole("alert");
  const body = alert.closest<HTMLDivElement>('[data-slot="service-record-missing-modal-body"]');
  expect(alert).toHaveTextContent("제공기록지 미작성 고객을 불러오지 못했습니다.");
  fireEvent.click(within(dialog).getByRole("button", { name: "다시 시도" }));
  expect(mockRefetch).toHaveBeenCalledTimes(1);

  mockError = null;
  const fetchStatuses = connection === "offline" ? ["paused", "fetching"] as const : ["fetching"] as const;
  const loadingStates = fetchStatuses.map(fetchStatus => {
    mockFetchStatus = fetchStatus;
    rerender(<ServiceRecordMissingStatMini {...props} />);

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(trigger()).toBe(card);
    expect(card).toHaveAttribute("aria-expanded", "true");
    expect(card).toHaveAttribute("aria-busy", "true");
    const loading = within(dialog).getByRole("status", { name: "불러오는 중" });
    expect(loading.parentElement).toBe(body);
    expect(loading).toHaveAttribute("data-source-component", "LoadingState");
    expect(loading).toHaveAttribute("data-component", "desktop_clients_page_stats_service-record-missing_modal_body_loading");
    expect(close).toBeVisible();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("미작성 중인 서비스가 없습니다.")).not.toBeInTheDocument();
    return loading;
  });
  expect(loadingStates.at(-1)).toBe(loadingStates[0]);

  mockFetchStatus = "idle";
  mockError = outcome === "error" ? new Error("retry failed") : null;
  mockData = outcome === "error" ? undefined : outcome === "empty" ? { count: 0, items: [] } : { count: 2, items };
  rerender(<ServiceRecordMissingStatMini {...props} />);

  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(dialog).toContainElement(body);
  expect(close).toBeVisible();
  expect(loadingStates[0]).not.toBeInTheDocument();
  expect(card).not.toHaveAttribute("aria-busy");
  if (outcome === "error") {
    expect(card).toHaveTextContent("—");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("제공기록지 미작성 고객을 불러오지 못했습니다.");
    expect(within(dialog).getByRole("button", { name: "다시 시도" })).toBeEnabled();
  } else if (outcome === "empty") {
    expect(card).toHaveTextContent("0명");
    expect(within(dialog).getByText("미작성 중인 서비스가 없습니다.")).toBeInTheDocument();
  } else {
    expect(card).toHaveTextContent("2명");
    expect(row()).toBeInTheDocument();
  }
});

it("opens the named modal, preserves order and exact copy, collapses and expands", () => {
  render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  expect(trigger()).toHaveAttribute("aria-haspopup", "dialog");
  fireEvent.click(trigger());
  const dialog = screen.getByRole("dialog", { name: "제공기록지 미작성" });
  expect(trigger()).toHaveAttribute("aria-expanded", "true");
  const toggle = within(dialog).getByRole("button", { name: "미작성 중인 서비스 2명" });
  expect(toggle).toHaveTextContent("미작성 중인 서비스2명");
  const rows = within(dialog).getAllByRole("button", { name: /고객 제공기록지 보기/ });
  expect(rows.map(el => el.getAttribute("aria-label"))).toEqual(items.map(item => `${item.clientName} 제공기록지 보기`));
  expect(rows[0]).toHaveTextContent("김관리 관리사 · 3회차 미작성");
  expect(rows[1]).toHaveTextContent("박관리 관리사 · 2회차 미작성");
  expect(within(dialog).getAllByText("미작성")).toHaveLength(2);
  expect(dialog.querySelector("section > p, section > h3 + p")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(within(dialog).queryByRole("button", { name: /두번째 고객 제공기록지 보기/ })).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(row()).toBeInTheDocument();
});

it("identifies a named twin in the missing list and selects the matching case", () => {
  const onSelectClient = jest.fn(() => true);
  mockData = { count: 1, items: [{ ...items[0], caseId: "second-case", babyCount: 2, rank: 2, babyName: " 이애기 " }] };
  render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={onSelectClient} />);

  fireEvent.click(trigger());
  const twin = screen.getByRole("button", { name: "두번째 고객 · 둘째(이애기) 제공기록지 보기" });
  expect(twin).toHaveTextContent("둘째(이애기)");
  fireEvent.click(twin);
  expect(onSelectClient).toHaveBeenCalledWith(42, "second-case");
});

it.each(["Escape", "close"])("closes with %s", async method => {
  render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  fireEvent.click(trigger());
  if (method === "Escape") fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", code: "Escape" });
  else fireEvent.click(screen.getByRole("button", { name: "제공기록지 미작성 닫기" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(trigger()).toHaveAttribute("aria-expanded", "false");
});

it.each([true, false])("closes only when selection accepts the client: %s", accepted => {
  const onSelectClient = jest.fn(() => accepted);
  render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={onSelectClient} />);
  fireEvent.click(trigger());
  fireEvent.click(row());
  expect(onSelectClient).toHaveBeenCalledWith(42);
  expect(Boolean(screen.queryByRole("dialog"))).toBe(!accepted);
});

it.each([0, 2])("closes on a data reset and stays closed when new data has count %s", count => {
  const { rerender } = render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  fireEvent.click(trigger());
  expect(screen.getByRole("dialog", { name: "제공기록지 미작성" })).toBeInTheDocument();

  mockData = undefined;
  rerender(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger()).toBeDisabled();

  mockData = { count, items: count === 0 ? [] : items };
  rerender(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger()).toHaveAttribute("aria-expanded", "false");
  if (count === 0) expect(trigger()).toBeDisabled();
  else expect(trigger()).toBeEnabled();
});

it("keeps the mounted trigger and modal on refetch error, shows retry, and recovers", () => {
  const { rerender } = render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  const card = trigger();
  fireEvent.click(card);
  mockError = new Error("refetch failed");
  rerender(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  expect(trigger()).toBe(card);
  expect(trigger()).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("dialog", { name: "제공기록지 미작성" })).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("제공기록지 미작성 고객을 불러오지 못했습니다.");
  expect(screen.queryByText("미작성 중인 서비스가 없습니다.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  mockError = null;
  rerender(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(row()).toBeInTheDocument();
});

it("keeps the trigger at zero after the modal closes", () => {
  const { rerender } = render(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  const card = trigger();
  fireEvent.click(card);
  mockData = { count: 0, items: [] };
  rerender(<ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={() => true} />);
  expect(trigger()).toBe(card);
  expect(trigger()).toHaveTextContent("0명");
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "미작성 중인 서비스 0명" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "제공기록지 미작성 닫기" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger()).toBe(card);
  expect(card).toBeDisabled();
});
