import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import * as React from "react";
import ts from "typescript";
import { fireEvent, render, screen } from "@testing-library/react";
import { MoreVertical } from "lucide-react";

import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import * as modalLook from "@/components/app/ui/two-button-modal-look";
import { ActionRow } from "@/components/ui/action-row";
import { Button } from "@/components/ui/button";
import { MobileDetailActions, type DetailAction } from "@/components/app/mobile-redesign/detail-sheet";
import { ContractFinalizeEndDateField } from "@/components/app/contracts/contract-finalize-end-date-field";
import { ContractStaffIframeModal } from "@/components/app/contracts/contract-staff-iframe-modal";
import { cn } from "@/lib/utils";

// The route's authored markup lives in the page and in the contract view components it
// composes; search all of them so each surface is still executed from its real source.
const ROUTE_SOURCE_PATHS = [
  require.resolve("./page"),
  path.join(process.cwd(), "src/components/app/contracts/contract-detail-content.tsx"),
];
const sources = ROUTE_SOURCE_PATHS.map((file) =>
  ts.createSourceFile(path.basename(file), readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));

function findNode(predicate: (node: ts.Node) => boolean): ts.Node {
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (predicate(node)) found = node;
    if (!found) ts.forEachChild(node, visit);
  }
  for (const source of sources) {
    visit(source);
    if (found) break;
  }
  if (!found) throw new Error("Route markup not found");
  return found;
}

