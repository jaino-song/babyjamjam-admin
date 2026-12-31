import { render, screen } from "@testing-library/react";
import { ServiceRecordTerminationBanner } from "./ServiceRecordTerminationBanner";

const COMPONENT = "mobile_service-record_termination-notice";

it("shows the termination day in Korean on the service-record alert", () => {
    render(<ServiceRecordTerminationBanner data-component={COMPONENT} termination={{ day: "2026-12-10", closesAt: "2026-12-10T15:00:00.000Z" }} />);

    const banner = screen.getByRole("alert");
    expect(banner).toHaveTextContent("서비스가 중단되었어요. 오늘 23:59까지 12월 10일까지의 기록만 제출할 수 있어요.");
    expect(banner).toHaveAttribute("data-component", COMPONENT);
    expect(banner).toHaveAttribute("data-source-component", "ServiceRecordTerminationBanner");
});

it("formats a single-digit termination month and day without leading zeros", () => {
    render(<ServiceRecordTerminationBanner data-component={COMPONENT} termination={{ day: "2026-01-05", closesAt: "2026-01-05T15:00:00.000Z" }} />);

    expect(screen.getByRole("alert")).toHaveTextContent("서비스가 중단되었어요. 오늘 23:59까지 1월 5일까지의 기록만 제출할 수 있어요.");
});

it("does not render an alert when the context has no termination", () => {
    const { container } = render(<ServiceRecordTerminationBanner data-component={COMPONENT} termination={undefined} />);

    expect(container).toBeEmptyDOMElement();
});
