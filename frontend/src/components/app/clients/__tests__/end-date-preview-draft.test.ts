import { endDatePreviewDraftSignature } from "../end-date-preview-draft";

const draft = {
  formData: {
    name: "테스트 고객",
    address: "인천시",
    duration: 20,
    allowSaturdayService: false,
    endDate: "2026-04-30",
    careCenter: false,
    voucherClient: true,
    breastPump: false,
    primaryEmployeeId: null,
  },
  babyDraft: {
    fetalType: "TWINS",
    count: "",
    extraProviders: { 2: 21, 3: null },
    owners: { "baby-1": 0, "baby-2": 2 },
  },
  voucherYear: 2026,
  boundBabyOrdinal: 1,
  optsOut: false,
} satisfies Parameters<typeof endDatePreviewDraftSignature>[0];

describe("endDatePreviewDraftSignature", () => {
  it("matches a structurally equal copy with the same key order", () => {
    expect(endDatePreviewDraftSignature({
      ...draft,
      formData: { ...draft.formData },
      babyDraft: {
        ...draft.babyDraft,
        extraProviders: { ...draft.babyDraft.extraProviders },
        owners: { ...draft.babyDraft.owners },
      },
    })).toBe(endDatePreviewDraftSignature(draft));
  });

  const changes: [string, Partial<Parameters<typeof endDatePreviewDraftSignature>[0]>][] = [
    ["formData address", { formData: { ...draft.formData, address: "인천시 연수구" } }],
    ["formData duration", { formData: { ...draft.formData, duration: 15 } }],
    ["formData service-day switch", { formData: { ...draft.formData, allowSaturdayService: true } }],
    ["babyDraft nested record owner", {
      babyDraft: { ...draft.babyDraft, owners: { ...draft.babyDraft.owners, "baby-2": 0 } },
    }],
    ["voucherYear", { voucherYear: 2025 }],
    ["boundBabyOrdinal", { boundBabyOrdinal: undefined }],
    ["optsOut", { optsOut: true }],
  ];

  it.each(changes)("differs when only %s changes", (_field, change) => {
    expect(endDatePreviewDraftSignature({ ...draft, ...change })).not.toBe(endDatePreviewDraftSignature(draft));
  });
});
