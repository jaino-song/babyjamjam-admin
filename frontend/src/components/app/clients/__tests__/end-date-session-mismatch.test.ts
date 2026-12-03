import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";

import { getLastPlannedSessionDate, readLastPlannedSessionDate } from "../end-date-session-mismatch";

jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: { getClientOverview: jest.fn() },
}));

const mockOverview: jest.Mock = serviceRecordsApi.getClientOverview as jest.Mock;
const active = { caseId: "A", retired: false };
const sibling = { caseId: "B", retired: false };
const retired = { caseId: "C", retired: true };
const cases = [active, sibling, retired];

const entry = (sessionIndex: number, serviceDate: string) => ({
  sessionIndex, serviceDate, originalDate: "2026-09-01",
  assignmentId: "assignment-1", scheduleId: 1, employeeId: 1, provenanceVersion: "v1",
});
const selected = (id: string, ...entries: ReturnType<typeof entry>[]) => ({
  record: { id }, scheduleProjection: { entries, blockingReasons: [] },
});

describe("getLastPlannedSessionDate", () => {
  it("uses the highest session index, not the array order or the latest date within one record", () => {
    expect(getLastPlannedSessionDate([{
      cases: [active],
      ...selected("A", entry(1, "2026-09-17"), entry(3, "2026-09-16"), entry(2, "2026-09-15")),
    }])).toBe("2026-09-16");
  });

  it("uses the latest last-session date across active records and ignores a retired record", () => {
    expect(getLastPlannedSessionDate([
      { cases, record: null },
      selected("A", entry(1, "2026-09-15")),
      selected("B", entry(1, "2026-09-17")),
      selected("C", entry(1, "2026-09-25")),
    ])).toBe("2026-09-17");
  });

  it.each([
    ["a blocked projection", {
      entries: [entry(1, "2026-09-25")],
      blockingReasons: [{ code: "BLOCKED", message: "unavailable" }],
    }],
    ["an empty projection", { entries: [], blockingReasons: [] }],
    ["a missing projection", undefined],
  ])("ignores %s", (_label, projection) => {
    const unavailable = { record: { id: "B" }, scheduleProjection: projection };
    expect(getLastPlannedSessionDate([{ cases }, selected("A", entry(1, "2026-09-15")), unavailable]))
      .toBe("2026-09-15");
    expect(getLastPlannedSessionDate([{ cases }, unavailable])).toBeNull();
  });

  it("ignores a projection without a selected active record", () => {
    const { scheduleProjection } = selected("A", entry(1, "2026-09-15"));
    expect(getLastPlannedSessionDate([
      { cases, record: null, scheduleProjection },
      selected("unknown", entry(1, "2026-09-15")),
    ])).toBeNull();
  });
});

describe("readLastPlannedSessionDate", () => {
  beforeEach(() => mockOverview.mockReset());

  it("uses the first response for a single already selected active record", async () => {
    mockOverview.mockResolvedValue({ data: { cases: [active], ...selected("A", entry(1, "2026-09-15")) } });
    await expect(readLastPlannedSessionDate(2)).resolves.toEqual({ status: "known", date: "2026-09-15" });
    expect(mockOverview.mock.calls).toEqual([[2]]);
  });

  it("reads each active record separately when the first response is ambiguous", async () => {
    mockOverview.mockImplementation((_clientId, caseId?: string) => Promise.resolve({
      data: caseId === undefined ? { cases, record: null }
        : selected(caseId, entry(1, caseId === "A" ? "2026-09-15" : "2026-09-17")),
    }));
    await expect(readLastPlannedSessionDate(2)).resolves.toEqual({ status: "known", date: "2026-09-17" });
    expect(mockOverview.mock.calls).toEqual([[2], [2, "A"], [2, "B"]]);
  });

  it("returns unknown if any case read rejects, even when another has a valid date", async () => {
    mockOverview.mockResolvedValueOnce({ data: { cases, ...selected("A", entry(1, "2026-09-15")) } });
    mockOverview.mockRejectedValueOnce({ response: { status: 404 } });
    await expect(readLastPlannedSessionDate(2)).resolves.toEqual({ status: "unknown" });
    expect(mockOverview.mock.calls).toEqual([[2], [2, "B"]]);
  });

  it("returns unknown when getClientOverview throws synchronously", async () => {
    mockOverview.mockImplementation(() => { throw new TypeError("missing response"); });
    await expect(readLastPlannedSessionDate(2)).resolves.toEqual({ status: "unknown" });
  });
});
