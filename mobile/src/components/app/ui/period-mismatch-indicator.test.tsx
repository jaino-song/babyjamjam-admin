import { render, screen } from "@testing-library/react";

import { PeriodMismatchIndicator } from "./period-mismatch-indicator";

it("announces the warning as a non-interactive image with a decorative triangle", () => {
  render(<PeriodMismatchIndicator data-component="mobile_clients_list_row_period-mismatch-warning" />);

  const warning = screen.getByRole("img", { name: "서비스 기간 밖에 기록된 회차가 있어요" });
  expect(warning).toHaveAttribute("data-component", "mobile_clients_list_row_period-mismatch-warning");
  expect(warning).toHaveAttribute("data-slot", "period-mismatch-warning");
  expect(warning).toHaveAttribute("data-source-component", "PeriodMismatchIndicator");
  expect(warning).toHaveClass("bg-status-warning", "text-status-warning-fg", "h-[26px]", "w-[26px]");
  const triangle = warning.querySelector("svg.lucide-triangle-alert");
  expect(triangle).toHaveAttribute("aria-hidden", "true");
  expect(triangle).toHaveAttribute("stroke-width", "2.2");
  expect(triangle).toHaveClass("h-[15px]", "w-[15px]");
  expect(warning).not.toHaveAttribute("tabindex");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});
