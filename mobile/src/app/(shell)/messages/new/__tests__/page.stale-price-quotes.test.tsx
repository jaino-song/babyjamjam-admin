import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";

import {
  installMessagePageDefaults,
  mockApiPost,
  mockDuplicateCheck,
  mockUseAllClients,
  mockUseBranchTemplates,
  mockUseVoucherYears,
  typist,
  validSmsResponse,
  NewMessagePage,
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
    } = earlierClient;

    describe("price year of the service start", () => {
      const {
        NOW,
        NEXT,
        LAST,
        AMOUNTS,
        priced,
        noneStored,
        endOnly,
        chooseYear,
        chooseVoucher,
        openPrice,
        answerArrives,
      } = priceYearFixtures(earlierClient);

      describe("amounts follow the period and type in effect", () => {
        const { ALL, typeInto } = voucherAmountFixtures(priced, field);

        describe("on the template the period is edited on", () => {
          describe("aliases across templates", () => {
            describe("amounts the draft no longer holds", () => {
              // Amounts the price table gave belong to its year. The year follows the service dates
              // and the years the price list holds, which can answer after the amounts were taken.
              describe("table amounts of another year", () => {
                const WITH_ALL = `{{name}}|{{duration}}|${ALL}`;
                const sentText = () => JSON.stringify(sentRequests());
                const totalNext = priced({
                  id: 41, name: "오여름", phone: "01041410000", duration: 10, fullPrice: "2,000,000",
                });
                const withBranch = () => {
                  mockUseAllClients.mockReturnValue({ data: [totalNext, noneStored, endOnly], isLoading: false });
                  mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: WITH_ALL }]);
                };
                const refuseSend = async () => {
                  fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                  await act(async () => {});
                  expect(sentRequests()).toHaveLength(0);
                };
                const yearsMoveTo = (years: number[]) => {
                  mockUseVoucherYears.mockReturnValue({ data: years });
                  answerArrives();
                };

                it("are not sent beside the total of a client of another year picked on the quote", async () => {
                  withBranch();
                  await openPrice();
                  await chooseYear(NOW);
                  await chooseVoucher();
                  await waitFor(() => expect(body().value).toContain(AMOUNTS[NOW]));
                  await selectTemplate("지점 안내");

                  await pick("오여름");

                  expect(body().value).toBe("오여름|10|2,000,000/{{grant}}/{{actualPrice}}");
                  await refuseSend();
                  expect(sentText()).not.toContain("1,734,000");
                  expect(sentText()).not.toContain("462,000");
                });

                it("stay for a client of the same year", async () => {
                  withBranch();
                  await openPrice();
                  await chooseYear(NEXT);
                  await chooseVoucher();
                  await waitFor(() => expect(body().value).toContain(AMOUNTS[NEXT]));
                  await selectTemplate("지점 안내");

                  await pick("오여름");

                  expect(body().value).toBe(`오여름|10|2,000,000/${AMOUNTS[NEXT]!.split("/").slice(1).join("/")}`);
                });

                it("are not brought back for the period she returns to once the years answered with another year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  expect(body().value).toBe(`한봄|2주|10|${AMOUNTS[NEXT]}`);
                  await selectTemplate("지점 안내");
                  typeInto("duration", "15");
                  await selectTemplate("금액 및 계좌번호");
                  await waitFor(() => expect(body().value).toBe("한봄|3주|15|3,000,000/2,200,000/800,000"));
                  yearsMoveTo([LAST, NOW]);
                  await waitFor(() => expect(body().value).toBe("한봄|3주|15|2,848,000/2,114,000/734,000"));
                  await selectTemplate("지점 안내");

                  typeInto("duration", "10");

                  expect(body().value).toBe(`한봄|10|${ALL}`);
                  await refuseSend();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("are not sent on a template the table does not refill once the years moved the year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  expect(body().value).toBe(`한봄|10|${AMOUNTS[NEXT]}`);

                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("are not sent for a recipient who is not shown once the years moved her year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await pick("문하늘");
                  await chooseYear(NOW);
                  await chooseVoucher();
                  await selectTemplate("지점 안내");

                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  expect(sentText()).not.toContain("2,300,000");
                });

                it("are still not sent after one of them was edited by hand", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  typeInto("grant", "1,000,000");

                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  expect(sentText()).not.toContain("1,000,000");
                });

                it("are sent once every one of them was replaced by hand for the year now", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  yearsMoveTo([LAST, NOW]);

                  typeInto("fullPrice", "2,250,000");
                  typeInto("grant", "1,750,000");
                  await refuseSend();
                  typeInto("actualPrice", "450,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe("한봄|10|2,250,000/1,750,000/450,000");
                });

                it("know by themselves which one is the table's, also after a period away and back", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");
                  typeInto("grant", "1,000,000");
                  typeInto("duration", "15");
                  typeInto("duration", "10");
                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  typeInto("fullPrice", "2,250,000");
                  await refuseSend();
                  typeInto("actualPrice", "450,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe("한봄|10|2,250,000/1,000,000/450,000");
                });

                it("leave a stored total out of the table's year when she is picked over them", async () => {
                  withBranch();
                  await openPrice();
                  await chooseYear(NEXT);
                  await chooseVoucher();
                  await waitFor(() => expect(body().value).toContain(AMOUNTS[NEXT]));
                  await selectTemplate("지점 안내");
                  await pick("오여름");
                  yearsMoveTo([LAST, NOW]);

                  await refuseSend();
                  typeInto("grant", "1,750,000");
                  typeInto("actualPrice", "450,000");

                  const [request] = await send(1);
                  expect(request!.message).toBe("오여름|10|2,000,000/1,750,000/450,000");
                });

                describe("while the duplicate check is made", () => {
                  const startSend = async (checks = 1) => {
                    const resolvers: ((value: unknown) => void)[] = [];
                    for (let index = 0; index < checks; index += 1) {
                      mockDuplicateCheck.mockImplementationOnce(() => new Promise((resolve) => { resolvers.push(resolve); }));
                    }
                    fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
                    await waitFor(() => expect(resolvers).toHaveLength(checks));
                    return (matchIds: number[]) => act(async () => {
                      resolvers.forEach((resolve) => resolve({ data: {
                        checkedAt: "2026-11-06T00:00:00.000Z", matchIds, latestSentAt: null, payloadHash: "hash-current",
                      } }));
                    });
                  };

                  it("does not send the old year's amounts when the year moves before the check is back", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    const answer = await startSend();

                    yearsMoveTo([LAST, NOW]);
                    await answer([]);

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                    expect(sentText()).not.toContain("2,300,000");
                    expect(screen.getByRole("button", { name: "즉시 발송" })).toBeEnabled();
                  });

                  it("does not send them for a recipient who is not shown either", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await pick("문하늘");
                    await chooseYear(NOW);
                    await chooseVoucher();
                    await selectTemplate("지점 안내");
                    const answer = await startSend(2);

                    yearsMoveTo([LAST, NOW]);
                    await answer([]);

                    expect(sentRequests()).toHaveLength(0);
                    expect(sentText()).not.toContain("2,300,000");
                  });

                  it("closes the confirmation and sends nothing when the year moves while it is open", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    const answer = await startSend();
                    await answer([91]);
                    expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");

                    yearsMoveTo([LAST, NOW]);

                    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
                    expect(sentRequests()).toHaveLength(0);
                    expect(sentText()).not.toContain("2,300,000");
                  });

                  it("sends after the check when the year did not move", async () => {
                    withBranch();
                    await openPrice();
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                      Promise.resolve(validSmsResponse(payload.receiver)));
                    const answer = await startSend();

                    await answer([]);

                    await waitFor(() => expect(sentRequests()).toHaveLength(1));
                    expect(sentRequests()[0]!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                  });
                });

                describe("while the send waits for the connection", () => {
                  const RECHECK = "견적이 바뀌어 대기 중이던 발송을 취소했어요. 금액과 내용을 다시 확인한 뒤 다시 발송해 주세요.";
                  const queryClient = new QueryClient({
                    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
                  });
                  let mounted: ReturnType<typeof render>;
                  const sameClient = () => mounted.rerender(
                    <QueryClientProvider client={queryClient}>
                      <NewMessagePage />
                    </QueryClientProvider>,
                  );
                  const yearsMove = (years: number[]) => {
                    mockUseVoucherYears.mockReturnValue({ data: years });
                    sameClient();
                  };
                  const sendButton = () => screen.getByRole("button", { name: "즉시 발송" });
                  const open = async () => {
                    withBranch();
                    mounted = render(
                      <QueryClientProvider client={queryClient}>
                        <NewMessagePage />
                      </QueryClientProvider>,
                    );
                    await selectTemplate("금액 및 계좌번호");
                    await pick("한봄");
                    await selectTemplate("지점 안내");
                    mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                      Promise.resolve(validSmsResponse(payload.receiver)));
                  };
                  // The duplicate check is answered, then the connection goes: the send waits for it.
                  const queueSend = async () => {
                    act(() => onlineManager.setOnline(false));
                    fireEvent.click(sendButton());
                    await waitFor(() => expect(sendButton()).toBeDisabled());
                    await act(async () => {});
                    expect(sentRequests()).toHaveLength(0);
                  };
                  const reconnect = async () => {
                    await act(async () => { onlineManager.setOnline(true); });
                    await act(async () => {});
                  };
                  const correctAmounts = () => {
                    typeInto("fullPrice", "2,250,000");
                    typeInto("grant", "1,750,000");
                    typeInto("actualPrice", "450,000");
                  };
                  // The branch template as the server has it now: its settled text, not what is typed.
                  const refreshTemplate = (content: string) => {
                    mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content }]);
                    sameClient();
                  };
                  const CHANGED_BODY = `{{name}} 님|{{duration}}|${ALL}`;

                  afterEach(() => {
                    act(() => onlineManager.setOnline(true));
                    queryClient.clear();
                  });

                  it("sends the quote that was captured when nothing changed", async () => {
                    await open();
                    await queueSend();

                    await reconnect();

                    await waitFor(() => expect(sentRequests()).toHaveLength(1));
                    expect(sentRequests()[0]!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                  });

                  it("does not send the old year's amounts after all three were corrected by hand", async () => {
                    await open();
                    await queueSend();

                    yearsMove([LAST, NOW]);
                    correctAmounts();
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    expect(sendButton()).toBeEnabled();
                    expect(body().value).toBe("한봄|10|2,250,000/1,750,000/450,000");
                    expect(sentText()).not.toContain("2,300,000");

                    const [request] = await send(1);
                    expect(request!.message).toBe("한봄|10|2,250,000/1,750,000/450,000");
                    expect(sentRequests()).toHaveLength(1);
                  });

                  it("does not send it when only the price year moved and the text was retyped as it was", async () => {
                    await open();
                    await queueSend();

                    yearsMove([LAST, NOW]);
                    typeInto("fullPrice", "2,300,000");
                    typeInto("grant", "1,800,000");
                    typeInto("actualPrice", "500,000");
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    expect(sendButton()).toBeEnabled();
                  });

                  it("does not send it after one amount was edited while the connection was away", async () => {
                    await open();
                    await queueSend();

                    typeInto("grant", "1,700,000");
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    expect(body().value).toBe(`한봄|10|2,300,000/1,700,000/500,000`);
                  });

                  it("does not send it to a recipient added while the connection was away", async () => {
                    await open();
                    await queueSend();

                    await pick("문하늘");
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(screen.getByText(RECHECK)).toBeInTheDocument();
                  });

                  it("does not send after a confirmed duplicate when the year moves while it waits", async () => {
                    await open();
                    mockDuplicateCheck.mockResolvedValueOnce({ data: {
                      checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current",
                    } });
                    fireEvent.click(sendButton());
                    expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");
                    act(() => onlineManager.setOnline(false));
                    fireEvent.click(screen.getByRole("button", { name: "확인 후 발송" }));
                    await waitFor(() => expect(sendButton()).toBeDisabled());

                    yearsMove([LAST, NOW]);
                    correctAmounts();
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                    expect(sentText()).not.toContain("2,300,000");
                    expect(sendButton()).toBeEnabled();
                  });

                  describe("a duplicate check that is out", () => {
                    const NO_MATCH = { data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } };
                    const FOUND = { data: { checkedAt: "2026-11-06T00:01:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-fresh" } };
                    const CONFLICT = { response: { status: 409, data: { code: "REQUEST_CONFLICT", ...FOUND.data } } };
                    const disconnect = () => act(() => onlineManager.setOnline(false));
                    const pendingCheck = () => {
                      const answer: { resolve: (value: unknown) => void; reject: (error: unknown) => void } = {
                        resolve: () => {}, reject: () => {},
                      };
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve, reject) => {
                        answer.resolve = resolve; answer.reject = reject;
                      }));
                      return answer;
                    };
                    const duplicateChecks = () => mockDuplicateCheck.mock.calls.length;
                    const successOf = () => screen.queryByText("메시지 발송 요청이 접수되었습니다.");

                    // The year in effect changes and comes back, with the text as it was: nothing the
                    // duplicate check says afterwards belongs to the quote that was asked about.
                    it.each(["success", "failure"] as const)(
                      "does not send from the answer (%s) of a check when the price year moved away and came back before it",
                      async (kind) => {
                        await open();
                        correctAmounts();
                        const original = body().value;
                        const check = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(1));

                        disconnect();
                        yearsMove([LAST, NOW]);
                        yearsMove([LAST, NOW, NEXT]);
                        expect(body().value).toBe(original);
                        await reconnect();

                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        await act(async () => {
                          if (kind === "success") check.resolve(NO_MATCH);
                          else check.reject(new Error("network down"));
                        });

                        expect(sentRequests()).toHaveLength(0);
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        expect(duplicateChecks()).toBe(1);
                      },
                    );

                    it("sends the same quote on a new attempt after the year came back, and the old check cannot hold or free it", async () => {
                      await open();
                      correctAmounts();
                      const original = body().value;
                      const old = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));
                      yearsMove([LAST, NOW]);
                      yearsMove([LAST, NOW, NEXT]);
                      expect(sendButton()).toBeEnabled();

                      const fresh = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(2));
                      expect(sendButton()).toBeDisabled();
                      await act(async () => { old.resolve(NO_MATCH); });
                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeDisabled();
                      await act(async () => { fresh.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(original);
                    });

                    it("does not take a check back for a year that did not change", async () => {
                      await open();
                      const check = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));

                      yearsMove([LAST, NOW, NEXT]);
                      await act(async () => { check.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    // The price year is not a period: a change of it is finished the moment it happens, also
                    // while a period box has the focus, and putting it back later does not bring the check back.
                    it.each(["success", "failure"] as const)(
                      "gives a check up for good when the price year moves and comes back while a period box has the focus (%s)",
                      async (kind) => {
                        const user = typist();
                        await open();
                        correctAmounts();
                        const original = body().value;
                        const check = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(1));

                        disconnect();
                        await user.clear(field("duration"));
                        await user.type(field("duration"), "10");
                        yearsMove([LAST, NOW]);
                        // At once, with the box still holding the focus and nothing of it committed.
                        await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                        expect(sendButton()).toBeEnabled();
                        expect(field("duration")).toHaveFocus();
                        yearsMove([LAST, NOW, NEXT]);
                        await user.tab();
                        await act(async () => {});
                        expect(body().value).toBe(original);
                        await reconnect();
                        await act(async () => {
                          if (kind === "success") check.resolve(NO_MATCH);
                          else check.reject(new Error("network down"));
                        });

                        expect(sentRequests()).toHaveLength(0);
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        expect(duplicateChecks()).toBe(1);
                      },
                    );

                    // The settled template text is part of the quote that was asked about: it changing is
                    // finished the moment it happens, also with a period box in focus, and putting it back
                    // does not bring the check back. Only what is typed in the box is not committed.
                    it.each(["success", "failure"] as const)(
                      "gives a check up for good when the template text changes and comes back while a period box has the focus (%s)",
                      async (kind) => {
                        const user = typist();
                        await open();
                        const original = body().value;
                        const check = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(1));

                        disconnect();
                        await user.clear(field("duration"));
                        await user.type(field("duration"), "10");
                        refreshTemplate(CHANGED_BODY);
                        await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                        expect(body().value).not.toBe(original);
                        expect(field("duration")).toHaveFocus();
                        refreshTemplate(WITH_ALL);
                        await user.tab();
                        await act(async () => {});
                        expect(body().value).toBe(original);
                        await reconnect();
                        await act(async () => {
                          if (kind === "success") check.resolve(NO_MATCH);
                          else check.reject(new Error("network down"));
                        });

                        expect(sentRequests()).toHaveLength(0);
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(screen.getByText(RECHECK)).toBeInTheDocument();
                        expect(sendButton()).toBeEnabled();
                        expect(duplicateChecks()).toBe(1);
                      },
                    );

                    it("keeps a check that is out when the template is refreshed with the same text while a period box has the focus", async () => {
                      const user = typist();
                      await open();
                      const original = body().value;
                      const check = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      refreshTemplate(WITH_ALL);
                      await user.tab();
                      await act(async () => { check.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(original);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    it("gives the recheck after a 409 up for good when the template text changes and comes back while a period box has the focus", async () => {
                      const recheck = await startRecheck();
                      const user = typist();
                      const original = body().value;

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      refreshTemplate(CHANGED_BODY);
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      refreshTemplate(WITH_ALL);
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(original);
                      await act(async () => { recheck.resolve(FOUND); });

                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(1);
                      expect(sendButton()).toBeEnabled();
                    });

                    it("keeps a check that is out while a period box has the focus and the year did not move", async () => {
                      const user = typist();
                      await open();
                      const original = body().value;
                      const check = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(1));

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => { check.resolve(NO_MATCH); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(original);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    // The send that got a 409 starts the check again by itself.
                    const startRecheck = async () => {
                      await open();
                      mockDuplicateCheck.mockResolvedValueOnce(NO_MATCH);
                      mockApiPost.mockRejectedValueOnce(CONFLICT);
                      const recheck = pendingCheck();
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(duplicateChecks()).toBe(2));
                      expect(sentRequests()).toHaveLength(1);
                      return recheck;
                    };

                    it("keeps the send locked while the automatic recheck after a 409 is out, and asks for confirmation when it answers", async () => {
                      const recheck = await startRecheck();

                      expect(sendButton()).toBeDisabled();
                      fireEvent.click(sendButton());
                      await act(async () => {});
                      expect(duplicateChecks()).toBe(2);
                      expect(sentRequests()).toHaveLength(1);

                      await act(async () => { recheck.resolve(FOUND); });

                      expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");
                      expect(sentRequests()).toHaveLength(1);
                      expect(duplicateChecks()).toBe(2);
                    });

                    it("keeps the lock when the recheck after a 409 fails, and frees it for a retry", async () => {
                      const recheck = await startRecheck();

                      await act(async () => { recheck.reject(new Error("network down")); });

                      expect(sentRequests()).toHaveLength(1);
                      expect(sendButton()).toBeEnabled();
                    });

                    it.each(["success", "failure"] as const)(
                      "frees the retry at once when the recheck after a 409 is taken back, and ignores its late %s",
                      async (kind) => {
                        const recheck = await startRecheck();
                        const original = body().value;

                        disconnect();
                        typeInto("grant", "1,700,000");
                        // Nothing waits for the abandoned request: the screen asks to be checked again.
                        await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                        expect(sendButton()).toBeEnabled();
                        typeInto("grant", "1,800,000");
                        expect(body().value).toBe(original);
                        await reconnect();
                        expect(sendButton()).toBeEnabled();

                        const retry = pendingCheck();
                        fireEvent.click(sendButton());
                        await waitFor(() => expect(duplicateChecks()).toBe(3));
                        expect(sendButton()).toBeDisabled();
                        await act(async () => {
                          if (kind === "success") recheck.resolve(FOUND);
                          else recheck.reject(new Error("network down"));
                        });

                        // The old recheck neither opens its dialog, nor sends, nor frees the retry.
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(sentRequests()).toHaveLength(1);
                        expect(sendButton()).toBeDisabled();
                        expect(successOf()).not.toBeInTheDocument();

                        await act(async () => { retry.resolve(NO_MATCH); });
                        await waitFor(() => expect(sentRequests()).toHaveLength(2));
                        expect(sentRequests()[1]!.message).toBe(original);
                        expect(sentRequests()[1]!.idempotencyKey).toBe(sentRequests()[0]!.idempotencyKey);
                        await act(async () => {});
                        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                        expect(sentRequests()).toHaveLength(2);
                      },
                    );

                    it("lets a retry go on after the recheck was taken back for another year, before the old request answers", async () => {
                      const recheck = await startRecheck();

                      yearsMove([LAST, NOW]);
                      yearsMove([LAST, NOW, NEXT]);

                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      mockDuplicateCheck.mockResolvedValueOnce(NO_MATCH);
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(sentRequests()).toHaveLength(2));
                      await act(async () => { recheck.resolve(FOUND); });
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(2);
                    });
                  });

                  describe("a period typed in the box that has the focus", () => {
                    const KEPT = `한봄|10|${AMOUNTS[NEXT]}`;
                    const typeFifteen = async (user: ReturnType<typeof typist>) => {
                      await user.clear(field("duration"));
                      await user.type(field("duration"), "15");
                      expect(field("duration").value).toBe("15");
                      expect(body().value).toBe(KEPT);
                    };

                    const retype = async (user: ReturnType<typeof typist>, text: string) => {
                      await user.clear(field("duration"));
                      await user.type(field("duration"), text);
                    };
                    const SENT = "메시지 발송 요청이 접수되었습니다.";

                    it("holds the queued quote when the connection returns before the box is left, and takes it back when another period is left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await typeFifteen(user);
                      await reconnect();

                      // Not sent and not given up either: the period is not finished.
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      // What is on the screen is still what the box was left with: nothing moved.
                      expect(field("duration").value).toBe("15");
                      expect(body().value).toBe(KEPT);
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe("한봄|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("does not revive a send taken back by the period that was left, and sends the original quote on a new attempt", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      expect(sentRequests()).toHaveLength(0);
                      mockDuplicateCheck.mockClear();

                      const [request] = await send(1);
                      expect(request!.message).toBe(KEPT);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                    });

                    it("keeps the queued quote waiting while the same period is typed again offline, and sends it once the connection returns", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      // Nothing is taken back while the box holds something half typed.
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      expect(body().value).toBe(KEPT);
                      expect(sentRequests()).toHaveLength(0);

                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("sends the queued quote once, and only when the box is left, if the connection returns before and the same period is typed again", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await typeFifteen(user);
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      await retype(user, "10");
                      await act(async () => {});
                      // Typed back to what it was, but the box is not left yet.
                      expect(sentRequests()).toHaveLength(0);
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    const disconnect = () => act(() => onlineManager.setOnline(false));

                    it("keeps waiting when the connection goes again before the box is left, and sends the unchanged quote once when it returns", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});

                      // Offline again: nothing is posted into it, and the button is not given back.
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();

                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("keeps waiting through every disconnect and reconnect, and sends once", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeDisabled();

                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("takes the send back at once when the quote is changed while it waits offline after the box was left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeDisabled();

                      typeInto("grant", "1,700,000");
                      await act(async () => {});

                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                    });

                    // Offline again after the first reconnect, the box left: the amounts changed and put back are
                    // each committed on the screen, and the send that never reached the network is not brought
                    // back by the quote being the same again.
                    const offlineAgainWithBoxLeft = async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeDisabled();
                    };

                    it("does not send the old attempt when the amounts are changed and put back while it waits offline after the box was left", async () => {
                      await offlineAgainWithBoxLeft();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      typeInto("grant", "1,700,000");
                      typeInto("grant", "1,800,000");
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();

                      // Asked to be checked again, it goes out once, from a check of its own.
                      mockDuplicateCheck.mockClear();
                      const [request] = await send(1);
                      expect(request!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("does not send the old attempt when the template text is changed and put back while it waits offline after the box was left", async () => {
                      await offlineAgainWithBoxLeft();

                      refreshTemplate(CHANGED_BODY);
                      refreshTemplate(`{{name}}|{{duration}}|${ALL}`);
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("leaves a send alone that is already on the network when the amounts are changed and put back", async () => {
                      await open();
                      let answer!: () => void;
                      mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                        new Promise((resolve) => { answer = () => resolve(validSmsResponse(payload.receiver)); }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(sentRequests()).toHaveLength(1));

                      typeInto("grant", "1,700,000");
                      typeInto("grant", "1,800,000");
                      await act(async () => {});

                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      expect(sentRequests()).toHaveLength(1);
                      await act(async () => { answer(); });
                      expect(sentRequests()).toHaveLength(1);
                    });

                    // The first reconnect frees the send from the connection's pause, but it still waits for the
                    // box: it is not on the network yet, so a year that changes is taken back all the same.
                    it("takes a send waiting for the box back when the price year moves and comes back after the first reconnect", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      disconnect();
                      yearsMove([LAST, NOW]);
                      // At once, with the box still holding the focus.
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      expect(sendButton()).toBeEnabled();
                      expect(field("duration")).toHaveFocus();
                      yearsMove([LAST, NOW, NEXT]);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("lets a new attempt through after one waiting for the box was taken back for its year, and the old one cannot clobber it", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await reconnect();
                      yearsMove([LAST, NOW]);
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      yearsMove([LAST, NOW, NEXT]);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeEnabled();

                      const [request] = await send(1);
                      expect(request!.message).toBe(KEPT);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                    });

                    // The first reconnect frees the send from the connection's pause, but it still waits for the
                    // box: what is committed of the quote (here its template text) is compared at once, so a
                    // change that comes back before the box is left does not bring the send back.
                    it("takes a send waiting for the box back when the template text changes and comes back after the first reconnect", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      refreshTemplate(CHANGED_BODY);
                      // At once, with the box still holding the focus and nothing of it committed.
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      expect(sendButton()).toBeEnabled();
                      expect(field("duration")).toHaveFocus();
                      refreshTemplate(WITH_ALL);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      disconnect();
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("takes a send waiting offline back when the template text changes and comes back while the box has the focus", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      refreshTemplate(CHANGED_BODY);
                      await waitFor(() => expect(screen.getByText(RECHECK)).toBeInTheDocument());
                      refreshTemplate(WITH_ALL);
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("keeps a send waiting for the box when the template is refreshed with the same text and the same period is typed", async () => {
                      const user = typist();
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await reconnect();
                      refreshTemplate(WITH_ALL);
                      await user.type(field("duration"), "10");
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    it("sends nothing when the page is left while the send waits offline after the box was left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await user.clear(field("duration"));
                      await reconnect();
                      disconnect();
                      await user.type(field("duration"), "10");
                      await user.tab();
                      await act(async () => {});
                      mounted.rerender(<QueryClientProvider client={queryClient}><div /></QueryClientProvider>);
                      await reconnect();

                      expect(sentRequests()).toHaveLength(0);
                    });

                    it("does not keep waiting for a box whose input the refreshed template no longer has", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await typeFifteen(user);
                      await reconnect();
                      expect(sendButton()).toBeDisabled();
                      mockUseBranchTemplates.mockReturnValue([{ id: "t1", name: "지점 안내", content: `{{name}}|${AMOUNTS[NEXT]}` }]);
                      sameClient();
                      await act(async () => {});

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("sends nothing when the page is left while the send waits for the box to be left", async () => {
                      const user = typist();
                      await open();
                      await queueSend();

                      await typeFifteen(user);
                      await reconnect();
                      mounted.rerender(<QueryClientProvider client={queryClient}><div /></QueryClientProvider>);
                      await act(async () => {});

                      expect(sentRequests()).toHaveLength(0);
                    });

                    it("does not clear what is being typed when the answer to the send before it arrives", async () => {
                      const user = typist();
                      await open();
                      let answer!: () => void;
                      mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                        new Promise((resolve) => { answer = () => resolve(validSmsResponse(payload.receiver)); }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(sentRequests()).toHaveLength(1));

                      await typeFifteen(user);
                      await act(async () => { answer(); });

                      expect(screen.getByText(SENT)).toBeInTheDocument();
                      expect(chip("한봄")).toBeInTheDocument();
                      expect(field("duration").value).toBe("15");
                      expect(body().value).toBe(KEPT);
                      await user.tab();
                      await act(async () => {});
                      // The period typed is the one of the draft that stayed.
                      expect(chip("한봄")).toBeInTheDocument();
                      expect(body().value).toBe("한봄|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                      expect(sentRequests()).toHaveLength(1);
                    });

                    const CHECKED = { data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash-current" } };
                    const startCheck = async () => {
                      let answer!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
                      return () => act(async () => { answer(CHECKED); });
                    };

                    it("waits for the box to be left when the duplicate check answers, and takes the changed quote back with a message", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();

                      await typeFifteen(user);
                      await answer();

                      // The period is not finished: nothing is judged or sent from what is typed.
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      await user.tab();
                      await act(async () => {});

                      expect(body().value).toBe("한봄|15|{{fullPrice}}/{{grant}}/{{actualPrice}}");
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("sends the unchanged quote once, after the box is left, when the period typed is the one it had", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "1");
                      await answer();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await user.type(field("duration"), "0");
                      expect(sentRequests()).toHaveLength(0);
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(sentRequests()[0]!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("keeps waiting for the box through every disconnect and reconnect, then sends the unchanged quote once", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();

                      await user.clear(field("duration"));
                      act(() => onlineManager.setOnline(false));
                      await answer();
                      await reconnect();
                      act(() => onlineManager.setOnline(false));
                      await reconnect();
                      await user.type(field("duration"), "10");
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });

                    it("takes the send back with a message when the quote changed before the duplicate check answered", async () => {
                      await open();
                      const answer = await startCheck();

                      typeInto("grant", "1,700,000");
                      await answer();

                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                    });

                    it("shows the duplicate dialog for the unchanged quote after the box is left, and sends once on its approval", async () => {
                      const user = typist();
                      await open();
                      let answer!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));

                      await user.clear(field("duration"));
                      await user.type(field("duration"), "10");
                      await act(async () => {
                        answer({ data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current" } });
                      });
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      await user.tab();

                      expect(await screen.findByRole("dialog")).toHaveTextContent("중복 발송을 확인해 주세요");
                      expect(sentRequests()).toHaveLength(0);
                      fireEvent.click(screen.getByRole("button", { name: "확인 후 발송" }));
                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                    });

                    // A change of the quote that was finished takes the check back for good: the same
                    // quote put back afterwards is not the one that was asked about.
                    it("does not send from the answer when another period was left offline and the original one put back before it", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();
                      disconnect();

                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      expect(body().value).toBe(KEPT);
                      await reconnect();
                      await answer();

                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      expect(sendButton()).toBeEnabled();
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                    });

                    it("does not open the duplicate dialog of the original quote after it was changed and put back", async () => {
                      const user = typist();
                      await open();
                      let answer!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));

                      await typeFifteen(user);
                      await user.tab();
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {
                        answer({ data: { checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash-current" } });
                      });

                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                    });

                    it("lets a new attempt made after the change go on, whatever the old check answers later", async () => {
                      const user = typist();
                      await open();
                      const answerOld = await startCheck();
                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeEnabled();

                      let answerNew!: (value: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((resolve) => { answerNew = resolve; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));
                      expect(sendButton()).toBeDisabled();
                      await answerOld();

                      // The late answer of the old check neither sends nor frees the new attempt.
                      expect(sentRequests()).toHaveLength(0);
                      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
                      expect(sendButton()).toBeDisabled();
                      mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
                        Promise.resolve(validSmsResponse(payload.receiver)));
                      await act(async () => { answerNew(CHECKED); });

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      await act(async () => {});
                      expect(sentRequests()).toHaveLength(1);
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(2);
                    });

                    it("does not hold a failed old check against the new attempt either", async () => {
                      const user = typist();
                      await open();
                      let failOld!: (error: unknown) => void;
                      mockDuplicateCheck.mockReturnValueOnce(new Promise((_resolve, reject) => { failOld = reject; }));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(1));
                      await typeFifteen(user);
                      await user.tab();
                      await act(async () => {});
                      expect(sendButton()).toBeEnabled();
                      await retype(user, "10");
                      await user.tab();
                      await act(async () => {});
                      mockDuplicateCheck.mockReturnValueOnce(new Promise(() => {}));
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));

                      await act(async () => { failOld(new Error("network down")); });

                      expect(sendButton()).toBeDisabled();
                      expect(sentRequests()).toHaveLength(0);
                    });

                    it("keeps the check when the period typed away is typed back before the box is left", async () => {
                      const user = typist();
                      await open();
                      const answer = await startCheck();
                      await typeFifteen(user);
                      await retype(user, "10");

                      await answer();
                      expect(sentRequests()).toHaveLength(0);
                      await user.tab();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(KEPT);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      expect(screen.queryByText(RECHECK)).not.toBeInTheDocument();
                    });
                  });

                  describe("after a queued send was taken back", () => {
                    it("sends the original quote again when the amounts are put back, and checks it again", async () => {
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      typeInto("grant", "1,700,000");
                      expect(screen.getByText(RECHECK)).toBeInTheDocument();
                      typeInto("grant", "1,800,000");
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      mockDuplicateCheck.mockClear();

                      const [request] = await send(1);
                      expect(request!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                      expect(request!.idempotencyKey).toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });

                    it("sends a changed quote on a new attempt of its own after one was taken back", async () => {
                      await open();
                      await queueSend();
                      const [{ idempotencyKey }] = mockDuplicateCheck.mock.calls.map(([, payload]) => payload) as [{ idempotencyKey: string }];

                      typeInto("grant", "1,700,000");
                      await reconnect();
                      expect(sentRequests()).toHaveLength(0);
                      expect(sendButton()).toBeEnabled();
                      mockDuplicateCheck.mockClear();

                      const [request] = await send(1);
                      expect(request!.message).toBe("한봄|10|2,300,000/1,700,000/500,000");
                      expect(request!.idempotencyKey).not.toBe(idempotencyKey);
                      expect(mockDuplicateCheck).toHaveBeenCalledTimes(1);
                    });

                    it("sends it when the connection returns after the quote is put back and sent again while offline", async () => {
                      await open();
                      await queueSend();

                      typeInto("grant", "1,700,000");
                      typeInto("grant", "1,800,000");
                      fireEvent.click(sendButton());
                      await waitFor(() => expect(mockDuplicateCheck).toHaveBeenCalledTimes(2));
                      await act(async () => {});
                      await reconnect();

                      await waitFor(() => expect(sentRequests()).toHaveLength(1));
                      expect(sentRequests()[0]!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                      await waitFor(() => expect(sendButton()).toBeEnabled());
                    });
                  });

                  it("sends nothing when the page is left while the send waits", async () => {
                    await open();
                    await queueSend();

                    // The page goes while the app, and so the queued request, stays.
                    mounted.rerender(<QueryClientProvider client={queryClient}><div /></QueryClientProvider>);
                    await reconnect();

                    expect(sentRequests()).toHaveLength(0);
                  });
                });

                it("are sent when the years did not move the year", async () => {
                  withBranch();
                  await openPrice();
                  await pick("한봄");
                  await selectTemplate("지점 안내");

                  yearsMoveTo([LAST, NOW, NEXT]);

                  const [request] = await send(1);
                  expect(request!.message).toBe(`한봄|10|${AMOUNTS[NEXT]}`);
                });
              });
            });
          });
        });
      });
    });
  });
});