// Execute the route's authored JSX, not a duplicate fixture. The finalize dialog
// normally unmounts on submit; isolate its markup to cover both busy and idle
// states without changing the route's async flow or adding test-only exports.
function evaluate<T>(node: ts.Node, scope: Record<string, unknown>): T {
  const script = ts.transpileModule(`(${node.getText()})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
  }).outputText;
  return vm.runInNewContext(script, { React, Button, ActionRow, ApprovalTwoButtonModal, MobileTwoButtonModal, ContractFinalizeEndDateField, ContractStaffIframeModal, ...modalLook, MoreVertical, ...scope }) as T;
}

function findSurface(component: string) {
  return findNode((node) => ts.isJsxElement(node)
    && node.openingElement.attributes.properties.some((prop) => ts.isJsxAttribute(prop)
      && prop.name.getText() === "data-component" && prop.initializer?.getText() === JSON.stringify(component)));
}

const finalize = findSurface("mobile_contracts_finalize-dialog");

function renderFinalizeDialog(busy: boolean, handleFinalizeSubmit = jest.fn(), closeFinalizeDialog = jest.fn()) {
  render(evaluate<React.ReactElement>(finalize, {
    cn, isFinalizeDialogOpen: true, finalizeDoc: { id: "doc-1" }, isFinalizeSubmitting: busy, handleFinalizeSubmit, closeFinalizeDialog,
    CONTRACT_FINALIZE_END_DATE_INPUT_ID: "mobile_contracts_finalize-dialog_end-date",
    finalizeEndDateInput: "261130", isFinalizeEndDatePending: false, finalizeErrorHint: null, setFinalizeEndDateEdit: jest.fn(),
  }));
}

it("the left button uses the secondary text colour", () => {
  renderFinalizeDialog(false);

  const cancel = screen.getByRole("button", { name: "취소" });
  expect(cancel).toHaveClass("text-v3-text-secondary");
  expect(cancel).not.toHaveClass("text-v3-text-muted");
});

it.each([false, true])("shares the finalize modal look and uses only a Spinner while busy=%s", (busy) => {
  const handleFinalizeSubmit = jest.fn();
  const closeFinalizeDialog = jest.fn();
  renderFinalizeDialog(busy, handleFinalizeSubmit, closeFinalizeDialog);
  const question = screen.getByText("계약을 완료 처리하기 전에 서비스 종료일을 확인해주세요.");
  expect(question).toHaveClass("text-balance", "py-5");
  expect(screen.getByRole("dialog", { name: "최종 확인" })).toHaveClass("max-w-[340px]", "min-h-[180px]");
  expect(screen.getByRole("heading", { name: "최종 확인" })).toHaveClass("sr-only");
  expect(screen.getByRole("textbox")).toHaveFocus();
  const cancel = screen.getByRole("button", { name: "취소" });
  const button = screen.getByRole("button", { name: busy ? "처리 중" : "완료" });
  expect(cancel.parentElement).toHaveClass("grid-cols-2");
  expect(cancel).toHaveAttribute("data-variant", "neutral");
  expect(button).toHaveAttribute("data-variant", "default");
  expect(button).toHaveClass("h-10", "text-sm", "btn-press");
  fireEvent.click(cancel);
  expect(closeFinalizeDialog).toHaveBeenCalledTimes(busy ? 0 : 1);
  if (busy) {
    expect(button).toBeDisabled();
    expect(button).toHaveClass("relative");
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("data-loading", "");
    expect(button.querySelector('[data-slot="button-spinner"] [data-slot="spinner"]')).not.toBeNull();
    expect(button.querySelector('[data-slot="button-idle"]')).toHaveAttribute("aria-hidden", "true");
    expect(button.querySelector('[data-slot="button-idle"]')).toHaveClass("contents", "invisible");
    expect(button.querySelector('[data-slot="button-idle"]')).toHaveTextContent("완료");
    fireEvent.click(button);
    expect(handleFinalizeSubmit).not.toHaveBeenCalled();
  } else {
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-busy");
    expect(button).not.toHaveAttribute("data-loading");
    fireEvent.click(button);
    expect(handleFinalizeSubmit).toHaveBeenCalledTimes(1);
  }
});

it.each(["", "QA-산모"])("passes one paragraph to the receipt-send confirmation (%p)", (receiptSendCustomerName) => {
  const node = findNode((item) => ts.isJsxSelfClosingElement(item)
    && item.tagName.getText() === "ApprovalTwoButtonModal"
    && item.attributes.properties.some((prop) => ts.isJsxAttribute(prop)
      && prop.name.getText() === "data-component"
      && prop.initializer?.getText().includes("receipt-send-confirm")));
  const modal = evaluate<React.ReactElement<React.ComponentProps<typeof ApprovalTwoButtonModal>>>(node, {
    receiptSendCustomerName, isReceiptSendConfirmOpen: true, isSendingReceiptLink: false,
    handleSendReceiptLink: jest.fn(), isReceiptSendDecisionLocked: false, changeReceiptSendConfirmOpen: jest.fn(),
  });
  const copy = `${receiptSendCustomerName ? "QA-산모 산모님께 " : ""}본인부담금 영수증 링크가 담긴 문자를 1분 내 발송합니다. 링크는 30일간 유효하며, 산모님이 생년월일로 본인 확인 후 열람합니다. 서비스 종료 안내 문자를 보낼까요?`;
  expect(modal.props).toMatchObject({ description: copy, isDescriptionVisuallyHidden: false });
});

it.each([false, true])("passes the idle re-request label and accessible busyLabel to detail actions (busy=%s)", (busy) => {
  const action = findNode((node) => ts.isObjectLiteralExpression(node)
    && node.properties.some((prop) => ts.isPropertyAssignment(prop) && prop.name.getText() === "busyLabel"
      && prop.initializer.getText() === '"재알림 보내는 중"'));
  const handleDocumentReRequest = jest.fn();
  const props = evaluate<DetailAction>(action, {
    shouldReRequest: true, isReRequesting: busy, handleDocumentReRequest, handleReceiptShare: jest.fn(),
  });
  expect(props.label).toBe("재알림 보내기");
  expect(props.busyLabel).toBe("재알림 보내는 중");
  render(<MobileDetailActions data-component="mobile_contracts_detail-sheet_stack_detail-page_actions" name="contracts" actions={[props]} />);
  const button = screen.getByRole("button", { name: busy ? "재알림 보내는 중" : "재알림 보내기" });
  if (busy) {
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector('[data-slot="button-spinner"]')).not.toBeNull();
    expect(button.querySelector('[data-slot="button-idle"]')).toHaveAttribute("aria-hidden", "true");
  } else {
    fireEvent.click(button);
    expect(handleDocumentReRequest).toHaveBeenCalledTimes(1);
  }
});

function expectIconControl(label: string) {
  const button = screen.getByRole("button", { name: label });
  expect(button).toHaveClass("relative", "h-8", "w-8", "after:absolute", "after:-inset-1.5", "after:content-['']");
  expect(button).not.toHaveClass("h-[44px]", "w-[44px]");
  expect(button).toHaveClass("[&_svg]:size-5");
}

it("renders 계약 옵션 as a 32px icon control with a 44px touch area", () => {
  const node = findNode((node) => ts.isJsxElement(node)
    && node.openingElement.attributes.properties.some((prop) => ts.isJsxAttribute(prop)
      && prop.name.getText() === "aria-label" && prop.initializer?.getText() === JSON.stringify("계약 옵션")));
  render(evaluate<React.ReactElement>(node, {}));
  expectIconControl("계약 옵션");
});

// The close control is the extracted modal's, reached through the route's own conditional so
// that disconnecting the modal from the route fails here.
it("renders the staff iframe close control, wired by the route, as a 32px icon control with a 44px touch area", () => {
  const route = sources[0];
  let conditional: ts.Node | undefined;
  (function visit(node: ts.Node) {
    if (ts.isConditionalExpression(node) && node.condition.getText() === "isStaffIframeOpen") conditional = node;
    if (!conditional) ts.forEachChild(node, visit);
  })(route);
  if (!conditional) throw new Error("Route staff iframe conditional not found");
  const closeStaffIframe = jest.fn();
  render(evaluate<React.ReactElement>(conditional, {
    isStaffIframeOpen: true, STAFF_COMPLETION_IFRAME_ID: "staff-iframe", closeStaffIframe,
  }));
  expectIconControl("닫기");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(closeStaffIframe).toHaveBeenCalledTimes(1);
});
