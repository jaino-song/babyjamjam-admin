import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";

import type { Client } from "@/lib/client/types";

const periodTitle = "서비스 기간 확인";
const documentTitle = "확인이 필요해요";
const contractCardTitle = "계약서와 달라지는 수정 사항";
const recordCardTitle = "제공기록지와 달라지는 수정 사항";

type EditableField = "name" | "phone" | "address" | "startDate" | "endDate";

interface SaveConfirmationHarness {
  open: (overrides: Partial<Client>) => Promise<{ reopen: () => Promise<void> }>;
  edit: (field: EditableField, value: string) => void | Promise<void>;
  update: jest.Mock;
}

const question = (name: string) => screen.findByRole("dialog", { name });
const absent = (name: string) => expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument();
const press = (modal: HTMLElement, name: string) => fireEvent.click(within(modal).getByRole("button", { name }));
const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));

const lockedContract = { documentStatus: "completed" } as const;
const bothCompleted = { ...lockedContract, serviceRecordCompleted: true };
const newPhone = "010-1234-9876";
const oldPhone = "010-1234-5678";

export function testClientSaveConfirmations({ open, edit, update }: SaveConfirmationHarness) {
  describe("save-time questions for completed client documents", () => {
    it("shows the previous and new phone, saves once after approval, and saves nothing on cancel", async () => {
      await open(lockedContract);
      await edit("phone", newPhone);
      save();

      const modal = await question(documentTitle);
      const card = within(modal);
      expect(card.getByText("계약서 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?")).toBeInTheDocument();
      expect(card.getByText(contractCardTitle)).toBeInTheDocument();
      expect(card.getByText("연락처")).toBeInTheDocument();
      expect(card.getByText(oldPhone, { selector: "del" })).toBeInTheDocument();
      expect(card.getByText(newPhone, { selector: "strong" })).toBeInTheDocument();
      expect(card.queryByText(recordCardTitle)).not.toBeInTheDocument();
      press(modal, "취소");
      absent(documentTitle);
      expect(update).not.toHaveBeenCalled();

      save();
      press(await question(documentTitle), "수정");
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ dto: { phone: newPhone } }));
    });

    it("asks once with both cards for a change that both completed documents carry", async () => {
      await open(bothCompleted);
      await edit("endDate", "2026-11-15"); // Sunday, leaving the business-day count unchanged.
      save();

      const modal = await question(documentTitle);
      expect(modal).toHaveTextContent("계약서와 제공기록지 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?");
      expect(within(modal).getByText(contractCardTitle)).toBeInTheDocument();
      expect(within(modal).getByText(recordCardTitle)).toBeInTheDocument();
      expect(within(modal).getAllByText("2026.11.13", { selector: "del" })).toHaveLength(2);
      expect(within(modal).getAllByText("2026.11.15", { selector: "strong" })).toHaveLength(2);
      expect(update).not.toHaveBeenCalled();
      press(modal, "수정");
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      absent(documentTitle);
    });

    it("shows only the contract card for a phone edit even when both documents are completed", async () => {
      await open(bothCompleted);
      await edit("phone", newPhone);
      save();

      const modal = await question(documentTitle);
      expect(within(modal).getByText(contractCardTitle)).toBeInTheDocument();
      expect(within(modal).queryByText(recordCardTitle)).not.toBeInTheDocument();
      press(modal, "수정");
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    });

    it("asks about the completed record document without cards when only it is completed", async () => {
      await open({ serviceRecordCompleted: true });
      await edit("name", "수정 고객");
      save();

      const modal = await question(documentTitle);
      expect(modal).toHaveTextContent("제공기록지 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?");
      expect(within(modal).queryByText(contractCardTitle)).not.toBeInTheDocument();
      expect(within(modal).queryByText(recordCardTitle)).not.toBeInTheDocument();
      press(modal, "수정");
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ dto: { name: "수정 고객" } }));
    });

    it("saves straight away when neither document is completed", async () => {
      await open({ documentStatus: null, serviceRecordCompleted: false });
      await edit("name", "수정 고객");
      save();

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      absent(periodTitle);
      absent(documentTitle);
    });

    it("asks again for changed values after a confirmed save fails", async () => {
      update.mockRejectedValueOnce({
        response: {
          status: 400,
          data: createProblemDetails({ code: "VALIDATION_FAILED", requestId: "req-document-edit", status: 400 }),
        },
      });
      await open(lockedContract);
      await edit("name", "첫 수정");
      save();
      press(await question(documentTitle), "수정");

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeEnabled());
      await edit("name", "두 번째 수정");
      save();

      const modal = await question(documentTitle);
      expect(within(modal).getByText("두 번째 수정", { selector: "strong" })).toBeInTheDocument();
      expect(update).toHaveBeenCalledTimes(1);
      press(modal, "수정");
      await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
      expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ dto: { name: "두 번째 수정" } }));
    });

    it("asks for the current end date if the pending confirmation has older values", async () => {
      await open(lockedContract);
      await edit("endDate", "2026-11-15");
      save();

      const first = await question(documentTitle);
      expect(within(first).getByText("2026.11.15", { selector: "strong" })).toBeInTheDocument();
      await edit("endDate", "2026-11-14");
      press(first, "수정");

      const next = await screen.findByText("2026.11.14", { selector: "strong" });
      expect(next).toBeInTheDocument();
      expect(update).not.toHaveBeenCalled();
      press(await question(documentTitle), "수정");
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update).toHaveBeenCalledWith(expect.objectContaining({
        dto: expect.objectContaining({ endDate: "2026-11-14" }),
      }));
    });

    it.each(["수정", "취소"])("asks about the period before the document and handles %s", async (action) => {
      await open(lockedContract);
      await edit("endDate", "2026-11-12");
      save();

      const period = await question(periodTitle);
      absent(documentTitle);
      expect(update).not.toHaveBeenCalled();
      press(period, "확인");
      const modal = await question(documentTitle);
      expect(within(modal).getByText(contractCardTitle)).toBeInTheDocument();
      expect(update).not.toHaveBeenCalled();
      press(modal, action);

      if (action === "수정") {
        await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
          dto: expect.objectContaining({ endDate: "2026-11-12", allowBusinessDayMismatch: true }),
        }));
      } else {
        expect(update).not.toHaveBeenCalled();
      }
      absent(periodTitle);
      absent(documentTitle);
    });

    it.each([periodTitle, documentTitle])("discards %s when the form closes and reopens", async (title) => {
      const { reopen } = await open(lockedContract);
      await edit("endDate", "2026-11-12");
      save();
      const period = await question(periodTitle);
      if (title === documentTitle) press(period, "확인");
      await question(title);

      await reopen();
      absent(periodTitle);
      absent(documentTitle);
      expect(update).not.toHaveBeenCalled();

      save();
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ dto: {} }));
    });

    it.each([
      { title: periodTitle, action: "확인", contract: null, endDate: "2026-11-13", mismatch: true },
      { title: documentTitle, action: "수정", contract: "completed", endDate: "2026-11-16", mismatch: false },
    ] as const)("retries a running service with CONFIRM_STARTED after $title", async ({
      title, action, contract, endDate, mismatch,
    }) => {
      update.mockRejectedValueOnce({
        response: {
          status: 409,
          data: {
            ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-start-date-lock" }),
            status: 409,
            startDateLock: { serviceStarted: true, recordedSessionCount: 0 },
          },
        },
      });
      await open({ documentStatus: contract });
      await edit("startDate", "2026-11-03");
      await edit("endDate", endDate);
      save();

      press(await question(title), action);
      await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
      const { dto } = update.mock.calls[0][0];
      expect(dto).toMatchObject({ startDate: "2026-11-03", endDate });
      if (mismatch) expect(dto.allowBusinessDayMismatch).toBe(true);
      else expect(dto).not.toHaveProperty("allowBusinessDayMismatch");
      expect(update).toHaveBeenLastCalledWith(expect.objectContaining({
        dto: { ...dto, startDateChangeMode: "CONFIRM_STARTED" },
      }));
      absent("서비스 시작 후 변경");
      absent("제공기록지 회차 처리");
    });
  });
}
