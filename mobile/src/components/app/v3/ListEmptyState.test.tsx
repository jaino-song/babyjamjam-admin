import { render, screen } from "@testing-library/react";
import { MessageCircle } from "lucide-react";

import { ListEmptyState } from "./ListEmptyState";

const name = "mobile_example_list_empty";

it("preserves the exact message-only markup", () => {
  const { container } = render(<ListEmptyState message="목록이 비었습니다" />);

  expect(container.innerHTML).toBe('<div class="text-center py-12 text-v3-text-muted text-[0.85rem]">목록이 비었습니다</div>');
});

it.each([
  ["message only", {}],
  ["icon only", { icon: MessageCircle }],
  ["hint only", { hint: "새 항목이 여기에 표시됩니다." }],
  ["icon and hint", { icon: MessageCircle, hint: "새 항목이 여기에 표시됩니다." }],
] as const)("forwards the name with %s", (_mode, props) => {
  const { container } = render(<ListEmptyState name={name} message="목록이 비었습니다" {...props} />);

  expect(container.firstElementChild).toHaveAttribute("data-component", name);
});

it("places the decorative icon before the message", () => {
  const { container } = render(<ListEmptyState message="목록이 비었습니다" icon={MessageCircle} />);
  const icon = container.querySelector('svg[aria-hidden="true"]');
  const message = screen.getByText("목록이 비었습니다");

  expect(icon).toBeInTheDocument();
  expect(icon?.nextElementSibling).toBe(message);
  expect(message).toHaveAttribute("data-slot", "message");
});

it("renders the hint in its own slot", () => {
  render(<ListEmptyState message="목록이 비었습니다" hint="새 항목이 여기에 표시됩니다." />);

  expect(screen.getByText("목록이 비었습니다")).toHaveAttribute("data-slot", "message");
  expect(screen.getByText("새 항목이 여기에 표시됩니다.")).toHaveAttribute("data-slot", "hint");
});
