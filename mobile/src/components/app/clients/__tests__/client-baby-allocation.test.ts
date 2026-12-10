import type { BabyRecordAllocation, FetalType, ProviderSlot } from "@babyjamjam/shared";

import type { Client, ClientAllocationWrite } from "@/lib/client/types";

import {
    allocationFieldForPointer,
    babyField,
    changeClientProvider,
    clientProviderLabel,
    clientRecordLabel,
    clientRecordRankLabel,
    getClientAllocationProblem,
    getClientBabyRows,
    getClientProviderExcludeIds,
    getHistoricalClientStaff,
    getInitialClientProviderIds,
    getProviderSlotView,
    getSavedClientBabyRows,
    hasClientAllocationProjection,
    isFirstMultiBabyAllocation,
    listClientProviders,
    MAX_CLIENT_BABY_COUNT,
    openClientBabyDraft,
    resolveClientAllocationIntent,
    resolveClientBabyDraft,
    showsClientRecordOwnerSelect,
    type ClientBabyDraft,
    type ClientProviderIds,
} from "../client-baby-allocation";

const locale = jest.requireActual<typeof import("../../../../../../frontend/src/texts/ko.json")>(
    "../../../../../../frontend/src/texts/ko.json",
);
const copy = locale.clients.form["baby-record"];
const staleCopy = "담당 배정 정보가 바뀌었어요. 이전 화면으로 돌아갔다가 다시 열어 주세요.";

const noProviders: ClientProviderIds = { 0: null, 1: null, 2: null, 3: null };
const allProviders: ClientProviderIds = { 0: 12, 1: 23, 2: 34, 3: 45 };

const snapshot = {
    fetalConfirmation: "CONFIRMED",
    fetalType: "QUADRUPLETS_PLUS",
    babyCount: 4,
    babies: [{ babyId: "b3", ordinal: 3 }, { babyId: "b1", ordinal: 1 }, { babyId: "b4", ordinal: 4 }, { babyId: "b2", ordinal: 2 }],
    historicalMaxOrdinal: 7,
    providers: [{ slot: 2, employeeId: 34 }, { slot: 3, employeeId: 45 }],
    babyAssignments: [
        { babyId: "b1", ordinal: 1, providerSlot: 0 },
        { babyId: "b2", ordinal: 2, providerSlot: 2 },
        { babyId: "b3", ordinal: 3, providerSlot: null },
    ],
} satisfies Partial<Client>;

function draftFor(fetalType: FetalType | null = null, count = ""): ClientBabyDraft {
    return { fetalType, count, extraProviders: { 2: null, 3: null }, owners: {} };
}

function inputFor(type: string, draft = draftFor(), ids = allProviders): Parameters<typeof resolveClientBabyDraft>[0] {
    return { type, year: 2026, catalogCodes: [type], draft, ids, babies: [], historicalMaxOrdinal: undefined };
}

function observableAllocation(allocation: BabyRecordAllocation) {
    if (allocation.status !== "resolved") return allocation;
    const { assignmentFor, assignmentAtRank, ...values } = allocation;
    const assignments = Array.from({ length: allocation.babyCount }, (_, index) => assignmentAtRank(index + 1));
    return { ...values, assignments, byOrdinal: assignments.map((row) => row && assignmentFor(row.ordinal)) };
}

