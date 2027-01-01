import { fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Client } from "@/lib/client/types";

import {
  installMessagePageDefaults,
  mockUseAllClients,
  mockUseVoucherYears,
  typist,
  renderPage,
  addManualRecipient,
  NewMessagePage,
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
      removeChip,
      field,
      selectTemplate,
      pick,
      send,
      mockBranchTemplate,
    } = earlierClient;

    describe("price year of the service start", () => {
      const {
        NOW,
        NEXT,
        LAST,
        AMOUNTS,
        STORED,
        NONE,
        priced,
        noneStored,
        oneStored,
        allStored,
        endOnly,
        overNewYear,
        expectYear,
        choose,
        chooseYear,
        chooseVoucher,
        openPrice,
        answerArrives,
        expectSent,
        expectRefused,
        priceYear,
      } = priceYearFixtures(earlierClient);

      it.each([
        ["no stored amount", noneStored, NEXT, AMOUNTS[NEXT]!],
        ["one stored amount", oneStored, NOW, AMOUNTS[NOW]!],
        ["all stored amounts", allStored, NEXT, STORED],
        ["an end date only", endOnly, NEXT, AMOUNTS[NEXT]!],
        ["a service that ends in the following year", overNewYear, NOW, AMOUNTS[NOW]!],
      ] as const)("prices a client with %s for the year of her service", async (_label, client, year, amounts) => {
        await openPrice();

        await pick(client.name);

        expectYear(year);
        await expectSent(client.name, amounts);
      });

      it("fills all three amounts when the price table arrives after the pick", async () => {
        priceYear.loadedYears = [];
        await openPrice();
        await pick("정여름");
        expect(body().value).toBe(`정여름|${NONE}`);

        priceYear.loadedYears = [NOW];
        answerArrives();

        await expectSent("정여름", AMOUNTS[NOW]!);
      });

      it("sends nothing when the table has no row for a client with a missing amount", async () => {
        await openPrice();

        await pick("서겨울");

        await expectRefused(`서겨울|${NONE}`);
      });

      it("corrects the year and the amounts when the years arrive after the pick", async () => {
        await openPrice();
        await pick("한봄");
        expect(body().value).toBe(`한봄|${AMOUNTS[NEXT]}`);

        mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
        answerArrives();

        expectYear(NOW);
        await expectSent("한봄", AMOUNTS[NOW]!);
      });

      it("keeps a year staff chose after the pick when the years arrive", async () => {
        await openPrice();
        await pick("한봄");
        await chooseYear(NOW);
        await chooseYear(LAST);
        await choose("서비스 기간 *", "10일");

        mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW, NEXT] });
        answerArrives();

        expectYear(LAST);
        await expectSent("한봄", AMOUNTS[LAST]!);
      });

      it("replaces a year staff chose before the pick", async () => {
        await openPrice();
        await chooseYear(LAST);

        await pick("한봄");

        expectYear(NEXT);
        await expectSent("한봄", AMOUNTS[NEXT]!);
      });

      it("returns her year to this year when she is removed", async () => {
        await openPrice();
        await pick("한봄");

        removeChip("한봄");

        expectYear(NOW);
        await addManualRecipient("010-1234-5678");
        fireEvent.change(screen.getByLabelText(/산모님 성함/), { target: { value: "홍길순" } });
        await chooseVoucher();
        await expectSent("홍길순", AMOUNTS[NOW]!);
      });

      it("drops a year staff chose for the shown client with her chip", async () => {
        await openPrice();
        await pick("한봄");
        await pick("윤가을");
        removeChip("윤가을");
        await chooseYear(NOW);
        await chooseYear(LAST);

        removeChip("한봄");

        expectYear(NOW);
      });

      it("returns her year to this year after the message is sent", async () => {
        await openPrice();
        await pick("한봄");

        await send(1);

        await waitFor(() => expect(chip("한봄")).not.toBeInTheDocument());
        expectYear(NOW);
      });

      it.each(["on opening", "once the list arrives"])("takes the year of the client in the link %s", async (mode) => {
        mockRoute.searchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        if (mode === "once the list arrives") {
          mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
        }
        priceYear.view = renderPage();
        if (mode === "once the list arrives") {
          mockUseAllClients.mockReturnValue({ data: [noneStored], isLoading: false });
          answerArrives();
        }
        await waitFor(() => expectYear(NEXT));
        await chooseVoucher();
        await expectSent("한봄", AMOUNTS[NEXT]!);
      });

      it("moves amounts chosen for the link client to the year that arrives", async () => {
        mockRoute.searchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        priceYear.view = renderPage();
        await waitFor(() => expectYear(NEXT));
        await chooseVoucher();
        expect(body().value).toBe(`한봄|${AMOUNTS[NEXT]}`);

        mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
        answerArrives();

        expectYear(NOW);
        await expectSent("한봄", AMOUNTS[NOW]!);
      });

      it("drops a hand edit made while the price table was on its way", async () => {
        priceYear.loadedYears = [];
        await openPrice();
        await pick("한봄");
        fireEvent.change(body(), { target: { value: `한봄|${NONE} 직접 덧붙임` } });

        priceYear.loadedYears = [NEXT];
        answerArrives();

        await expectSent("한봄", AMOUNTS[NEXT]!);
      });

      it("prices from the table a client who was picked on another template", async () => {
        mockBranchTemplate("{{name}} {{type}} {{duration}} {{fullPrice}}");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("정여름");
        await pick("한봄");

        await selectTemplate("금액 및 계좌번호");

        expectYear(NEXT);
        await waitFor(() => expect(body().value).toBe(`한봄|${AMOUNTS[NEXT]}`));
      });

      it("keeps the picked client's year when the link client turns up later", async () => {
        mockRoute.searchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        mockUseAllClients.mockReturnValue({ data: [oneStored], isLoading: false });
        priceYear.view = renderPage();
        await pick("정여름");
        expectYear(NOW);

        mockUseAllClients.mockReturnValue({ data: [oneStored, noneStored], isLoading: false });
        answerArrives();
        await waitFor(() => expect(chip("한봄")).toBeInTheDocument());

        expectYear(NOW);
      });

      it("takes the link client's year over one chosen before the client list arrived", async () => {
        mockRoute.searchParams = new URLSearchParams({ clientId: "21", template: "PRICE_INFO" });
        mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
        priceYear.view = renderPage();
        await chooseYear(LAST);

        mockUseAllClients.mockReturnValue({ data: [noneStored], isLoading: false });
        answerArrives();

        await waitFor(() => expectYear(NEXT));
      });

      it("keeps the next client's stored amounts after a client priced from the table", async () => {
        await openPrice();
        await pick("한봄");

        await pick("윤가을");

        expect(body().value).toBe(`윤가을|${STORED}`);
      });

      it.each(["removed", "sent to"])(
        "keeps amounts staff typed after a table-priced client was %s",
        async (mode) => {
          mockBranchTemplate("{{name}}|{{fullPrice}}/{{grant}}/{{actualPrice}}");
          await openPrice();
          await pick("한봄");
          if (mode === "removed") {
            removeChip("한봄");
          } else {
            await send(1);
            await waitFor(() => expect(chip("한봄")).not.toBeInTheDocument());
          }
          await selectTemplate("지점 안내");
          fireEvent.change(field("fullPrice"), { target: { value: "1" } });

          await selectTemplate("금액 및 계좌번호");
          await selectTemplate("지점 안내");

          expect(field("fullPrice").value).toBe("1");
        },
      );

      it("leaves a stored amount on a template that is not the price message", async () => {
        mockBranchTemplate("{{name}} {{fullPrice}}");
        renderPage();
        await selectTemplate("지점 안내");

        await pick("정여름");

        expect(body().value).toBe("정여름 9,999,000");
      });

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

        it("prices a 10-day client from her stored amounts on the price message", async () => {
          await openPrice();

          await pick("오하늘");

          await expectSent("오하늘", "2주|10|2,000,000/1,500,000/500,000");
        });

        it.each([
          ["the period", "duration", "15"],
          ["the weeks", "weeks", "3"],
        ] as const)("prices the new period from the table when %s was edited on a template and she comes back", async (_label, key, value) => {
          mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|{{weeks}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          expect(field("fullPrice").value).toBe("2,000,000");

          typeInto(key, value);
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          const [request] = await send(1);
          expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          expect(JSON.stringify(request)).not.toContain("2,000,000/1,500,000");
        });

        it("derives the weeks from the period when the template has no weeks field", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("duration", "15");
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
        });

        it.each([
          ["the period", "duration", "15"],
          ["the weeks", "weeks", "3"],
        ] as const)("keeps %s typed in a focused box when the link client's list arrives, and prices by it once the box is left", async (_label, key, typed) => {
          const user = typist();
          mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|{{weeks}}|${ALL}`);
          mockRoute.searchParams = new URLSearchParams({ clientId: "31" });
          mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
          priceYear.view = renderPage();
          await selectTemplate("지점 안내");
          await user.type(field(key), typed);
          expect(field(key)).toHaveFocus();

          mockUseAllClients.mockReturnValue({ data: [stored10, open15, second10], isLoading: false });
          answerArrives();
          await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());

          // The box still holds what was typed, and the 10-day record has not replaced it.
          expect(field(key)).toHaveValue(typed);
          expect(field(key)).toHaveFocus();
          await user.tab();
          expect(field("duration")).toHaveValue("15");
          expect(field("fullPrice")).toHaveValue("");

          await selectTemplate("금액 및 계좌번호");
          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          const [request] = await send(1);
          expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          expect(JSON.stringify(request)).not.toContain("2,000,000/1,500,000");
        });

        it("derives the period from the weeks when the template has no period field", async () => {
          mockBranchTemplate(`{{name}}|{{weeks}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("weeks", "3");
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toHaveTextContent("15일");
        });

        it("sends nothing for the new period while its table row is pending", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          priceYear.loadedYears = [];
          answerArrives();

          typeInto("duration", "15");
          await selectTemplate("금액 및 계좌번호");

          await expectRefused(`오하늘|3주|15|${NONE}`);
          expect(body().value).not.toContain("2,000,000");
        });

        it("prices another voucher type from the table instead of the stored amounts", async () => {
          mockBranchTemplate(`{{name}}|{{type}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("type", "A가-2형");
          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
          expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).toHaveTextContent("A가-2형");
        });

        it("sends nothing for a period the table has no row for", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          typeInto("duration", "20");
          typeInto("fullPrice", "");
          await selectTemplate("금액 및 계좌번호");

          await expectRefused(`오하늘|4주|20|${NONE}`);
        });

        it("keeps stored amounts whose period was not changed through a round trip", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          await selectTemplate("금액 및 계좌번호");

          await expectSent("오하늘", `2주|10|2,000,000/1,500,000/500,000`);
        });

        it("keeps amounts staff typed for the period they chose", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          typeInto("duration", "15");
          typeInto("fullPrice", "3,100,000");
          typeInto("grant", "2,300,000");
          typeInto("actualPrice", "800,000");

          await selectTemplate("금액 및 계좌번호");

          await expectSent("오하늘", `3주|15|3,100,000/2,300,000/800,000`);
        });

        describe("a link client whose list answers late", () => {
          const link = (id: number) => { mockRoute.searchParams = new URLSearchParams({ clientId: String(id) }); };
          const listPending = () => mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
          const typeAmounts = () => {
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");
          };
          async function listArrives() {
            mockUseAllClients.mockReturnValue({ data: [stored10, open15, second10], isLoading: false });
            priceYear.view.rerender(
              <QueryClientProvider client={new QueryClient()}>
                <NewMessagePage />
              </QueryClientProvider>,
            );
            await waitFor(() => expect(chip("조아라") ?? chip("오하늘")).toBeInTheDocument());
          }

          it("keeps all three amounts staff typed for the same type and period", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "15");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("조아라|3주|15|3,100,000/2,300,000/800,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("조아라|3주|15|3,100,000/2,300,000/800,000");
            expect(JSON.stringify(request)).not.toContain("3,000,000");
          });

          it("keeps amounts staff typed for a period typed with leading zeros that is the client's own", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "015");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("조아라|3주|15|3,100,000/2,300,000/800,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("조아라|3주|15|3,100,000/2,300,000/800,000");
          });

          it("keeps amounts typed for a period with leading zeros over the link client's own period", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "015");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000"));
          });

          it("takes her stored amounts over what staff typed for no type or period, as a pick does", async () => {
            mockBranchTemplate(`{{name}}|${ALL}`);
            link(31);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
            expect(JSON.stringify(request)).not.toContain("3,100,000");
            expect(JSON.stringify(request)).not.toContain("2,300,000");
          });

          it("takes the table amounts when staff typed only some of the three", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          });

          it("takes her stored amounts for a link client when nothing was typed, the same ones a pick gives", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
            expect(JSON.stringify(request)).not.toContain("2,300,000");
          });

          it("takes her stored amounts for a link client that loaded with the page", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
            expect(JSON.stringify(request)).not.toContain("2,300,000");
          });

          it("takes her stored amounts on the price message itself when she loaded with the page", async () => {
            link(31);
            await openPrice();

            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
          });

          it("keeps the period staff typed, with the table's amounts for it, and none of her stored ones", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("duration", "15");

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
            expect(JSON.stringify(request)).not.toContain("2,000,000");
          });

          it("keeps the amounts staff typed for a period that is not hers, and none of her stored ones", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("type", "A통합-2형");
            typeInto("duration", "15");
            typeAmounts();

            await listArrives();
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000");
            expect(JSON.stringify(request)).not.toContain("2,000,000");
          });

          it("keeps what staff typed for an amount her record has none of, beside the ones it has, on a template that is not the price message", async () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
            link(34);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeAmounts();

            mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("도하나")).toBeInTheDocument());

            expect(body().value).toBe("도하나|10|2,000,000/2,300,000/800,000");
            // The price message is quoted entirely from the table, with none of hers or of what staff typed.
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`도하나|2주|10|${T10}`);
            expect(JSON.stringify(request)).not.toContain("2,000,000");
            expect(JSON.stringify(request)).not.toContain("3,100,000");
          });

          it("prices a record with only some of the amounts entirely from the table, never mixed with what staff typed for the others", async () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
            link(34);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("도하나")).toBeInTheDocument());
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`도하나|2주|10|${T10}`);
            expect(JSON.stringify(request)).not.toContain("2,000,000");
          });

          // A record with only some of the amounts is not a quote: the price message first takes her
          // entirely from the table, whichever way she came and whatever staff typed before. What
          // staff edit on the price message after that is theirs.
          describe("a record with only a total, on the price message", () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            const BRANCH_ALL = `{{name}}|{{duration}}|${ALL}`;
            const expectOnlyTable = async () => {
              await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`도하나|2주|10|${T10}`);
              expect(JSON.stringify(request)).not.toContain("2,000,000");
              expect(JSON.stringify(request)).not.toContain("2,300,000/800,000");
            };

            it("quotes a client found by a search entirely from the table, not her total with the amounts staff typed", async () => {
              mockBranchTemplate(BRANCH_ALL);
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              priceYear.view = renderPage();
              await selectTemplate("지점 안내");
              await pick("도하나");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");
              expect(body().value).toBe("도하나|10|2,000,000/2,300,000/800,000");

              await selectTemplate("금액 및 계좌번호");

              await expectOnlyTable();
            });

            it("quotes a client of a link that loaded with the page entirely from the table", async () => {
              mockBranchTemplate(BRANCH_ALL);
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              link(34);
              priceYear.view = renderPage();
              await selectTemplate("지점 안내");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");

              await selectTemplate("금액 및 계좌번호");

              await expectOnlyTable();
            });

            it("quotes her entirely from the table when staff typed all three before her link answered", async () => {
              mockBranchTemplate(BRANCH_ALL);
              link(34);
              listPending();
              priceYear.view = renderPage();
              await selectTemplate("지점 안내");
              typeAmounts();
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              answerArrives();
              await waitFor(() => expect(chip("도하나")).toBeInTheDocument());

              await selectTemplate("금액 및 계좌번호");

              await expectOnlyTable();
            });

            it("keeps what staff edit on a template after the price message quoted her", async () => {
              mockBranchTemplate(BRANCH_ALL);
              mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
              priceYear.view = renderPage();
              await selectTemplate("지점 안내");
              await pick("도하나");
              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`도하나|2주|10|${T10}`));

              await selectTemplate("지점 안내");
              typeInto("grant", "1,700,000");
              await selectTemplate("금액 및 계좌번호");

              await waitFor(() => expect(body().value).toBe("도하나|2주|10|2,300,000/1,700,000/500,000"));
              const [request] = await send(1);
              expect(request!.message).toBe("도하나|2주|10|2,300,000/1,700,000/500,000");
              expect(JSON.stringify(request)).not.toContain("2,000,000");
            });
          });

          // The same record on a template that shows only the total: her total comes back with her
          // period, as a late link's whole record does.
          it("gives her total back on a template that shows only it when the period typed before she arrived goes back to hers", async () => {
            const onlyTotal = priced({
              id: 34, name: "도하나", phone: "01034340000", duration: 10, fullPrice: "2,000,000",
            });
            mockBranchTemplate("{{name}}|{{duration}}|{{fullPrice}}");
            link(34);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            typeInto("duration", "15");
            mockUseAllClients.mockReturnValue({ data: [onlyTotal], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("도하나")).toBeInTheDocument());
            expect(field("fullPrice").value).toBe("");

            typeInto("duration", "10");

            expect(field("fullPrice").value).toBe("2,000,000");
            expect(body().value).toBe("도하나|10|2,000,000");
            const [request] = await send(1);
            expect(request!.message).toBe("도하나|10|2,000,000");
          });

          it("keeps an amount edited after she arrived over her stored one", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(31);
            listPending();
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");

            await listArrives();
            expect(field("fullPrice").value).toBe("2,000,000");
            typeInto("fullPrice", "2,100,000");
            typeInto("grant", "1,600,000");
            typeInto("actualPrice", "500,000");
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,100,000/1,600,000/500,000"));
            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|2주|10|2,100,000/1,600,000/500,000");
          });

          it("keeps the table amounts of a link client that loaded with the page", async () => {
            mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            link(32);
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          });

          // Her record comes first for her own period, also when staff were at another one before
          // she arrived: the way back to it gives her stored amounts, as a pick does.
          describe("her stored amounts when the period goes back to hers", () => {
            const BRANCH = `{{name}}|{{type}}|{{duration}}|${ALL}`;
            const openLate = async (content = BRANCH) => {
              mockBranchTemplate(content);
              link(31);
              listPending();
              priceYear.view = renderPage();
              await selectTemplate("지점 안내");
            };
            const expectHers = () => {
              expect(field("fullPrice").value).toBe("2,000,000");
              expect(field("grant").value).toBe("1,500,000");
              expect(field("actualPrice").value).toBe("500,000");
            };
            const expectSentAsHers = async () => {
              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
              expect(JSON.stringify(request)).not.toContain("2,300,000");
              expect(JSON.stringify(request)).not.toContain("3,100,000");
            };

            describe("a record whose voucher type is not one a table knows", () => {
              const arriveWith = async (client: Client) => {
                mockUseAllClients.mockReturnValue({ data: [client, open15, second10], isLoading: false });
                priceYear.view.rerender(
                  <QueryClientProvider client={new QueryClient()}>
                    <NewMessagePage />
                  </QueryClientProvider>,
                );
                await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());
              };
              const WITH_WEEKS = `{{name}}|{{type}}|{{duration}}|{{weeks}}|${ALL}`;

              describe.each([["no type", null], ["an unknown type", "기타 유형"]] as const)("with %s", (_label, type) => {
                const noType = { ...stored10, type } as Client;

                it("holds them for the type staff typed before she arrived, and gives them back with her period", async () => {
                  await openLate();
                  typeInto("type", "A통합-2형");
                  typeInto("duration", "15");

                  await arriveWith(noType);
                  expect(field("fullPrice").value).toBe("");
                  typeInto("duration", "10");

                  // A record's own type, when a table knows none, stands in the field as a pick leaves it.
                  expect(field("type").value).toBe(type ?? "A통합-2형");
                  expectHers();
                  await expectSentAsHers();
                });

                it("keeps what staff typed for another period, and gives each back with its own", async () => {
                  await openLate();
                  if (type === null) typeInto("type", "A통합-2형");
                  typeInto("duration", "15");
                  typeAmounts();

                  await arriveWith(noType);
                  expect(field("fullPrice").value).toBe("3,100,000");
                  typeInto("duration", "10");
                  expectHers();
                  typeInto("duration", "15");

                  expect(field("fullPrice").value).toBe("3,100,000");
                  expect(field("grant").value).toBe("2,300,000");
                  expect(field("actualPrice").value).toBe("800,000");
                  typeInto("duration", "10");
                  await expectSentAsHers();
                });

              });

              describe("with no type, one typed after she arrived", () => {
                const noType = { ...stored10, type: null } as Client;

                it("binds them to the type staff type after she arrived, whichever box ends the edit", async () => {
                  await openLate();
                  typeInto("duration", "15");

                  await arriveWith(noType);
                  typeInto("type", "A통합-2형");
                  typeInto("duration", "10");

                  expectHers();
                  await expectSentAsHers();
                });

                it("gives them back when her period is reached through the weeks", async () => {
                  await openLate(WITH_WEEKS);
                  typeInto("weeks", "3");

                  await arriveWith(noType);
                  typeInto("type", "A통합-2형");
                  typeInto("weeks", "2");

                  expect(field("duration").value).toBe("10");
                  expectHers();
                  await expectSentAsHers();
                });

                it("gives them back when the type is typed before her period is reached, in a box that keeps the focus", async () => {
                  const user = typist();
                  await openLate();
                  await user.type(field("duration"), "15");
                  await user.tab();

                  await arriveWith(noType);
                  await user.type(field("type"), "A통합-2형");
                  await user.clear(field("duration"));
                  await user.type(field("duration"), "10");
                  await user.tab();

                  expectHers();
                  await expectSentAsHers();
                });

                it("does not mix them into another type, and gives them back with the one they were bound to", async () => {
                  await openLate();
                  typeInto("duration", "15");

                  await arriveWith(noType);
                  typeInto("type", "A통합-2형");
                  typeInto("duration", "10");
                  expectHers();
                  typeInto("type", "A가-2형");

                  expect(field("fullPrice").value).toBe("");
                  expect(field("grant").value).toBe("");
                  expect(field("actualPrice").value).toBe("");
                  typeInto("type", "A통합-2형");

                  expectHers();
                  await expectSentAsHers();
                });
              });

              it("does not hand the record without a type to a period she is not on record for", async () => {
                await openLate();
                typeInto("duration", "15");

                await arriveWith({ ...stored10, type: null });
                typeInto("type", "A통합-2형");
                typeInto("duration", "20");

                expect(field("fullPrice").value).toBe("");
                expect(field("grant").value).toBe("");
                expect(field("actualPrice").value).toBe("");
              });

              // A record with no voucher type, restored and typed the way a keyboard does it: one
              // letter at a time, in either order of the period and the type.
              describe("with no type, as a keyboard types it", () => {
                const noType = { ...stored10, type: null } as Client;
                const onlyTotal = { ...stored10, type: null, grant: null, actualPrice: null } as Client;
                const TYPE = "A통합-2형";
                const retypePeriod = async (user: ReturnType<typeof typist>, days: string) => {
                  await user.clear(field("duration"));
                  await user.type(field("duration"), days);
                  await user.tab();
                };
                const expectAmounts = (total: string, grant: string, actual: string) => {
                  expect(field("fullPrice").value).toBe(total);
                  expect(field("grant").value).toBe(grant);
                  expect(field("actualPrice").value).toBe(actual);
                };
                const expectOnlyHersSent = async () => {
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
                  expect(JSON.stringify(request)).not.toContain("2,300,000");
                  expect(JSON.stringify(request)).not.toContain("3,100,000");
                };

                it("keeps her amounts through every letter of the type typed after her period was restored", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  expectHers();
                  await user.click(field("type"));
                  for (const [index, letter] of [...TYPE].entries()) {
                    await user.keyboard(letter);
                    expect(field("type").value).toBe(TYPE.slice(0, index + 1));
                    // Not a type yet, and none of the letters is what her amounts are for.
                    if (index < TYPE.length - 1) expectHers();
                  }
                  await user.tab();

                  expectHers();
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                  await expectOnlyHersSent();
                });

                it("keeps them when the type is typed on top of what staff put there, before the period is restored", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await user.click(field("type"));
                  await user.keyboard(TYPE);
                  await retypePeriod(user, "10");

                  expectHers();
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                  await expectOnlyHersSent();
                });

                it("keeps an amount staff typed by hand after she arrived, through the letters of the type", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  typeInto("grant", "1,700,000");
                  await user.click(field("type"));
                  await user.keyboard(TYPE);
                  await user.tab();

                  expectAmounts("2,000,000", "1,700,000", "500,000");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000"));
                  const [request] = await send(1);
                  expect(request!.message).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000");
                });

                it("does not bind them to a type staff typed only in part before she arrived", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");
                  await user.click(field("type"));
                  await user.keyboard("A");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  await user.click(field("type"));
                  await user.keyboard("통합-2형");
                  await user.tab();

                  expect(field("type").value).toBe(TYPE);
                  expectHers();
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                  await expectOnlyHersSent();
                });

                it("keeps her amounts and one edited by hand while the type is only started, once the type is typed in full", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  await user.click(field("type"));
                  await user.keyboard("A");
                  // The edit is not what binds her amounts to "A": the type does that, in full.
                  typeInto("grant", "1,700,000");
                  expectAmounts("2,000,000", "1,700,000", "500,000");
                  await user.keyboard("통합-2형");
                  await user.tab();

                  expect(field("type").value).toBe(TYPE);
                  expectAmounts("2,000,000", "1,700,000", "500,000");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000"));
                  const [request] = await send(1);
                  expect(request!.message).toBe("오하늘|2주|10|2,000,000/1,700,000/500,000");
                  expect(JSON.stringify(request)).not.toContain("2,300,000");
                });

                it("does not lose an amount edited by hand while the type is only started when another one is edited too", async () => {
                  const user = typist();
                  await openLate();
                  await retypePeriod(user, "15");

                  await arriveWith(noType);
                  await retypePeriod(user, "10");
                  await user.click(field("type"));
                  await user.keyboard("A");
                  typeInto("grant", "1,700,000");
                  typeInto("actualPrice", "450,000");
                  await user.keyboard("통합-2형");
                  await user.tab();

                  expectAmounts("2,000,000", "1,700,000", "450,000");
                });

                describe("with a quote staff held for the same type and period before she arrived", () => {
                  const holdStaffQuote = async (user: ReturnType<typeof typist>) => {
                    await openLate();
                    typeInto("type", TYPE);
                    typeInto("duration", "10");
                    typeAmounts();
                    typeInto("duration", "15");
                    typeInto("type", "");
                    await user.tab();
                  };

                  it("gives her record's amounts first, whichever of the type and the period comes back first", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(noType);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");

                    expectHers();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                    await expectOnlyHersSent();
                  });

                  it("gives her record's amounts first when the period comes back before the type", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(noType);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();

                    expectHers();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
                    await expectOnlyHersSent();
                  });

                  it("keeps what staff held only for the roles her record has nothing for, and quotes the price message entirely from the table", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");

                    expectAmounts("2,000,000", "2,300,000", "800,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("3,100,000");
                  });

                  // Her record has only the total, whichever of the period and the type was restored first.
                  it("keeps what staff held for the roles her record has nothing for when the period comes back before the type, and quotes the price message entirely from the table", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();

                    expectAmounts("2,000,000", "2,300,000", "800,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("3,100,000");
                  });

                  it("keeps an amount edited by hand over what staff held when the type is finished", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard("A");
                    typeInto("grant", "1,700,000");
                    await user.keyboard("통합-2형");
                    await user.tab();

                    expectAmounts("2,000,000", "1,700,000", "800,000");
                  });

                  it("keeps an amount edited by hand over what staff held when it is edited after the type is finished", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(onlyTotal);
                    await retypePeriod(user, "10");
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();
                    typeInto("grant", "1,700,000");

                    expectAmounts("2,000,000", "1,700,000", "800,000");
                  });

                  it("keeps what staff held for the roles her record has nothing for when the type was typed before she arrived, and quotes the price message entirely from the table", async () => {
                    const user = typist();
                    await openLate();
                    typeInto("type", TYPE);
                    typeInto("duration", "10");
                    typeAmounts();
                    typeInto("duration", "15");
                    await user.tab();

                    await arriveWith(onlyTotal);
                    expect(field("type").value).toBe(TYPE);
                    await retypePeriod(user, "10");

                    expectAmounts("2,000,000", "2,300,000", "800,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("3,100,000");
                  });

                  it("still lets her record speak first for the roles it has when the type was typed before she arrived", async () => {
                    const user = typist();
                    await openLate();
                    typeInto("type", TYPE);
                    typeInto("duration", "10");
                    typeAmounts();
                    typeInto("duration", "15");
                    await user.tab();

                    await arriveWith(noType);
                    await retypePeriod(user, "10");

                    expectHers();
                  });

                  it("does not give the held quote to another period or type", async () => {
                    const user = typist();
                    await holdStaffQuote(user);

                    await arriveWith(noType);
                    await user.click(field("type"));
                    await user.keyboard("A가-2형");
                    await retypePeriod(user, "10");

                    expect(field("fullPrice").value).not.toBe("3,100,000");
                    expect(field("grant").value).not.toBe("2,300,000");
                  });
                });

                // The price year is the table's, not the amounts a client or staff gave: when it moves the
                // table amounts that were held are given up and the others stay.
                describe("when the price year moves while a quote is held for another period", () => {
                  const noAmounts = { ...stored10, type: null, fullPrice: null, grant: null, actualPrice: null } as Client;
                  const moveYear = () => {
                    mockUseVoucherYears.mockReturnValue({ data: [LAST, NOW] });
                    priceYear.view.rerender(
                      <QueryClientProvider client={new QueryClient()}>
                        <NewMessagePage />
                      </QueryClientProvider>,
                    );
                  };
                  const NOW10 = "1,734,000/462,000";

                  it("prices a record with only a total entirely from the table, and from the new year's when the year moves", async () => {
                    const user = typist();
                    await openLate();
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    // The table gives all three, none of them her total, and is of the year in effect.
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");

                    expect(field("fullPrice").value).toBe("2,000,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|2,196,000/${NOW10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|2,196,000/${NOW10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                    expect(JSON.stringify(request)).not.toContain("1,800,000");
                  });

                  it("keeps an amount staff typed by hand for the held quote, and gives the table's for the others", async () => {
                    const user = typist();
                    await openLate();
                    await arriveWith(noAmounts);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    typeInto("grant", "1,700,000");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");

                    expect(field("grant").value).toBe("1,700,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000"));
                    const [request] = await send(1);
                    expect(request!.message).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000");
                  });

                  it("keeps an amount edited after the price message for the held quote of a record with only a total, and gives the new year's table for the others", async () => {
                    const user = typist();
                    await openLate();
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    typeInto("grant", "1,700,000");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");

                    expect(field("grant").value).toBe("1,700,000");
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000"));
                    const [request] = await send(1);
                    expect(request!.message).toBe("오하늘|2주|10|2,196,000/1,700,000/462,000");
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                  });

                  it("gives nothing back of a held quote that was only the old table's", async () => {
                    const user = typist();
                    await openLate();
                    await arriveWith(noAmounts);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await user.tab();
                    await selectTemplate("금액 및 계좌번호");
                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    await selectTemplate("지점 안내");
                    await retypePeriod(user, "15");

                    moveYear();
                    await retypePeriod(user, "10");
                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,196,000/1,734,000/462,000"));
                    expect(body().value).not.toContain("2,300,000");
                  });
                });

                describe("with only some of the amounts on her record, on the price message", () => {
                  const restoreOnlyTotal = async (user: ReturnType<typeof typist>) => {
                    await openLate();
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    // Her partial record is hers for her period on a template that shows it.
                    expect(field("fullPrice").value).toBe("2,000,000");
                  };

                  it("quotes the whole table row, never her total beside the table's other amounts", async () => {
                    const user = typist();
                    await restoreOnlyTotal(user);

                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                    expect(JSON.stringify(request)).not.toContain("2,000,000");
                  });

                  it("keeps it under the names of a template with other names for the amounts", async () => {
                    const user = typist();
                    mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}`);
                    link(31);
                    listPending();
                    priceYear.view = renderPage();
                    await selectTemplate("지점 안내");
                    await retypePeriod(user, "15");
                    await arriveWith(onlyTotal);
                    await user.click(field("type"));
                    await user.keyboard(TYPE);
                    await retypePeriod(user, "10");
                    expect(field("totalPrice").value).toBe("2,000,000");

                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                  });

                  it("quotes another period from the table too", async () => {
                    const user = typist();
                    await restoreOnlyTotal(user);

                    await retypePeriod(user, "15");
                    await selectTemplate("금액 및 계좌번호");

                    await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
                    expect(body().value).not.toContain("2,000,000");
                  });
                });
              });
            });

            it("gives them back when the period typed before she arrived is changed to hers", async () => {
              await openLate();
              typeInto("duration", "15");

              await listArrives();
              expect(field("duration").value).toBe("15");
              expect(field("fullPrice").value).toBe("");
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });

            it("gives them back when the period is changed to hers in a box that has the focus, once the box is left", async () => {
              const user = typist();
              await openLate();
              await user.type(field("duration"), "15");
              await user.tab();

              await listArrives();
              await user.clear(field("duration"));
              await user.type(field("duration"), "10");
              expect(field("duration")).toHaveFocus();
              await user.tab();

              expectHers();
              await expectSentAsHers();
            });

            it("gives hers, not what staff typed and held for the same period, when she arrived after they went to another one", async () => {
              await openLate();
              typeInto("type", "A통합-2형");
              typeInto("duration", "10");
              typeAmounts();
              typeInto("duration", "15");
              expect(field("fullPrice").value).toBe("");

              await listArrives();
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });

            it("gives them back to every name the template has for them", async () => {
              await openLate("{{name}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
              typeInto("serviceDuration", "15");

              await listArrives();
              typeInto("serviceDuration", "10");

              expect(field("totalPrice").value).toBe("2,000,000");
              expect(field("governmentGrant").value).toBe("1,500,000");
              expect(field("ownPrice").value).toBe("500,000");
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|10|${STORED}`);
            });

            it("keeps hers through other periods and amounts staff typed on the way, and gives each of theirs back", async () => {
              await openLate();
              typeInto("duration", "15");
              await listArrives();
              typeAmounts();
              typeInto("duration", "20");
              typeInto("fullPrice", "4,100,000");
              typeInto("grant", "3,000,000");
              typeInto("actualPrice", "1,100,000");
              typeInto("duration", "12");
              expect(field("fullPrice").value).toBe("");

              typeInto("duration", "20");
              expect(field("fullPrice").value).toBe("4,100,000");
              typeInto("duration", "15");
              expect(field("fullPrice").value).toBe("3,100,000");
              expect(field("actualPrice").value).toBe("800,000");
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });

            it("gives back what was adjusted by hand on her period, not her record, on a repeated switch", async () => {
              await openLate();
              typeInto("duration", "15");
              await listArrives();
              typeInto("duration", "10");
              expectHers();
              typeInto("fullPrice", "2,100,000");

              typeInto("duration", "15");
              expect(field("fullPrice").value).toBe("");
              typeInto("duration", "10");

              expect(field("fullPrice").value).toBe("2,100,000");
              expect(field("grant").value).toBe("1,500,000");
              expect(field("actualPrice").value).toBe("500,000");
            });

            it("keeps what staff typed and held for another period when hers is held beside it", async () => {
              await openLate();
              typeInto("type", "A통합-2형");
              typeInto("duration", "20");
              typeAmounts();
              typeInto("duration", "15");

              await listArrives();
              typeInto("duration", "20");
              expect(field("fullPrice").value).toBe("3,100,000");
              typeInto("duration", "10");

              expectHers();
              await expectSentAsHers();
            });
          });
        });

        it("fills all three amounts from the table for a client without stored amounts picked on a template with price fields", async () => {
          mockBranchTemplate(`{{name}}|{{type}}|{{duration}}|${ALL}`);
          renderPage();
          await selectTemplate("지점 안내");
          await pick("조아라");

          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          const [request] = await send(1);
          expect(request!.message).toBe(`조아라|3주|15|${T15}`);
        });

        it("fills all three amounts from the table for a client picked on a template without price fields", async () => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await pick("조아라");

          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
          expect(screen.getByRole("combobox", { name: "바우처 유형 *" })).toHaveTextContent("A통합-2형");
          expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toHaveTextContent("15일");
          const [request] = await send(1);
          expect(request!.message).toBe(`조아라|3주|15|${T15}`);
        });

        it("fills the amounts again when she goes to another period on the price message and back", async () => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await pick("조아라");
          await selectTemplate("금액 및 계좌번호");
          await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));

          await choose("서비스 기간 *", "10일");
          expect(body().value).toBe(`조아라|2주|10|${T10}`);
          await choose("서비스 기간 *", "15일");

          expect(body().value).toBe(`조아라|3주|15|${T15}`);
        });

        it("prices a stored-amount client picked on a template without price fields from her stored amounts", async () => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await pick("오하늘");

          await selectTemplate("금액 및 계좌번호");

          await waitFor(() => expect(body().value).toBe("오하늘|2주|10|2,000,000/1,500,000/500,000"));
        });

        it("prices a client picked again after she was removed on the price message", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          typeInto("duration", "15");
          removeChip("오하늘");
          await pick("오하늘");

          await selectTemplate("금액 및 계좌번호");

          await expectSent("오하늘", `2주|10|2,000,000/1,500,000/500,000`);
        });

        it("keeps each recipient's own period and amounts", async () => {
          mockBranchTemplate(`{{name}}|{{duration}}|${ALL}`);
          await openPrice();
          await selectTemplate("지점 안내");
          await pick("오하늘");
          typeInto("duration", "15");
          await pick("배보라");
          await pick("조아라");

          await selectTemplate("금액 및 계좌번호");

          const sent = await send(3);
          expect(sent.map((request) => request.message)).toEqual([
            `오하늘|3주|15|${T15}`,
            `배보라|2주|10|2,000,000/1,500,000/500,000`,
            `조아라|3주|15|${T15}`,
          ]);
        });

        // The way a keyboard types it on a late link with no voucher type: a period staff typed before
        // she arrived, then the period she is on record for and her type, one letter at a time, in
        // either order. Her complete record is hers on the price message and when the selector comes back.
        describe("a late link with no voucher type, typed one letter at a time", () => {
          const KEYBOARD_TYPE = "A가-1형";
          const BRANCH_TYPED = `{{name}}|{{type}}|{{duration}}|${ALL}`;
          const typeless = (client: Client) => ({ ...client, type: null }) as Client;
          const restorePeriod = async (user: ReturnType<typeof typist>) => {
            await user.clear(field("duration"));
            await user.type(field("duration"), "10");
            await user.tab();
          };
          const restoreType = async (user: ReturnType<typeof typist>) => {
            await user.click(field("type"));
            await user.keyboard(KEYBOARD_TYPE);
            await user.tab();
          };
          const orders = [
            ["the period, then the type", async (user: ReturnType<typeof typist>) => {
              await restorePeriod(user);
              await restoreType(user);
            }],
            ["the type, then the period", async (user: ReturnType<typeof typist>) => {
              await restoreType(user);
              await restorePeriod(user);
            }],
          ] as const;
          const openAt15 = async (client: Client) => {
            mockBranchTemplate(BRANCH_TYPED);
            mockRoute.searchParams = new URLSearchParams({ clientId: String(client.id) });
            mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            const user = typist();
            await user.type(field("duration"), "15");
            await user.tab();
            mockUseAllClients.mockReturnValue({ data: [client, open15, second10], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip(client.name)).toBeInTheDocument());
            return user;
          };

          describe.each(orders)("restoring %s", (_order, restore) => {
            it("gives her complete stored quote back when the price message's period goes 10, 15, 10", async () => {
              const user = await openAt15(typeless(stored10));
              await restore(user);
              expect(field("fullPrice").value).toBe("2,000,000");

              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
              await choose("서비스 기간 *", "15일");
              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              await choose("서비스 기간 *", "10일");

              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${STORED}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|2주|10|${STORED}`);
              expect(JSON.stringify(request)).not.toContain("2,300,000");
              expect(JSON.stringify(request)).not.toContain("2,196,000");
            });

            it("quotes a record with only some of the amounts entirely from the table at every period", async () => {
              const user = await openAt15({ ...typeless(stored10), grant: null, actualPrice: null } as Client);
              await restore(user);

              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
              await choose("서비스 기간 *", "15일");
              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              await choose("서비스 기간 *", "10일");

              await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
              expect(JSON.stringify(request)).not.toContain("2,000,000");
            });
          });

          it("keeps an amount edited by hand while the type is only started, over a quote staff held for the type", async () => {
            mockBranchTemplate(BRANCH_TYPED);
            mockRoute.searchParams = new URLSearchParams({ clientId: String(stored10.id) });
            mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
            priceYear.view = renderPage();
            await selectTemplate("지점 안내");
            const user = typist();
            typeInto("type", KEYBOARD_TYPE);
            typeInto("duration", "10");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");
            typeInto("duration", "15");
            typeInto("type", "");
            await user.tab();
            mockUseAllClients.mockReturnValue({ data: [typeless(stored10), open15, second10], isLoading: false });
            answerArrives();
            await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());

            await restorePeriod(user);
            await user.click(field("type"));
            await user.keyboard("A");
            typeInto("grant", "1,700,000");
            await user.keyboard("가-1형");
            await user.tab();

            expect(field("type").value).toBe(KEYBOARD_TYPE);
            expect(field("fullPrice").value).toBe("2,000,000");
            expect(field("grant").value).toBe("1,700,000");
            expect(field("actualPrice").value).toBe("500,000");
          });
        });
      });
    });
  });
});
