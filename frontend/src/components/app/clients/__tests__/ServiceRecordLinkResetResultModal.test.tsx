import { fireEvent, render, screen } from "@testing-library/react";

import { ServiceRecordLinkResetResultModal } from "../ServiceRecordLinkResetResultModal";

describe("ServiceRecordLinkResetResultModal", () => {
    it.each([false, true])("shows the reset link and lets the admin copy it (group singleton: %s)", (group) => {
        const onCopy = jest.fn();
        const serviceRecordUrl = "https://mobile.test/service-record/efl_reset";

        render(
            <ServiceRecordLinkResetResultModal
                open
                serviceRecordUrl={group ? undefined : serviceRecordUrl}
                household={group ? { babyCount: 1, skippedRanks: [], links: [{ activeRank: 1, url: serviceRecordUrl }] } : undefined}
                onClose={jest.fn()}
                onCopy={onCopy}
            />,
        );

        expect(screen.getByRole("dialog", { name: "제공기록지 링크가 재설정되었습니다" })).toBeInTheDocument();
        const field = screen.getByRole("textbox", { name: "제공기록지 링크" });
        expect(field).toHaveValue(serviceRecordUrl);
        expect(field.tagName).toBe("INPUT");

        fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
        expect(onCopy).toHaveBeenCalledWith(serviceRecordUrl);
    });
});
