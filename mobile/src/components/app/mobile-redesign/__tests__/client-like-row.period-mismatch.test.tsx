import { fireEvent, render, screen } from "@testing-library/react";

import type { ListRow } from "../mockup-data";
import { ClientLikeRow } from "../primitives";

const warningTitle = "서비스 기간 밖에 기록된 회차가 있어요";
const rowPath = "mobile_dashboard_page_content_list-card_body_section-1_row-2";
const row: ListRow = {
  name: "QA 고객",
  initial: "Q",
  meta: "유형 미정 · 제공인력 미배정",
  badge: "진행중",
  badgeTone: "primary",
  badges: [
    { label: "진행중", tone: "primary" },
    { label: "유축기", tone: "muted" },
  ],
};

it("replaces the primary badge and +N with a row-owned indicator without changing row interaction", () => {
  const onClick = jest.fn();
  render(<ClientLikeRow data-component={rowPath} row={{ ...row, periodMismatch: true, onClick }} />);

  expect(screen.getByRole("img", { name: warningTitle })).toHaveAttribute(
    "data-component",
    "mobile_dashboard_page_content_list-card_body_section-1_row-2_period-mismatch-warning",
  );
  expect(screen.queryByText("진행중")).not.toBeInTheDocument();
  expect(screen.queryByText("+1")).not.toBeInTheDocument();
  expect(screen.getByText("유형 미정 · 제공인력 미배정")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /QA 고객/ }));
  expect(onClick).toHaveBeenCalledTimes(1);
});

it("renders identical badge markup for false and for a missing field", () => {
  const view = render(<ClientLikeRow data-component={rowPath} row={{ ...row, periodMismatch: false }} />);

  function expectBadges() {
    expect(screen.getByText("진행중")).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: warningTitle })).not.toBeInTheDocument();
    return view.container.firstElementChild?.innerHTML;
  }

  const falseMarkup = expectBadges();
  view.rerender(<ClientLikeRow data-component={rowPath} row={row} />);
  expect(expectBadges()).toBe(falseMarkup);
});
