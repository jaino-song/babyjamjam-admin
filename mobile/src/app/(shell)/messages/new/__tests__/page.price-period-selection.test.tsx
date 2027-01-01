import { waitFor } from "@testing-library/react";
import type { Client } from "@/lib/client/types";

import {
  installMessagePageDefaults,
  mockUseAllClients,
  typist,
  renderPage,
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

          const { chip, mockBranchTemplate, pick, selectTemplate } = earlierClient;
          const { STORED, priceYear, answerArrives } = year;
          const { T10, T15, stored10, open15, second10, typeInto } = amounts;
          const { BRANCH, link, withList, onlyTotal, retypePeriod, expectQuote, choosePeriod, sentOnce } = period;

          const TYPE = "A통합-2형";
          const noTypeTotal = { ...onlyTotal, type: null } as Client;
          const noTypeAll = { ...stored10, type: null } as Client;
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
