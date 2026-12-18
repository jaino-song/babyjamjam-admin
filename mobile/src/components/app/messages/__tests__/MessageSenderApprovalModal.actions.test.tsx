import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen } from "@testing-library/react";

import { MessageSenderApprovalModal } from "../MessageSenderApprovalModal";

let globalFocusStyle: HTMLStyleElement;

beforeEach(() => {
  globalFocusStyle = document.createElement("style");
  const globals = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const focusRule = globals.match(/^\*:focus-visible[^{]*\{[^}]*\}/m);
  expect(focusRule).not.toBeNull();
  globalFocusStyle.textContent = focusRule?.[0] ?? "";
  document.head.append(globalFocusStyle);
});

afterEach(() => globalFocusStyle.remove());

it("the left button uses the secondary text colour", () => {
  render(
    <MessageSenderApprovalModal
      open
      needsRequestPermission={false}
      onOpenChange={jest.fn()}
      onCancel={jest.fn()}
      onRequest={jest.fn()}
    />,
  );

  const cancel = screen.getByRole("button", { name: "취소" });
  expect(cancel).toHaveClass("text-v3-text-secondary");
  expect(cancel).not.toHaveClass("text-v3-text-muted");
});

it("puts neutral cancel before request in equal columns with one visible paragraph", () => {
  const onCancel = jest.fn();
  const onRequest = jest.fn();
  render(<MessageSenderApprovalModal open needsRequestPermission={false} onOpenChange={jest.fn()} onCancel={onCancel} onRequest={onRequest} />);
  const cancel = screen.getByRole("button", { name: "취소" });
  const request = screen.getByRole("button", { name: "신청하기" });
  expect(screen.getAllByRole("button")).toEqual([cancel, request]);
  expect(cancel).toHaveAttribute("data-variant", "neutral");
  expect(request).toHaveAttribute("data-variant", "default");
  expect(cancel.parentElement).toHaveClass("grid", "grid-cols-2", "[&>*]:min-w-0");
  expect(cancel.parentElement).not.toHaveClass("grid-cols-[minmax(0,1fr)_minmax(0,2fr)]");
  expect(screen.getByRole("heading", { name: "메시지 전송 권한이 필요합니다." })).toHaveClass("sr-only");
  expect(screen.getByText("메시지 전송 권한이 필요합니다. 문자 발신번호 승인 신청을 완료해야 메시지를 발송할 수 있습니다.")).toHaveClass("text-balance");
  expect(cancel.parentElement).toHaveAttribute("data-source-component", "ActionRow");
  expect(cancel.parentElement).toHaveAttribute("data-slot", "action-row");
  expect(cancel).toHaveClass("h-(--choice-button-height)", "rounded-full");
  expect(request).toHaveClass("h-(--choice-button-height)", "rounded-full");
  expect(screen.getByRole("dialog")).toHaveFocus();
  expect(screen.getByRole("dialog")).toHaveAttribute("tabindex", "-1");
  expect(screen.getByRole("dialog")).toHaveClass("outline-none");
  expect(screen.getByRole("dialog").matches(":focus-visible")).toBe(true);
  expect(getComputedStyle(screen.getByRole("dialog")).outline).toBe("none");
  expect(getComputedStyle(screen.getByRole("dialog")).borderRadius).toBe("16px");
  fireEvent.click(cancel);
  fireEvent.click(request);
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onRequest).toHaveBeenCalledTimes(1);
});

it.each([{ isApprovalPending: true, needsRequestPermission: false }, { needsRequestPermission: true }])("keeps the single confirmation action full width (%o)", (props) => {
  render(<MessageSenderApprovalModal open {...props} onOpenChange={jest.fn()} onCancel={jest.fn()} onRequest={jest.fn()} />);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  const confirm = screen.getByRole("button", { name: "확인" });
  expect(confirm).toHaveAttribute("data-variant", "default");
  expect(confirm.parentElement).toHaveClass("grid", "[&>:only-child]:col-span-full");
  const pending = Boolean(props.isApprovalPending);
  const title = pending ? "메시지 발송 신청 승인 대기중 입니다." : "지점장 또는 매니저 권한이 필요합니다.";
  const description = pending ? "메시지 발송 신청이 승인 대기중입니다." : "현재 계정은 메시지 발송 기능 신청 권한이 없습니다.";
  expect(screen.getByRole("heading", { name: title })).toHaveClass("text-balance");
  expect(screen.getByText(description)).toHaveClass("sr-only");
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveFocus();
  expect(dialog.matches(":focus-visible")).toBe(true);
  expect(getComputedStyle(dialog).outline).toBe("none");
  expect(getComputedStyle(dialog).borderRadius).toBe("16px");
});

it("keeps keyboard navigation inside the modal and restores its opener", async () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return <><button type="button" onClick={() => setOpen(true)}>메시지 열기</button><MessageSenderApprovalModal open={open} needsRequestPermission={false} onOpenChange={setOpen} onCancel={() => setOpen(false)} onRequest={jest.fn()} /></>;
  }
  const user = userEvent.setup();
  render(<Harness />);
  const opener = screen.getByRole("button", { name: "메시지 열기" });
  await user.click(opener);
  expect(screen.getByRole("dialog")).toHaveFocus();
  await user.tab();
  const cancel = screen.getByRole("button", { name: "취소" });
  expect(cancel).toHaveFocus();
  expect(cancel).toHaveClass("focus-visible:ring-2");
  expect(getComputedStyle(cancel).outline).not.toBe("none");
  expect(getComputedStyle(cancel).outline).not.toBe("");
  await user.tab();
  expect(screen.getByRole("button", { name: "신청하기" })).toHaveFocus();
  await user.tab();
  expect(cancel).toHaveFocus();
  await user.click(cancel);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});
