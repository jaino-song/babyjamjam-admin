import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Client } from "@/lib/client/types";

import {
  installMessagePageDefaults,
  mockApiPost,
  mockUseAllClients,
  mockUseBranchTemplates,
  mockUseVoucherPriceInfos,
  typist,
  renderPage,
  validSmsResponse,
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
        NEXT,
        AMOUNTS,
        NONE,
        choose,
        chooseYear,
        openPrice,
        expectSent,
        priced,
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

        describe("on the template the period is edited on", () => {
          const DIRECT = `{{name}}|{{duration}}|${ALL}`;

          const STORED_AMOUNTS = "2,000,000/1,500,000/500,000";

          const openDirect = async (content = DIRECT) => {
            mockBranchTemplate(content);
            await openPrice();
            await selectTemplate("지점 안내");
            await pick("오하늘");
          };

          const sendRefused = async () => {
            fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
            await act(async () => {});
            expect(sentRequests()).toHaveLength(0);
          };

          it("takes the stale amounts off at once and refuses to send without them", async () => {
            await openDirect();
            expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

            typeInto("duration", "15");

            expect(body().value).toBe(`오하늘|15|${NONE}`);
            expect(field("fullPrice").value).toBe("");
            await sendRefused();
            expect(screen.getAllByText("입력해 주세요").length).toBeGreaterThan(0);
          });

          it("fills the table amounts when she then goes to the price message", async () => {
            await openDirect();
            typeInto("duration", "15");
            await sendRefused();

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          });

          it("keeps the table amounts on the template after the price message gave them", async () => {
            await openDirect();
            typeInto("duration", "15");
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));

            await selectTemplate("지점 안내");

            await expectSent("오하늘", `15|${T15}`);
          });

          it("sends amounts staff typed for the new period", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            await expectSent("오하늘", "15|3,100,000/2,300,000/800,000");
          });

          it("refuses amounts typed only in part", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");

            expect(body().value).toBe("오하늘|15|3,100,000/{{grant}}/{{actualPrice}}");
            await sendRefused();

            typeInto("grant", "2,300,000");
            await sendRefused();
            typeInto("actualPrice", "800,000");
            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|15|3,100,000/2,300,000/800,000");
          });

          it("gives her amounts back when the period is cleared and typed again as it was", async () => {
            await openDirect();

            typeInto("duration", "");
            typeInto("duration", "1");
            expect(body().value).toBe(`오하늘|1|${NONE}`);
            typeInto("duration", "10");

            await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
          });

          it("holds an unfinished period's amounts for sending but does not lose them", async () => {
            await openDirect();

            typeInto("duration", "");
            expect(body().value).toBe(`오하늘|{{duration}}|${STORED_AMOUNTS}`);
            await sendRefused();
            typeInto("duration", "1a");
            await sendRefused();
            expect(screen.getAllByText("금액을 확인해 주세요").length).toBeGreaterThan(0);
            typeInto("duration", "010");

            await expectSent("오하늘", `010|${STORED_AMOUNTS}`);
          });

          it("takes another period's amounts off too when she goes back and forth", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            typeInto("duration", "10");
            expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
            typeInto("duration", "15");

            expect(body().value).toBe("오하늘|15|3,100,000/2,300,000/800,000");
          });

          it("keeps amounts when the type is typed by another spelling of the same type", async () => {
            await openDirect(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            const type = field("type").value;

            typeInto("type", type.replace(/-/g, " "));

            expect(body().value).toContain(STORED_AMOUNTS);
            typeInto("type", "A가-2형");
            expect(body().value).toBe(`오하늘|A가-2형|10|${NONE}`);
            await sendRefused();
          });

          it("follows the weeks and the aliases of the price fields", async () => {
            await openDirect("{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
            expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);

            typeInto("serviceWeeks", "3");

            expect(body().value).toBe("오하늘|3|15|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
            await sendRefused();
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
          });

          it("matches a period typed with leading zeros to its table row when she goes to the price message", async () => {
            await openDirect();

            typeInto("duration", "015");

            expect(body().value).toBe(`오하늘|015|${NONE}`);
            expect(field("duration").value).toBe("015");
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).toHaveTextContent("15일");
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          });

          it("keeps what was typed on the template until the price message takes the row", async () => {
            await openDirect();

            typeInto("duration", "0");
            typeInto("duration", "01");
            typeInto("duration", "015");
            expect(field("duration").value).toBe("015");

            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            await selectTemplate("지점 안내");

            expect(field("duration").value).toBe("15");
            await expectSent("오하늘", `15|${T15}`);
          });

          it.each([
            ["the weeks", "serviceWeeks", "3"],
            ["the period", "serviceDuration", "015"],
          ] as const)("prices %s edited by its alias from the table on the price message", async (_label, key, value) => {
            await openDirect("{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");

            typeInto(key, value);
            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            const [request] = await send(1);
            expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
          });

          it("gives her stored quote back, under every alias, when she returns from a period chosen on the price message", async () => {
            await openDirect("{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");
            typeInto("serviceWeeks", "3");
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));

            await choose("서비스 기간 *", "10일");
            await selectTemplate("지점 안내");

            expect(field("serviceWeeks").value).toBe("2");
            expect(field("serviceDuration").value).toBe("10");
            expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
            await expectSent("오하늘", `2|10|${STORED_AMOUNTS}`);
          });

          it("keeps amounts typed on an alias template when the period is typed with leading zeros as it was", async () => {
            await openDirect("{{name}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}");

            typeInto("serviceDuration", "010");

            await expectSent("오하늘", `010|${STORED_AMOUNTS}`);
          });

          it("keeps amounts typed for a period with leading zeros and shows the table's period", async () => {
            await openDirect();
            typeInto("duration", "015");
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            await selectTemplate("금액 및 계좌번호");

            await waitFor(() => expect(body().value).toBe("오하늘|3주|15|3,100,000/2,300,000/800,000"));
          });

          it("restores only the amounts held for the period she returns to, never the other period's", async () => {
            await openDirect();
            typeInto("duration", "15");
            typeInto("fullPrice", "3,100,000");
            typeInto("duration", "10");
            expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

            typeInto("duration", "15");

            expect(body().value).toBe("오하늘|15|3,100,000/{{grant}}/{{actualPrice}}");
            await sendRefused();
          });

          it("does not bring back another year's table amounts once the year was chosen again", async () => {
            await openDirect();
            await selectTemplate("금액 및 계좌번호");
            await chooseYear(NOW);
            await choose("서비스 기간 *", "10일");
            await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${AMOUNTS[NOW]}`));
            await selectTemplate("지점 안내");
            typeInto("duration", "15");
            await selectTemplate("금액 및 계좌번호");
            await chooseYear(NEXT);
            await choose("서비스 기간 *", "15일");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            await selectTemplate("지점 안내");

            typeInto("duration", "10");

            expect(body().value).toBe(`오하늘|10|${NONE}`);
            await sendRefused();
          });

          it("keeps amounts a record gave for its period from another period typed with the missing type", async () => {
            mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
            await openDirect(`{{name}}|{{type}}|{{duration}}|${ALL}`);
            expect(body().value).toBe(`오하늘|{{type}}|10|${STORED_AMOUNTS}`);

            typeInto("duration", "15");
            typeInto("type", "A가-2형");

            expect(body().value).toBe(`오하늘|A가-2형|15|${NONE}`);
            await sendRefused();
          });

          it("keeps amounts typed before the type for the type and period that come", async () => {
            mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
            await openDirect(`{{name}}|{{type}}|{{duration}}|${ALL}`);

            typeInto("type", "A가-2형");

            await expectSent("오하늘", `A가-2형|10|${STORED_AMOUNTS}`);
          });

          it("refuses an unfinished period beside amounts the price message loaded for another one", async () => {
            await openDirect();
            typeInto("duration", "15");
            await selectTemplate("금액 및 계좌번호");
            await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
            await selectTemplate("지점 안내");

            typeInto("duration", "1a");

            expect(body().value).toBe(`오하늘|1a|${T15}`);
            await sendRefused();
          });

          describe("a weeks entry that is not whole weeks", () => {
            const WEEKS = "{{name}}|{{serviceWeeks}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}";

            it("leaves the period open instead of keeping the earlier one", async () => {
              await openDirect(WEEKS);

              typeInto("serviceWeeks", "3a");

              expect(field("serviceDuration").value).toBe("");
              await sendRefused();
              await selectTemplate("금액 및 계좌번호");
              await act(async () => {});
              expect(screen.getByRole("combobox", { name: "서비스 기간 *" })).not.toHaveTextContent("10일");
              fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
              await act(async () => {});
              expect(sentRequests()).toHaveLength(0);
            });

            it("can be fixed on the template", async () => {
              await openDirect(WEEKS);
              typeInto("serviceWeeks", "3a");
              await selectTemplate("금액 및 계좌번호");

              await selectTemplate("지점 안내");
              typeInto("serviceWeeks", "3");
              await selectTemplate("금액 및 계좌번호");

              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
            });

            it("can be fixed with the period chosen on the price message", async () => {
              await openDirect(WEEKS);
              typeInto("serviceWeeks", "3a");
              await selectTemplate("금액 및 계좌번호");

              await choose("서비스 기간 *", "15일");

              await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
              const [request] = await send(1);
              expect(request!.message).toBe(`오하늘|3주|15|${T15}`);
            });
          });

          it("leaves other recipients and templates without price fields alone", async () => {
            await openDirect();
            await pick("배보라");

            typeInto("duration", "15");
            await sendRefused();
            typeInto("fullPrice", "3,100,000");
            typeInto("grant", "2,300,000");
            typeInto("actualPrice", "800,000");

            const sent = await send(2);
            expect(sent.map((request) => request.message)).toEqual([
              `오하늘|10|${STORED_AMOUNTS}`,
              "배보라|15|3,100,000/2,300,000/800,000",
            ]);
          });

          it("asks the price table nothing while the period is edited on a template", async () => {
            await openDirect();
            mockUseVoucherPriceInfos.mockClear();

            typeInto("duration", "15");

            expect(mockUseVoucherPriceInfos.mock.calls.every(([type]) => type === "")).toBe(true);
          });

          it("does not hold up a template that has no price field", async () => {
            await openDirect("{{name}}|{{duration}}");

            typeInto("duration", "15");

            const [request] = await send(1);
            expect(request!.message).toBe("오하늘|15");
          });

          describe("a period or type that is known while the other is not", () => {
            it("takes stored amounts off a changed period when the client has no type, and gives them back", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
              await openDirect();
              expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

              typeInto("duration", "15");

              expect(body().value).toBe(`오하늘|15|${NONE}`);
              await sendRefused();

              typeInto("duration", "10");
              await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
            });

            it("keeps the stored amounts of a client with no type while the period is left as it was", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
              await openDirect();

              typeInto("duration", "010");

              await expectSent("오하늘", `010|${STORED_AMOUNTS}`);
            });

            it("sends amounts typed for the new period of a client with no type", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, type: null }], isLoading: false });
              await openDirect();
              typeInto("duration", "15");
              typeInto("fullPrice", "3,100,000");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");

              await expectSent("오하늘", "15|3,100,000/2,300,000/800,000");
            });

            it("takes stored amounts off a changed type when the client has no period", async () => {
              mockUseAllClients.mockReturnValue({ data: [{ ...stored10, duration: null }], isLoading: false });
              await openDirect(`{{name}}|{{type}}|${ALL}`);
              const storedType = field("type").value;
              expect(storedType).not.toBe("");

              typeInto("type", "A가-2형");

              expect(body().value).toBe(`오하늘|A가-2형|${NONE}`);
              await sendRefused();
            });
          });

          describe("aliases across templates", () => {
            const OLD_ALIASES = "{{name}}|{{serviceDuration}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}";

            const NEW_ALIASES = "{{name}}|{{duration}}|{{fullPrice}}/{{grant}}/{{actualPrice}}";

            const openTwo = async () => {
              mockUseBranchTemplates.mockReturnValue([
                { id: "t1", name: "지점 안내", content: OLD_ALIASES },
                { id: "t2", name: "지점 별칭", content: NEW_ALIASES },
              ]);
              await openPrice();
              await selectTemplate("지점 안내");
              await pick("오하늘");
            };

            it("sends the period typed on another template's alias with the amounts typed beside it", async () => {
              await openTwo();
              expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

              await selectTemplate("지점 별칭");
              expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
              typeInto("duration", "15");
              typeInto("fullPrice", "3,100,000");
              typeInto("grant", "2,300,000");
              typeInto("actualPrice", "800,000");
              await selectTemplate("지점 안내");

              await expectSent("오하늘", "15|3,100,000/2,300,000/800,000");
            });

            it("shows a period typed on one alias on the other even before amounts are typed", async () => {
              await openTwo();
              await selectTemplate("지점 별칭");

              typeInto("duration", "15");
              await selectTemplate("지점 안내");

              expect(field("serviceDuration").value).toBe("15");
              expect(body().value).toBe(`오하늘|15|${NONE.replace("fullPrice", "totalPrice").replace("grant", "governmentGrant").replace("actualPrice", "ownPrice")}`);
              await sendRefused();
            });

            it("fills the price fields a template switched to has from what the draft says under their aliases", async () => {
              mockUseBranchTemplates.mockReturnValue([
                { id: "t1", name: "지점 안내", content: "{{name}} 산모님" },
                {
                  id: "t2",
                  name: "지점 별칭",
                  content: "{{voucherType}}|{{serviceDuration}}|{{serviceWeeks}}|{{address}}|{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}",
                },
              ]);
              await openPrice();
              await selectTemplate("지점 안내");
              await pick("오하늘");
              await selectTemplate("금액 및 계좌번호");
              await waitFor(() => expect(body().value).toContain("오하늘|2주|10|"));

              await selectTemplate("지점 별칭");

              const filled = body().value;
              expect(filled).not.toMatch(/\{\{(voucherType|serviceDuration|serviceWeeks|totalPrice)\}\}/);
              expect(filled).toContain("|10|2|");
              expect(filled).toContain(STORED_AMOUNTS);
            });

            describe("amounts the draft no longer holds", () => {
              const PERIOD_ONLY = "{{name}}|{{duration}}";

              const withAmounts = (client: Client) => {
                mockUseAllClients.mockReturnValue({ data: [client], isLoading: false });
                mockUseBranchTemplates.mockReturnValue([
                  { id: "t1", name: "지점 안내", content: PERIOD_ONLY },
                  { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                ]);
              };

              const ALIAS_AMOUNTS = "{{totalPrice}}/{{governmentGrant}}/{{ownPrice}}";

              it("does not bring the record's amounts back for a link client whose period was changed", async () => {
                withAmounts(stored10);
                mockRoute.searchParams = new URLSearchParams({ clientId: "31" });
                renderPage();
                await selectTemplate("지점 안내");
                await waitFor(() => expect(chip("오하늘")).toBeInTheDocument());
                typeInto("duration", "15");

                await selectTemplate("지점 별칭");

                expect(body().value).not.toContain("2,000,000");
                expect(body().value).not.toContain("1,500,000");
                await sendRefused();
                expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
              });

              it("does not bring the record's total back for a client with only a total when the period was changed", async () => {
                withAmounts({ ...stored10, grant: null, actualPrice: null } as Client);
                await openPrice();
                await selectTemplate("지점 안내");
                await pick("오하늘");
                typeInto("duration", "15");

                await selectTemplate("지점 별칭");

                expect(body().value).not.toContain("2,000,000");
                await sendRefused();
                expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
              });

              // The test above starts on a template with no price field, so the record's total never
              // came into the draft and there was nothing to go stale. The total reaches the draft
              // only when the first template has a field for it.
              describe("a client with only a total, on a template that has the total field", () => {
                const WITH_TOTAL = "{{name}}|{{duration}}|{{fullPrice}}";
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const openWithTotal = async () => {
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_TOTAL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                    { id: "t3", name: "지점 전체", content: `{{name}}|{{duration}}|${ALL}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await pick("오하늘");
                  expect(body().value).toBe("오하늘|10|2,000,000");
                };

                it("takes the total off a changed period and refuses to send it beside the new one", async () => {
                  await openWithTotal();

                  typeInto("duration", "15");

                  expect(body().value).toBe("오하늘|15|{{fullPrice}}");
                  expect(field("fullPrice").value).toBe("");
                  await sendRefused();
                });

                it("does not send the old total when the other two are filled on the template it started on", async () => {
                  await openWithTotal();
                  await selectTemplate("지점 전체");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");

                  expect(body().value).toBe("오하늘|15|{{fullPrice}}/2,300,000/800,000");
                  await sendRefused();
                  expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
                });

                it("does not send the old total after switching to a template with the total's alias", async () => {
                  await openWithTotal();
                  typeInto("duration", "15");

                  await selectTemplate("지점 별칭");

                  expect(body().value).not.toContain("2,000,000");
                  await sendRefused();
                  expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
                });

                it("does not send the old total when the other two are filled after switching to the alias template", async () => {
                  await openWithTotal();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");

                  expect(body().value).not.toContain("2,000,000");
                  await sendRefused();
                  expect(JSON.stringify(sentRequests())).not.toContain("2,000,000");
                });

                it("sends the total again once the period is back to the one it was stored for", async () => {
                  await openWithTotal();
                  typeInto("duration", "15");
                  typeInto("duration", "10");

                  expect(body().value).toBe("오하늘|10|2,000,000");
                  await selectTemplate("지점 별칭");
                  expect(body().value).toBe("오하늘|10|2,000,000/{{governmentGrant}}/{{ownPrice}}");
                });
              });

              // The client's record comes first: amounts typed before she was picked, for another type
              // or period than hers, go, whatever they are called, and none comes back with her own.
              describe("a client picked over amounts typed before for another period", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const typeBefore = async (client: Client, content = WITH_ALL, period = "15") => {
                  withAmounts(client);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", period);
                  if (period === "15") {
                    typeInto("grant", "2,300,000");
                    typeInto("actualPrice", "800,000");
                  } else {
                    typeInto("grant", "1,500,000");
                    typeInto("actualPrice", "500,000");
                  }
                  await pick(client.name);
                };
                const sentText = () => JSON.stringify(sentRequests());

                it("drops the other period's amounts and keeps her period and total, and does not send them", async () => {
                  await typeBefore(ONLY_TOTAL);

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  expect(field("grant").value).toBe("");
                  expect(field("actualPrice").value).toBe("");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                  expect(sentText()).not.toContain("800,000");
                });

                it("drops them under every name the template gave them", async () => {
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                    { id: "t2", name: "지점 전체", content: WITH_ALL },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("serviceDuration", "15");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");
                  await pick("오하늘");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{governmentGrant}}/{{ownPrice}}");
                  await selectTemplate("지점 전체");
                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await sendRefused();
                  expect(sentText()).not.toContain("3,100,000");
                });

                it("does not mix the periods after the price message and a return to her period", async () => {
                  await typeBefore(ONLY_TOTAL);
                  typeInto("duration", "15");

                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
                  await selectTemplate("지점 안내");
                  typeInto("duration", "10");

                  expect(body().value).not.toContain("2,300,000");
                  expect(body().value).not.toContain("800,000");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");

                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                });

                it("prices her from the table of her own period on the price message", async () => {
                  await typeBefore(ONLY_TOTAL);

                  await selectTemplate("금액 및 계좌번호");

                  await waitFor(() => expect(body().value).toBe(`오하늘|2주|10|${T10}`));
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|2주|10|${T10}`);
                });

                it("takes the other period's amounts off a client with none stored, and the table gives hers", async () => {
                  await typeBefore(open15, WITH_ALL, "10");
                  expect(body().value).toBe("조아라|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                  await sendRefused();

                  await selectTemplate("금액 및 계좌번호");

                  await waitFor(() => expect(body().value).toBe(`조아라|3주|15|${T15}`));
                });

                it("keeps what does not conflict: amounts for her own period and other fields", async () => {
                  await typeBefore(ONLY_TOTAL, WITH_ALL, "10");

                  await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
                });

                it("keeps amounts typed before for a period she has not, when she has none to conflict", async () => {
                  withAmounts({ ...stored10, duration: null, grant: null, actualPrice: null } as Client);
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("오하늘");

                  expect(field("duration").value).toBe("15");
                  expect(field("grant").value).toBe("2,300,000");
                });

                it("leaves the next recipient with her own record only", async () => {
                  mockUseAllClients.mockReturnValue({ data: [ONLY_TOTAL, second10], isLoading: false });
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("오하늘");
                  await pick("배보라");

                  expect(body().value).toBe(`배보라|10|${STORED_AMOUNTS}`);
                  const select = (name: string) => fireEvent.click(
                    screen.getByRole("button", { name: new RegExp(`^${name}( ?, 입력 필요)?$`) }),
                  );
                  select("오하늘");
                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  select("배보라");
                  expect(body().value).toBe(`배보라|10|${STORED_AMOUNTS}`);
                });
              });

              // The same, with the amounts typed before the period: nothing depends on the order.
              describe("a client picked over amounts typed before the period they are for", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const sentText = () => JSON.stringify(sentRequests());
                const amountsFirst = async (client: Client, period: string, amounts: [string, string]) => {
                  withAmounts(client);
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("grant", amounts[0]);
                  typeInto("actualPrice", amounts[1]);
                  typeInto("duration", period);
                  await pick(client.name);
                };

                it("drops amounts typed before another period and does not send them beside her total", async () => {
                  await amountsFirst(ONLY_TOTAL, "15", ["2,300,000", "800,000"]);

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  expect(field("grant").value).toBe("");
                  expect(field("actualPrice").value).toBe("");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                  expect(sentText()).not.toContain("800,000");
                });

                it("does not bring them back for her period after the price message", async () => {
                  await amountsFirst(ONLY_TOTAL, "15", ["2,300,000", "800,000"]);

                  typeInto("duration", "15");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe(`오하늘|3주|15|${T15}`));
                  await selectTemplate("지점 안내");
                  typeInto("duration", "10");

                  expect(body().value).not.toContain("2,300,000");
                  expect(body().value).not.toContain("800,000");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("keeps amounts typed before her own period and sends them with her total", async () => {
                  await amountsFirst(ONLY_TOTAL, "10", ["1,500,000", "500,000"]);

                  await expectSent("오하늘", `10|${STORED_AMOUNTS}`);
                });

                it("takes them off again when the period is then changed away from hers", async () => {
                  await amountsFirst(ONLY_TOTAL, "10", ["1,500,000", "500,000"]);
                  typeInto("duration", "15");

                  expect(body().value).toBe(`오하늘|15|${NONE}`);
                  await sendRefused();
                });

                it("follows a period that is typed before the amounts the same way", async () => {
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("오하늘");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await sendRefused();
                  expect(sentText()).not.toContain("2,300,000");
                });
              });

              // The period is typed one key at a time, as on the phone: "1" is on the way to "10"
              // and is not the period the amounts typed before it are for.
              describe("a period typed one key at a time beside amounts typed before it", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const ONLY_TOTAL = { ...stored10, grant: null, actualPrice: null } as Client;
                const sentText = () => JSON.stringify(sentRequests());
                const open = async (client: Client) => {
                  withAmounts(client);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_ALL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                };
                const typeAmounts = async (user: ReturnType<typeof typist>) => {
                  await user.type(field("grant"), "1,500,000");
                  await user.type(field("actualPrice"), "500,000");
                };

                it("keeps the amounts of the period she is picked for when it is typed as 1 and then 0", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);

                  await user.type(field("duration"), "10");
                  expect(field("grant").value).toBe("1,500,000");
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("keeps them when the period is finished by leaving its field before she is picked", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);

                  await user.type(field("duration"), "10");
                  await user.tab();
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("keeps a grant typed alone, bound to no period, for the period typed after it", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await user.type(field("grant"), "1,500,000");

                  await user.type(field("duration"), "10");
                  await user.type(field("actualPrice"), "500,000");
                  expect(field("grant").value).toBe("1,500,000");
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("keeps them when the period is typed as weeks, one key at a time", async () => {
                  const user = typist();
                  withAmounts(ONLY_TOTAL);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: `{{name}}|{{weeks}}|{{duration}}|${ALL}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await typeAmounts(user);

                  await user.type(field("weeks"), "2");
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                });

                it("does not take them off while a period they were typed before is retyped over", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);
                  await user.type(field("duration"), "10");
                  await user.tab();

                  await user.clear(field("duration"));
                  await user.type(field("duration"), "10");
                  await user.tab();
                  await pick("오하늘");

                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("gives the same period's amounts back after a key that is not a period and a key deleted", async () => {
                  const user = typist();
                  await open(stored10);
                  await pick("오하늘");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);

                  await user.type(field("duration"), "x");
                  await user.type(field("duration"), "{Backspace}");
                  await user.type(field("duration"), "{Backspace}");
                  await user.type(field("duration"), "0");
                  await user.tab();

                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("takes them off a period finished as another one than hers and does not send them", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);

                  await user.type(field("duration"), "15");
                  await pick("오하늘");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await sendRefused();
                  expect(sentText()).not.toContain("1,500,000");
                });

                it("binds them to the period when another template is chosen before her pick", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await typeAmounts(user);
                  await user.type(field("duration"), "10");

                  await selectTemplate("지점 별칭");
                  await pick("오하늘");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  await selectTemplate("지점 안내");
                  await user.clear(field("duration"));
                  await user.type(field("duration"), "15");
                  await user.tab();

                  expect(body().value).toBe(`오하늘|15|${NONE}`);
                  await sendRefused();
                });

                it("sends them when the send is pressed with the period still in its field", async () => {
                  const user = typist();
                  await open(ONLY_TOTAL);
                  await user.type(field("fullPrice"), "2,000,000");
                  await typeAmounts(user);
                  await pick("오하늘");
                  await user.clear(field("duration"));
                  await user.type(field("duration"), "10");

                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                // The box that has the focus keeps what is typed in it to itself: nothing of the
                // draft, the preview or the other fields moves until the box is left.
                describe("a period typed in the box that has the focus", () => {
                  const WITH_WEEKS = `{{name}}|{{weeks}}|{{duration}}|${ALL}`;
                  const openRecord = async () => {
                    await open(stored10);
                    await pick("오하늘");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  };
                  const sendAndSettle = async () => {
                    mockApiPost.mockImplementation((_url: string, payload: { receiver: string; idempotencyKey: string }) =>
                      Promise.resolve(validSmsResponse(payload.receiver)));
                    await act(async () => {});
                  };

                  it("keeps every amount and the text while her 10 days are cleared and typed again as 1 and 0", async () => {
                    const user = typist();
                    await openRecord();

                    await user.clear(field("duration"));
                    expect(field("duration").value).toBe("");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    await user.type(field("duration"), "1");
                    expect(field("duration").value).toBe("1");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    expect(field("grant").value).toBe("1,500,000");
                    await user.type(field("duration"), "0");
                    expect(field("duration").value).toBe("10");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    await user.tab();

                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    expect(field("fullPrice").value).toBe("2,000,000");
                    const [request] = await send(1);
                    expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  });

                  it("leaves the weeks and the text alone while the period is typed, and follows it when it is left", async () => {
                    const user = typist();
                    withAmounts(stored10);
                    mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_WEEKS }]);
                    await openPrice();
                    await selectTemplate("지점 안내");
                    await pick("오하늘");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "1");
                    expect(field("weeks").value).toBe("2");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    await user.type(field("duration"), "5");
                    expect(field("weeks").value).toBe("2");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    await user.tab();

                    expect(field("duration").value).toBe("15");
                    expect(field("weeks").value).toBe("3");
                    expect(body().value).toBe(`오하늘|3|15|${NONE}`);
                    await sendRefused();
                  });

                  it("does the same for the weeks box, whose period follows when it is left", async () => {
                    const user = typist();
                    withAmounts(stored10);
                    mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_WEEKS }]);
                    await openPrice();
                    await selectTemplate("지점 안내");
                    await pick("오하늘");

                    await user.clear(field("weeks"));
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    expect(field("duration").value).toBe("10");
                    await user.type(field("weeks"), "3");
                    expect(field("duration").value).toBe("10");
                    expect(body().value).toBe(`오하늘|2|10|${STORED_AMOUNTS}`);
                    await user.tab();

                    expect(field("duration").value).toBe("15");
                    expect(body().value).toBe(`오하늘|3|15|${NONE}`);
                    await sendRefused();
                  });

                  it("keeps a hand edit of the text when the box is left where it started", async () => {
                    const user = typist();
                    await openRecord();
                    fireEvent.change(body(), { target: { value: "직접 쓴 안내" } });

                    await user.click(field("duration"));
                    await user.keyboard("{End}{Backspace}{Backspace}1");
                    await user.keyboard("0");
                    await user.tab();

                    expect(body().value).toBe("직접 쓴 안내");
                  });

                  it("takes the amounts off when another period is left, and gives them back when hers is typed again", async () => {
                    const user = typist();
                    await openRecord();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "15");
                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                    await user.tab();
                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    expect(field("grant").value).toBe("");

                    await user.clear(field("duration"));
                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    await user.type(field("duration"), "10");
                    await user.tab();

                    expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  });

                  it("finishes the period when another template is chosen from the box", async () => {
                    const user = typist();
                    await openRecord();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "15");
                    await selectTemplate("지점 별칭");
                    await selectTemplate("지점 안내");

                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    await sendRefused();
                  });

                  it("sends what the period left by Enter makes of the amounts, never the ones before it", async () => {
                    const user = typist();
                    await openRecord();
                    await sendAndSettle();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "15{Enter}");
                    await act(async () => {});

                    expect(sentRequests()).toHaveLength(0);
                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    expect(JSON.stringify(sentRequests())).not.toContain("1,500,000");
                  });

                  it("sends once, with her amounts, when Enter leaves the period where it was", async () => {
                    const user = typist();
                    await openRecord();
                    await sendAndSettle();

                    await user.clear(field("duration"));
                    await user.type(field("duration"), "10{Enter}");
                    await waitFor(() => expect(sentRequests()).toHaveLength(1));
                    await act(async () => {});

                    expect(sentRequests()).toHaveLength(1);
                    expect(sentRequests()[0]!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                  });

                  it("still takes a change made with no focus on the box at once", async () => {
                    await openRecord();

                    fireEvent.change(field("duration"), { target: { value: "15" } });

                    expect(body().value).toBe(`오하늘|15|${NONE}`);
                    expect(field("duration").value).toBe("15");
                  });
                });
              });

              describe("amounts held for a period she returns to", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const openAll = async () => {
                  withAmounts(stored10);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_ALL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await pick("오하늘");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS_ALL}`);
                };
                const STORED_AMOUNTS_ALL = "2,000,000/1,500,000/500,000";

                it("gives back to an alias typed later too, so it is not blank and is sent", async () => {
                  await openAll();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");

                  typeInto("serviceDuration", "10");

                  expect(field("totalPrice").value).toBe("2,000,000");
                  expect(field("governmentGrant").value).toBe("1,500,000");
                  expect(field("ownPrice").value).toBe("500,000");
                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS_ALL}`);
                  expect(JSON.stringify(request)).not.toContain("3,100,000");
                });

                it("gives back to an alias that was emptied, and to the template it was held on", async () => {
                  await openAll();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("totalPrice", "");
                  typeInto("serviceDuration", "10");

                  expect(field("totalPrice").value).toBe("2,000,000");
                  await selectTemplate("지점 안내");
                  expect(body().value).toBe(`오하늘|10|${STORED_AMOUNTS_ALL}`);
                  expect(field("fullPrice").value).toBe("2,000,000");
                });

                it("does not give back what another period typed on an alias that was not held", async () => {
                  await openAll();
                  typeInto("duration", "15");
                  await selectTemplate("지점 별칭");
                  typeInto("totalPrice", "3,100,000");
                  typeInto("governmentGrant", "2,300,000");
                  typeInto("ownPrice", "800,000");

                  typeInto("serviceDuration", "10");
                  await selectTemplate("지점 안내");

                  expect(body().value).not.toContain("3,100,000");
                  expect(body().value).not.toContain("2,300,000");
                });
              });

              // A pick keeps what does not conflict with her record, and what it keeps stays tied to
              // the type and period it was typed for, also when her record has no amounts to give.
              describe("amounts typed before a client who has none stored", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const TYPED_15 = "3,100,000/2,300,000/800,000";
                const sentText = () => JSON.stringify(sentRequests());
                const typeFor15 = async () => {
                  withAmounts(open15);
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: WITH_ALL },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  typeInto("fullPrice", "3,100,000");
                  typeInto("grant", "2,300,000");
                  typeInto("actualPrice", "800,000");
                  await pick("조아라");
                  expect(body().value).toBe(`조아라|15|${TYPED_15}`);
                };
                const sendRefusedHere = async () => {
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                };

                it("takes them off a changed period and does not send them for the new one", async () => {
                  await typeFor15();

                  typeInto("duration", "10");

                  expect(body().value).toBe(`조아라|10|${ALL}`);
                  await sendRefusedHere();
                  expect(sentText()).not.toContain("3,100,000");
                });

                it("takes them off a changed period under another template's names too", async () => {
                  await typeFor15();
                  typeInto("duration", "10");

                  await selectTemplate("지점 별칭");

                  expect(body().value).not.toContain("3,100,000");
                  expect(body().value).not.toContain("2,300,000");
                  await sendRefusedHere();
                  expect(sentText()).not.toContain("3,100,000");
                });

                it("gives them back, and sends them, when the period returns to the one they were typed for", async () => {
                  await typeFor15();
                  typeInto("duration", "10");

                  typeInto("duration", "15");

                  expect(body().value).toBe(`조아라|15|${TYPED_15}`);
                  const [request] = await send(1);
                  expect(request!.message).toBe(`조아라|15|${TYPED_15}`);
                });
              });

              // Whatever of a client's record is stored comes with her when she is picked, also an
              // amount alone and one the template she is picked on has no field for.
              describe("a stored amount the template she is picked on does not show", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const sentText = () => JSON.stringify(sentRequests());
                const openOn = async (client: Client) => {
                  mockUseAllClients.mockReturnValue({ data: [client], isLoading: false });
                  mockUseBranchTemplates.mockReturnValue([
                    { id: "t1", name: "지점 안내", content: "{{name}}|{{duration}}" },
                    { id: "t2", name: "지점 별칭", content: `{{name}}|{{serviceDuration}}|${ALIAS_AMOUNTS}` },
                    { id: "t3", name: "지점 전체", content: WITH_ALL },
                  ]);
                  await openPrice();
                  await selectTemplate("지점 안내");
                  await pick(client.name);
                  expect(body().value).toBe("오하늘|10");
                };

                it.each([
                  ["total", { fullPrice: "2,000,000" }, "2,000,000/{{grant}}/{{actualPrice}}"],
                  ["grant", { grant: "1,500,000" }, "{{fullPrice}}/1,500,000/{{actualPrice}}"],
                  ["own price", { actualPrice: "500,000" }, "{{fullPrice}}/{{grant}}/500,000"],
                ] as const)("keeps her %s for the template that has its field", async (_label, stored, slots) => {
                  await openOn({ ...stored10, fullPrice: null, grant: null, actualPrice: null, ...stored } as Client);

                  await selectTemplate("지점 전체");

                  expect(body().value).toBe(`오하늘|10|${slots}`);
                });

                it("keeps it under the names of a template with other names for the price fields", async () => {
                  await openOn({ ...stored10, grant: null, actualPrice: null } as Client);

                  await selectTemplate("지점 별칭");

                  expect(body().value).toBe("오하늘|10|2,000,000/{{governmentGrant}}/{{ownPrice}}");
                });

                it("sends it with the other two typed on that template", async () => {
                  await openOn({ ...stored10, grant: null, actualPrice: null } as Client);
                  await selectTemplate("지점 전체");

                  typeInto("grant", "1,500,000");
                  typeInto("actualPrice", "500,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe(`오하늘|10|${STORED_AMOUNTS}`);
                });

                it("takes it off a changed period and does not send it for the new one", async () => {
                  await openOn({ ...stored10, grant: null, actualPrice: null } as Client);

                  typeInto("duration", "15");
                  await selectTemplate("지점 전체");

                  expect(body().value).toBe(`오하늘|15|${ALL}`);
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                  expect(sentText()).not.toContain("2,000,000");
                });
              });
            });
          });
        });
      });
    });
  });
});
