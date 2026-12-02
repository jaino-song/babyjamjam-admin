import { fireEvent, render, screen, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { RecentActivitiesPanel } from "./RecentActivitiesPanel";

const client: Client = {
  id: 1, name: "고객 이서연", phone: null, address: null,
  birthday: null, dueDate: null, birthDate: null, primaryEmployee: null, secondaryEmployee: null,
  type: null, duration: null, fullPrice: null, grant: null, actualPrice: null, careCenter: null,
  voucherClient: false, breastPump: true, serviceStatus: "active", bookingConfirmedAt: null,
  eDocId: null, hasSigned: false, documentStatus: null, startDate: null, endDate: null,
  badges: [
    { key: "service_status", label: "진행중", status: "active", tone: "primary", priority: 1 },
    { key: "breast_pump", label: "유축기", status: "breastPump", tone: "neutral", priority: 2 },
  ],
};
const warningTitle = "서비스 기간 밖에 기록된 회차가 있어요";
const statusPath = "desktop_dashboard_split_activities-panel_list-panel_list_item_content-status";

function renderPanel(row: Client, onSelect = jest.fn()) {
  const panel = (rowClient: Client) => (
    <RecentActivitiesPanel
      items={[{ client: rowClient, due: { group: "ending", date: "2026-12-04", businessDaysLeft: 1 } }]}
      asOf="2026-12-03"
      isLoading={false}
      isError={false}
      onRetry={jest.fn()}
      onSelect={onSelect}
    />
  );
  const { rerender } = render(panel(row));
  return (nextRow: Client) => rerender(panel(nextRow));
}

function activityRow() {
  return screen.getByRole("button", { name: /고객 이서연/ });
}

it("replaces both the status badge and overflow count without intercepting row selection", () => {
  const onSelect = jest.fn();
  const mismatchedClient = { ...client, servicePeriodMismatch: true };
  renderPanel(mismatchedClient, onSelect);

  const row = activityRow();
  const symbol = within(row).getByRole("img", { name: warningTitle });
  expect(symbol).toHaveAttribute("data-component", `${statusPath}_period-mismatch-warning`);
  expect(symbol.parentElement).toHaveAttribute("data-component", statusPath);
  expect(symbol.parentElement?.children).toHaveLength(1);
  expect(row.querySelector('[data-slot="status-badge"]')).not.toBeInTheDocument();
  expect(within(row).queryByText("+1")).not.toBeInTheDocument();
  expect(within(row).queryByText(/^\+\d+$/)).not.toBeInTheDocument();
  expect(within(row).getByText("서비스 종료 1 영업일 남음")).toBeVisible();

  fireEvent.click(symbol);
  expect(onSelect).toHaveBeenCalledWith(mismatchedClient);
});

it("renders the same real badge and overflow markup when the flag is false or absent", () => {
  const setRow = renderPanel({ ...client, servicePeriodMismatch: false });

  function expectExistingStatus() {
    const row = activityRow();
    expect(within(row).getByText("진행중")).toHaveAttribute("data-slot", "status-badge");
    expect(within(row).getByText("+1")).toHaveAttribute(
      "data-component", "desktop_dashboard_split_activities-panel_list-panel_list_item_content-status-more",
    );
    expect(within(row).queryByRole("img", { name: warningTitle })).not.toBeInTheDocument();
    return row.innerHTML;
  }

  const falseMarkup = expectExistingStatus();
  setRow(client);
  expect(expectExistingStatus()).toBe(falseMarkup);
});
