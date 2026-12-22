import type {
    AdminServiceRecordCaseSummary,
    ResetServiceRecordLinkResponse,
    ServiceRecordAssignment,
} from "../types/service-record";
import {
    resetServiceRecordHousehold,
    serviceRecordHouseholdResetLinks,
    serviceRecordHouseholdResetPlan,
} from "./service-record-link-selection";

const first: AdminServiceRecordCaseSummary = {
    caseId: "first", babyId: "baby-1", rank: 1, babyCount: 2, legacyName: null, retired: false,
    status: "IN_PROGRESS", assignees: [], totalSessions: 10, submittedSessions: 1,
    linkAssignments: [{ scheduleId: 11, employeeId: 31, assignmentVersion: 3 }],
};
const second: AdminServiceRecordCaseSummary = {
    ...first, caseId: "second", babyId: "baby-2", rank: 2,
    linkAssignments: [{ scheduleId: 11, employeeId: 31, assignmentVersion: 7 }],
};
const firstTarget = { caseId: "first", assignmentVersion: 3 };
const secondTarget = { caseId: "second", assignmentVersion: 7 };
const group = { employeeId: 31, members: [firstTarget, secondTarget] };

it("resets both twins for one caregiver in one request", () => {
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases: [first, second] })).toEqual({
        requests: [{ scheduleId: 11, request: group }], babyCount: 2, skippedRanks: [],
    });
});

it.each([[11, 32], [12, 31]])("splits reset requests by both schedule (%s) and caregiver (%s)", (scheduleId, employeeId) => {
    const cases = [first, { ...second, linkAssignments: [{ scheduleId, employeeId, assignmentVersion: 7 }] }];
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases })).toEqual({
        requests: [
            { scheduleId: 11, request: { employeeId: 31, members: [firstTarget] } },
            { scheduleId, request: { employeeId, members: [secondTarget] } },
        ],
        babyCount: 2, skippedRanks: [],
    });
});

it("uses a group reset for a single baby with a case assignment", () => {
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases: [{ ...first, babyCount: 1 }] })).toEqual({
        requests: [{ scheduleId: 11, request: { employeeId: 31, members: [firstTarget] } }],
        babyCount: 1, skippedRanks: [],
    });
});

it("falls back to an empty request for a legacy assignment", () => {
    const assignments = [{ scheduleId: 11, replaced: false, employee: { id: 31 } }] as ServiceRecordAssignment[];
    expect(serviceRecordHouseholdResetPlan({ assignments })).toEqual({
        requests: [{ scheduleId: 11, request: {} }], babyCount: 1, skippedRanks: [],
    });
    expect(serviceRecordHouseholdResetPlan({ assignments, legacyLinkAssignment: null }).requests).toEqual([]);
});

it("omits a retired case from requests and skipped active babies", () => {
    const cases = [{ ...first, babyCount: 1 }, { ...second, retired: true }];
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases })).toEqual({
        requests: [{ scheduleId: 11, request: { employeeId: 31, members: [firstTarget] } }],
        babyCount: 1, skippedRanks: [],
    });
});

it("reports the active twin whose completed case has no link assignment", () => {
    const cases = [first, { ...second, status: "COMPLETED", linkAssignments: [] }];
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases })).toEqual({
        requests: [{ scheduleId: 11, request: { employeeId: 31, members: [firstTarget] } }],
        babyCount: 2, skippedRanks: [2],
    });
});

const members = [
    { ...secondTarget, babyId: "baby-2", activeRank: 2, serviceRecordUrl: "https://mobile.test/second", expiresAt: "" },
    { ...firstTarget, babyId: "baby-1", activeRank: 1, serviceRecordUrl: "https://mobile.test/first", expiresAt: "" },
];
const response = { kind: "group", employeeId: 31, members } as const;

it("merges successful resets for two caregivers and returns links in rank order", async () => {
    const secondWithOtherCaregiver = {
        ...second,
        linkAssignments: [{ scheduleId: 11, employeeId: 32, assignmentVersion: 7 }],
    };
    const plan = serviceRecordHouseholdResetPlan({ assignments: [], cases: [secondWithOtherCaregiver, first] });
    const reset = jest.fn()
        .mockResolvedValueOnce({ kind: "group", employeeId: 32, members: [members[0]] })
        .mockResolvedValueOnce({ kind: "group", employeeId: 31, members: [members[1]] });

    const result = await resetServiceRecordHousehold(plan, reset);

    expect(reset.mock.calls).toEqual([
        [11, { employeeId: 32, members: [secondTarget] }],
        [11, { employeeId: 31, members: [firstTarget] }],
    ]);
    expect(result).toEqual({
        babyCount: 2,
        skippedRanks: [],
        links: [
            { activeRank: 1, url: "https://mobile.test/first" },
            { activeRank: 2, url: "https://mobile.test/second" },
        ],
    });
});

it("returns each validated URL with its active rank", () => {
    expect(serviceRecordHouseholdResetLinks(response, group)).toEqual([
        { activeRank: 1, url: "https://mobile.test/first" },
        { activeRank: 2, url: "https://mobile.test/second" },
    ]);
});

it.each<ResetServiceRecordLinkResponse>([
    { serviceRecordUrl: "https://mobile.test/legacy", expiresAt: "" },
    { ...response, employeeId: 32 },
    { ...response, members: [members[0]] },
    { ...response, members: [members[0], members[0]] },
    { ...response, members: [members[0], { ...members[1], caseId: "other" }] },
    { ...response, members: [members[0], { ...members[1], assignmentVersion: 4 }] },
])("rejects a mismatched group response (%j)", (mismatch) => {
    expect(serviceRecordHouseholdResetLinks(mismatch, group)).toBeUndefined();
});
