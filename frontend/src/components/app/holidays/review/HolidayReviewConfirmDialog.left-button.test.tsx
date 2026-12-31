import { render, screen } from "@testing-library/react";

import { HolidayReviewConfirmDialog } from "./HolidayReviewConfirmDialog";

it("the left button uses the secondary text colour", () => {
  render(
    <HolidayReviewConfirmDialog
      open
      eventLabel="10/5 대체공휴일(개천절) 추가"
      count={2}
      onConfirm={jest.fn()}
      onOpenChange={jest.fn()}
      dataComponent="desktop_holidays_review"
    />,
  );

  const cancel = screen.getByRole("button", { name: "취소" });
  expect(cancel).toHaveClass("text-v3-text-secondary");
  expect(cancel).not.toHaveClass("text-v3-text-muted");
});