describe("desktop step-2 provider and owner controls", () => {
    it("excludes other staffed slots below capacity, including slots 2 and 3 (ClientFormDialog.tsx:1710–1713)", () => {
        expect(getClientProviderExcludeIds(0, allProviders, 4)).toEqual([23, 34, 45]);
        expect(getClientProviderExcludeIds(1, allProviders, 4)).toEqual([12, 34, 45]);
        expect(getClientProviderExcludeIds(2, allProviders, 4)).toEqual([12, 23, 45]);
        expect(getClientProviderExcludeIds(3, allProviders, 4)).toEqual([12, 23, 34]);
        expect(getClientProviderExcludeIds(0, allProviders, 2)).toEqual([23]);
        expect(getClientProviderExcludeIds(0, { ...allProviders, 1: null }, 2)).toEqual([]);
    });

    it("rejects disabled and duplicate changes, storing extra slots in the draft (ClientFormDialog.tsx:1498–1508)", () => {
        const draft = { ...draftFor("TRIPLETS"), extraProviders: { 2: 34, 3: 45 }, owners: { "baby-2": 2 as const } };
        expect(changeClientProvider(3, 46, allProviders, draft, 3)).toBeUndefined();
        expect(changeClientProvider(0, 23, allProviders, draft, 4)).toBeUndefined();
        // Slot 3's saved choice does not participate at capacity 3.
        const extra = changeClientProvider(2, 45, allProviders, draft, 3);
        expect(extra).toEqual({ ids: { ...allProviders, 2: 45 }, draft: { ...draft, extraProviders: { 2: 45, 3: 45 } } });
        const primary = changeClientProvider(0, null, allProviders, draft, 4);
        expect(primary?.ids).toEqual({ ...allProviders, 0: null });
        expect(primary?.draft).toBe(draft);
    });

    it("uses the single and ranked labels (ClientBabyRecordOwners.tsx:53)", () => {
        expect(clientRecordLabel(1, 1)).toBe(copy["single-record"]);
        expect(clientRecordLabel(1, 2)).toBe(copy["record-1"]);
        expect(clientRecordLabel(2, 2)).toBe(copy["record-2"]);
    });

    it("uses a select only for a replacement or actionable change (ClientBabyRecordOwners.tsx:59–60)", () => {
        const fixed = { needsReplacement: false, canChangeProvider: false, providerSlot: 0 as const, availableProviderSlots: [0, 1] as const };
        const oneSlot = { ...fixed, canChangeProvider: true, availableProviderSlots: [0] as const };
        expect(showsClientRecordOwnerSelect(fixed, true, true)).toBe(false);
        expect(showsClientRecordOwnerSelect(oneSlot, true, false)).toBe(false);
        expect(showsClientRecordOwnerSelect(oneSlot, true, true)).toBe(true);
        expect(showsClientRecordOwnerSelect({ ...oneSlot, availableProviderSlots: [0, 1] }, true, false)).toBe(true);
        expect(showsClientRecordOwnerSelect({ ...oneSlot, providerSlot: null }, true, false)).toBe(true);
        expect(showsClientRecordOwnerSelect({ ...fixed, needsReplacement: true }, true, false)).toBe(true);
        expect(showsClientRecordOwnerSelect({ ...fixed, needsReplacement: true }, false, false)).toBe(false);
    });
});

