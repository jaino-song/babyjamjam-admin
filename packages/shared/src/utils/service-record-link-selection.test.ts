import type {
    AdminServiceRecordCaseSummary,
    PrepareServiceRecordLinkResponse,
    ResetServiceRecordLinkResponse,
    ServiceRecordAssignment,
} from "../types/service-record";
import {
    preparedServiceRecordMembers,
    resetServiceRecordHousehold,
    serviceRecordHouseholdResetDisplay,
    serviceRecordHouseholdResetLinks,
    serviceRecordHouseholdResetPlan,
    serviceRecordResetResultBabyLabel,
    serviceRecordResetUrl,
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
const firstRequest = {
    scheduleId: 11,
    request: { employeeId: 31, members: [firstTarget] },
    ranksByCaseId: new Map([["first", 1]]),
};

it("resets both twins for one caregiver in one request", () => {
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases: [first, second] })).toEqual({
        requests: [{ scheduleId: 11, request: group, ranksByCaseId: new Map([["first", 1], ["second", 2]]) }],
        babyCount: 2, skippedRanks: [],
    });
});

it.each([[11, 32], [12, 31]])("splits reset requests by both schedule (%s) and caregiver (%s)", (scheduleId, employeeId) => {
    const cases = [first, { ...second, linkAssignments: [{ scheduleId, employeeId, assignmentVersion: 7 }] }];
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases })).toEqual({
        requests: [
            firstRequest,
            { scheduleId, request: { employeeId, members: [secondTarget] }, ranksByCaseId: new Map([["second", 2]]) },
        ],
        babyCount: 2, skippedRanks: [],
    });
});

it("uses a group reset for a single baby with a case assignment", () => {
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases: [{ ...first, babyCount: 1 }] })).toEqual({
        requests: [firstRequest],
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
        requests: [firstRequest],
        babyCount: 1, skippedRanks: [],
    });
});

it("reports the active twin whose completed case has no link assignment", () => {
    const cases = [first, { ...second, status: "COMPLETED", linkAssignments: [] }];
    expect(serviceRecordHouseholdResetPlan({ assignments: [], cases })).toEqual({
        requests: [firstRequest],
        babyCount: 2, skippedRanks: [2],
    });
});

const members = [
    { ...secondTarget, babyId: "baby-2", activeRank: 2, serviceRecordUrl: "https://mobile.test/second", expiresAt: "" },
    { ...firstTarget, babyId: "baby-1", activeRank: 1, serviceRecordUrl: "https://mobile.test/first", expiresAt: "" },
];
const response = { kind: "group", employeeId: 31, members } as const;

it("uses the saved name when the individual reset member matches the active case", () => {
    const result = { ...response, members: [members[0]] };
    expect(serviceRecordResetResultBabyLabel(result, { ...second, babyName: " 이애기 " })).toBe("둘째(이애기)");
});

it("does not use a label from another case even when the baby ID and rank match", () => {
    const result = { ...response, members: [{ ...members[0], caseId: first.caseId }] };
    expect(serviceRecordResetResultBabyLabel(result, { ...second, babyName: "이애기" })).toBeNull();
});

it.each([
    { scenario: "missing case", record: undefined },
    { scenario: "retired case", record: { ...second, retired: true } },
    { scenario: "single birth", record: { ...second, rank: 1, babyCount: 1 } },
    { scenario: "blank case ID", record: { ...second, caseId: " " } },
    { scenario: "blank baby ID", record: { ...second, babyId: " " } },
])("omits the reset result label for a $scenario", ({ record }) => {
    const result = {
        ...response,
        members: [{
            ...members[0],
            caseId: record?.caseId ?? members[0].caseId,
            babyId: record?.babyId ?? members[0].babyId,
            activeRank: record?.rank ?? members[0].activeRank,
        }],
    };
    expect(serviceRecordResetResultBabyLabel(result, record)).toBeNull();
});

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

it.each([false, true])("rejects a renumbered third baby after both caregiver requests settle (second request settles first: %s)", async (secondSettlesFirst) => {
    const thirdTarget = { caseId: "third", assignmentVersion: 8 };
    const third = {
        ...first, ...thirdTarget, babyId: "baby-3", rank: 3,
        linkAssignments: [{ scheduleId: 11, employeeId: 32, assignmentVersion: 8 }],
    };
    const cases = [first, second, third].map((record) => ({ ...record, babyCount: 3 }));
    const plan = serviceRecordHouseholdResetPlan({ assignments: [], cases });
    const renumbered: ResetServiceRecordLinkResponse = {
        kind: "group", employeeId: 32,
        members: [{ ...members[0], ...thirdTarget, babyId: "baby-3", serviceRecordUrl: "https://mobile.test/third" }],
    };
    let finishRequest!: (value: ResetServiceRecordLinkResponse) => void;
    const pendingRequest = new Promise<ResetServiceRecordLinkResponse>((resolve) => { finishRequest = resolve; });
    const reset = jest.fn()
        .mockReturnValueOnce(secondSettlesFirst ? pendingRequest : Promise.resolve(response))
        .mockReturnValueOnce(secondSettlesFirst ? Promise.resolve(renumbered) : pendingRequest);
    const onSettled = jest.fn();
    const result = resetServiceRecordHousehold(plan, reset);
    void result.then(onSettled, onSettled);

    expect(reset.mock.calls).toEqual([[11, group], [11, { employeeId: 32, members: [thirdTarget] }]]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onSettled).not.toHaveBeenCalled();

    finishRequest(secondSettlesFirst ? response : renumbered);
    await expect(result).rejects.toThrow("Unexpected service record reset target");
});

