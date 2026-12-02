import { compactDashboardBadges, type DashboardStatusBadge } from "../dashboard-badges";

describe("compactDashboardBadges", () => {
  it("keeps meaningful badges visible when more than two states overlap", () => {
    const badges: DashboardStatusBadge[] = [
      { label: "계약서 필요", tone: "burgundy", order: 10 },
      { label: "진행중", tone: "primary", order: 20 },
      { label: "유축기 대여", tone: "primary", order: 30 },
    ];

    expect(compactDashboardBadges(badges)).toEqual([
      { label: "계약서 필요", tone: "burgundy", order: 10 },
      { label: "진행중", tone: "primary", order: 20 },
    ]);
  });

  it("does not synthesize ellipsis as a status badge", () => {
    const badges: DashboardStatusBadge[] = [
      { label: "계약서 필요", tone: "burgundy", order: 10 },
      { label: "진행중", tone: "primary", order: 20 },
      { label: "유축기 대여", tone: "primary", order: 30 },
    ];

    expect(compactDashboardBadges(badges).map((badge) => badge.label)).not.toContain("...");
  });

  it("deduplicates badge labels and keeps the first badge when priorities tie", () => {
    const badges: DashboardStatusBadge[] = [
      { label: "계약서 필요", tone: "burgundy", order: 10 },
      { label: "진행중", tone: "primary", order: 20 },
      { label: "계약서 필요", tone: "orange", order: 10 },
      { label: "진행중", tone: "muted", order: 20 },
    ];

    expect(compactDashboardBadges(badges)).toEqual(badges.slice(0, 2));
  });
});