describe("parity with the real desktop baby allocation helper", () => {
    const desktop = jest.requireActual<Pick<typeof import("../client-baby-allocation"),
        "babyField" | "openClientBabyDraft" | "listClientProviders" | "getSavedClientBabyRows" |
        "getClientBabyRows" | "resolveClientBabyDraft">>(
        "../../../../../../frontend/src/components/app/clients/client-baby-allocation",
    );

    it("uses the same persisted and ordinal field keys and opens the same saved draft and rows", () => {
        for (const baby of [{ babyId: "b3", ordinal: 3 }, { babyId: null, ordinal: 3 }, { ordinal: 11 }]) {
            expect(babyField(baby)).toBe(desktop.babyField(baby));
        }
        for (const client of [undefined, null, snapshot, { ...snapshot, fetalConfirmation: "UNCONFIRMED" as const }]) {
            expect(openClientBabyDraft(client)).toEqual(desktop.openClientBabyDraft(client));
        }
        expect(getSavedClientBabyRows(snapshot)).toEqual(desktop.getSavedClientBabyRows(snapshot));
        expect(getSavedClientBabyRows(snapshot)).toEqual([
            { field: "baby-b1", providerSlot: 0 },
            { field: "baby-b2", providerSlot: 2 },
            { field: "baby-b3", providerSlot: null },
            { field: "baby-b4", providerSlot: null },
        ]);
    });

    it.each<[string, FetalType | null, string, number]>([
        ["A가1형", null, "", 1],
        ["B가1형", "SEVERE_SINGLETON", "", 1],
        ["B가2형", "TWINS", "", 2],
        ["C가1형", "SEVERE_TWINS", "", 2],
        ["C가2형", "TRIPLETS", "", 3],
        ["D가1형", "SEVERE_TRIPLETS_PLUS", "3", 2],
        ["D가2형", "QUADRUPLETS_PLUS", "4", 4],
    ])("matches rows, providers and allocation for %s", (type, fetalType, count, capacity) => {
        const saved = openClientBabyDraft(snapshot);
        const inputs = [
            inputFor(type, draftFor(fetalType, count), allProviders),
            inputFor(type, draftFor(fetalType, count), noProviders),
            {
                ...inputFor(type, { ...saved, fetalType, count }),
                babies: snapshot.babies,
                historicalMaxOrdinal: snapshot.historicalMaxOrdinal,
            },
        ];
        for (const input of inputs) {
            expect(listClientProviders(input.ids, capacity)).toEqual(desktop.listClientProviders(input.ids, capacity));
            const { allocation, ...result } = resolveClientBabyDraft(input);
            const { allocation: desktopAllocation, ...desktopResult } = desktop.resolveClientBabyDraft(input);
            expect(result).toEqual(desktopResult);
            expect(observableAllocation(allocation)).toEqual(observableAllocation(desktopAllocation));
            expect(getClientBabyRows(allocation, input.draft.owners)).toEqual(
                desktop.getClientBabyRows(desktopAllocation, input.draft.owners),
            );
        }
    });

    // Desktop client-baby-allocation.ts:73–97: a fixed primary owner follows slot 0 even when it is empty.
    it.each<[string, ClientProviderIds]>([
        ["all providers cleared", noProviders],
        ["only slot 0 cleared", { ...allProviders, 0: null }],
    ])("matches saved twin rows when %s", (_label, ids) => {
        const draft: ClientBabyDraft = { ...draftFor("TWINS"), owners: { "baby-b1": 0, "baby-b2": 0 } };
        const input = {
            ...inputFor("B가2형", draft, ids),
            babies: [{ babyId: "b1", ordinal: 1 }, { babyId: "b2", ordinal: 2 }],
            historicalMaxOrdinal: 2,
        };
        const { allocation } = resolveClientBabyDraft(input);
        const { allocation: desktopAllocation } = desktop.resolveClientBabyDraft(input);
        expect(desktopAllocation.status).toBe("resolved");
        expect(getClientBabyRows(allocation, draft.owners)).toEqual(
            desktop.getClientBabyRows(desktopAllocation, draft.owners),
        );
    });

    it("uses the Korean rank and provider labels from the desktop locale", () => {
        const ranks = [copy["record-1"], copy["record-2"], copy["record-3"], copy["record-4"], copy["record-5"], copy["record-6"]];
        expect(ranks.map((_, index) => clientRecordRankLabel(index + 1))).toEqual(ranks);
        expect(clientRecordRankLabel(7)).toBe(copy["record-n"].replace("{rank}", "7"));
        const slots: ProviderSlot[] = [0, 1, 2, 3];
        expect(slots.map(clientProviderLabel)).toEqual(slots.map((slot) => slot === 0
            ? copy["primary-provider"] : copy["secondary-provider"].replace("{slot}", String(slot))));
    });
});

