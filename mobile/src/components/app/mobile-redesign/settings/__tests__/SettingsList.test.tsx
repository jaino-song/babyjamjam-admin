import type { ComponentProps } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Building2, Repeat2, ShieldCheck } from "lucide-react";

import { SettingsList } from "../SettingsList";
import type { SettingsListItem } from "../settings-items";

const ITEMS: SettingsListItem[] = [
  {
    id: "current-tenant",
    title: "메시지 발송 기능 신청",
    subtitle: "신청 상태를 확인합니다.",
    statusLabel: "접수됨",
    icon: Building2,
    kind: "tenant-application",
    active: true,
    requiresApproval: true,
  },
  {
    id: "approval-policy",
    title: "승인 필요 정책",
    subtitle: "발송 승인 후 동작합니다.",
    statusLabel: "활성",
    icon: ShieldCheck,
    kind: "automation-policy",
    active: true,
    requiresApproval: true,
  },
  {
    id: "always-policy",
    title: "항상 활성 정책",
    subtitle: "발송 승인과 관계없이 동작합니다.",
    statusLabel: "활성",
    icon: Repeat2,
    kind: "client-registration-policy",
    active: true,
    requiresApproval: false,
  },
];

const DEFAULT_PROPS: ComponentProps<typeof SettingsList> = {
  "data-component": "mobile_messages_settings_list",
  items: ITEMS,
  selectedId: null,
  onSelect: jest.fn(),
  onToggle: jest.fn(),
  isLoading: false,
};

function renderList(overrides: Partial<ComponentProps<typeof SettingsList>> = {}) {
  const props = { ...DEFAULT_PROPS, ...overrides };
  return {
    ...render(<SettingsList {...props} />),
    props,
  };
}

describe("SettingsList", () => {
  it("shows the item count and every item title", () => {
    renderList();

    expect(screen.getByText("3개")).toBeInTheDocument();
    for (const item of ITEMS) {
      expect(screen.getByText(item.title)).toBeInTheDocument();
    }
  });

  it("shows a tenant status pill and interactive policy switches", () => {
    const { rerender, props } = renderList();

    expect(screen.getByText("접수됨")).toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: "메시지 발송 기능 신청 활성화" }),
    ).not.toBeInTheDocument();

    const approvalSwitch = screen.getByRole("switch", { name: "승인 필요 정책 활성화" });
    const alwaysSwitch = screen.getByRole("switch", { name: "항상 활성 정책 활성화" });

    expect(approvalSwitch).toBeChecked();
    expect(alwaysSwitch).toBeChecked();
    expect(approvalSwitch).toBeEnabled();
    expect(alwaysSwitch).toBeEnabled();

    rerender(<SettingsList {...props} />);

    expect(screen.getByRole("switch", { name: "승인 필요 정책 활성화" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "항상 활성 정책 활성화" })).toBeChecked();
  });

  it("toggles an item without selecting its detail row", () => {
    const onSelect = jest.fn();
    const onToggle = jest.fn();
    renderList({ onSelect, onToggle });

    fireEvent.click(screen.getByRole("switch", { name: "승인 필요 정책 활성화" }));

    expect(onToggle).toHaveBeenCalledWith("approval-policy", false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("shows skeleton rows for unknown policies and retains known settings through loading", () => {
    const items = [{ ...ITEMS[2], statusPending: true }];
    const { container, props, rerender } = renderList({ items, isLoading: true, policiesPending: true });

    const skeletonRows = container.querySelectorAll(
      '[data-source-component="SettingsRowsSkeleton"]',
    );
    expect(skeletonRows).toHaveLength(5);
    expect(screen.queryByText(ITEMS[0].title)).not.toBeInTheDocument();
    expect(screen.queryByText("1개")).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "항상 활성 정책 설정을 불러오는 중" })).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    const knownRow = screen.getByRole("button", { name: "항상 활성 정책 설정" });

    rerender(<SettingsList {...props} items={ITEMS} isLoading={false} policiesPending={false} />);
    expect(screen.getByRole("button", { name: "항상 활성 정책 설정" })).toBe(knownRow);
    expect(screen.getByRole("switch", { name: "항상 활성 정책 활성화" })).toBeChecked();
    expect(screen.getByText("3개")).toBeVisible();
  });

  it("uses the same trailing control slot for the placeholder and disabled switch", () => {
    const item = { ...ITEMS[2], disabled: true };
    const { props, rerender } = renderList({ items: [{ ...item, statusPending: true }] });
    const placeholder = screen.getByRole("status", { name: "항상 활성 정책 설정을 불러오는 중" });
    const control = placeholder.closest('[data-slot="settings-row-trailing-control"]');
    const controlBase = "mobile_messages_settings_list_item-always-policy_trailing_control";
    expect(control).toHaveAttribute("data-component", controlBase);
    expect(placeholder).toHaveAttribute("data-component", `${controlBase}_switch-loading`);

    rerender(<SettingsList {...props} items={[item]} />);

    const toggle = within(control as HTMLElement).getByRole("switch", { name: "항상 활성 정책 활성화" });
    expect(toggle).toHaveAttribute("data-component", `${controlBase}_switch`);
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it("shows a policies error and retries on request", () => {
    const onRetryPolicies = jest.fn();
    renderList({ policiesError: true, onRetryPolicies });

    expect(
      screen.getByText("자동 전송 정책을 불러오지 못했습니다"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "재시도" }));

    expect(onRetryPolicies).toHaveBeenCalledTimes(1);
  });

  it("selects an item when its row is clicked", () => {
    const onSelect = jest.fn();
    renderList({ onSelect });

    const row = screen.getByRole("button", { name: /승인 필요 정책/ });
    expect(row).not.toHaveAttribute("aria-pressed");
    fireEvent.click(row);

    expect(onSelect).toHaveBeenCalledWith("approval-policy");
  });
});
