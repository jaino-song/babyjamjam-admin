import { allowServiceRecordLinkRequest } from "./service-record-link-request";

const requestId = "53b70f83-178e-4a8f-a0a3-e506dc131069";
const caseId = "10000000-0000-4000-8000-000000000001";
const group = { employeeId: 31, members: [{ caseId, assignmentVersion: 3, preparedLinkToken: `efl_${"a".repeat(43)}` }] };

it("allows an optional UUID only for group send", () => {
    expect(allowServiceRecordLinkRequest("send", { ...group, requestId })).toEqual({ body: { ...group, requestId } });
    expect(allowServiceRecordLinkRequest("send", group)).toEqual({ body: group });
});

it.each([null, 3, "", "not-a-uuid", "00000000-0000-zzz0-8000-000000000001"])("rejects invalid requestId %j", (invalid) => {
    expect(allowServiceRecordLinkRequest("send", { ...group, requestId: invalid })).toEqual({ pointer: "/requestId" });
});

it("rejects send IDs on other actions and the legacy form", () => {
    expect(allowServiceRecordLinkRequest("send", { caseId, requestId })).toEqual({ pointer: "/requestId" });
    expect(allowServiceRecordLinkRequest("reset", { ...group, requestId })).toEqual({ pointer: "/requestId" });
    expect(allowServiceRecordLinkRequest("prepare", { employeeId: 31, caseIds: [caseId], requestId })).toEqual({ pointer: "/requestId" });
});

const bundleToken = `efl_bundle__${"a-_Z".repeat(8)}aza`;
const bundle = {
    version: 2,
    employeeId: 31,
    members: [
        { caseId, assignmentVersion: 3, preparedLinkToken: bundleToken },
        { caseId: "10000000-0000-4000-8000-00000000000a", assignmentVersion: 7, preparedLinkToken: bundleToken },
    ],
};

it("forwards the explicit bundle version and ordered same-token targets", () => {
    expect(allowServiceRecordLinkRequest("send", { ...bundle, requestId, extra: "discard" }))
        .toEqual({ body: { ...bundle, requestId } });
    expect(allowServiceRecordLinkRequest("send", { ...group, version: 1 })).toEqual({ body: { ...group, version: 1 } });
});

it.each([
    group.members[0].preparedLinkToken,
    `${bundleToken}A`,
    bundleToken.slice(0, -1),
    `${bundleToken}\n`,
    `${bundleToken.slice(0, -1)}=`,
])("rejects a member with a malformed bundle token", (preparedLinkToken) => {
    const members = [bundle.members[0], { ...bundle.members[1], preparedLinkToken }];
    expect(allowServiceRecordLinkRequest("send", { ...bundle, members }))
        .toEqual({ pointer: "/members/1/preparedLinkToken" });
    expect(allowServiceRecordLinkRequest("send", {
        ...bundle,
        members: [{ ...bundle.members[0], preparedLinkToken }, bundle.members[1]],
    })).toEqual({ pointer: "/members/0/preparedLinkToken" });
});

it("rejects two individually valid bundle tokens in one request", () => {
    const members = [bundle.members[0], { ...bundle.members[1], preparedLinkToken: `${bundleToken.slice(0, -1)}b` }];
    expect(allowServiceRecordLinkRequest("send", { ...bundle, members }))
        .toEqual({ pointer: "/members/1/preparedLinkToken" });
});

it("rejects version conflicts and mixed, duplicate or singleton targets", () => {
    expect(allowServiceRecordLinkRequest("send", { ...bundle, version: undefined }))
        .toEqual({ pointer: "/members/0/preparedLinkToken" });
    expect(allowServiceRecordLinkRequest("send", { ...bundle, version: 1 }))
        .toEqual({ pointer: "/members/0/preparedLinkToken" });
    expect(allowServiceRecordLinkRequest("send", { ...bundle, version: 3 })).toEqual({ pointer: "/version" });
    expect(allowServiceRecordLinkRequest("reset", bundle)).toEqual({ pointer: "/version" });
    expect(allowServiceRecordLinkRequest("send", { caseId, preparedLinkToken: bundleToken }))
        .toEqual({ pointer: "/preparedLinkToken" });
    expect(allowServiceRecordLinkRequest("send", { ...bundle, caseId })).toEqual({ pointer: "/caseId" });
    expect(allowServiceRecordLinkRequest("send", { ...bundle, members: [bundle.members[0]] }))
        .toEqual({ pointer: "/members" });
    expect(allowServiceRecordLinkRequest("send", {
        ...bundle,
        members: [bundle.members[1], { ...bundle.members[0], caseId: bundle.members[1].caseId.toUpperCase() }],
    })).toEqual({ pointer: "/members/1/caseId" });
    expect(allowServiceRecordLinkRequest("send", {
        ...bundle,
        members: [bundle.members[0], { ...bundle.members[1], assignmentVersion: 2_147_483_648 }],
    })).toEqual({ pointer: "/members/1/assignmentVersion" });
});