describe("resolved allocation body", () => {
    it("auto-selects one singleton, drops the out-of-capacity slots, and emits no legacy keys", () => {
        const result = resolveClientBabyDraft(inputFor("A가1형"));
        expect(result.payload).toStrictEqual({
            fetalType: "SINGLETON",
            babyCount: 1,
            voucherIssuanceYear: 2026,
            providers: [{ slot: 0, employeeId: 12 }],
            babyAssignments: [{ ordinal: 1, providerSlot: 0 }],
        });
    });

    it.each([
        [allProviders, [0, 1]],
        [{ ...allProviders, 1: null }, [0, 0]],
        [noProviders, [null, null]],
    ])("defaults the second twin to its matching slot, then primary, then unassigned", (ids, slots) => {
        const { rows } = resolveClientBabyDraft(inputFor("B가2형", draftFor("TWINS"), ids));
        expect(rows.map((row) => row.providerSlot)).toEqual(slots);
    });

    it("follows a replacement primary and requires a new choice when a selected slot disappears", () => {
        const draft: ClientBabyDraft = { ...draftFor("TWINS"), owners: { "baby-1": 0, "baby-2": 1 } };
        const { rows, payload } = resolveClientBabyDraft(inputFor("B가1형", draft, { ...allProviders, 0: 99 }));
        expect(rows).toMatchObject([
            { field: "baby-1", needsReplacement: false, providerSlot: 0, employeeId: 99 },
            { field: "baby-2", needsReplacement: true, providerSlot: null, employeeId: null },
        ]);
        expect(payload).toBeUndefined();
    });

    it("keeps a valid explicit owner instead of recalculating the default", () => {
        const draft: ClientBabyDraft = { ...draftFor("TWINS"), owners: { "baby-2": 0 } };
        expect(resolveClientBabyDraft(inputFor("B가2형", draft)).rows[1]).toMatchObject({
            field: "baby-2", needsReplacement: false, providerSlot: 0, employeeId: 12,
        });
    });

    it("retires the highest ranked persisted babies and assigns new ordinals above the historical maximum", () => {
        const input = {
            ...inputFor("D가2형", { ...openClientBabyDraft(snapshot), count: "4" }),
            babies: [...snapshot.babies, { babyId: "b9", ordinal: 9 }, { babyId: "b10", ordinal: 10 }],
            historicalMaxOrdinal: 11,
        };
        expect(resolveClientBabyDraft(input).retiringBabies).toEqual([
            { babyId: "b9", ordinal: 9, rank: 5 }, { babyId: "b10", ordinal: 10, rank: 6 },
        ]);
        expect(resolveClientBabyDraft({ ...input, draft: { ...input.draft, count: "7" } }).payload?.babyAssignments.at(-1))
            .toEqual({ ordinal: 12, providerSlot: 0 });
    });
});

