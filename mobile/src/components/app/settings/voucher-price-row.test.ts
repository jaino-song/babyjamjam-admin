import { isBlockedRow, isReadableAmount, isWarningOfRow } from "./voucher-price-row";

const row = { type: "A가1형", duration: 10, fullPrice: "1500000", grant: "1000000", actualPrice: "500000" };

describe("voucher price row rule", () => {
  it.each(["0", "1500000", "1,500,000", "12,000"])("reads %j", (value) => {
    expect(isReadableAmount(value)).toBe(true);
  });

  it.each(["", "-", "null", "undefined", "1500000.5", "1500천", "-5", "1500,000", "1,50"])(
    "does not read %j",
    (value) => {
      expect(isReadableAmount(value)).toBe(false);
    },
  );

  it("lets a usable row through, whether or not the sum matches", () => {
    expect(isBlockedRow(row)).toBe(false);
    expect(isBlockedRow({ ...row, grant: "0", actualPrice: "0" })).toBe(false);
  });

  it.each([
    { grant: "-" },
    { fullPrice: "0" },
    { duration: null as unknown as number },
    { duration: 0 },
    { duration: 1.5 },
    { type: "" },
    { type: " " },
  ])("blocks a row with %j", (overrides) => {
    expect(isBlockedRow({ ...row, ...overrides })).toBe(true);
  });

  it("matches a warning to its whole row number", () => {
    expect(isWarningOfRow("행 1 (A가1형, 10일): 가격 계산 불일치", 0)).toBe(true);
    expect(isWarningOfRow("행 1: type 형식이 예상과 다릅니다", 0)).toBe(true);
    expect(isWarningOfRow("행 10 (A가1형, 10일): 가격 계산 불일치", 0)).toBe(false);
    expect(isWarningOfRow("행 10: type 형식이 예상과 다릅니다", 0)).toBe(false);
    expect(isWarningOfRow("파싱된 데이터가 없습니다. 이미지를 확인해주세요.", 0)).toBe(false);
  });
});