it("accepts the response rank when the overview rank is null", async () => {
    const cases = [{ ...first, babyName: " 이아기 " }, { ...second, rank: null, babyName: "이애기" }];
    const plan = serviceRecordHouseholdResetPlan({ assignments: [], cases });
    const reset = jest.fn().mockResolvedValue(response);

    await expect(resetServiceRecordHousehold(plan, reset)).resolves.toEqual({
        babyCount: 2,
        skippedRanks: [],
        links: [
            { activeRank: 1, url: "https://mobile.test/first", label: "첫째(이아기)" },
            { activeRank: 2, url: "https://mobile.test/second" },
        ],
    });
});

it("keeps reordered links and skipped labels bound to their own saved case without adding names to copy text", async () => {
    const third = { ...second, caseId: "third", babyId: "baby-3", rank: 3, babyCount: 3, babyName: " 김별 ", linkAssignments: [] };
    const cases = [third, { ...second, babyCount: 3, babyName: "이애기" }, { ...first, babyCount: 3, babyName: " 이아기 " }];
    const plan = serviceRecordHouseholdResetPlan({ assignments: [], cases });
    const reorderedRequest = { employeeId: 31, members: [secondTarget, firstTarget] };
    expect(plan).toEqual({
        requests: [{
            scheduleId: 11,
            request: reorderedRequest,
            ranksByCaseId: new Map([["second", 2], ["first", 1]]),
            labelsByCaseId: new Map([
                ["second", { babyId: "baby-2", label: "둘째(이애기)" }],
                ["first", { babyId: "baby-1", label: "첫째(이아기)" }],
            ]),
        }],
        babyCount: 3,
        skippedRanks: [3],
        skippedLabels: ["셋째(김별)"],
    });
    const reset = jest.fn().mockResolvedValue({ ...response, members: [members[1], members[0]] });
    const result = await resetServiceRecordHousehold(plan, reset);
    const links = [
        { activeRank: 1, url: "https://mobile.test/first", label: "첫째(이아기)" },
        { activeRank: 2, url: "https://mobile.test/second", label: "둘째(이애기)" },
    ];

    expect(reset.mock.calls).toEqual([[11, reorderedRequest]]);
    expect(result).toEqual({ babyCount: 3, skippedRanks: [3], skippedLabels: ["셋째(김별)"], links });
    expect(serviceRecordHouseholdResetDisplay(result)).toEqual({
        fields: links,
        copyText: "첫째: https://mobile.test/first\n둘째: https://mobile.test/second",
        skippedLabels: "셋째(김별)",
    });
});

it("does not borrow a name from a skipped case, a mismatched baby, or a different case's count", async () => {
    const cases = [
        { ...first, babyName: "이아기" },
        { ...second, babyCount: null, babyName: "이애기" },
        { ...second, caseId: "skipped", babyId: "baby-skipped", babyName: "  ", linkAssignments: [] },
    ];
    const plan = serviceRecordHouseholdResetPlan({ assignments: [], cases });
    const reset = jest.fn().mockResolvedValue({ ...response, members: [members[0], { ...members[1], babyId: "other" }] });
    const result = await resetServiceRecordHousehold(plan, reset);

    expect(serviceRecordHouseholdResetDisplay(result)).toEqual({
        fields: [
            { activeRank: 1, url: "https://mobile.test/first", label: "첫째" },
            { activeRank: 2, url: "https://mobile.test/second", label: "둘째" },
        ],
        copyText: "첫째: https://mobile.test/first\n둘째: https://mobile.test/second",
        skippedLabels: "둘째",
    });
});

it("returns each validated URL with its active rank", () => {
    expect(serviceRecordHouseholdResetLinks(response, group)).toEqual([
        { activeRank: 1, url: "https://mobile.test/first" },
        { activeRank: 2, url: "https://mobile.test/second" },
    ]);
});

