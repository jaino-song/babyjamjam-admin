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

        const dialog = screen.getByRole("dialog", { name: "제공기록지 링크가 재설정되었습니다" });
        expect(dialog).toHaveAttribute("data-component", "desktop_clients-detail_reset-service-record-link_result");
        const field = screen.getByRole("textbox", { name: "제공기록지 링크" });
        expect(field).toHaveValue(serviceRecordUrl);
        expect(field.tagName).toBe("INPUT");
        expect(field).toHaveAttribute("data-component", "desktop_clients-detail_reset-service-record-link_url");
        expect(field.parentElement?.closest("[data-component]")).toHaveAttribute(
            "data-component", "desktop_clients-detail_reset-service-record-link_result-body",
        );

        fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
        expect(onCopy).toHaveBeenCalledWith(serviceRecordUrl);
    });

    it("shows the saved names in the household result while copying the original rank and URL", () => {
        const onCopy = jest.fn();
        const url = "https://example.test/first";
        render(
            <ServiceRecordLinkResetResultModal
                data-component="desktop_clients_page_modals_reset-service-record-link-result"
                open
                household={{
                    babyCount: 2,
                    skippedRanks: [2],
                    skippedLabels: ["둘째(이애기)"],
                    links: [{ activeRank: 1, url, label: "첫째(이아기)" }],
                }}
                onClose={jest.fn()}
                onCopy={onCopy}
            />,
        );

        expect(screen.getByRole("textbox", { name: "첫째(이아기)" })).toHaveValue(url);
        expect(screen.getByText("둘째(이애기) 링크는 재설정하지 못했어요.")).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
        expect(onCopy.mock.calls).toEqual([[`첫째: ${url}`]]);
    });

    it.each(["desktop_clients_page_modals_reset-service-record-link-result", undefined])(
        "uses the body path for each baby URL when a caller supplies a component name (%s)", (dataComponent) => {
            render(
                <ServiceRecordLinkResetResultModal
                    data-component={dataComponent}
                    open
                    household={{
                        babyCount: 2,
                        skippedRanks: [],
                        links: [
                            { activeRank: 1, url: "https://mobile.test/first" },
                            { activeRank: 2, url: "https://mobile.test/second" },
                        ],
                    }}
                    onClose={jest.fn()}
                    onCopy={jest.fn()}
                />,
            );

            const fields = [screen.getByRole("textbox", { name: "첫째" }), screen.getByRole("textbox", { name: "둘째" })];
            const bodyName = dataComponent ? `${dataComponent}_body` : "desktop_clients-detail_reset-service-record-link_result-body";
            fields.forEach((field, index) => {
                expect(field.parentElement?.closest("[data-component]")).toHaveAttribute("data-component", bodyName);
                if (dataComponent) {
                    expect(field).toHaveAttribute("data-component", `${bodyName}_baby-${index + 1}-url`);
                } else {
                    expect(field).not.toHaveAttribute("data-component");
                }
            });
        },
    );
});
