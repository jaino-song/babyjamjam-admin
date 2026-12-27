import { ConfigService } from "@nestjs/config";
import { ParseVoucherImageUsecase } from "application/usecases/voucher-price-info/parse-voucher-image.usecase";
import type { IGeminiApiClient, ParseImageResult } from "domain/ports/gemini-api.port";
import { GeminiApiClient } from "infrastructure/api/gemini-api.client";

describe("ParseVoucherImageUsecase duration warnings", () => {
  const file = {
    buffer: Buffer.from("x"),
    originalname: "a.png",
    mimetype: "image/png",
    size: 1,
  } as Express.Multer.File;

  const row = { type: "A통합1형", duration: 10, fullPrice: "3", grant: "2", actualPrice: "1" };
  const invalidDuration = "행 1 (A통합1형): 서비스 기간이 유효하지 않습니다";
  const sumMismatch = "가격 계산 불일치 - 서비스가격(5) ≠ 정부지원금(2) + 본인부담금(1) = 3";

  const parse = (overrides: Partial<typeof row>): Promise<ParseImageResult> => {
    const client = {
      parseVoucherPriceImage: jest.fn().mockResolvedValue([{ ...row, ...overrides }]),
    } as IGeminiApiClient;
    return new ParseVoucherImageUsecase(client).execute(file);
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("warns about an unreadable duration without printing a value", async () => {
    const result = await parse({ duration: NaN });

    expect(result.warnings).toEqual([invalidDuration]);
    expect(result.hasValidationWarnings).toBe(true);
  });

  it.each([null, "", "  "])("warns when the answer has the duration %j", async (duration) => {
    const content = JSON.stringify([{ ...row, duration }]);
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content } }] }),
    } as Response);
    const client = new GeminiApiClient({ get: () => "test-key" } as unknown as ConfigService);

    const result = await new ParseVoucherImageUsecase(client).execute(file);

    expect(result.warnings).toEqual([invalidDuration]);
    expect(result.hasValidationWarnings).toBe(true);
  });

  it.each([1.5, 0, -5])("warns about the duration %j with its value", async (duration) => {
    const result = await parse({ duration });

    expect(result.warnings).toEqual([`${invalidDuration} (${duration}일)`]);
  });

  it("gives no warning for a whole number of days", async () => {
    const result = await parse({});

    expect(result.warnings).toEqual([]);
    expect(result.hasValidationWarnings).toBe(false);
  });

  it("names the duration in a sum mismatch line when it is readable", async () => {
    const result = await parse({ fullPrice: "5" });

    expect(result.warnings).toEqual([`행 1 (A통합1형, 10일): ${sumMismatch}`]);
  });

  it("leaves an unreadable duration out of a sum mismatch line", async () => {
    const result = await parse({ duration: NaN, fullPrice: "5" });

    expect(result.warnings).toEqual([`행 1 (A통합1형): ${sumMismatch}`, invalidDuration]);
  });
});
