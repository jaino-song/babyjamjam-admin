import type { ClientAllocationWrite, CreateClientDto, UpdateClientDto } from "./index";

const createFields = { name: "테스트 고객", careCenter: false, breastPump: false };
const allocation: ClientAllocationWrite = {
    fetalType: "SINGLETON",
    babyCount: 1,
    providers: [{ slot: 0, employeeId: 11 }],
    voucherIssuanceYear: 2026,
    babyAssignments: [{ ordinal: 1, providerSlot: 0 }],
};
const versionedAllocation = { ...allocation, expectedAllocationVersion: "opening-version" };

export const legacyCreate: CreateClientDto = { ...createFields, voucherClient: false, primaryEmployeeId: null };
export const allocationCreate: CreateClientDto = { ...createFields, ...allocation, voucherClient: true, type: "A가1형" };
export const singleFieldPatch: UpdateClientDto = { address: "테스트 주소" };
export const allocationPatch: UpdateClientDto = { ...versionedAllocation };
export const allocationPatchWithType: UpdateClientDto = { ...versionedAllocation, type: "A가1형" };

const legacyCreateWithCount = { ...legacyCreate, babyCount: 1 };
// @ts-expect-error A legacy body cannot carry an allocation field even through a variable.
export const invalidLegacyCreate: CreateClientDto = legacyCreateWithCount;
// @ts-expect-error A count alone does not make a valid allocation PATCH.
export const incompleteAllocationPatch: UpdateClientDto = { name: "테스트 고객", babyCount: 1 };
// @ts-expect-error An allocation create must be a voucher client.
export const outOfPocketAllocationCreate: CreateClientDto = { ...allocationCreate, voucherClient: false };
// @ts-expect-error An allocation cannot also set a legacy provider key, even to null.
export const mixedAllocationCreate: CreateClientDto = { ...allocationCreate, primaryEmployeeId: null };
// @ts-expect-error A legacy PATCH cannot send a version without an allocation.
export const versionOnlyPatch: UpdateClientDto = { expectedAllocationVersion: "opening-version" };
// @ts-expect-error An allocation PATCH cannot switch the client to out-of-pocket.
export const outOfPocketAllocationPatch: UpdateClientDto = { ...versionedAllocation, voucherClient: false };
// @ts-expect-error A create must send a voucher type with the allocation.
export const allocationCreateWithoutType: CreateClientDto = { ...createFields, ...allocation, voucherClient: true };