describe("resolveClientAllocationIntent", () => {
    const baseline = { type: "B가2형", voucherClient: true, primaryEmployeeId: 12, secondaryEmployeeId: null };
    const draft = draftFor("TWINS");
    const edit = {
        isEditMode: true, fetalConfirmation: "CONFIRMED" as const,
        current: baseline, baseline, draft, baselineDraft: draftFor("TWINS"), voucherYear: null,
    };

    it.each([
        // ClientFormDialog.tsx:1364–1366: create requires a voucher and a type.
        ["create with a type", { isEditMode: false }, true],
        // ClientFormDialog.tsx:1364–1366: create requires a voucher and a type.
        ["create without a type", { isEditMode: false, current: { ...baseline, type: "" } }, false],
        // ClientFormDialog.tsx:1357–1366: no edit, including no explicitly picked year.
        ["unchanged confirmed edit", {}, false],
        // ClientFormDialog.tsx:1359,1364–1366: slot 0 alone counts.
        ["primary changed", { current: { ...baseline, primaryEmployeeId: 99 } }, true],
        // ClientFormDialog.tsx:1360,1364–1366: slot 1 alone counts.
        ["secondary changed", { current: { ...baseline, secondaryEmployeeId: 23 } }, true],
        // ClientFormDialog.tsx:1361,1364–1366: type alone counts.
        ["type changed", { current: { ...baseline, type: "B가1형" } }, true],
        // ClientFormDialog.tsx:1363–1366: the explicit year counts.
        ["year explicitly picked", { voucherYear: 2026 }, true],
        // ClientFormDialog.tsx:1362,1364–1366: toggling back to voucher counts by itself.
        ["voucherClient changed", { baseline: { ...baseline, voucherClient: false } }, true],
        // ClientFormDialog.tsx:1070–1084,1364–1366: toggling either way clears type; non-voucher never writes.
        ["toggled to self-pay and cleared type", { current: { ...baseline, voucherClient: false, type: "" } }, false],
        // ClientFormDialog.tsx:1070–1084,1361–1366: toggling back clears type; edit intent does not require one.
        ["toggled back to voucher with cleared type", { current: { ...baseline, type: "" } }, true],
        // ClientFormDialog.tsx:1357,1364–1366: unconfirmed edits ignore legacy slot changes.
        ["unconfirmed with unchanged draft", { fetalConfirmation: "UNCONFIRMED", current: { ...baseline, primaryEmployeeId: 99 } }, false],
        // ClientFormDialog.tsx:1352–1367: without a saved projection, a slot change alone does not write an allocation.
        ["missing confirmation with only primary changed", { fetalConfirmation: undefined, current: { ...baseline, primaryEmployeeId: 99 } }, false],
        // ClientFormDialog.tsx:1357,1364–1366: unconfirmed edits write after a draft change.
        ["unconfirmed with changed draft", { fetalConfirmation: "UNCONFIRMED", baselineDraft: draftFor() }, true],
        // ClientFormDialog.tsx:1357–1366: a confirmed allocation also honors draft-only edits.
        ["confirmed with changed draft", { baselineDraft: draftFor() }, true],
    ] satisfies Array<[string, Partial<Parameters<typeof resolveClientAllocationIntent>[0]>, boolean]>)(
        "%s", (_label, change, expected) => expect(resolveClientAllocationIntent({ ...edit, ...change })).toBe(expected),
    );
});

