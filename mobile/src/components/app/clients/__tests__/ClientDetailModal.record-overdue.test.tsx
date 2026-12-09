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
