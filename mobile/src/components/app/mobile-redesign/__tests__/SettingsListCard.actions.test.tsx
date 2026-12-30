import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { Bell } from "lucide-react";

import { SettingsCountSlot, SettingsListCard, SettingsListItem, SettingsListRowsSkeleton, SettingsSwitchSkeleton } from "../settings/SettingsListCard";

const css = readFileSync(path.join(__dirname, "../settings/SettingsListCard.module.css"), "utf8");

it("gives the labeled count a compact minimum and room to expand for longer content", () => {
  const labeledCount = css.match(/\.labeledCount\s*\{[^}]*}/)?.[0];

  expect(labeledCount).toMatch(/min-inline-size:\s*calc\(4ch\s*\+/);
  expect(labeledCount).toMatch(/(?:^|\n)\s*inline-size:\s*max-content;/);
});

it("reserves two title lines and four detail lines in loading and settled automation rules", () => {
  const automationRule = css.match(/\.automationRule\s*\{[^}]*}/)?.[0];
  const rowLayout = css.match(/\.settingsRowLayout\s*\{[^}]*}/)?.[0];
  const base = "mobile_messages_automation_list";
  const timing = "서비스 시작 후 첫 평일 오전 9시 · 카카오 알림톡";
  const { container, rerender } = render(
    <SettingsListRowsSkeleton data-component={`${base}_items_loading`} rowCount={1} layout="automation-rule" />,
  );

  expect(container.querySelector('[data-slot="settings-row-layout"]')).toHaveClass("automationRule", "settingsRowLayout");
  rerender(<SettingsListItem data-component={`${base}_item-1`} icon={Bell} title="서비스 시작 알림" subtitle={timing} layout="automation-rule" />);

  const row = container.querySelector('[data-slot="settings-row-layout"]');
  expect(row).toHaveClass("automationRule", "settingsRowLayout");
  expect(screen.getByText(timing)).toHaveClass("[overflow-wrap:anywhere]");
  expect(screen.getByText(timing)).toBeVisible();
  expect(automationRule).toContain("--settings-row-min-block-size: calc((2 * 1.1rem + 4 * 0.95rem + 19px)");
  expect(automationRule).not.toMatch(/(?:^|\n)\s*(?:height|block-size|max-height|max-block-size|overflow):/);
  expect(rowLayout).toContain("gap: max(12px,");
});

it("reserves the labeled-count header action column across permission and data loading", () => {
  const onAction = jest.fn();
  const props = {
    "data-component": "mobile_messages_automation_list",
    title: "자동 전송",
    countLabel: "규칙",
    subtitle: "메시지 자동 전송 규칙을 정할 수 있어요",
    children: "내용",
  };
  const { container, rerender } = render(<SettingsListCard {...props} count="—" automationSettings="loading" />);
  const header = container.querySelector('[data-slot="labeled-count-header"]');
  const titleRow = container.querySelector(`[data-component="${props["data-component"]}_header_title-row"]`);
  const subtitle = screen.getByText(props.subtitle);
  const headerStyles = css.match(/\.labeledCountHeader\s*\{[^}]*}/)?.[0];

  expect(header).toHaveAttribute("data-component", `${props["data-component"]}_header`);
  expect(header).toHaveClass("labeledCountHeader", "gap-[calc(12px*var(--glint-ui-scale,1))]");
  expect(headerStyles).toContain("display: grid;");
  expect(headerStyles).toContain("grid-template-columns: minmax(0, 1fr) calc(72px * var(--glint-ui-scale, 1));");
  expect(header?.querySelector("button")).toBeNull();

  rerender(<SettingsListCard {...props} count="—" automationSettings="loading" actionLabel="+ 규칙" onAction={onAction} actionDisabled />);
  expect(screen.getByRole("button", { name: "+ 규칙" })).toBeDisabled();
  expect(header).toHaveClass("labeledCountHeader");

  rerender(<SettingsListCard {...props} count={5} actionLabel="+ 규칙" onAction={onAction} />);
  expect(container.querySelector('[data-slot="labeled-count-header"]')).toBe(header);
  expect(container.querySelector(`[data-component="${props["data-component"]}_header_title-row"]`)).toBe(titleRow);
  expect(screen.getByText(props.subtitle)).toBe(subtitle);
  expect(screen.getByRole("button", { name: "+ 규칙" })).toBeEnabled();
});

it("keeps the regular flex header for other settings lists", () => {
  const { container } = render(<SettingsListCard data-component="mobile_settings_branches_list" title="지점 관리" count={2} subtitle="지점을 관리합니다">내용</SettingsListCard>);

  expect(container.querySelector("header")).toHaveClass("flex");
  expect(container.querySelector("header")).not.toHaveClass("labeledCountHeader");
});