describe("getClientAllocationProblem", () => {
    const twins = inputFor("B가2형", draftFor("TWINS"));
    const gradeD = inputFor("D가2형", draftFor("QUADRUPLETS_PLUS", "3"));

    it.each([
        // ClientFormDialog.tsx:1455: an invalid grade is ignored when this save does not write an allocation.
        ["legacy-only save", { ...twins, catalogCodes: [] }, {}, undefined],
        // ClientFormDialog.tsx:1456: grade must appear in the selected year's catalog.
        ["invalid grade", { ...twins, catalogCodes: [] }, { shouldWriteAllocation: true }, { field: "type", text: copy["invalid-grade"] }],
        // ClientFormDialog.tsx:1457: a previously selected type outside this family is not an option.
        ["fetal type from a different family", { ...twins, draft: draftFor("TRIPLETS") }, { shouldWriteAllocation: true }, { field: "fetalType", text: copy["select-fetal-type"] }],
        // ClientFormDialog.tsx:1458: the request-limit message takes precedence over other unresolved state.
        ["count too large", { ...gradeD, draft: draftFor("QUADRUPLETS_PLUS", String(MAX_CLIENT_BABY_COUNT + 1)) }, { shouldWriteAllocation: true }, { field: "babyCount", text: copy["count-too-large"] }],
        // ClientFormDialog.tsx:1460–1463: resolve the offending provider row back to its slot.
        ["duplicate provider", { ...twins, ids: { ...allProviders, 1: 12 } }, { shouldWriteAllocation: true }, { field: "secondaryEmployeeId", text: copy["invalid-providers"] }],
        // ClientFormDialog.tsx:1460–1463: list index 1 points to slot 2 when slot 1 is empty.
        ["duplicate provider in slot 2 with slot 1 empty",
            inputFor("C가2형", draftFor("TRIPLETS"), { ...noProviders, 0: 12, 2: 12 }),
            { shouldWriteAllocation: true }, { field: "provider-2", text: copy["invalid-providers"] }],
        // ClientFormDialog.tsx:1465–1468: unresolved D type interpolates its minimum count.
        ["below minimum count", gradeD, { shouldWriteAllocation: true }, { field: "babyCount", text: copy["required-count"].replace("{min}", "4") }],
        // ClientFormDialog.tsx:1465–1468: a non-digit D count is unresolved and uses the same copy.
        ["non-digit count", { ...gradeD, draft: draftFor("SEVERE_TRIPLETS_PLUS", "3.5") }, { shouldWriteAllocation: true }, { field: "babyCount", text: copy["required-count"].replace("{min}", "3") }],
        // ClientFormDialog.tsx:1465–1468: unresolved fixed-count type uses the stale message.
        ["fixed count but invalid persisted projection", { ...twins, babies: snapshot.babies }, { shouldWriteAllocation: true }, { field: "fetalType", text: staleCopy }],
        // ClientFormDialog.tsx:1471–1472: surface the first row requiring a replacement, before checking version.
        ["owner removed", { ...twins, draft: { ...twins.draft, owners: { "baby-2": 1 } }, ids: { ...allProviders, 1: null } }, { isEditMode: true, shouldWriteAllocation: true }, { field: "baby-2", text: copy["choose-replacement"] }],
        // ClientFormDialog.tsx:1473: write on edit requires an allocation version.
        ["missing version on edit", twins, { isEditMode: true, shouldWriteAllocation: true }, { field: "fetalType", text: staleCopy }],
        // ClientFormDialog.tsx:1455–1474: a complete versioned edit has no problem.
        ["valid versioned edit", twins, { isEditMode: true, shouldWriteAllocation: true, allocationVersion: "v1" }, undefined],
        // ClientFormDialog.tsx:1473–1474: create does not require a version.
        ["valid create", twins, { shouldWriteAllocation: true }, undefined],
    ] satisfies Array<[
        string, Parameters<typeof resolveClientBabyDraft>[0], Partial<Parameters<typeof getClientAllocationProblem>[0]>,
        ReturnType<typeof getClientAllocationProblem>,
    ]>)("%s", (_label, input, options, expected) => {
        expect(getClientAllocationProblem({
            shouldWriteAllocation: false, isEditMode: false, resolvedDraft: resolveClientBabyDraft(input), ...options,
        })).toEqual(expected);
    });
});

