import { render, screen, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { LocaleProvider } from "@/providers/LocaleProvider";

import { ClientDetailModal } from "../ClientDetailModal";

const baseClient: Client = {
  id: 1,
  name: "QA 고객",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: null,
  phone: null,
  primaryEmployee: null,
  secondaryEmployee: null,
  type: "일반",
  duration: 10,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: null,
  endDate: null,
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: "active",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
};

const noticeSelector = '[data-slot="record-overdue-notice"]';

function renderModal(client: Client) {
  render(
    <LocaleProvider locale="ko">
      <ClientDetailModal
        data-component="mobile_clients_detail-modal"
        open
        onClose={jest.fn()}
        client={client}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
      />
    </LocaleProvider>,
  );
  return screen.getByRole("dialog");
}

it("places the overdue status directly after the status badge wrapper in the header", () => {
  const modal = renderModal({ ...baseClient, serviceRecordOverdue: true });
  const header = modal.querySelector('[data-component="mobile_clients_detail-modal_header"]');
  expect(header).toBeInTheDocument();
  const badge = within(modal).getByText("진행중");
  const notice = modal.querySelector(noticeSelector);

  expect(notice).toHaveAttribute("role", "status");
  expect(notice).toHaveAttribute("data-component", expect.stringMatching(/_header_record-overdue-notice$/));
  expect(notice?.textContent).toBe("제공기록지가 완료되지 않았습니다. 확인해 주세요");
  expect(notice?.querySelector("svg.lucide-triangle-alert")).toHaveAttribute("aria-hidden", "true");
  expect(notice?.parentElement).toBe(header);
  expect(notice?.previousElementSibling).toBe(badge.parentElement);
});

it.each([
  { caseName: "false", client: { ...baseClient, serviceRecordOverdue: false } },
  { caseName: "absent", client: baseClient },
])("omits the notice when the overdue flag is $caseName", ({ client }) => {
  expect(renderModal(client).querySelector(noticeSelector)).not.toBeInTheDocument();
});

describe("header status for a completed client", () => {
  const completed: Client = { ...baseClient, serviceStatus: "completed" };

  it("shows 기록 미완료 instead of 완료 when the record is overdue, with the notice", () => {
    const modal = renderModal({ ...completed, serviceRecordOverdue: true });
    const header = modal.querySelector('[data-component="mobile_clients_detail-modal_header"]');

    expect(within(header as HTMLElement).getByText("기록 미완료")).toBeInTheDocument();
    expect(within(header as HTMLElement).queryByText("완료")).not.toBeInTheDocument();
    expect(modal.querySelector(noticeSelector)).toBeInTheDocument();
  });

  it.each([false, undefined])("shows 완료 when the overdue flag is %s", (serviceRecordOverdue) => {
    const modal = renderModal({ ...completed, serviceRecordOverdue });
    const header = modal.querySelector('[data-component="mobile_clients_detail-modal_header"]');

    expect(within(header as HTMLElement).getByText("완료")).toBeInTheDocument();
    expect(within(header as HTMLElement).queryByText("기록 미완료")).not.toBeInTheDocument();
    expect(modal.querySelector(noticeSelector)).not.toBeInTheDocument();
  });
});
