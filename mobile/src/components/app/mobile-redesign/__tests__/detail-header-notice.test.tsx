import { render, screen } from "@testing-library/react";

import { MobileDetailHeader, type DetailHeaderBadge } from "../detail-sheet";

const headerProps = {
  "data-component": "mobile_clients_detail_header",
  name: "테스트 고객",
  avatar: "테",
  title: "테스트 고객",
};
const badges: DetailHeaderBadge[] = [
  { label: "진행중", tone: "green" },
  { label: "방문", tone: "muted" },
];
const noticeText = "제공기록지가 완료되지 않았습니다. 확인해 주세요";
const titleGroupSelector = '[data-component="mobile_clients_detail_header_title-group"]';

it("renders the warning notice and its icon after the header badges", () => {
  const { container } = render(
    <MobileDetailHeader
      {...headerProps}
      badges={badges}
      notice={{ icon: <svg data-testid="notice-icon" />, content: noticeText }}
    />,
  );

  const notice = screen.getByRole("status");
  const titleGroup = container.querySelector(titleGroupSelector);
  const badgeGroup = titleGroup?.querySelector(".client-detail-badges");
  expect(notice).toHaveTextContent(noticeText);
  expect(notice).toHaveClass("client-detail-notice");
  expect(notice).toHaveAttribute("data-slot", "client-detail-notice");
  expect(notice).toHaveAttribute("data-tone", "warning");
  expect(notice).toHaveAttribute("data-component", "mobile_clients_detail_header_title-group_notice");
  expect(titleGroup?.lastElementChild).toBe(notice);
  expect(notice.previousElementSibling).toBe(badgeGroup);
  expect(notice.firstChild).toBe(screen.getByTestId("notice-icon"));

  const text = notice.querySelector("span.client-detail-notice-text");
  expect(text).toHaveAttribute("data-slot", "client-detail-notice-text");
  expect(text).toHaveTextContent(noticeText);
});

it("renders the notice directly after the name when there are no badges", () => {
  const { container } = render(
    <MobileDetailHeader {...headerProps} notice={{ content: noticeText }} />,
  );

  const notice = screen.getByRole("status");
  const titleGroup = container.querySelector(titleGroupSelector);
  expect(titleGroup?.lastElementChild).toBe(notice);
  expect(notice.previousElementSibling).toBe(screen.getByText(headerProps.title));
});

it.each([
  { state: "null", noticeProps: { notice: null } },
  { state: "omitted", noticeProps: {} },
])("keeps the name and badges unchanged when the notice is $state", ({ noticeProps }) => {
  const { container } = render(<MobileDetailHeader {...headerProps} badges={badges} {...noticeProps} />);

  const titleGroup = container.querySelector(titleGroupSelector);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(container.querySelector(".client-detail-notice")).not.toBeInTheDocument();
  expect(Array.from(titleGroup?.children ?? [])).toEqual([
    screen.getByText(headerProps.title),
    container.querySelector(".client-detail-badges"),
  ]);
});
