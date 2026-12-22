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
