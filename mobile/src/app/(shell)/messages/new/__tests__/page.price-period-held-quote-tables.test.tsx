import { act, fireEvent, screen, waitFor } from "@testing-library/react";

import {
  findOpenSelectOption,
  installMessagePageDefaults,
  mockUseVoucherPriceInfos,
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

          const { body, selectTemplate, sentRequests } = earlierClient;
          const { answerArrives } = year;
          const { T10, T15, typeInto } = amounts;
          const { retypePeriod, expectQuote, choosePeriod, sentOnce, openOnBranch } = period;

          // What was held before the price message took a record with only some of the amounts is
          // not a quote of it, whatever period it was held for; what staff edit after that is theirs,
          // and is given back with its period.
          describe("a record with only a total, and quotes held on a template", () => {
            describe.each(["a pick", "a link that loaded with the page"] as const)("with %s", (how) => {
              const holdQuoteAt15BeforePrice = () => period.holdQuoteAt15BeforePrice(how);

              // A grant staff cleared at a period whose table row is missing stays cleared for that
              // period alone: its basis is kept, so no other period is held back and the cleared grant
              // is not given back when the row arrives.
              describe("with a grant cleared at a period that has no table row", () => {
                let rowAt10: boolean;
                const clearGrantAtRowlessPeriod = async (heldBeforePrice = false) => {
                  rowAt10 = false;
                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                    const answer = table(type, year);
                    const rows = answer.data.filter((row: { duration: string }) => rowAt10 || row.duration !== "10");
                    return {
                      ...answer,
                      data: answer.data.length === 0 ? rows : [
                        ...rows,
                        { id: 20, type, duration: "20", fullPrice: "4000000", grant: "3000000", actualPrice: "1000000", year },
                      ],
                    };
                  });
                  if (heldBeforePrice) await holdQuoteAt15BeforePrice();
                  else await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, "{{fullPrice}}/{{grant}}/{{actualPrice}}");
                  await selectTemplate("지점 안내");
                  typeInto("grant", "1,800,000");
                  typeInto("grant", "");
                  const user = typist();
                  await retypePeriod(user, "15");
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, "{{fullPrice}}/{{grant}}/{{actualPrice}}");
                };

                it.each([["", false], [" over a quote held before the price message", true]] as const)("quotes a period chosen after it from its own row%s", async (_held, heldBefore) => {
                  await clearGrantAtRowlessPeriod(heldBefore);

                  await choosePeriod(20);

                  await expectQuote("유다솜", 20, "4,000,000/3,000,000/1,000,000");
                  expect(await sentOnce()).toBe("유다솜|4주|20|4,000,000/3,000,000/1,000,000");
                });

                it.each([["", false], [" over a quote held before the price message", true]] as const)("keeps the grant empty when the row arrives and that period is chosen again%s", async (_held, heldBefore) => {
                  await clearGrantAtRowlessPeriod(heldBefore);
                  await choosePeriod(20);

                  rowAt10 = true;
                  answerArrives();
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, "2,300,000/{{grant}}/500,000");
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  expect(body().value).not.toContain("1,800,000");
                });
              });

              // The same when the quote is given back at the moment its period has no row in the table,
              // over a quote held before the price message: the cleared grant is of that period alone.
              describe("with a grant cleared whose period's table row is missing when it comes back", () => {
                let rowAt10: boolean;
                const clearThenLoseRow = async () => {
                  rowAt10 = true;
                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => {
                    const answer = table(type, year);
                    const rows = answer.data.filter((row: { duration: string }) => rowAt10 || row.duration !== "10");
                    return {
                      ...answer,
                      data: answer.data.length === 0 ? rows : [
                        ...rows,
                        { id: 20, type, duration: "20", fullPrice: "4000000", grant: "3000000", actualPrice: "1000000", year },
                      ],
                    };
                  });
                  await holdQuoteAt15BeforePrice();
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  typeInto("grant", "");
                  await selectTemplate("금액 및 계좌번호");
                  await choosePeriod(15);
                  await expectQuote("유다솜", 15, T15);

                  fireEvent.keyDown(screen.getByRole("combobox", { name: "서비스 기간 *" }), { key: "ArrowDown" });
                  const option = await findOpenSelectOption("10일");
                  rowAt10 = false;
                  fireEvent.click(option);
                  await act(async () => {});
                };

                it("quotes a period chosen after it from its own row", async () => {
                  await clearThenLoseRow();

                  await choosePeriod(20);

                  await expectQuote("유다솜", 20, "4,000,000/3,000,000/1,000,000");
                  expect(await sentOnce()).toBe("유다솜|4주|20|4,000,000/3,000,000/1,000,000");
                });

                it("keeps the grant empty when the row arrives and that period is chosen again", async () => {
                  await clearThenLoseRow();
                  await choosePeriod(20);

                  rowAt10 = true;
                  answerArrives();
                  await choosePeriod(10);

                  await expectQuote("유다솜", 10, "2,300,000/{{grant}}/500,000");
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  expect(body().value).not.toContain("1,800,000");
                });
              });

              // After the price message took the table, one or two amounts edited for another period
              // are kept, and the table gives the others at that period's row; an amount cleared by
              // hand is not filled again, and with no table there is nothing to give.
              describe("with only some of the amounts edited for another period", () => {
                const editAt15 = async (edit: () => void) => {
                  await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);
                  await selectTemplate("지점 안내");
                  const user = typist();
                  await retypePeriod(user, "15");
                  edit();
                  return user;
                };

                it("fills the untouched amounts from the table when the draft arrives at the price message", async () => {
                  await editAt15(() => typeInto("grant", "2,100,000"));

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,000,000/2,100,000/800,000");
                });

                it("fills two untouched amounts around one edited, and one around two edited", async () => {
                  await editAt15(() => {
                    typeInto("fullPrice", "3,100,000");
                    typeInto("actualPrice", "900,000");
                  });

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 15, "3,100,000/2,200,000/900,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,100,000/2,200,000/900,000");
                });

                it("fills them when the edited period comes back by the price message's selector", async () => {
                  const user = await editAt15(() => typeInto("grant", "2,100,000"));
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);

                  await choosePeriod(15);
                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  await choosePeriod(10);
                  await expectQuote("유다솜", 10, T10);
                  await choosePeriod(15);

                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,000,000/2,100,000/800,000");
                });

                it("keeps an amount cleared by hand empty", async () => {
                  await editAt15(() => {
                    typeInto("grant", "2,100,000");
                    typeInto("fullPrice", "3,100,000");
                    typeInto("fullPrice", "");
                  });

                  await selectTemplate("금액 및 계좌번호");

                  await expectQuote("유다솜", 15, "{{fullPrice}}/2,100,000/800,000");
                  expect(body().value).not.toContain("3,000,000");
                });

                it("keeps an amount cleared by hand empty when its period comes back by the selector", async () => {
                  const user = await editAt15(() => {
                    typeInto("grant", "2,100,000");
                    typeInto("fullPrice", "3,100,000");
                    typeInto("fullPrice", "");
                  });
                  await retypePeriod(user, "10");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 10, T10);

                  await choosePeriod(15);

                  await expectQuote("유다솜", 15, "{{fullPrice}}/2,100,000/800,000");
                });

                it("fills the untouched amounts once the table of that period arrives late, and not before", async () => {
                  const table = mockUseVoucherPriceInfos.getMockImplementation()!;
                  let arrived = false;
                  mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) =>
                    arrived ? table(type, year) : { data: [], isLoading: true });
                  await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await selectTemplate("지점 안내");
                  await retypePeriod(typist(), "15");
                  typeInto("grant", "2,100,000");
                  await selectTemplate("금액 및 계좌번호");
                  await expectQuote("유다솜", 15, "{{fullPrice}}/2,100,000/{{actualPrice}}");

                  arrived = true;
                  answerArrives();

                  await expectQuote("유다솜", 15, "3,000,000/2,100,000/800,000");
                  expect(await sentOnce()).toBe("유다솜|3주|15|3,000,000/2,100,000/800,000");
                });

                it("fills nothing it is not given when no table row exists at the period", async () => {
                  await openOnBranch(how);
                  await selectTemplate("금액 및 계좌번호");
                  await selectTemplate("지점 안내");
                  await retypePeriod(typist(), "20");
                  typeInto("grant", "2,100,000");

                  await selectTemplate("금액 및 계좌번호");

                  await waitFor(() => expect(body().value).toBe("유다솜|4주|20|{{fullPrice}}/2,100,000/{{actualPrice}}"));
                });
              });
            });
          });
        });
      });
    });
  });
});
