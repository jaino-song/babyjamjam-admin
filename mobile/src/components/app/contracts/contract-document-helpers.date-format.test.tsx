import { render, screen } from "@testing-library/react";

import { ActivityTimeline } from "@/components/app/v3/ActivityTimeline";
import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import type { EformsignDocument } from "@/lib/eformsign/types";

import { categorize, contractStageItems } from "./contract-document-helpers";

const editor = { recipient_type: "member", name: "담당자" };
const baseDocument: EformsignDocument = {
  id: "doc-1",
  document_number: "1",
  document_name: "계약서",
  template: { id: "template-1", name: "계약서" },
  creator: editor,
  last_editor: editor,
  created_date: Date.UTC(2026, 11, 31, 15, 4, 5),
  updated_date: Date.UTC(2027, 0, 1, 6, 5),
  display_status: "voided",
  current_status: {
    status_type: "003",
    status_doc_type: "",
    status_doc_detail: "",
    step_type: "06",
    step_index: "2",
    step_name: "제공기관 검토",
    step_recipients: [],
    step_group: 0,
    expired_date: 0,
    _expired: false,
  },
  fields: [],
  next_status: [],
  previous_status: [],
  histories: [],
  recipients: [],
  detail_template_info: [],
};

it.each([
  ["2027-01-01T07:06:05Z", "2027.01.01 16:06"],
  [undefined, "-"],
  ["", "-"],
  ["invalid", "-"],
])("renders the contract stage timestamp %s in Korea time", (voidedAt, expected) => {
  const doc = { ...baseDocument, voided_at: voidedAt };
  const category = categorize(doc, KR_BUILTIN_CALENDAR);
  const items = contractStageItems(doc, category, KR_BUILTIN_CALENDAR);
  render(<ActivityTimeline data-component="mobile_contracts_detail_timeline" items={items} />);

  expect(screen.getAllByText("2027.01.01 00:04")).toHaveLength(2);
  expect(screen.getByText("계약이 파기됐어요").nextElementSibling?.textContent).toBe(expected);
});
