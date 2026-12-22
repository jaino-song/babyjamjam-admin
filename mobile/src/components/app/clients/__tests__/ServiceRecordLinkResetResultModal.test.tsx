import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ServiceRecordLinkResetResultModal } from "../ServiceRecordLinkResetResultModal";

describe("ServiceRecordLinkResetResultModal", () => {
    it.each([false, true])("shows the new link without sending a message and copies it on approval (group singleton: %s)", async (group) => {
        const user = userEvent.setup();
        const onClose = jest.fn();
        const onCopy = jest.fn();
        const serviceRecordUrl = "https://example.com/service-record/new-link";

        render(
            <ServiceRecordLinkResetResultModal
                data-component="mobile_clients_detail-sheet_stack_detail-page_content_reset-link-result-modal"
                open
                serviceRecordUrl={group ? undefined : serviceRecordUrl}
                household={group ? { babyCount: 1, skippedRanks: [], links: [{ activeRank: 1, url: serviceRecordUrl }] } : undefined}
                onClose={onClose}
                onCopy={onCopy}
            />,
        );

        expect(screen.getByText("제공기록지 링크가 재설정되었습니다. 메시지는 발송되지 않았습니다. 아래 링크를 복사해 직접 전달해 주세요.")).toHaveClass("text-balance");
        expect(screen.getByLabelText("제공기록지 링크")).toHaveValue(serviceRecordUrl);
        expect(screen.getByLabelText("제공기록지 링크").tagName).toBe("TEXTAREA");

        await user.click(screen.getByRole("button", { name: "링크 복사" }));
        expect(onCopy).toHaveBeenCalledWith(serviceRecordUrl);

        await user.click(screen.getByRole("button", { name: "닫기" }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
