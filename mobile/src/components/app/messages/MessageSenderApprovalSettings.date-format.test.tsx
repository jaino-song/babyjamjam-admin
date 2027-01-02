import { render, screen } from "@testing-library/react";

import { MessageSenderApprovalSettings } from "./MessageSenderApprovalSettings";

it.each([null, "", "invalid"])("shows an approval timestamp in Korea time and a placeholder for %s", (approvedAt) => {
  render(
    <MessageSenderApprovalSettings
      approval={{
        approvalStatus: "pending",
        isApproved: false,
        canRequest: true,
        requestedAt: "2026-12-31T15:04:05Z",
        approvedAt,
      }}
      isLoading={false}
      isSubmitting={false}
      onSubmit={jest.fn()}
    />,
  );

  expect(screen.getByText("2027.01.01 00:04")).toBeInTheDocument();
  expect(screen.getByText("아직 없음")).toBeInTheDocument();
});