describe("allocationFieldForPointer", () => {
    const submitted: ClientAllocationWrite = {
        fetalType: "TRIPLETS", babyCount: 3, voucherIssuanceYear: 2026,
        providers: [{ slot: 0, employeeId: 12 }, { slot: 2, employeeId: 34 }],
        babyAssignments: [{ babyId: "saved", providerSlot: 0 }, { ordinal: 8, providerSlot: 2 }, { ordinal: 9, providerSlot: 0 }],
    };
    it.each([
        // ClientFormDialog.tsx:298–302
        ["/providers/1/slot", "provider-2"],
        // ClientFormDialog.tsx:298–302
        ["/providers/0/employeeId", "primaryEmployeeId"],
        // ClientFormDialog.tsx:298–302
        ["/providers/2/slot", undefined],
        // ClientFormDialog.tsx:303–307
        ["/babyAssignments/0/providerSlot", "baby-saved"],
        // ClientFormDialog.tsx:303–307
        ["/babyAssignments/1/ordinal", "baby-8"],
        // ClientFormDialog.tsx:303–307
        ["/babyAssignments/0/babyId", "baby-saved"],
        // ClientFormDialog.tsx:303–307
        ["/babyAssignments/3/providerSlot", undefined],
        // ClientFormDialog.tsx:303–304,331–332
        ["/babyAssignments/0/foo", undefined],
        // ClientFormDialog.tsx:309–310
        ["/serviceStatus", "serviceStatus"],
        // ClientFormDialog.tsx:311–312
        ["/name", "name"],
        // ClientFormDialog.tsx:313–314
        ["/phone", "phone"],
        // ClientFormDialog.tsx:315–317
        ["/primaryEmployeeId", "primaryEmployeeId"],
        // ClientFormDialog.tsx:315–317
        ["/newPrimaryEmployeeId", "primaryEmployeeId"],
        // ClientFormDialog.tsx:318–320
        ["/secondaryEmployeeId", "secondaryEmployeeId"],
        // ClientFormDialog.tsx:318–320
        ["/newSecondaryEmployeeId", "secondaryEmployeeId"],
        // ClientFormDialog.tsx:321–322
        ["/type", "type"],
        // ClientFormDialog.tsx:323–324
        ["/voucherIssuanceYear", "voucherIssuanceYear"],
        // ClientFormDialog.tsx:325–326
        ["/fetalType", "fetalType"],
        // ClientFormDialog.tsx:327–328
        ["/babyCount", "babyCount"],
        // ClientFormDialog.tsx:329–330
        ["/legacyRecordBinding", "legacy-record-baby"],
        // ClientFormDialog.tsx:331–332
        ["/expectedAllocationVersion", undefined],
    ])("maps %s from the submitted body", (pointer, expected) => {
        expect(allocationFieldForPointer({ pointer, location: "body" }, submitted)).toBe(expected);
    });

    // ClientFormDialog.tsx:297: an omitted location is a body error, but query/path/custom are not.
    it.each([["query", undefined], ["path", undefined], ["custom", undefined], [undefined, "type"]] as const)(
        "respects the error location %s", (location, expected) => {
            expect(allocationFieldForPointer({ pointer: "/type", location })).toBe(expected);
        },
    );

    // ClientFormDialog.tsx:300–301,305–306: no submitted payload means no row to map.
    it.each(["/providers/0/slot", "/babyAssignments/0/providerSlot"])("cannot map %s without a submitted body", (pointer) => {
        expect(allocationFieldForPointer({ pointer })).toBeUndefined();
    });
});

describe("edit provider hydration", () => {
    const primaryEmployee = { id: 12, name: "이전 주 제공인력" };
    const secondaryEmployee = { id: 23, name: "이전 보조 제공인력" };
    const legacy = { primaryEmployee, secondaryEmployee };

    // ClientFormDialog.tsx:1124–1127 and 1205–1208. Optional allocation fields are
    // separate from the staff summaries a legacy client already carries.
    it("distinguishes missing optional fields from an explicitly empty projection", () => {
        expect(hasClientAllocationProjection({})).toBe(false);
        expect(hasClientAllocationProjection({ providers: [] })).toBe(true);
        expect(hasClientAllocationProjection({ fetalType: null })).toBe(true);
        expect(hasClientAllocationProjection({ babies: [] })).toBe(true);
    });

    // ClientFormDialog.tsx:1124–1127. An empty projection is authoritative.
    it("hydrates from the projection before the legacy summaries, including empty slots", () => {
        expect(getInitialClientProviderIds(legacy)).toEqual({ 0: 12, 1: 23 });
        expect(getInitialClientProviderIds({ ...legacy, providers: [{ slot: 1, employeeId: 34 }] })).toEqual({ 0: null, 1: 34 });
        expect(getInitialClientProviderIds({ ...legacy, providers: [] })).toEqual({ 0: null, 1: null });
    });

    // ClientFormDialog.tsx:1326–1328. Both termination and the empty projection are required.
    it("keeps historical names separate from editable ids only after termination", () => {
        expect(getHistoricalClientStaff({ ...legacy, serviceStatus: "terminated", providers: [] }))
            .toEqual([primaryEmployee, secondaryEmployee]);
        expect(getHistoricalClientStaff({ ...legacy, serviceStatus: "active", providers: [] })).toBeUndefined();
        expect(getHistoricalClientStaff({ ...legacy, serviceStatus: "terminated" })).toBeUndefined();
        expect(getHistoricalClientStaff({ ...legacy, serviceStatus: "terminated", providers: [{ slot: 0, employeeId: 34 }] }))
            .toBeUndefined();
    });
});

