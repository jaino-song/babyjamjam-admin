import { render, screen } from "@testing-library/react";

import { PeriodMismatchIndicator } from "./period-mismatch-indicator";

it("renders a named, non-interactive warning symbol with a decorative triangle", () => {
  const dataComponent = "desktop_clients_list_status_period-mismatch-warning";
  render(<PeriodMismatchIndicator data-component={dataComponent} />);

  const symbol = screen.getByRole("img", { name: "서비스 기간 밖에 기록된 회차가 있어요" });
  expect(symbol).toHaveAttribute("data-component", dataComponent);
  expect(symbol).toHaveAttribute("data-slot", "period-mismatch-warning");
  expect(symbol).toHaveAttribute("data-source-component", "PeriodMismatchIndicator");
  expect(symbol).toHaveClass("bg-status-warning", "text-status-warning-fg");
  const icon = symbol.querySelector("svg.lucide-triangle-alert");
  expect(icon).toHaveAttribute("aria-hidden", "true");
  expect(icon).toHaveAttribute("stroke-width", "2.2");
  expect(symbol).not.toHaveAttribute("tabindex");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});
