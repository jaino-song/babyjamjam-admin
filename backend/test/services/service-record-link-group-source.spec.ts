import type { RecordLinkGroupSnapshotV2 } from "@babyjamjam/shared/types/service-record";

import {
    currentRecordLinkGroupHash, recordLinkBundleSourceHash, recordLinkGroupSourceHash,
    type RecordLinkGroupMember, type RecordLinkGroupSource,
} from "application/services/service-record-link-group-source";

const branchId = "43344444-4444-4444-8444-444444444444";
const source = {
    scope: { branchId, clientId: 12 }, householdBabyCount: 3,
    schedule: { id: 34, incarnationId: "55555555-5555-4555-8555-555555555555", client: { name: "QA-Household" },
        startDate: new Date("2026-12-20"), endDate: new Date("2027-01-08") },
} as RecordLinkGroupSource;

function member(rank: number): RecordLinkGroupMember {
    return {
        caseId: `66666666-6666-4666-8666-66666666666${rank}`,
        babyId: `77777777-7777-4777-8777-77777777777${rank}`,
        activeRank: rank, assignmentVersion: 1, employeeId: 9, endDate: null,
        employee: { name: "QA-Caregiver", phone: "010-0000-7123", smsAutomationEnabled: true },
    };
}

const first = member(1);
const second = member(2);
const third = member(3);
const occurrence = [second];
const access = [first, second];
const target = ({ caseId, assignmentVersion }: RecordLinkGroupMember) => ({ caseId, assignmentVersion });
const proof: RecordLinkGroupSnapshotV2 = {
    version: 2, bundleId: "88888888-8888-4888-8888-888888888888",
    members: occurrence.map(target), accessMembers: access.map(target), sourceHash: recordLinkBundleSourceHash(source, occurrence, access),
};

describe("service-record-link v2 job proof", () => {
    it("binds both the incremental occurrence and its full current access scope", () => {
        expect(currentRecordLinkGroupHash(source, occurrence, access, proof, false)).toBe(proof.sourceHash);
        expect(currentRecordLinkGroupHash(source, occurrence, access, {
            ...proof, accessMembers: access.map((item, index) => ({ ...target(item), assignmentVersion: index === 0 ? 2 : 1 })),
        }, false)).toBeUndefined();
        expect(currentRecordLinkGroupHash(source, occurrence, [...access, third], proof, false)).toBeUndefined();
        expect(currentRecordLinkGroupHash(source, access, access, proof, false)).toBeUndefined();
    });

    it("requires an exact manual selection and preserves the v1 source digest", () => {
        expect(currentRecordLinkGroupHash(source, occurrence, access, proof, true)).toBeUndefined();
        const manual: RecordLinkGroupSnapshotV2 = {
            ...proof, members: access.map(target), sourceHash: recordLinkBundleSourceHash(source, access, access),
        };
        expect(currentRecordLinkGroupHash(source, access, [...access, third], manual, true)).toBe(manual.sourceHash);
        const sourceHash = recordLinkGroupSourceHash(source, access);
        expect(currentRecordLinkGroupHash(source, access, [...access, third], { version: 1, members: [], sourceHash }, true)).toBe(sourceHash);
    });
});