describe("getProviderSlotView", () => {
    it.each([
        // ClientFormDialog.tsx:1355–1356,1701: both legacy slots are editable with null rules.
        [0, null, false, false, "autocomplete"],
        // ClientFormDialog.tsx:1355–1356,1701
        [1, null, false, false, "autocomplete"],
        // ClientFormDialog.tsx:1355–1356,1700: null rules hide extras.
        [2, null, false, false, "hidden"],
        // ClientFormDialog.tsx:1700–1701,1728–1730: slot 1 remains visible at capacity 1.
        [1, 1, false, false, "disabled"],
        // ClientFormDialog.tsx:1700: an extra past capacity is hidden.
        [3, 3, false, false, "hidden"],
        // ClientFormDialog.tsx:1700–1701: an extra error stays visible but disabled.
        [3, 3, false, true, "disabled"],
        // ClientFormDialog.tsx:1701: slot inside capacity is editable.
        [3, 4, false, false, "autocomplete"],
        // ClientFormDialog.tsx:1698,1701,1729: historical employee is shown disabled, even below capacity.
        [0, 1, true, false, "disabled"],
        // ClientFormDialog.tsx:1698 only treats slots 0 and 1 as historical.
        [2, 3, true, false, "autocomplete"],
        // ClientFormDialog.tsx:1700–1701: the second picker is usable at capacity 2, but no extras are shown.
        [1, 2, false, false, "autocomplete"],
        [2, 2, false, false, "hidden"],
    ] as const)("slot %i / capacity %s / historical %s / message %s → %s", (slot, capacity, hasHistoricalEmployee, hasMessage, expected) => {
        expect(getProviderSlotView({ slot, capacity, hasHistoricalEmployee, hasMessage })).toBe(expected);
    });
});

describe("isFirstMultiBabyAllocation", () => {
    const existing = { bookingConfirmedAt: "2026-11-01T00:00:00Z", serviceStatus: "active", fetalConfirmation: "UNCONFIRMED" } as const;
    const activeEdit = {
        isEditMode: true,
        client: existing,
        shouldWriteAllocation: true,
        allocation: resolveClientBabyDraft(inputFor("B가2형", draftFor("TWINS"))).allocation,
    };
    it.each([
        // ClientFormDialog.tsx:1372–1376: confirmed booking, active legacy client, resolving a multi-baby allocation.
        ["first multi-baby save", {}, true],
        // ClientFormDialog.tsx:1372–1376: create cannot qualify even with an otherwise eligible snapshot and allocation.
        ["create", { isEditMode: false }, false],
        // ClientFormDialog.tsx:1372–1373: edit mode alone does not substitute for an existing client.
        ["missing client", { client: undefined }, false],
        // ClientFormDialog.tsx:1373: requires active service.
        ["pre-booking", { client: { ...existing, serviceStatus: "pre_booking" } }, false],
        // ClientFormDialog.tsx:1373: requires a confirmed booking.
        ["no confirmed booking", { client: { ...existing, bookingConfirmedAt: null } }, false],
        // ClientFormDialog.tsx:1374: requires no saved allocation.
        ["already confirmed", { client: { ...existing, fetalConfirmation: "CONFIRMED" } }, false],
        // ClientFormDialog.tsx:1374: this save must write an allocation.
        ["legacy-only save", { shouldWriteAllocation: false }, false],
        // ClientFormDialog.tsx:1375: requires more than one baby.
        ["one baby", { allocation: resolveClientBabyDraft(inputFor("A가1형")).allocation }, false],
        // ClientFormDialog.tsx:1375: allocation must be resolved.
        ["unresolved", { allocation: resolveClientBabyDraft(inputFor("B가2형")).allocation }, false],
    ] satisfies Array<[string, Partial<Parameters<typeof isFirstMultiBabyAllocation>[0]>, boolean]>)(
        "%s", (_label, change, expected) => expect(isFirstMultiBabyAllocation({ ...activeEdit, ...change })).toBe(expected),
    );
});
