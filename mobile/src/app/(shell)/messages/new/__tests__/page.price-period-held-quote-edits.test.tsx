import { act, fireEvent, screen } from "@testing-library/react";

import {
  installMessagePageDefaults,
  mockUseVoucherPriceInfos,
  mockUseVoucherYears,
  typist,
} from "../page-test-support";
import {
  earlierClientFixtures,
  pricePeriodFixtures,
  priceYearFixtures,
  voucherAmountFixtures,
} from "../page-test-fixtures";

describe("NewMessagePage", () => {
  installMessagePageDefaults();

  describe("values of an earlier client", () => {
    const earlierClient = earlierClientFixtures();

    describe("price year of the service start", () => {
      const year = priceYearFixtures(earlierClient);

      describe("amounts follow the period and type in effect", () => {
        const amounts = voucherAmountFixtures(year.priced, earlierClient.field);

        describe("on the price message's period selector", () => {
          const period = pricePeriodFixtures(earlierClient, year, amounts);

          const { body, field, selectTemplate, sentRequests } = earlierClient;
          const { LAST, NOW, answerArrives } = year;
          const { T10, T15, typeInto } = amounts;
          const { retypePeriod, expectQuote, choosePeriod, sentOnce, openOnBranch, typeQuote } = period;

          // What was held before the price message took a record with only some of the amounts is
          // not a quote of it, whatever period it was held for; what staff edit after that is theirs,
          // and is given back with its period.
          describe("a record with only a total, and quotes held on a template", () => {
            describe.each(["a pick", "a link that loaded with the page"] as const)("with %s", (how) => {
              const holdQuoteAt15BeforePrice = () => period.holdQuoteAt15BeforePrice(how);

              it("quotes the whole table row at the period of a staff quote held before the price message", async () => {
                await openOnBranch(how);
                const user = typist();
                await retypePeriod(user, "15");
                typeQuote("3,100,000", "2,300,000", "800,000");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await choosePeriod(15);

                await expectQuote("유다솜", 15, T15);
                const message = await sentOnce();
                expect(message).toBe(`유다솜|3주|15|${T15}`);
                expect(message).not.toContain("3,100,000");
                expect(message).not.toContain("2,000,000");
              });

              it("gives a staff quote held after the price message back with its period", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                const user = typist();
                await retypePeriod(user, "15");
                typeQuote("3,100,000", "2,300,000", "800,000");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await choosePeriod(15);

                await expectQuote("유다솜", 15, "3,100,000/2,300,000/800,000");
                expect(await sentOnce()).toBe("유다솜|3주|15|3,100,000/2,300,000/800,000");
              });

              it("keeps an amount edited after the price message through a branch template's period 10, 15, 10, and quotes the others from the table", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                const user = typist();
                await retypePeriod(user, "15");
                await retypePeriod(user, "10");
                typeInto("grant", "1,700,000");

                await selectTemplate("금액 및 계좌번호");

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              it("keeps an amount edited after the price message when its quote was held for another period and comes back", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "1,700,000");
                const user = typist();
                await retypePeriod(user, "15");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              it("keeps a total edited after the price message through the selector's 10, 15, 10, over a quote held before it", async () => {
                await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("fullPrice", "2,200,000");
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, "2,200,000/1,800,000/500,000");

                await choosePeriod(15);
                await expectQuote("유다솜", 15, T15);
                await choosePeriod(10);

                await expectQuote("유다솜", 10, "2,200,000/1,800,000/500,000");
                const message = await sentOnce();
                expect(message).toBe("유다솜|2주|10|2,200,000/1,800,000/500,000");
                expect(message).not.toContain("3,100,000");
              });

              it("keeps a grant edited after the price message through a branch template's 10, 15, 10, over a quote held before it", async () => {
                const user = await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "1,700,000");
                await retypePeriod(user, "15");
                await retypePeriod(user, "10");

                await selectTemplate("금액 및 계좌번호");

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              it("keeps a grant edited after the price message through the selector's 10, 15, 10, over a quote held before it", async () => {
                await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await selectTemplate("지점 안내");
                typeInto("grant", "1,700,000");
                await selectTemplate("금액 및 계좌번호");

                await choosePeriod(15);
                await expectQuote("유다솜", 15, T15);
                await choosePeriod(10);

                await expectQuote("유다솜", 10, "2,300,000/1,700,000/500,000");
                expect(await sentOnce()).toBe("유다솜|2주|10|2,300,000/1,700,000/500,000");
              });

              it("does not carry an edit of one period to another that was held", async () => {
                await holdQuoteAt15BeforePrice();
                await selectTemplate("금액 및 계좌번호");
                await selectTemplate("지점 안내");
                typeInto("fullPrice", "2,250,000");
                await selectTemplate("금액 및 계좌번호");

                await choosePeriod(15);

                await expectQuote("유다솜", 15, T15);
                const message = await sentOnce();
                expect(message).not.toContain("2,250,000");
                expect(message).not.toContain("3,100,000");
              });

              // An amount staff emptied by hand after the price message stays empty, whatever else is
              // edited and whichever way the period goes and comes back: the quote held before the
              // price message, a branch template and the selector never give it back from the table.
              describe.each([
                ["total", "fullPrice", "{{fullPrice}}/1,800,000/500,000", "2,150,000/1,800,000/500,000"],
                ["grant", "grant", "2,300,000/{{grant}}/500,000", "2,300,000/1,750,000/500,000"],
              ] as const)("an amount cleared by hand (%s) after the price message", (_label, role, cleared, filled) => {
                const clearOverQuoteHeldBeforePrice = async (alsoEdit?: () => void) => {
                  const user = await holdQuoteAt15BeforePrice();
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  typeInto(role, "");
                  alsoEdit?.();
                  await selectTemplate("금액 및 계좌번호");
                  return user;
                };
                const expectRefusedThenFilledByHand = async () => {
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  await selectTemplate("지점 안내");
                  typeInto(role, role === "grant" ? "1,750,000" : "2,150,000");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, filled);
                  expect(await sentOnce()).toBe(`유다솜|2주|10|${filled}`);
                };

                it("stays empty through the selector's 10, 15, 10", async () => {
                  await clearOverQuoteHeldBeforePrice();
                  await expectQuote("유다솜", 10, cleared);

                  await choosePeriod(15);
                  await expectQuote("유다솜", 15, T15);
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, cleared);
                  await expectRefusedThenFilledByHand();
                });

                it("stays empty through a branch template's 10, 15, 10", async () => {
                  const user = await clearOverQuoteHeldBeforePrice();
                  await selectTemplate("지점 안내");
                  await retypePeriod(user, "15");
                  await retypePeriod(user, "10");

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 10, cleared);
                  await expectRefusedThenFilledByHand();
                });

                it("stays empty when another amount of the same quote was edited too", async () => {
                  const other = role === "grant" ? "actualPrice" : "grant";
                  await clearOverQuoteHeldBeforePrice(() => typeInto(other, "400,000"));
                  const around = (text: string) => text.split("/").map((part, index) =>
                    part.startsWith("{{") ? part : index === (role === "grant" ? 2 : 1) ? "400,000" : part).join("/");
                  await expectQuote("유다솜", 10, around(cleared));

                  await choosePeriod(15);
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, around(cleared));
                  expect(body().value).not.toContain(role === "grant" ? "1,800,000/" : "2,300,000/");
                });
              });

              it("keeps a grant cleared by hand empty when the price year moves while its quote is held", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "");
                const user = typist();
                await retypePeriod(user, "15");

                mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
                answerArrives();
                await retypePeriod(user, "10");

                expect(field("grant").value).toBe("");
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, "2,196,000/{{grant}}/462,000");
                fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                await act(async () => {});
                expect(sentRequests()).toHaveLength(0);
                expect(body().value).not.toContain("1,734,000");
              });

              it("keeps a total cleared by hand empty when the price year moves under the selector's 10, 15, 10", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("fullPrice", "");
                await selectTemplate("금액 및 계좌번호");
                await choosePeriod(15);
                await expectQuote("유다솜", 15, T15);

                mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
                answerArrives();
                await choosePeriod(10);

                await expectQuote("유다솜", 10, "{{fullPrice}}/1,734,000/462,000");
                fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                await act(async () => {});
                expect(sentRequests()).toHaveLength(0);
                expect(body().value).not.toContain("2,196,000");
              });

              it("keeps what staff wrote when the table of the same year is fetched again", async () => {
                await openOnBranch(how);
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, T10);
                await selectTemplate("지점 안내");
                typeInto("grant", "0");
                await selectTemplate("금액 및 계좌번호");
                await expectQuote("유다솜", 10, "2,300,000/0/500,000");
                fireEvent.change(body(), { target: { value: "직접 쓴 안내" } });

                const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                  const answer = table(type, year);
                  return { ...answer, data: answer.data.map((row: { duration: string }) =>
                    row.duration === "10" ? { ...row, fullPrice: "2330000" } : row) };
                });
                answerArrives();

                await act(async () => {});
                expect(body().value).toBe("직접 쓴 안내");
                expect(await sentOnce()).toBe("직접 쓴 안내");
              });

              // A quote with an amount edited by hand that has come back from another period is not
              // rewritten by a table of the same year that is fetched again.
              describe.each([
                ["the selector's", async () => { await choosePeriod(15); await choosePeriod(10); }],
                ["a branch template's", async () => {
                  await selectTemplate("지점 안내");
                  const user = typist();
                  await retypePeriod(user, "15");
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                }],
              ] as const)("after %s 10, 15, 10", (_label, roundTrip) => {
                it.each([["", false], [" over a quote held before the price message", true]] as const)("keeps the body staff wrote when the table of the same year is fetched again%s", async (_held, heldBefore) => {
                  if (heldBefore) await holdQuoteAt15BeforePrice();
                  else await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  typeInto("grant", "0");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, "2,300,000/0/500,000");
                  await roundTrip();
                  await expectQuote("유다솜", 10, "2,300,000/0/500,000");
                  fireEvent.change(body(), { target: { value: "직접 쓴 안내" } });

                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                    const answer = table(type, year);
                    return { ...answer, data: answer.data.map((row: { duration: string }) =>
                      row.duration === "10" ? { ...row, fullPrice: "2330000" } : row) };
                  });
                  answerArrives();

                  await act(async () => {});
                  expect(body().value).toBe("직접 쓴 안내");
                  expect(await sentOnce()).toBe("직접 쓴 안내");
                });
              });
            });
          });
        });
      });
    });
  });
});
