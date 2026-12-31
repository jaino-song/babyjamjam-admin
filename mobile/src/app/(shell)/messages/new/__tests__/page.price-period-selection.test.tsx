import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Client } from "@/lib/client/types";

import {
  installMessagePageDefaults,
  mockUseAllClients,
  mockUseVoucherPriceInfos,
  mockUseVoucherYears,
  typist,
  renderPage,
  mockRoute,
} from "../page-test-support";
import {
  earlierClientFixtures,
  priceYearFixtures,
  voucherAmountFixtures,
} from "../page-test-fixtures";

describe("NewMessagePage", () => {
  installMessagePageDefaults();

  describe("values of an earlier client", () => {
    const earlierClient = earlierClientFixtures();
    const {
      body,
      chip,
      field,
      selectTemplate,
      pick,
      sentRequests,
      send,
      mockBranchTemplate,
    } = earlierClient;

    describe("price year of the service start", () => {
      const {
        NOW,
        LAST,
        STORED,
        priced,
        choose,
        answerArrives,
        priceYear,
      } = priceYearFixtures(earlierClient);

      describe("amounts follow the period and type in effect", () => {
        const {
          T10,
          T15,
          ALL,
          stored10,
          open15,
          second10,
          typeInto,
        } = voucherAmountFixtures(priced, field);

        // The period chosen on the price message itself. A complete stored quote is hers for her own
        // period and comes back with it; a record with only some of the amounts is not a quote, so
        // the table gives all three at every period, however she was brought to the screen.
        describe("on the price message's period selector", () => {
          const TYPE = "A통합-2형";
          const BRANCH = `{{name}}|{{type}}|{{duration}}|${ALL}`;
          const link = (id: number) => { mockRoute.searchParams = new URLSearchParams({ clientId: String(id) }); };
          const withList = (...clients: Client[]) => mockUseAllClients.mockReturnValue({ data: clients, isLoading: false });
          const onlyTotal = priced({
            id: 35, name: "유다솜", phone: "01035350000", duration: 10, fullPrice: "2,000,000",
          });
          const noTypeTotal = { ...onlyTotal, type: null } as Client;
          const noTypeAll = { ...stored10, type: null } as Client;
          const retypePeriod = async (user: ReturnType<typeof typist>, days: string) => {
            await user.clear(field("duration"));
            await user.type(field("duration"), days);
            await user.tab();
          };
          const expectQuote = (name: string, days: number, amounts: string) =>
            waitFor(() => expect(body().value).toBe(`${name}|${days / 5}주|${days}|${amounts}`));
          const choosePeriod = (days: number) => choose("서비스 기간 *", `${days}일`);
          const sentOnce = async () => (await send(1))[0]!.message;
          type Arrival = "a pick" | "a link that loaded with the page" | "a link whose list answered late";
          // The price message is open when she arrives.
          const arrive = async (how: Arrival, client: Client) => {
            if (how === "a pick") {
              withList(client, open15, second10);
              priceYear.view = renderPage();
              await selectTemplate("금액 및 계좌번호");
              await pick(client.name);
              return;
            }
            link(client.id);
            if (how === "a link that loaded with the page") {
              withList(client, open15, second10);
              priceYear.view = renderPage();
            } else {
              mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
              priceYear.view = renderPage();
            }
            await selectTemplate("금액 및 계좌번호");
            if (how === "a link whose list answered late") {
              withList(client, open15, second10);
              answerArrives();
            }
            await waitFor(() => expect(chip(client.name)).toBeInTheDocument());
          };
          const arrivals: Arrival[] = ["a pick", "a link that loaded with the page", "a link whose list answered late"];

          describe.each(arrivals)("with %s", (how) => {
            it("gives her complete stored quote back when the period goes 10, 15, 10", async () => {
              await arrive(how, stored10);
              await expectQuote("오하늘", 10, STORED);

              await choosePeriod(15);
              await expectQuote("오하늘", 15, T15);
              await choosePeriod(10);

              await expectQuote("오하늘", 10, STORED);
              const message = await sentOnce();
              expect(message).toBe(`오하늘|2주|10|${STORED}`);
              expect(message).not.toContain("2,300,000");
              expect(message).not.toContain("3,000,000");
            });

            it("keeps an amount edited by hand after she returns to her period", async () => {
              mockBranchTemplate(BRANCH);
              await arrive(how, stored10);
              await choosePeriod(15);
              await choosePeriod(10);
              await expectQuote("오하늘", 10, STORED);

              await selectTemplate("지점 안내");
              typeInto("grant", "1,700,000");
              await selectTemplate("금액 및 계좌번호");

              await expectQuote("오하늘", 10, "2,000,000/1,700,000/500,000");
              expect(await sentOnce()).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000");
            });

            it("quotes a record with only a total entirely from the table at every period", async () => {
              await arrive(how, onlyTotal);
              await expectQuote("유다솜", 10, T10);

              await choosePeriod(15);
              await expectQuote("유다솜", 15, T15);
              await choosePeriod(10);

              await expectQuote("유다솜", 10, T10);
              const message = await sentOnce();
              expect(message).toBe(`유다솜|2주|10|${T10}`);
              expect(message).not.toContain("2,000,000");
            });
          });

          it("gives an amount staff typed for a period back with it, and the table's at the others", async () => {
            mockBranchTemplate(BRANCH);
            withList(stored10, open15, second10);
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            await pick("조아라");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");
            await selectTemplate("금액 및 계좌번호");

            await choosePeriod(10);
            await expectQuote("조아라", 10, T10);
            await choosePeriod(15);

            await expectQuote("조아라", 15, "3,100,000/2,300,000/800,000");
            expect(await sentOnce()).toBe("조아라|3주|15|3,100,000/2,300,000/800,000");
          });

          // What was held before the price message took a record with only some of the amounts is
          // not a quote of it, whatever period it was held for; what staff edit after that is theirs,
          // and is given back with its period.
          describe("a record with only a total, and quotes held on a template", () => {
            const typeQuote = (full: string, grant: string, actual: string) => {
              typeInto("fullPrice", full);
              typeInto("grant", grant);
              typeInto("actualPrice", actual);
            };
            const openOnBranch = async (how: "a pick" | "a link that loaded with the page") => {
              mockBranchTemplate(BRANCH);
              if (how === "a pick") {
                withList(onlyTotal, open15, second10);
                priceYear.view = renderPage();
                await selectTemplate("지점 안내");
                await pick(onlyTotal.name);
              } else {
                link(onlyTotal.id);
                withList(onlyTotal, open15, second10);
                priceYear.view = renderPage();
                await selectTemplate("지점 안내");
                await waitFor(() => expect(chip(onlyTotal.name)).toBeInTheDocument());
              }
            };

            describe.each(["a pick", "a link that loaded with the page"] as const)("with %s", (how) => {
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

              // A 15-day quote staff held before the price message took the table is not a quote of
              // it, but an amount edited after is theirs, whichever way the period comes back.
              const holdQuoteAt15BeforePrice = async () => {
                await openOnBranch(how);
                const user = typist();
                await retypePeriod(user, "15");
                typeQuote("3,100,000", "2,300,000", "800,000");
                await retypePeriod(user, "10");
                return user;
              };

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
                  const option = await screen.findByRole("option", { name: "10일" });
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

          // A late link whose record has no voucher type: staff typed a period before she arrived,
          // and the type and the restored period are typed after, in either order.
          describe.each([
            ["the type, then her period", async (user: ReturnType<typeof typist>) => {
              typeInto("type", TYPE);
              await retypePeriod(user, "10");
            }],
            ["her period, then the type", async (user: ReturnType<typeof typist>) => {
              await retypePeriod(user, "10");
              typeInto("type", TYPE);
            }],
          ] as const)("a late link with no voucher type, %s", (_order, restore) => {
            const open = async (client: Client) => {
              mockBranchTemplate(BRANCH);
              link(client.id);
              mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
              priceYear.view = renderPage();
              await selectTemplate("지점 안내");
              const user = typist();
              await retypePeriod(user, "15");
              withList(client, open15, second10);
              answerArrives();
              await waitFor(() => expect(chip(client.name)).toBeInTheDocument());
              await restore(user);
              return user;
            };

            it("quotes a record with only a total entirely from the table, also after the selector", async () => {
              await open(noTypeTotal);
              await selectTemplate("금액 및 계좌번호");
              await expectQuote("유다솜", 10, T10);

              await choosePeriod(15);
              await expectQuote("유다솜", 15, T15);
              await choosePeriod(10);

              await expectQuote("유다솜", 10, T10);
              const message = await sentOnce();
              expect(message).toBe(`유다솜|2주|10|${T10}`);
              expect(message).not.toContain("2,000,000");
              expect(message).not.toContain("2,196,000");
            });

            it("gives a complete record back as hers after the selector", async () => {
              await open(noTypeAll);
              await selectTemplate("금액 및 계좌번호");
              await expectQuote("오하늘", 10, STORED);

              await choosePeriod(15);
              await expectQuote("오하늘", 15, T15);
              await choosePeriod(10);

              await expectQuote("오하늘", 10, STORED);
              expect(await sentOnce()).toBe(`오하늘|2주|10|${STORED}`);
            });
          });
        });
      });
    });
  });
});
