import { hasMixedClientTerminationEdits } from "../client-termination-edits";
import { buildClientUpdatePayload, type ClientUpdateFormFields } from "../client-update-payload";

const baseline: ClientUpdateFormFields = {
    name: "테스트 고객",
    primaryEmployeeId: 42,
    secondaryEmployeeId: 43,
    serviceStatus: "active",
    careCenter: false,
    voucherClient: true,
    breastPump: false,
};

const current = { ...baseline, serviceStatus: "terminated" } as const;

it("allows the status-only diff from the ordinary payload builder", () => {
    expect(hasMixedClientTerminationEdits(buildClientUpdatePayload({ baseline, current }))).toBe(false);
});

it("detects another edit even when its serialized value is null", () => {
    const update = buildClientUpdatePayload({ baseline, current: { ...current, secondaryEmployeeId: null } });
    expect(hasMixedClientTerminationEdits(update)).toBe(true);
});

it("detects a nonempty allocation in the ordinary payload", () => {
    const update = buildClientUpdatePayload({
        baseline,
        current,
        allocation: {
            fetalType: "SINGLETON", babyCount: 1, providers: [], voucherIssuanceYear: 2026,
            babyAssignments: [], expectedAllocationVersion: "v1",
        },
    });
    expect(hasMixedClientTerminationEdits(update)).toBe(true);
});

it("counts a pending draft edit even before it has been serialized", () => {
    expect(hasMixedClientTerminationEdits({ serviceStatus: "terminated" }, true)).toBe(true);
});
