import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Client } from "@/lib/client/types";

import {
  installMessagePageDefaults,
  mockApiPost,
  mockDuplicateCheck,
  mockUseAllClients,
  mockUseSystemTemplate,
  mockUseBranchTemplates,
  mockUseVoucherPriceInfos,
  mockUseVoucherYears,
  mockClipboardWriteText,
  renderPage,
  validSmsResponse,
  smsProblem,
  NewMessagePage,
  mockRoute,
} from "../page-test-support";
import { earlierClientFixtures } from "../page-test-fixtures";

describe("NewMessagePage", () => {
  installMessagePageDefaults();

  describe("values of an earlier client", () => {
    const {
      clientA,
      clientB,
      clientC,
      sheetText,
      B_SHEET,
      mockSheetTemplate,
      body,
      chip,
      removeChip,
      field,
      selectTemplate,
      pick,
      sentRequests,
      send,
      nameBox,
      typeName,
      mockBranchTemplate,
    } = earlierClientFixtures();

    describe("a draft for each recipient", () => {
      const NOW = new Date().getFullYear();
      const NEXT = NOW + 1;
      // [type][year][duration] -> full price, grant, own share.
      const TABLE: Record<string, Record<number, Record<string, [string, string, string]>>> = {
        "A통합2형": {
          [NOW]: { "10": ["2196000", "1734000", "462000"], "15": ["2848000", "2114000", "734000"] },
          [NEXT]: { "10": ["2300000", "1800000", "500000"], "15": ["3000000", "2200000", "800000"] },
        },
        "B가1형": {
          [NOW]: { "10": ["4100000", "3100000", "1000000"], "15": ["5100000", "4100000", "1000000"] },
          [NEXT]: { "10": ["4300000", "3200000", "1100000"], "15": ["5300000", "4200000", "1100000"] },
        },
      };
      let loadedYears: number[] = [];
      let loadingYears: number[] = [];

      const mother = (over: Partial<Client>): Client => ({
        ...clientA,
        startDate: `${NOW}-03-02T00:00:00.000Z`,
        endDate: `${NOW}-03-13T00:00:00.000Z`,
        fullPrice: null,
        grant: null,
        actualPrice: null,
        ...over,
      });
      const han = mother({
        id: 31, name: "한봄", phone: "01031310000", type: "A통합-2형", duration: 10,
      });
      const jung = mother({
        id: 32, name: "정여름", phone: "01032320000", type: "B가-1형", duration: 15, areaId: "Namdonggu",
        startDate: `${NEXT}-03-02T00:00:00.000Z`, endDate: `${NEXT}-03-13T00:00:00.000Z`,
      });
      const yoon = mother({
        id: 33, name: "윤가을", phone: "01033330000", type: "A통합-2형", duration: 15,
        fullPrice: "2,000,000", grant: "1,500,000", actualPrice: "500,000",
      });
      const untyped = mother({ id: 34, name: "서겨울", phone: "01034340000", type: null, duration: null });

      const CONTENT = "{{name}}|{{type}}|{{duration}}|{{fullPrice}}/{{grant}}/{{actualPrice}}|{{accNum}}";
      const SEOGU = "351-1268-7728-43";
      const NAMDONG = "171777-52-129984";
      const HAN = `한봄|A통합2형|10|2,196,000/1,734,000/462,000|${SEOGU}`;
      const JUNG = `정여름|B가1형|15|5,300,000/4,200,000/1,100,000|${NAMDONG}`;
      const YOON = `윤가을|A통합2형|15|2,000,000/1,500,000/500,000|${SEOGU}`;

      beforeEach(() => {
        loadedYears = [NOW, NEXT];
        loadingYears = [];
        mockUseAllClients.mockReturnValue({ data: [han, jung, yoon, untyped], isLoading: false });
        mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => ({
          data: loadedYears.includes(year)
            ? Object.entries(TABLE[type]?.[year] ?? {}).map(([duration, [fullPrice, grant, actualPrice]]) => (
              { id: Number(duration), type, duration, fullPrice, grant, actualPrice, year }
            ))
            : [],
          isLoading: Boolean(type) && loadingYears.includes(year),
        }));
        const base = mockUseSystemTemplate.getMockImplementation()!;
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: CONTENT,
              requiredVariables: ["name", "type", "duration", "fullPrice", "grant", "actualPrice", "accNum"]
                .map((variable) => ({ key: variable, label: variable, type: "string", required: true })),
              customVariables: [], updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
        mockDuplicateCheck.mockReset();
        mockDuplicateCheck.mockResolvedValue({ data: {
          checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [], latestSentAt: null, payloadHash: "hash",
        } });
      });

      const chipButton = (name: string) => screen.getByRole("button", {
        name: new RegExp(`^${name}( ?, 입력 필요)?$`),
      });
      const choose = (name: string) => fireEvent.click(chipButton(name));
      const shown = () => document.querySelectorAll('[data-slot="recipient-chip-select"][aria-pressed="true"]');
      const expectShown = (name: string) => expect(chipButton(name)).toHaveAttribute("aria-pressed", "true");
      const incomplete = (name: string) => chipButton(name).getAttribute("aria-pressed") === "false"
        && chipButton(name).textContent!.includes("입력 필요");
      const textLabel = () => document.querySelector('label[for="body"]')!.textContent;
      const option = async (label: string, name: string) => {
        fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "ArrowDown" });
        fireEvent.click(await screen.findByRole("option", { name }));
      };
      const select = (label: string) => screen.getByRole("combobox", { name: label });
      const edit = (value: string) => fireEvent.change(body(), { target: { value } });
      const receiverBox = () => screen.getByLabelText(/휴대 전화번호/) as HTMLInputElement;
      async function addNumber(number: string, chipName = number) {
        fireEvent.focus(receiverBox());
        fireEvent.change(receiverBox(), { target: { value: number } });
        fireEvent.keyDown(receiverBox(), { key: "Enter" });
        await waitFor(() => expect(chip(chipName)).toBeInTheDocument());
      }
      // Focus and type, as a person does: a box whose name a chip has taken empties on focus.
      const type = (value: string) => {
        fireEvent.focus(nameBox());
        typeName(value);
      };
      const duplicateChecks = () => mockDuplicateCheck.mock.calls.map(([, payload]) => payload);
      const pressSend = async () => {
        fireEvent.click(screen.getByRole("button", { name: "즉시 발송" }));
        await act(async () => {});
      };
      const summaryOf = (requests: Record<string, unknown>[]) => requests.map((request) => ({
        receiver: request.receiver,
        clientId: request.clientId,
        recipientName: request.recipientName,
        message: request.message,
      }));
      const request = (client: Client, message: string) => ({
        receiver: client.phone!.replace(/(\d{3})(\d{4})(\d{4})/, "$1-$2-$3"),
        clientId: client.id,
        recipientName: client.name,
        message,
      });

      let view: ReturnType<typeof renderPage>;
      async function openPrice() {
        view = renderPage();
        await selectTemplate("금액 및 계좌번호");
      }
      const answerArrives = () => view.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <NewMessagePage />
        </QueryClientProvider>,
      );

      it("sends each of two recipients her own text, name and number", async () => {
        mockBranchTemplate("{{name}} 산모님 {{address}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientC], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await pick("박서연");
        await pick("최다온");

        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([
          request(clientA, "박서연 산모님 인천 연수구 송도대로 1"),
          request(clientC, "최다온 산모님 부천시 중동"),
        ]);
        expect(duplicateChecks()).toEqual(requests);
      });

      it("prices three recipients by their own type, duration, year and amounts", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await pick("윤가을");

        const requests = await send(3);

        expect(summaryOf(requests)).toEqual([request(han, HAN), request(jung, JUNG), request(yoon, YOON)]);
      });

      it("shows the chosen chip's fields, summary, text and copy, and the last added first", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");

        expectShown("정여름");
        expect(textLabel()).toBe("메시지 본문 · 정여름 님");
        expect(body().value).toBe(JUNG);

        choose("한봄");

        expectShown("한봄");
        expect(shown()).toHaveLength(1);
        expect(textLabel()).toBe("메시지 본문 · 한봄 님");
        expect(body().value).toBe(HAN);
        expect(select("바우처 유형 *")).toHaveTextContent("A통합-2형");
        expect(select("서비스 기간 *")).toHaveTextContent("10일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
        expect(select("지역 *")).toHaveTextContent("서구");
        expect(screen.getByText("2,196,000")).toBeInTheDocument();
        expect(screen.queryByText("5,300,000")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "복사" }));
        expect(mockClipboardWriteText).toHaveBeenLastCalledWith(HAN);

        choose("정여름");

        expect(body().value).toBe(JUNG);
        expect(select("바우처 유형 *")).toHaveTextContent("B가-1형");
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(select("지역 *")).toHaveTextContent("남동구");
      });

      it("keeps what was changed on one recipient to that recipient", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");

        choose("한봄");
        await option("서비스 기간 *", "15일");
        edit("한봄에게만 쓴 글");
        choose("정여름");
        expect(body().value).toBe(JUNG);
        await option("바우처 연도 *", `${NOW}년`);
        await option("서비스 기간 *", "10일");
        const jungNow = `정여름|B가1형|10|4,100,000/3,100,000/1,000,000|${NAMDONG}`;
        expect(body().value).toBe(jungNow);
        edit(`${jungNow} 끝`);
        choose("한봄");
        expect(body().value).toBe("한봄에게만 쓴 글");
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
        expect(screen.getByText("2,848,000")).toBeInTheDocument();

        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([request(han, "한봄에게만 쓴 글"), request(jung, `${jungNow} 끝`)]);
      });

      it("writes nothing when the selects change because another chip was chosen", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await act(async () => {});
        edit("정여름 손글");
        choose("한봄");
        await act(async () => {});
        edit("한봄 손글");
        await option("바우처 연도 *", `${NEXT}년`);
        await option("서비스 기간 *", "15일");
        edit("한봄 손글");

        for (const name of ["정여름", "한봄", "정여름", "한봄"]) {
          choose(name);
          await act(async () => {});
          expect(body().value).toBe(`${name} 손글`);
        }
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(select("지역 *")).toHaveTextContent("서구");
        choose("정여름");
        expect(select("서비스 기간 *")).toHaveTextContent("15일");
        expect(select("지역 *")).toHaveTextContent("남동구");
      });

      it("keeps an empty area of one recipient when a chip with an area is chosen and left", async () => {
        await openPrice();
        await pick("한봄");
        await addNumber("010-1234-5678");
        expect(select("지역 *")).not.toHaveTextContent("서구");
        edit("번호로 보낼 글");

        choose("한봄");
        await act(async () => {});
        choose("010-1234-5678");
        await act(async () => {});

        expect(select("지역 *")).not.toHaveTextContent("서구");
        expect(body().value).toBe("번호로 보낼 글");
        choose("한봄");
        await act(async () => {});
        expect(select("지역 *")).toHaveTextContent("서구");
        expect(body().value).toBe(HAN);
      });

      it("fills the table amounts of a recipient who is not shown when her table arrives late", async () => {
        loadedYears = [NOW];
        await openPrice();
        await pick("정여름");
        edit("표가 오기 전에 쓴 글");
        await pick("한봄");

        loadedYears = [NOW, NEXT];
        answerArrives();
        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([request(jung, JUNG), request(han, HAN)]);
      });

      it("moves a recipient who is not shown to the year that arrives late", async () => {
        await openPrice();
        await pick("정여름");
        await pick("한봄");

        mockUseVoucherYears.mockReturnValue({ data: [NOW - 1, NOW] });
        answerArrives();
        const requests = await send(2);

        expect(summaryOf(requests)).toEqual([
          request(jung, `정여름|B가1형|15|5,100,000/4,100,000/1,000,000|${NAMDONG}`),
          request(han, HAN),
        ]);
      });

      it("neither marks red nor sends a recipient whose table is still loading", async () => {
        loadedYears = [NOW];
        loadingYears = [NEXT];
        await openPrice();
        await pick("정여름");
        await pick("한봄");
        await act(async () => {});

        expect(incomplete("정여름")).toBe(false);
        await pressSend();

        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expectShown("정여름");

        loadingYears = [];
        answerArrives();
        choose("한봄");
        expect(incomplete("정여름")).toBe(true);
      });

      it("sends nothing while one of three lacks a value, and shows her", async () => {
        await openPrice();
        await pick("한봄");
        await pick("서겨울");
        await pick("정여름");
        await act(async () => {});

        expect(incomplete("서겨울")).toBe(true);
        expect(incomplete("한봄")).toBe(false);
        expect(chipButton("정여름")).not.toHaveTextContent("입력 필요");

        await pressSend();

        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expectShown("서겨울");
        expect(chipButton("서겨울")).not.toHaveTextContent("입력 필요");
        expect(select("바우처 유형 *")).toHaveFocus();
        expect(document.getElementById("price-info-type-message")).toHaveTextContent("입력해 주세요");

        choose("한봄");
        expect(document.getElementById("price-info-type-message")).toBeEmptyDOMElement();
        choose("서겨울");
        await option("바우처 유형 *", "A통합-2형");
        await option("서비스 기간 *", "10일");
        await option("지역 *", "서구 · 농협은행 351-1268-7728-43");
        const requests = await send(3);

        expect(summaryOf(requests)).toEqual([
          request(han, HAN),
          request(untyped, `서겨울|A통합2형|10|2,196,000/1,734,000/462,000|${SEOGU}`),
          request(jung, JUNG),
        ]);
      });

      it.each([
        ["an emptied text", "", "본문을 입력해 주세요"],
        ["a text over the limit", "가".repeat(2001), "최대 2000자"],
      ])("sends nothing while a recipient who is not shown has %s", async (_label, text, reason) => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        choose("한봄");
        edit(text);
        choose("정여름");

        expect(incomplete("한봄")).toBe(true);
        await pressSend();

        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expectShown("한봄");
        expect(document.getElementById("body-message")).toHaveTextContent(reason);
        expect(body()).toHaveFocus();
      });

      it("titles only the text that is long", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        edit("긴 글 ".repeat(20));
        choose("한봄");
        edit("짧은 글");

        const [short, long] = await send(2);

        expect(short).not.toHaveProperty("title");
        expect(long).toMatchObject({ title: "금액 및 계좌번호", message: "긴 글 ".repeat(20).trim() });
      });

      it("shows a remaining neighbour when the shown chip is removed, and nothing changes otherwise", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await pick("윤가을");
        choose("정여름");
        edit("정여름 손글");

        removeChip("윤가을");
        expectShown("정여름");
        expect(body().value).toBe("정여름 손글");

        await pick("윤가을");
        choose("정여름");
        removeChip("정여름");

        expectShown("윤가을");
        expect(body().value).toBe(YOON);
        expect(textLabel()).toBe("메시지 본문 · 윤가을 님");
        removeChip("윤가을");
        expectShown("한봄");
        expect(body().value).toBe(HAN);

        await pick("정여름");
        await pick("윤가을");
        choose("한봄");
        removeChip("한봄");
        expectShown("정여름");
        await pick("한봄");
        choose("정여름");
        removeChip("윤가을");
        expectShown("정여름");
      });

      it("starts the same mother afresh after she was removed", async () => {
        await openPrice();
        await pick("윤가을");
        await pick("한봄");
        await option("바우처 연도 *", `${NEXT}년`);
        await option("서비스 기간 *", "15일");
        await option("지역 *", "남동구 · 농협은행 171777-52-129984");
        edit("손으로 고친 글");

        removeChip("한봄");
        await pick("한봄");

        expect(body().value).toBe(HAN);
        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
        const requests = await send(2);
        expect(summaryOf(requests)).toEqual([request(yoon, YOON), request(han, HAN)]);
      });

      it("drops the year chosen for a recipient with her chip", async () => {
        await openPrice();
        await pick("한봄");
        await option("바우처 연도 *", `${NEXT}년`);

        removeChip("한봄");

        expect(select("바우처 연도 *")).toHaveTextContent(`${NOW}년`);
      });

      it.each([
        ["before", true],
        ["after", false],
      ])("gives a name typed %s the number to the number's chip and leaves the client's text", async (_o, nameFirst) => {
        mockBranchTemplate("{{name}} 산모님 안내");
        mockUseAllClients.mockReturnValue({ data: [clientA], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await pick("박서연");

        if (nameFirst) {
          type("홍길순");
          expect(body().value).toBe("박서연 산모님 안내");
          await addNumber("010-1234-5678", "홍길순");
        } else {
          await addNumber("010-1234-5678");
          type("홍");
          type("홍길순");
        }

        expect(body().value).toBe("홍길순 산모님 안내");
        expect(textLabel()).toBe("메시지 본문 · 홍길순 님");
        const requests = await send(2);
        expect(summaryOf(requests)).toEqual([
          request(clientA, "박서연 산모님 안내"),
          {
            receiver: "010-1234-5678", clientId: undefined, recipientName: "홍길순",
            message: "홍길순 산모님 안내",
          },
        ]);
      });

      it("labels a number chip without a name by its number, and never renames a named one", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        expect(textLabel()).toBe("메시지 본문 · 010-1234-5678");
        type("홍길순");
        await addNumber("010-9999-0000");
        expect(nameBox()).toHaveValue("");

        choose("홍길순");
        type("김하나");

        expect(body().value).toBe("홍길순 산모님 안내");
        await addNumber("010-9999-0011", "김하나");
        expect(body().value).toBe("김하나 산모님 안내");
        choose("010-9999-0000");
        expect(body().value).toBe("{{name}} 산모님 안내");
      });

      it("leaves a number chip its name when the box is used again after another field", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        type("홍길순");
        fireEvent.focus(body());

        type("김하나");

        expect(body().value).toBe("홍길순 산모님 안내");
        expect(textLabel()).toBe("메시지 본문 · 홍길순 님");
        await addNumber("010-9999-0000", "김하나");
        expect(body().value).toBe("김하나 산모님 안내");
      });

      it("takes letters typed only to search out of a number chip's name once a client is picked", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        mockUseAllClients.mockReturnValue({ data: [clientB], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        edit("번호에게 고친 글");

        await pick("이수빈");

        expect(chip("010-1234-5678")).toBeInTheDocument();
        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe("이수빈 산모님 안내");
        choose("010-1234-5678");
        expect(body().value).toBe("번호에게 고친 글");
      });

      it("gives what was typed with no chip to the first chip, under the client's own values", async () => {
        mockBranchTemplate("{{name}}|{{address}}|{{memo}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientB], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });
        fireEvent.change(field("memo"), { target: { value: "메모" } });

        await pick("박서연");
        await pick("이수빈");

        expect(body().value).toBe("이수빈|{{address}}|{{memo}}");
        choose("박서연");
        expect(body().value).toBe("박서연|인천 연수구 송도대로 1|메모");
        removeChip("박서연");
        removeChip("이수빈");
        fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });
        await pick("이수빈");
        expect(body().value).toBe("이수빈|직접 입력한 주소|{{memo}}");
      });

      it("gives a typed number chosen on the price message what was chosen before it", async () => {
        await openPrice();
        await option("바우처 연도 *", `${NEXT}년`);
        await option("바우처 유형 *", "A통합-2형");
        await option("서비스 기간 *", "10일");

        await addNumber("010-1234-5678");

        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(screen.getByText("2,300,000")).toBeInTheDocument();
      });

      it("empties every hand edit on a template change and keeps everyone's values", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        edit("정여름 손글");
        choose("한봄");
        edit("한봄 손글");

        await selectTemplate("인사 메시지");
        await selectTemplate("금액 및 계좌번호");

        expect(body().value).toBe(HAN);
        choose("정여름");
        expect(body().value).toBe(JUNG);
      });

      async function twoWithEdits() {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
      }

      it("keeps an open duplicate confirmation while chips are chosen", async () => {
        mockDuplicateCheck.mockResolvedValue({ data: {
          checkedAt: "2026-11-06T00:00:00.000Z", matchIds: [91], latestSentAt: null, payloadHash: "hash",
        } });
        await twoWithEdits();
        await pressSend();
        const dialog = await screen.findByRole("dialog");
        const checked = duplicateChecks();

        fireEvent.click(document.querySelector<HTMLElement>('[data-slot="recipient-chip-select"]')!);
        await act(async () => {});

        expect(screen.getByRole("dialog")).toBe(dialog);
        mockApiPost.mockImplementation((_url: string, payload: { receiver: string }) =>
          Promise.resolve(validSmsResponse(payload.receiver)));
        fireEvent.click(within(dialog).getByRole("button", { name: "확인 후 발송" }));
        await waitFor(() => expect(sentRequests()).toHaveLength(2));
        expect(sentRequests().map((sent) => sent.idempotencyKey))
          .toEqual(checked.map((sent) => sent.idempotencyKey));
        expect(summaryOf(sentRequests())).toEqual([request(han, HAN), request(jung, JUNG)]);
      });

      it.each([
        ["MESSAGE_SEND_PARTIAL", "PARTIALLY_APPLIED"],
        ["MESSAGE_SEND_UNCONFIRMED", "UNKNOWN"],
      ] as const)("replays the same requests after %s although other chips were chosen", async (code, outcome) => {
        await twoWithEdits();
        mockApiPost.mockResolvedValueOnce(validSmsResponse("010-3131-0000"))
          .mockRejectedValueOnce(smsProblem(code, outcome));
        await pressSend();
        await waitFor(() => expect(sentRequests()).toHaveLength(2));
        const sendButton = screen.getByRole("button", { name: "즉시 발송" });
        await waitFor(() => expect(sendButton).toBeEnabled());
        const first = sentRequests();

        choose("한봄");
        choose("정여름");
        choose("한봄");
        await act(async () => {});

        expect(sendButton).toBeEnabled();
        mockApiPost.mockResolvedValueOnce(validSmsResponse("010-3232-0000"));
        fireEvent.click(sendButton);
        await waitFor(() => expect(sentRequests()).toHaveLength(3));
        expect(sentRequests()[2]).toEqual(first[1]);
      });

      it("locks a changed text after a partial success, whoever is shown", async () => {
        await twoWithEdits();
        mockApiPost.mockResolvedValueOnce(validSmsResponse("010-3131-0000"))
          .mockRejectedValueOnce(smsProblem("MESSAGE_SEND_PARTIAL", "PARTIALLY_APPLIED"));
        await pressSend();
        const sendButton = screen.getByRole("button", { name: "즉시 발송" });
        await waitFor(() => expect(sendButton).toBeEnabled());

        choose("한봄");
        edit("나중에 고친 글");
        choose("정여름");

        expect(sendButton).toBeDisabled();
      });

      it("keeps one free-form text for all, sent once, with chips that cannot be chosen", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");
        await selectTemplate("직접 작성");

        expect(document.querySelectorAll('[data-slot="recipient-chip-select"]')).toHaveLength(0);
        expect(textLabel()).toBe("메시지 본문");
        edit("모두에게 같은 글");
        const [only] = await send(1);

        expect(only).toMatchObject({ receiver: "010-3131-0000,010-3232-0000", message: "모두에게 같은 글" });
        expect(only).not.toHaveProperty("clientId");
      });

      it("returns from the service end notice with each recipient's own text", async () => {
        await openPrice();
        await pick("한봄");
        await pick("정여름");

        await selectTemplate("서비스 종료 안내");
        await act(async () => {});
        expect(screen.queryByText(", 입력 필요")).not.toBeInTheDocument();
        choose("한봄");
        await act(async () => {});
        await selectTemplate("금액 및 계좌번호");

        expect(body().value).toBe(HAN);
        choose("정여름");
        expect(body().value).toBe(JUNG);
      });

      it("gives what was typed before the link client arrived to her chip, under her own name", async () => {
        mockBranchTemplate("{{name}} 산모님 {{memo}}");
        mockRoute.searchParams = new URLSearchParams({ clientId: "31" });
        mockUseAllClients.mockReturnValue({ data: undefined, isLoading: true });
        view = renderPage();
        await selectTemplate("지점 안내");
        type("홍길순");
        fireEvent.change(field("memo"), { target: { value: "메모" } });

        mockUseAllClients.mockReturnValue({ data: [han], isLoading: false });
        answerArrives();

        await waitFor(() => expect(chip("한봄")).toBeInTheDocument());
        expect(body().value).toBe("한봄 산모님 메모");
      });

      it("empties the name box and the name when the number chip being named is removed", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await addNumber("010-1234-5678");
        type("홍길순");

        removeChip("홍길순");

        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe("{{name}} 산모님 안내");
      });

      it("empties the name box when another chip is chosen", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("한봄");
        await addNumber("010-1234-5678");
        type("홍길순");

        choose("한봄");

        expect(nameBox()).toHaveValue("");
        expect(body().value).toBe("한봄 산모님 안내");
      });

      it("gives a typed name to the first new number when an earlier one is already a chip", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("한봄");
        type("홍길순");

        await addNumber("010-3131-0000,010-9999-0000", "홍길순");

        expect(body().value).toBe("홍길순 산모님 안내");
      });

      it("drops a value typed with no chip when the picked client has her own of it", async () => {
        mockBranchTemplate("{{name}}|{{address}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientB], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        fireEvent.change(field("address"), { target: { value: "직접 입력한 주소" } });
        await selectTemplate("서비스 안내");

        await pick("박서연");
        await selectTemplate("지점 안내");

        expect(body().value).toBe("박서연|{{address}}");
      });

      it("gives nothing of a removed chip to the next one while other chips stay", async () => {
        mockBranchTemplate("{{name}}|{{memo}}");
        mockUseAllClients.mockReturnValue({ data: [clientA, clientC], isLoading: false });
        renderPage();
        await selectTemplate("지점 안내");
        await pick("박서연");
        fireEvent.change(field("memo"), { target: { value: "메모" } });
        await pick("최다온");

        removeChip("박서연");
        await pick("박서연");

        expect(body().value).toBe("박서연|{{memo}}");
      });

      const clientD: Client = { ...clientB, id: 10, name: "정하늘", phone: "01055556666" };

      it.each(["a typed number", "a client"])(
        "lets nothing entered on the removed chip of %s reach the next client",
        async (kind) => {
          mockSheetTemplate();
          mockUseAllClients.mockReturnValue({ data: [clientB, clientD], isLoading: false });
          renderPage();
          await selectTemplate("서비스 안내");
          if (kind === "a typed number") {
            await addNumber("010-1234-5678");
            type("홍길순");
          } else {
            await pick("정하늘");
          }
          fireEvent.change(field("address"), { target: { value: "홍길순네 주소" } });
          fireEvent.change(field("memo"), { target: { value: "홍길순 메모" } });

          removeChip(kind === "a typed number" ? "홍길순" : "정하늘");
          await pick("이수빈");

          expect(body().value).toBe(sheetText(B_SHEET));
          const [request] = await send(1);
          expect(request).toMatchObject({ clientId: 8, message: sheetText(B_SHEET) });
        },
      );

      it("lets no type or period chosen on a removed number chip price the next client", async () => {
        await openPrice();
        await addNumber("010-1234-5678");
        await option("바우처 유형 *", "A통합-2형");
        await option("서비스 기간 *", "15일");

        removeChip("010-1234-5678");
        await pick("서겨울");
        await pressSend();

        expect(body().value).not.toContain("2,848,000");
        expect(duplicateChecks()).toHaveLength(0);
        expect(sentRequests()).toHaveLength(0);
        expect(document.getElementById("price-info-type-message")).toHaveTextContent("입력해 주세요");
      });

      it("keeps a changed period and its amounts when the mother is picked again on the service end notice", async () => {
        prepareFor(yoon);
        await openPrice();
        await pick("윤가을");
        await option("서비스 기간 *", "10일");
        const tenDays = `윤가을|A통합2형|10|2,196,000/1,734,000/462,000|${SEOGU}`;
        expect(body().value).toBe(tenDays);

        await selectTemplate("서비스 종료 안내");
        await pick("윤가을");
        await act(async () => {});
        await selectTemplate("금액 및 계좌번호");

        expect(body().value).toBe(tenDays);
        const requests = await send(1);
        expect(summaryOf(requests)).toEqual([request(yoon, tenDays)]);
      });

      it.each(["a tap", "a refused send", "a removal"])(
        "empties the name box when %s shows a number chip without a name",
        async (path) => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await addNumber("010-1234-5678");
          await pick("한봄");
          type("홍");

          if (path === "a tap") choose("010-1234-5678");
          else if (path === "a removal") removeChip("한봄");
          else await pressSend();

          expectShown("010-1234-5678");
          expect(nameBox()).toHaveValue("");
          expect(body().value).toBe("{{name}} 산모님 안내");
          expect(sentRequests()).toHaveLength(0);
        },
      );

      it.each(["a tap", "a removal"])(
        "keeps letters typed for a next recipient when %s shows a chip that has a name",
        async (path) => {
          mockBranchTemplate("{{name}} 산모님 안내");
          renderPage();
          await selectTemplate("지점 안내");
          await addNumber("010-1234-5678");
          type("김하나");
          // Another number takes the box, so the first one keeps its name.
          await addNumber("010-9999-0000");
          await pick("한봄");
          await pick("정여름");
          type("홍");

          if (path === "a tap") choose("김하나");
          else removeChip("정여름");

          expect(nameBox()).toHaveValue("홍");
        },
      );

      it("keeps letters typed for a next recipient when a chip that is not shown is removed", async () => {
        mockBranchTemplate("{{name}} 산모님 안내");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("한봄");
        await addNumber("010-1234-5678");
        await pick("정여름");
        type("홍");

        removeChip("한봄");

        expectShown("정여름");
        expect(nameBox()).toHaveValue("홍");
      });

      // Her record changes while the screen stays open, and she is picked again on the notice.
      async function repickOnNotice(changed: Client, name = changed.name) {
        mockUseAllClients.mockReturnValue({ data: [changed], isLoading: false });
        answerArrives();
        await selectTemplate("서비스 종료 안내");
        await pick(name);
        await act(async () => {});
        await selectTemplate("금액 및 계좌번호");
      }
      const hanNextYear: Client = {
        ...han, startDate: `${NEXT}-03-02T00:00:00.000Z`, endDate: `${NEXT}-03-13T00:00:00.000Z`,
      };

      it("follows a new start year of the record when a mother is picked again, keeping what staff chose", async () => {
        prepareFor(han);
        await openPrice();
        await pick("한봄");
        await option("서비스 기간 *", "15일");
        await option("지역 *", "남동구 · 농협은행 171777-52-129984");

        await repickOnNotice(hanNextYear);

        const text = `한봄|A통합2형|15|3,000,000/2,200,000/800,000|${NAMDONG}`;
        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(body().value).toBe(text);
        const requests = await send(1);
        expect(summaryOf(requests)).toEqual([request(hanNextYear, text)]);
      });

      it("keeps a year chosen by hand when a mother is picked again", async () => {
        prepareFor(han);
        await openPrice();
        await pick("한봄");
        await option("바우처 연도 *", `${NEXT}년`);
        await option("서비스 기간 *", "15일");

        await repickOnNotice(han);

        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        expect(body().value).toBe(`한봄|A통합2형|15|3,000,000/2,200,000/800,000|${SEOGU}`);
      });

      it("takes a new name of the record when a mother is picked again, before her link is prepared", async () => {
        mockApiPost.mockImplementation(() => new Promise(() => {}));
        await openPrice();
        await pick("한봄");

        await repickOnNotice({ ...han, name: "한여울" });

        const text = HAN.replace("한봄", "한여울");
        expect(body().value).toBe(text);
        const requests = await send(1);
        expect(summaryOf(requests)).toEqual([request({ ...han, name: "한여울" }, text)]);
      });

      const slot = (id: string) => document.getElementById(`${id}-message`);
      const expectReasonAt = (id: string) => {
        for (const other of ["price-info-type", "price-info-duration", "price-info-bank-account", "price-info-year"]) {
          if (other === id) expect(slot(other)).not.toBeEmptyDOMElement();
          else expect(slot(other)).toBeEmptyDOMElement();
        }
      };

      it.each(["has no rows", "failed", "is still loading"])(
        "puts the reason and the focus on the year when the table of a recipient who is not shown %s",
        async (state) => {
          loadedYears = [NOW];
          if (state === "is still loading") loadingYears = [NEXT];
          if (state === "failed") {
            const answer = mockUseVoucherPriceInfos.getMockImplementation()!;
            mockUseVoucherPriceInfos.mockImplementation((type: string, year: number) => (
              year === NEXT && !loadedYears.includes(NEXT)
                ? { data: undefined, isLoading: false }
                : answer(type, year)
            ));
          }
          await openPrice();
          await pick("정여름");
          await pick("한봄");

          await pressSend();

          expect(duplicateChecks()).toHaveLength(0);
          expect(sentRequests()).toHaveLength(0);
          expectShown("정여름");
          expect(select("바우처 연도 *")).toHaveFocus();
          expect(slot("price-info-year")).toHaveTextContent("연도를 확인해 주세요");
          expectReasonAt("price-info-year");

          loadedYears = [NOW, NEXT];
          loadingYears = [];
          answerArrives();
          expect(slot("price-info-year")).toBeEmptyDOMElement();
          const requests = await send(2);
          expect(summaryOf(requests)).toEqual([request(jung, JUNG), request(han, HAN)]);
        },
      );

      it("asks for the account above the year when both are missing", async () => {
        loadedYears = [NOW];
        mockUseAllClients.mockReturnValue({ data: [{ ...jung, areaId: null }], isLoading: false });
        await openPrice();
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(select("지역 *")).toHaveFocus();
        expectReasonAt("price-info-bank-account");
      });

      it("keeps the reason at the period when the table has rows but none for her period", async () => {
        mockUseAllClients.mockReturnValue({ data: [{ ...jung, duration: 20 }], isLoading: false });
        await openPrice();
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(select("서비스 기간 *")).toHaveFocus();
        expectReasonAt("price-info-duration");
      });

      it("keeps the reason at the amount field on a template that is not the price message", async () => {
        mockBranchTemplate("{{name}}|{{type}}|{{duration}}|{{fullPrice}}");
        renderPage();
        await selectTemplate("지점 안내");
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(field("fullPrice")).toHaveFocus();
        expect(slot("template-variable-fullPrice")).toHaveTextContent("입력해 주세요");
      });

      it.each([
        ["duration", "voucher type", { type: null }],
        ["year", "period", { duration: null }],
      ])("puts the reason at the %s when there is no table and her %s is empty", async (slotName, _label, over) => {
        const base = mockUseSystemTemplate.getMockImplementation()!;
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: "{{name}}|{{fullPrice}}", requiredVariables: [], customVariables: [],
              updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
        loadedYears = [];
        mockUseAllClients.mockReturnValue({ data: [{ ...jung, ...over }], isLoading: false });
        await openPrice();
        await pick("정여름");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expectReasonAt(`price-info-${slotName}`);
      });

      it("names the year while a year chosen by hand has no table, and the period once it has one", async () => {
        loadedYears = [NOW];
        mockUseAllClients.mockReturnValue({
          data: [{ ...jung, startDate: han.startDate, endDate: han.endDate }], isLoading: false,
        });
        await openPrice();
        await pick("정여름");
        await option("바우처 연도 *", `${NEXT}년`);

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(select("서비스 기간 *")).toBeDisabled();
        expect(select("바우처 연도 *")).toHaveFocus();
        expect(slot("price-info-year")).toHaveTextContent("연도를 확인해 주세요");
        expectReasonAt("price-info-year");

        await option("바우처 연도 *", `${NOW}년`);

        expect(select("서비스 기간 *")).toBeEnabled();
        expect(slot("price-info-duration")).toHaveTextContent("입력해 주세요");
        expectReasonAt("price-info-duration");
        await pressSend();
        expect(select("서비스 기간 *")).toHaveFocus();
        expect(sentRequests()).toHaveLength(0);
      });

      // The server lists the price message's variables in this order.
      const serverOrderPriceTemplate = (extra: string[] = []) => {
        const base = mockUseSystemTemplate.getMockImplementation()!;
        const keys = ["name", "weeks", "duration", "type", "fullPrice", "grant", "actualPrice", "accNum"];
        const toVariable = (variable: string) => ({ key: variable, label: variable, type: "string", required: true });
        mockUseSystemTemplate.mockImplementation((key: string) => key === "PRICE_INFO"
          ? {
            data: {
              id: "system-price-info", templateKey: "PRICE_INFO", name: "금액 및 계좌번호", description: "",
              content: [CONTENT, ...extra.map((variable) => `{{${variable}}}`)].join("|"),
              requiredVariables: keys.map(toVariable),
              customVariables: extra.map(toVariable), updatedAt: "2026-06-04T00:00:00.000Z",
            },
          }
          : base(key));
      };

      it.each([
        ["the voucher type", [], () => select("바우처 유형 *"), "price-info-type-message"],
        ["a field above the voucher type", ["memo"], () => field("memo"), "template-variable-memo-message"],
      ])("puts the reason and the focus on %s when it is the first empty field on screen", async (
        _label, extra, target, messageId,
      ) => {
        serverOrderPriceTemplate(extra);
        await openPrice();
        await pick("서겨울");

        await pressSend();

        expect(sentRequests()).toHaveLength(0);
        expect(target()).toHaveFocus();
        expect(document.getElementById(messageId)).toHaveTextContent("입력해 주세요");
        expect(document.getElementById("price-info-duration-message")).toBeEmptyDOMElement();
      });

      const prepareFor = (client: Client) => mockApiPost.mockImplementation((url: string) => Promise.resolve(
        url === "/receipt-links/prepare"
          ? { data: {
            clientId: client.id, clientName: client.name, recipientPhone: client.phone,
            documentId: `doc-${client.id}`, receiptUrl: `https://m.admin.babyjamjam.com/receipt/r-${client.id}`,
            expiresAt: "2026-09-24T00:00:00.000Z",
          } }
          : validSmsResponse(),
      ));

      it.each(["another was removed", "the service end notice was opened for her"])(
        "prices the recipient who stays by her own service year after %s",
        async (path) => {
          await openPrice();
          await pick("정여름");
          await pick("한봄");
          removeChip("한봄");
          if (path !== "another was removed") {
            prepareFor(jung);
            await selectTemplate("서비스 종료 안내");
            await waitFor(() => expect(body().value).toContain("receipt/r-32"));
            await selectTemplate("금액 및 계좌번호");
          }

          expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
          expect(body().value).toBe(JUNG);
          await option("서비스 기간 *", "10일");
          const [sent] = await send(1);

          expect(summaryOf([sent!])).toEqual([request(
            jung, `정여름|B가1형|10|4,300,000/3,200,000/1,100,000|${NAMDONG}`,
          )]);
        },
      );

      it("prices the client of the link by her own service year after another was removed", async () => {
        mockRoute.searchParams = new URLSearchParams({ clientId: "32", template: "PRICE_INFO" });
        renderPage();
        await waitFor(() => expect(chip("정여름")).toBeInTheDocument());
        await pick("한봄");
        removeChip("한봄");

        expect(select("바우처 연도 *")).toHaveTextContent(`${NEXT}년`);
        await option("바우처 유형 *", "B가-1형");
        await option("서비스 기간 *", "15일");
        await option("지역 *", "남동구 · 농협은행 171777-52-129984");
        const [sent] = await send(1);

        expect(summaryOf([sent!])).toEqual([request(jung, JUNG)]);
      });

      it("takes all three stored amounts of a client, whatever the template uses", async () => {
        mockUseBranchTemplates.mockReturnValue([
          { id: "t1", name: "지점 안내", content: "{{name}} {{fullPrice}}" },
          { id: "t2", name: "지점 정산", content: "{{name}} {{fullPrice}}/{{grant}}/{{actualPrice}}" },
        ]);
        renderPage();
        await selectTemplate("지점 안내");
        await pick("윤가을");

        await selectTemplate("금액 및 계좌번호");
        expect(body().value).toContain("|2,000,000/1,500,000/500,000|");
        await selectTemplate("지점 정산");
        const requests = await send(1);

        expect(summaryOf(requests)).toEqual([request(yoon, "윤가을 2,000,000/1,500,000/500,000")]);
      });
    });
  });
});
