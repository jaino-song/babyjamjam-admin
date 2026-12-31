import type { ProblemError } from "@babyjamjam/shared";
import type { ClientAllocationWrite } from "@/lib/client/types";

import { getClientWizardFieldId, getClientWizardFieldStep, presentClientWizardErrors } from "./error-presentation";

const submitted: ClientAllocationWrite = {
  fetalType: "TRIPLETS",
  babyCount: 3,
  voucherIssuanceYear: 2026,
  providers: [{ slot: 0, employeeId: 11 }, { slot: 2, employeeId: 13 }],
  babyAssignments: [{ ordinal: 1, providerSlot: 0 }, { ordinal: 2, providerSlot: 0 }, { ordinal: 3, providerSlot: 2 }],
};
const error = (pointer: string): ProblemError => ({ pointer, code: "INVALID_VALUE", detail: "배정 오류", location: "body" });

it.each([
  ["/providers/1/employeeId", "provider-2", "보조 제공인력 2"],
  ["/providers/0/slot", "primaryEmployeeId", "주 제공인력"],
  ["/babyAssignments/1/providerSlot", "baby-2", "둘째 기록지"],
  ["/fetalType", "fetalType", "태아 유형"],
  ["/babyCount", "babyCount", "실제 아기 수"],
  ["/type", "type", "바우처 유형"],
  ["/voucherIssuanceYear", "voucherYear", "바우처 연도"],
  ["/legacyRecordBinding", "legacy-record-baby", "기존 제공기록지를 이어 쓸 아기"],
] as const)("maps %s to the submitted wizard field", (pointer, fieldId, label) => {
  expect(presentClientWizardErrors([error(pointer)], "ko", submitted)[0]).toMatchObject({ fieldId, label });
  expect(getClientWizardFieldStep(fieldId)).toBe(1);
});

it("uses the wizard's wording for a required empty team", () => {
  const problem: ProblemError = {
    pointer: "/providers",
    code: "REQUIRED",
    detail: "배정을 만들려면 주 담당 인력이 필요해요.",
    location: "body",
  };
  const emptyTeam = {
    ...submitted,
    providers: [],
    babyAssignments: submitted.babyAssignments.map((row) => ({ ...row, providerSlot: null })),
  };

  expect(presentClientWizardErrors([problem], "ko", emptyTeam)[0]).toMatchObject({
    fieldId: "primaryEmployeeId",
    label: "주 제공인력",
    detail: "배정을 만들려면 주 제공인력이 필요해요.",
  });
});

it("does not guess at indexes outside the request, non-body errors or legacy requests", () => {
  expect(getClientWizardFieldId(error("/providers/2/employeeId"), submitted)).toBeUndefined();
  expect(getClientWizardFieldId({ ...error("/babyCount"), location: "query" }, submitted)).toBeUndefined();
  expect(getClientWizardFieldId(error("/providers/1/employeeId"))).toBeUndefined();
  expect(getClientWizardFieldId(error("/secondary_employee_id"))).toBe("secondaryEmployeeId");
});