const preparedLinkToken = `efl_bundle__${"c".repeat(35)}`;
const serviceRecordUrl = `https://mobile.test/service-record/${preparedLinkToken}`;
const bundleId = "20000000-0000-4000-8000-000000000001";
const bundle = {
    kind: "group",
    version: 2,
    employeeId: 31,
    bundleId,
    serviceRecordUrl,
    members: [...members].sort((left, right) => left.activeRank - right.activeRank).map((member, index) => ({
        ...member,
        caseId: `10000000-0000-4000-8000-00000000000${index + 1}`,
        serviceRecordUrl,
        preparedLinkToken,
    })),
    householdBabyCount: 2,
    buttonUrl: serviceRecordUrl,
    previewContent: `제공기록지 링크\n${serviceRecordUrl}`,
} satisfies PrepareServiceRecordLinkResponse;
const targets = bundle.members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion }));
const bundleRequest = { employeeId: 31, members: targets };

it("keeps the ordered bundle targets for send and reset while displaying and copying the URL once", () => {
    expect(preparedServiceRecordMembers(bundle, 31, [...targets].reverse()))
        .toEqual(targets.map((target) => ({ ...target, preparedLinkToken })));
    const links = serviceRecordHouseholdResetLinks(bundle, bundleRequest);
    expect(links).toEqual([
        { activeRank: 1, url: serviceRecordUrl, bundleId },
        { activeRank: 2, url: serviceRecordUrl, bundleId },
    ]);
    expect(serviceRecordHouseholdResetDisplay({ babyCount: 2, skippedRanks: [], links: links ?? [] })).toEqual({
        fields: [{ activeRank: 1, url: serviceRecordUrl, label: "첫째, 둘째" }],
        copyText: `첫째, 둘째: ${serviceRecordUrl}`,
        skippedLabels: "",
    });
});

it("rejects a prepared bundle whose highest active rank exceeds the household baby count", () => {
    expect(preparedServiceRecordMembers({ ...bundle, householdBabyCount: 1 }, 31, targets)).toBeUndefined();
});

const singleMemberBundle = { ...bundle, members: [bundle.members[1]] };

it("rejects a bundle response when resolving an individual reset URL", () => {
    const request = { ...bundleRequest, members: [targets[1]] };
    expect(serviceRecordResetUrl(singleMemberBundle, request)).toBeUndefined();
});

it("omits the individual reset label for a bundle response", () => {
    const record = { ...second, caseId: singleMemberBundle.members[0].caseId, babyName: "이애기" };
    expect(serviceRecordResetResultBabyLabel(singleMemberBundle, record)).toBeNull();
});

it("rejects a household reset response with an unsupported group version", () => {
    const unsupportedResponse = { ...response, version: 3 as const };
    // @ts-expect-error An API response can contain a version outside the declared union.
    expect(serviceRecordHouseholdResetLinks(unsupportedResponse, group)).toBeUndefined();
});

it("rejects a prepared response with an unsupported group version", () => {
    const unsupportedResponse = {
        ...response,
        version: 3 as const,
        householdBabyCount: 2,
        buttonUrl: null,
        previewContent: members.map((member) => member.serviceRecordUrl).join("\n"),
        members: members.map((member) => ({ ...member, preparedLinkToken: `prepared-${member.caseId}` })),
    };
    // @ts-expect-error An API response can contain a version outside the declared union.
    expect(preparedServiceRecordMembers(unsupportedResponse, group.employeeId, group.members)).toBeUndefined();
});

it("rejects bundle scope, link, token and preview mismatches", () => {
    expect(preparedServiceRecordMembers({ ...bundle, version: 1 as const }, 31, targets)).toBeUndefined();
    expect(preparedServiceRecordMembers({ ...bundle, buttonUrl: null }, 31, targets)).toBeUndefined();
    expect(preparedServiceRecordMembers({
        ...bundle, previewContent: `${bundle.previewContent}\n${serviceRecordUrl}`,
    }, 31, targets)).toBeUndefined();
    expect(preparedServiceRecordMembers({
        ...bundle, previewContent: `링크${serviceRecordUrl}`,
    }, 31, targets)).toBeUndefined();
    expect(preparedServiceRecordMembers({
        ...bundle,
        members: [bundle.members[0], { ...bundle.members[1], preparedLinkToken: `${preparedLinkToken.slice(0, -1)}d` }],
    }, 31, targets)).toBeUndefined();
    expect(serviceRecordHouseholdResetLinks(bundle, {
        ...bundleRequest, members: [targets[0], { ...targets[1], assignmentVersion: 8 }],
    })).toBeUndefined();
    expect(serviceRecordHouseholdResetLinks({ ...bundle, bundleId: "invalid" }, bundleRequest)).toBeUndefined();
    expect(serviceRecordHouseholdResetLinks({
        ...bundle, members: [bundle.members[0], { ...bundle.members[1], serviceRecordUrl: "https://mobile.test/other" }],
    }, bundleRequest)).toBeUndefined();
    expect(serviceRecordHouseholdResetLinks({
        ...bundle, members: [...bundle.members].reverse(),
    }, bundleRequest)).toBeUndefined();
    expect(serviceRecordHouseholdResetLinks({ ...bundle, members: [bundle.members[0]] }, {
        ...bundleRequest, members: [targets[0]],
    })).toBeUndefined();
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
