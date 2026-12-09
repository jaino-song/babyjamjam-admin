import { render, screen, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { LocaleProvider } from "@/providers/LocaleProvider";
import { ClientDetailModal } from "../ClientDetailModal";

const client: Client = {
  id: 1, name: "QA-고객", birthday: null, dueDate: null, birthDate: null,
  address: null, phone: null, primaryEmployee: null, secondaryEmployee: null,
  type: "일반", duration: 10, fullPrice: null, grant: null, actualPrice: null,
  startDate: null, endDate: null, careCenter: false, voucherClient: false,
  breastPump: false, serviceStatus: "active", bookingConfirmedAt: null,
  eDocId: null, hasSigned: false, documentStatus: null,
};
const headerSelector = '[data-component="desktop_clients-detail_modal_header"]';
const noticeSelector = '[data-component="desktop_clients-detail_modal_header_record-overdue-notice"]';

function renderModal(client: Client) {
  render(
    <LocaleProvider locale="ko">
      <ClientDetailModal open onClose={jest.fn()} client={client} onEdit={jest.fn()} onDelete={jest.fn()} />
    </LocaleProvider>,
  );
  return screen.getByRole("dialog").querySelector<HTMLElement>(headerSelector)!;
}

it("shows the notice right after the header's status badge wrapper", () => {
  const header = renderModal({ ...client, serviceRecordOverdue: true });
  const notice = within(header).getByRole("status");
  const badgeWrapper = within(header).getByText("진행중").parentElement;

  expect(notice).toBe(header.querySelector(noticeSelector));
  expect(notice).toHaveTextContent("제공기록지가 완료되지 않았습니다. 확인해 주세요");
  expect(badgeWrapper?.parentElement).toBe(header);
  expect(badgeWrapper?.nextElementSibling).toBe(notice);
});

it.each([
  { name: "false", row: { ...client, serviceRecordOverdue: false } },
  { name: "absent", row: client },
])("does not render a notice when the flag is $name", ({ row }) => {
  const header = renderModal(row);
  expect(header.querySelector(noticeSelector)).not.toBeInTheDocument();
});
