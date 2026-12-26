import { getMobileClientBadges } from "../badges";

import type { Client } from "../types";

const BASE_CLIENT: Client = {
  id: 1,
  name: "테스트 고객",
  createdAt: null,
  updatedAt: null,
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: null,
  phone: null,
  primaryEmployee: { id: 1, name: "최가나" },
  secondaryEmployee: null,
  type: "A통합1형",
  duration: 10,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: "2026-07-01",
  endDate: "2026-07-10",
  careCenter: false,
  voucherClient: false,
  breastPump: true,
  serviceStatus: "active",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
};

describe("getMobileClientBadges", () => {
  it("uses frontend client badge priority and labels for mobile surfaces", () => {
    expect(getMobileClientBadges(BASE_CLIENT).map((badge) => badge.label)).toEqual([
      "계약서 필요",
      "진행중",
      "유축기 대여",
    ]);
  });

  it("does not synthesize dashboard-only action labels", () => {
    expect(getMobileClientBadges(BASE_CLIENT).map((badge) => badge.label)).not.toContain("발송 대기");
  });

  it("keeps the service status badge for an active service", () => {
    const badges = getMobileClientBadges({
      ...BASE_CLIENT,
    });

    expect(badges.find((badge) => badge.key === "service_status")).toEqual(
      expect.objectContaining({
        status: "active",
        label: "진행중",
        tone: "primary",
      }),
    );
  });
});

describe("getMobileClientBadges legacy fallback for a revoke-requested contract (040/045)", () => {
  it("renders the 철회 요청됨 warning badge instead of 계약서 필요", () => {
    const badges = getMobileClientBadges({ ...BASE_CLIENT, documentStatus: "revoke_requested" });

    expect(badges.some((badge) => badge.key === "contract_required")).toBe(false);
    expect(badges[0]).toEqual(expect.objectContaining({ key: "contract_status", label: "철회 요청됨", tone: "orange" }));
  });

  it("keeps the real service-status badge and the rest, so no badge or +N count is lost", () => {
    const withRevoke = getMobileClientBadges({ ...BASE_CLIENT, documentStatus: "revoke_requested" });
    const plain = getMobileClientBadges({ ...BASE_CLIENT, documentStatus: "completed" });

    expect(withRevoke.map((badge) => badge.label)).toEqual(["철회 요청됨", "진행중", "유축기 대여"]);
    // Same count as a client with an ordinary contract (진행중 + 유축기 대여) plus the warning.
    expect(withRevoke).toHaveLength(plain.length + 1);
    expect(new Set(withRevoke.map((badge) => badge.key)).size).toBe(withRevoke.length);
  });

  it("keeps 계약서 필요 for a revoked contract", () => {
    const badges = getMobileClientBadges({ ...BASE_CLIENT, documentStatus: "revoked" });

    expect(badges[0]).toEqual(expect.objectContaining({ key: "contract_required", label: "계약서 필요" }));
  });

  it("shows 정보 불일치 as an orange warning after the service status, keeping the avatar tone", () => {
    const badges = getMobileClientBadges({
      ...BASE_CLIENT,
      breastPump: false,
      badges: [
        { key: "contract_info_mismatch", status: "review", label: "정보 불일치", tone: "warning", priority: 5 },
        { key: "service_status", status: "active", label: "진행중", tone: "primary", priority: 20 },
      ],
    });

    expect(badges.map((badge) => badge.label)).toEqual(["진행중", "정보 불일치"]);
    expect(badges[0].tone).toBe("primary");
    expect(badges[1]).toEqual(expect.objectContaining({ key: "contract_info_mismatch", tone: "orange", priority: 25 }));
  });

  describe("기록 미완료", () => {
    const COMPLETED: Client = { ...BASE_CLIENT, serviceStatus: "completed", breastPump: false, documentStatus: "completed" };

    it("keeps the server-made 기록 미완료 badge in the orange warning tone", () => {
      const badges = getMobileClientBadges({
        ...COMPLETED,
        serviceRecordOverdue: true,
        badges: [{ key: "service_status", status: "recordIncomplete", label: "기록 미완료", tone: "warning" }],
      });

      expect(badges).toEqual([expect.objectContaining({ label: "기록 미완료", tone: "orange" })]);
    });

    it("replaces a stale 완료 service badge when the record is overdue", () => {
      const badges = getMobileClientBadges({
        ...COMPLETED,
        serviceRecordOverdue: true,
        badges: [{ key: "service_status", status: "completed", label: "완료" }],
      });

      expect(badges.map((badge) => badge.label)).toEqual(["기록 미완료"]);
      expect(badges[0].tone).toBe("orange");
    });

    it("builds the badge from the client fields when the server sent no badge list", () => {
      expect(getMobileClientBadges({ ...COMPLETED, serviceRecordOverdue: true }).map((badge) => badge.label))
        .toEqual(["기록 미완료"]);
    });

    it.each([false, undefined])("shows 완료 in green when the overdue flag is %s", (serviceRecordOverdue) => {
      const badges = getMobileClientBadges({
        ...COMPLETED,
        serviceRecordOverdue,
        badges: [{ key: "service_status", status: "completed", label: "완료" }],
      });

      expect(badges).toEqual([expect.objectContaining({ label: "완료", tone: "green" })]);
    });
  });
});
