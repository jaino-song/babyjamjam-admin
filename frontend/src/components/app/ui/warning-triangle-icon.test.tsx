import { render, screen } from "@testing-library/react";

import { WarningTriangleIcon } from "./warning-triangle-icon";

const label = "제공기록지가 완료되지 않았습니다";

it("renders a named, non-interactive warning triangle without a badge background", () => {
  const dataComponent = "desktop_clients_list_status_record-overdue-warning";
  render(<WarningTriangleIcon data-component={dataComponent} label={label} />);

  const symbol = screen.getByRole("img", { name: label });
  expect(symbol).toHaveAttribute("data-component", dataComponent);
  expect(symbol).toHaveAttribute("data-slot", "warning-triangle-icon");
  expect(symbol).toHaveAttribute("data-source-component", "WarningTriangleIcon");
  expect(symbol).toHaveAttribute("title", label);
  expect(symbol).toHaveClass("text-v3-orange");
  expect(symbol).not.toHaveClass("bg-status-warning");
  expect(symbol).not.toHaveClass("rounded-full");

  const triangle = symbol.querySelector("svg.lucide-triangle-alert");
  expect(triangle).toHaveAttribute("aria-hidden", "true");
  expect(triangle).toHaveAttribute("stroke-width", "2.25");
  expect(triangle).toHaveClass("size-[calc(20px*var(--glint-ui-scale,1))]");
  expect(symbol).not.toHaveAttribute("tabindex");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});

it("omits component metadata when no data-component is provided", () => {
  render(<WarningTriangleIcon label={label} />);

  expect(screen.getByRole("img", { name: label })).not.toHaveAttribute("data-component");
});
