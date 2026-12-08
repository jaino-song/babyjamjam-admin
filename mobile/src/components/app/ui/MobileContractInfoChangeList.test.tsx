import { render, screen, within } from "@testing-library/react";
import {
  CONTRACT_INFO_CHANGE_CONFIRM_DESCRIPTION,
  CONTRACT_INFO_CHANGE_CONFIRM_TITLE,
  SERVICE_RECORD_DOCUMENT_CHANGE_LIST_TITLE,
} from "@babyjamjam/shared/utils/contract-info-changes";

import { MobileContractInfoChangeList, MobileContractInfoChangeListGroup } from "./MobileContractInfoChangeList";
import { MobileTwoButtonModal } from "./MobileTwoButtonModal";

const modalComponent = "mobile_clients_edit_document-change-confirmation";
const groupComponent = `${modalComponent}_lists`;
const contractComponent = `${groupComponent}_contract`;
const serviceRecordComponent = `${groupComponent}_service-record`;

const nameChange = { key: "name", label: "이름", previous: "이전 이름", next: "수정한 이름" };

describe("MobileContractInfoChangeList", () => {
  it("shows the default title and compares each labeled value in order", () => {
    const { container } = render(
      <MobileContractInfoChangeList
        data-component={contractComponent}
        rows={[
          nameChange,
          { key: "duration", label: "서비스 기간", previous: "10일", next: "15일" },
        ]}
      />,
    );

    const card = container.firstElementChild;
    expect(card).toHaveAttribute("data-component", contractComponent);
    expect(card).toHaveAttribute("data-source-component", "MobileContractInfoChangeList");
    expect(screen.getByText("계약서와 달라지는 수정 사항")).toHaveAttribute("data-component", `${contractComponent}_title`);
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(["이름", "서비스 기간"]);

    const [nameValues, durationValues] = screen.getAllByRole("definition");
    const previous = within(nameValues).getByText("이전 이름");
    const arrow = nameValues.querySelector('[data-slot="contract-info-change-arrow"]');
    const next = within(nameValues).getByText("수정한 이름");
    expect(previous.tagName).toBe("DEL");
    expect(previous).toHaveAttribute("data-slot", "contract-info-change-previous");
    expect(arrow).toHaveClass("lucide-arrow-right");
    expect(arrow).toHaveAttribute("aria-hidden", "true");
    expect(next.tagName).toBe("STRONG");
    expect(next).toHaveAttribute("data-slot", "contract-info-change-next");
    expect(Array.from(nameValues.children)).toEqual([previous, arrow, next]);
    expect(nameValues.parentElement).toHaveAttribute("data-component", `${contractComponent}_row-1`);
    expect(nameValues.parentElement).toHaveAttribute("data-field", "name");
    expect(durationValues.parentElement).toHaveAttribute("data-component", `${contractComponent}_row-2`);
    expect(durationValues).toHaveTextContent("15일");
  });

  it("stacks two named cards and lets long values wrap inside MobileTwoButtonModal", () => {
    const previousAddress = "이전주소".repeat(30);
    const nextAddress = "수정주소".repeat(30);
    render(
      <MobileTwoButtonModal
        data-component={modalComponent}
        open
        title={CONTRACT_INFO_CHANGE_CONFIRM_TITLE}
        description={CONTRACT_INFO_CHANGE_CONFIRM_DESCRIPTION}
        cancelLabel="취소"
        confirmLabel="수정"
        onOpenChange={jest.fn()}
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      >
        <MobileContractInfoChangeListGroup data-component={groupComponent}>
          <MobileContractInfoChangeList
            data-component={contractComponent}
            rows={[{ key: "address", label: "주소", previous: previousAddress, next: nextAddress }]}
          />
          <MobileContractInfoChangeList
            data-component={serviceRecordComponent}
            title={SERVICE_RECORD_DOCUMENT_CHANGE_LIST_TITLE}
            rows={[nameChange]}
          />
        </MobileContractInfoChangeListGroup>
      </MobileTwoButtonModal>,
    );

    const dialog = screen.getByRole("dialog", { name: "확인이 필요해요" });
    const contractCard = within(dialog).getByText("계약서와 달라지는 수정 사항").parentElement;
    const recordTitle = within(dialog).getByText("제공기록지와 달라지는 수정 사항");
    const group = contractCard?.parentElement;
    expect(group).toHaveAttribute("data-component", groupComponent);
    expect(group).toHaveAttribute("data-source-component", "MobileContractInfoChangeListGroup");
    expect(group).toHaveClass("grid", "min-w-0", "grid-cols-1", "gap-[12px]");
    expect(Array.from(group?.children ?? [])).toEqual([contractCard, recordTitle.parentElement]);
    expect(recordTitle).toHaveAttribute("data-component", `${serviceRecordComponent}_title`);
    expect(contractCard).toHaveClass("min-w-0", "grid-cols-1");

    const previous = within(dialog).getByText(previousAddress);
    const next = within(dialog).getByText(nextAddress);
    expect(previous.parentElement).toHaveClass("min-w-0", "flex-wrap");
    expect(previous).toHaveClass("[overflow-wrap:anywhere]");
    expect(next).toHaveClass("[overflow-wrap:anywhere]");
  });
});