it("uses the shared 40px pill header action and keeps its handler and name", () => {
  const onAction = jest.fn();
  render(<SettingsListCard data-component="mobile_messages_automation_list" title="자동 전송" count={0} subtitle="규칙" actionLabel="+ 규칙" onAction={onAction}>내용</SettingsListCard>);
  const action = screen.getByRole("button", { name: "+ 규칙" });
  expect(action).toHaveAttribute("data-slot", "button");
  expect(action).toHaveAttribute("data-size", "default");
  expect(action).toHaveClass("h-10", "rounded-full");
  expect(action).toHaveAttribute("data-component", "mobile_messages_automation_list_header_action");
  fireEvent.click(action);
  expect(onAction).toHaveBeenCalledTimes(1);
});

it("keeps the labeled primitive count and add action in the same slots as the count resolves", () => {
  const onAction = jest.fn();
  const props = {
    "data-component": "mobile_messages_automation_list",
    title: "자동 전송",
    countLabel: "규칙",
    subtitle: "메시지 자동 전송 규칙을 정할 수 있어요",
    actionLabel: "+ 규칙",
    onAction,
    children: "내용",
  };
  const { container, rerender } = render(<SettingsListCard {...props} count="—" />);
  const countBase = `${props["data-component"]}_header_title-row_count`;
  const count = container.querySelector('[data-slot="labeled-count"]');
  const action = screen.getByRole("button", { name: "+ 규칙" });
  expect(count).toHaveAttribute("data-component", countBase);
  expect(count).toHaveClass("labeledCount");
  expect(count).toHaveTextContent(/^규칙 —개$/);

  for (const value of [0, 5, 9_999, 4_294_967_295]) {
    rerender(<SettingsListCard {...props} count={value} />);
    expect(container.querySelector('[data-slot="labeled-count"]')).toBe(count);
    expect(count).toHaveClass("labeledCount");
    expect(count).toHaveTextContent(`규칙 ${value}개`);
    expect(screen.getByRole("button", { name: "+ 규칙" })).toBe(action);
  }

  rerender(<SettingsListCard {...props} countLabel="현재 등록된 자동 전송 규칙" count={5} />);
  expect(container.querySelector('[data-slot="labeled-count"]')).toBe(count);
  expect(count).toHaveTextContent("현재 등록된 자동 전송 규칙 5개");

  fireEvent.click(action);
  expect(onAction).toHaveBeenCalledTimes(1);
});

it("keeps the settings heading visible when only its rows are loading", () => {
  const props = {
    "data-component": "mobile_messages_automation_list",
    title: "자동 전송",
    count: "—",
    countLabel: "규칙",
    subtitle: "메시지 자동 전송 규칙을 정할 수 있어요",
    children: "내용",
  };
  const { rerender } = render(<SettingsListCard {...props} automationSettings="loading" />);
  const heading = screen.getByRole("heading", { level: 3, name: "설정" });
  const settings = heading.closest('[data-slot="automation-settings"]');
  expect(heading).toBeVisible();
  expect(settings).toHaveAttribute("data-component", `${props["data-component"]}_items_settings`);
  expect(settings?.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);

  rerender(<SettingsListCard {...props} automationSettings={<p>고객 등록 설정</p>} />);
  expect(screen.getByRole("heading", { level: 3, name: "설정" })).toBe(heading);
  expect(settings).toContainElement(screen.getByText("고객 등록 설정"));
});

it("gives the count slot one fixed width across pending, unavailable and a seven-digit ready total", () => {
  const { container, rerender } = render(<SettingsCountSlot data-component="count_slot" state="pending">1234567</SettingsCountSlot>);
  const slot = container.querySelector('[data-slot="count-value"]') as HTMLElement;
  const pendingClass = slot.className;

  expect(pendingClass).toContain("w-[7ch]");
  // One explicit box in every phase: a fixed block size, no baseline-dependent line box.
  expect(pendingClass).toContain("h-[1em]");
  expect(pendingClass).toContain("leading-none");
  expect(pendingClass).toContain("align-top");
  expect(screen.getByRole("status", { name: "개수를 불러오는 중" })).toHaveClass("h-full");
  expect(pendingClass).toContain("shrink-0");
  expect(pendingClass).not.toMatch(/min-w-/);
  expect(screen.getByRole("status", { name: "개수를 불러오는 중" })).toBeInTheDocument();

  rerender(<SettingsCountSlot data-component="count_slot" state="unavailable">1234567</SettingsCountSlot>);
  expect(container.querySelector('[data-slot="count-value"]')).toBe(slot);
  expect(slot.className).toBe(pendingClass);

  rerender(<SettingsCountSlot data-component="count_slot" state="ready">1234567</SettingsCountSlot>);
  expect(container.querySelector('[data-slot="count-value"]')).toBe(slot);
  expect(slot.className).toBe(pendingClass);
  expect(slot).toHaveTextContent("1234567");
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("keeps the unavailable switch placeholder block-level like the pending skeleton", () => {
  const { rerender } = render(<SettingsSwitchSkeleton data-component="switch_slot" label="자동 설정" />);
  expect(screen.getByRole("status", { name: "자동 설정" })).toBeInTheDocument();

  rerender(<SettingsSwitchSkeleton data-component="switch_slot" label="자동 설정" unavailable />);
  const unavailable = screen.getByRole("img", { name: "자동 설정" });
  expect(unavailable).toHaveClass("block");
  expect(unavailable).not.toHaveClass("inline-block");
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});
