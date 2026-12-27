import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { api } from "@/lib/api/client";
import { ParsedVoucherPriceItem } from "@/hooks/useVoucherPriceImageParsing";
import { VoucherPriceUploadForm } from "./VoucherPriceUploadForm";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), post: jest.fn() } }));
jest.mock("./ImageDropzone", () => ({
  ImageDropzone: ({ onFileSelect }: { onFileSelect: (file: File) => void }) => (
    <button type="button" onClick={() => onFileSelect(new File(["x"], "table.png", { type: "image/png" }))}>
      이미지 선택
    </button>
  ),
}));

const BLOCKED_TEXT =
  "읽지 못했거나 올바르지 않은 값이 있는 행이 있어요. 해당 행을 수정하거나 이미지를 다시 올려 주세요";
const WARNING_TEXT = "경고가 있지만 업데이트를 진행할 수 있습니다";
const MISMATCH_TOOLTIP = "가격 계산 불일치: 서비스가격 ≠ 정부지원금 + 본인부담금";
const ACCEPTED_AMOUNT = /^(\d+|\d{1,3}(,\d{3})+)$/;
const AMOUNT_FIELDS = ["fullPrice", "grant", "actualPrice"] as const;
const AMOUNT_CELL = { fullPrice: 2, grant: 3, actualPrice: 4 } as const;
const AMOUNT_LABEL = { fullPrice: "서비스가격", grant: "정부지원금", actualPrice: "본인부담금" } as const;

function row(overrides: Partial<ParsedVoucherPriceItem> = {}): ParsedVoucherPriceItem {
  return {
    type: "A가1형",
    duration: 10,
    fullPrice: "1500000",
    grant: "1000000",
    actualPrice: "500000",
    ...overrides,
  };
}

type Parsed = { parsedData: ParsedVoucherPriceItem[]; warnings?: string[] };

const post = jest.mocked(api.post);
let parsedQueue: Parsed[] = [];
let bulkUpdate: () => Promise<unknown>;

const bulkCalls = () => post.mock.calls.filter(([url]) => url === "/voucher-price-infos/bulk-update");

beforeAll(() => {
  // Radix tooltip positioning needs it and jsdom has none.
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  parsedQueue = [];
  bulkUpdate = () => Promise.resolve({ data: { updated: [1], created: [], errors: [] } });
  post.mockReset();
  post.mockImplementation((url: string) => {
    if (url === "/voucher-price-infos/bulk-update") return bulkUpdate() as ReturnType<typeof api.post>;
    const next = parsedQueue.shift();
    return Promise.resolve({
      data: { parsedData: next?.parsedData, warnings: next?.warnings ?? [], hasValidationWarnings: false },
    }) as ReturnType<typeof api.post>;
  });
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function parseImage() {
  fireEvent.click(screen.getByRole("button", { name: "이미지 선택" }));
  await waitFor(() => expect(cardList()).not.toBeNull());
}

async function openPreview(...results: Parsed[]) {
  parsedQueue = results;
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <VoucherPriceUploadForm />
    </QueryClientProvider>,
  );
  await parseImage();
}

const cardList = () => document.querySelector<HTMLElement>('[data-component$="_parsed-data_list"]');
const tableRow = (number: number) => within(cardList()!).getAllByRole("listitem")[number - 1]!;
// A card's cells in reading order: type, duration, then the three amounts.
const cellText = (number: number, cell: number) =>
  tableRow(number).querySelectorAll('[data-slot="type"], [data-slot="duration"], dd')[cell]!.textContent;
const amountCells = (number: number) => AMOUNT_FIELDS.map((field) => cellText(number, AMOUNT_CELL[field]));
const updateButton = () => screen.getByRole("button", { name: /년 요금표 업데이트$/ });
const input = (field: keyof typeof AMOUNT_LABEL) => screen.getByLabelText(AMOUNT_LABEL[field]);
const type = (field: keyof typeof AMOUNT_LABEL, value: string) =>
  fireEvent.change(input(field), { target: { value } });
const listedWarnings = () =>
  screen.queryAllByRole("listitem").filter((item) => !cardList()?.contains(item)).map((item) => item.textContent);

async function openEditor(number: number) {
  fireEvent.click(within(tableRow(number)).getByRole("button"));
  // The desktop modal fills its fields in a microtask.
  await act(async () => {});
}

async function save() {
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await act(async () => {});
}

async function sendUpdate() {
  fireEvent.click(updateButton());
  await screen.findByText("업데이트 완료!");
  const [, body] = bulkCalls()[0]!;
  return (body as { items: ParsedVoucherPriceItem[] }).items;
}

async function tooltipOf(number: number) {
  const icon = tableRow(number).querySelector('[data-slot="status"]')!;
  fireEvent.focus(icon);
  return (await screen.findByRole("tooltip")).textContent;
}

function expectBlocked(number: number) {
  expect(tableRow(number)).toHaveClass("bg-warning/10");
  expect(tableRow(number).querySelector(".text-warning")).not.toBeNull();
  expect(tableRow(number).querySelector(".text-success")).toBeNull();
  expect(screen.getByText(BLOCKED_TEXT)).toBeInTheDocument();
  expect(screen.queryByText(WARNING_TEXT)).not.toBeInTheDocument();
  expect(screen.queryByText("검증 통과")).not.toBeInTheDocument();
  expect(screen.queryByText("0개 경고")).not.toBeInTheDocument();
  expect(updateButton()).toBeDisabled();
}

function expectNotBlocked(number: number) {
  expect(screen.queryByText(BLOCKED_TEXT)).not.toBeInTheDocument();
  expect(updateButton()).toBeEnabled();
  expect(tableRow(number)).toBeInTheDocument();
}

describe("VoucherPriceUploadForm rows that cannot be sent", () => {
  it.each(
    AMOUNT_FIELDS.flatMap((field) =>
      ["-", "", "null", "1500000.5", "1500천"].map((value) => [field, value] as const),
    ),
  )("blocks a row whose %s is %j and shows the value as parsed", async (field, value) => {
    await openPreview({ parsedData: [row({ [field]: value })] });

    expectBlocked(1);
    expect(cellText(1, AMOUNT_CELL[field])).toBe(value);
    expect(screen.getByText("1개 경고")).toBeInTheDocument();
    expect(listedWarnings()).toEqual([]);
  });

  it("explains a blocked row in its icon tooltip instead of the sum mismatch", async () => {
    await openPreview({ parsedData: [row({ grant: "-" })] });

    const tooltip = await tooltipOf(1);
    expect(tooltip).toContain(BLOCKED_TEXT);
    expect(tooltip).not.toContain(MISMATCH_TOOLTIP);
  });

  it("counts listed warnings plus the blocked rows that have none, telling row 1 from row 10", async () => {
    const rows = Array.from({ length: 10 }, () => row());
    rows[0] = row({ grant: "-" });
    rows[1] = row({ grant: "-" });
    await openPreview({
      parsedData: rows,
      warnings: ["행 10: type 형식이 예상과 다릅니다 (A가1형).", "행 2 (A가1형, 10일): 가격 계산 불일치"],
    });

    expect(screen.getByText("3개 경고")).toBeInTheDocument();
    expect(screen.getByText("검증 경고 (2건)")).toBeInTheDocument();
    expect(listedWarnings()).toHaveLength(2);
  });

  it("unblocks a row once staff type the amount and sends only accepted values", async () => {
    await openPreview({ parsedData: [row({ grant: "-" })] });
    expectBlocked(1);

    await openEditor(1);
    await waitFor(() => expect(input("grant")).toHaveValue("0"));
    type("grant", "1000000");
    await save();

    expectNotBlocked(1);
    expect(screen.getByText("검증 통과")).toBeInTheDocument();
    const items = await sendUpdate();
    expect(items).toEqual([row()]);
    for (const item of items) {
      for (const field of AMOUNT_FIELDS) expect(item[field]).toMatch(ACCEPTED_AMOUNT);
    }
  });

  it("never turns an unreadable amount into a truncated number when saved untouched", async () => {
    await openPreview({ parsedData: [row({ fullPrice: "1500천", grant: "1000천", actualPrice: "500천" })] });
    expect(amountCells(1)).toEqual(["1500천", "1000천", "500천"]);

    await openEditor(1);
    await waitFor(() => expect(input("fullPrice")).toHaveValue("0"));
    expect(input("grant")).toHaveValue("0");
    expect(input("actualPrice")).toHaveValue("0");
    await save();

    expectBlocked(1);
    expect(amountCells(1)).toEqual(["0원", "0원", "0원"]);
    expect(bulkCalls()).toHaveLength(0);
  });

  it("keeps the parsed text when the editor is closed without saving", async () => {
    await openPreview({ parsedData: [row({ grant: "1000천" })] });

    await openEditor(1);
    await waitFor(() => expect(input("grant")).toHaveValue("0"));
    fireEvent.click(screen.getByRole("button", { name: "취소" }));

    expect(cellText(1, AMOUNT_CELL.grant)).toBe("1000천");
    expectBlocked(1);
  });

  it("keeps what staff are typing when an earlier update fails behind the open editor", async () => {
    let fail!: (reason: Error) => void;
    bulkUpdate = () => new Promise((_resolve, reject) => { fail = reject; });
    await openPreview({ parsedData: [row()] }, { parsedData: [row({ grant: "-" })] });
    fireEvent.click(updateButton());
    await screen.findByRole("button", { name: "업데이트 중" });
    fireEvent.click(screen.getByRole("button", { name: "다른 이미지 업로드" }));
    await parseImage();

    await openEditor(1);
    await waitFor(() => expect(input("grant")).toHaveValue("0"));
    type("grant", "1000000");
    await act(async () => { fail(new Error("refused")); });
    await screen.findByText(/^업데이트 실패/, { ignore: "script" });

    expect(input("grant")).toHaveValue("1000000");
  });

  it("blocks a row whose three amounts are all 0", async () => {
    await openPreview({ parsedData: [row({ fullPrice: "0", grant: "0", actualPrice: "0" })] });

    expectBlocked(1);
  });

  it("blocks a row after staff clear all three amounts", async () => {
    await openPreview({ parsedData: [row()] });
    expectNotBlocked(1);

    await openEditor(1);
    await waitFor(() => expect(input("fullPrice")).toHaveValue("1500000"));
    for (const field of AMOUNT_FIELDS) type(field, "");
    await save();

    expectBlocked(1);
  });

  it("does not block a row with a copayment of 0", async () => {
    await openPreview({ parsedData: [row({ fullPrice: "1,500,000", grant: "1500000", actualPrice: "0" })] });

    expectNotBlocked(1);
    expect(screen.getByText("검증 통과")).toBeInTheDocument();
    expect(amountCells(1)).toEqual(["1,500,000원", "1,500,000원", "0원"]);
  });

  it.each([
    ["duration null", { duration: null as unknown as number }],
    ["duration 0", { duration: 0 }],
    ["duration 1.5", { duration: 1.5 }],
    ["an empty type", { type: "" }],
    ["a type of spaces", { type: "   " }],
  ])("blocks a row with %s", async (_name, overrides) => {
    await openPreview({ parsedData: [row(overrides)] });

    expectBlocked(1);
  });

  it("keeps the other warnings when staff edit row 1", async () => {
    const rows = Array.from({ length: 10 }, () => row());
    rows[0] = row({ type: "Z1", fullPrice: "0", grant: "-5", actualPrice: "-5" });
    rows[9] = row({ fullPrice: "0", grant: "1", actualPrice: "1" });
    const rowOne = [
      "행 1 (Z1, 10일): 가격 계산 불일치 - 서비스가격(0) ≠ 정부지원금(-5) + 본인부담금(-5) = -10",
      "행 1 (Z1): 서비스가격이 0 이하입니다 (0)",
      "행 1 (Z1): 정부지원금이 음수입니다 (-5)",
      "행 1 (Z1): 본인부담금이 음수입니다 (-5)",
    ];
    const rowOneKept = [
      "행 1 (Z1): 서비스 기간이 유효하지 않습니다 (10일)",
      "행 1: type 형식이 예상과 다릅니다 (Z1). 예상 형식: A통합1형, B가2형 등",
    ];
    const rowTen = [
      "행 10 (A가1형, 10일): 가격 계산 불일치 - 서비스가격(0) ≠ 정부지원금(1) + 본인부담금(1) = 2",
      "행 10 (A가1형): 서비스가격이 0 이하입니다 (0)",
    ];
    await openPreview({ parsedData: rows, warnings: [...rowOne, ...rowOneKept, ...rowTen] });

    await openEditor(1);
    await waitFor(() => expect(input("fullPrice")).toHaveValue("0"));
    type("fullPrice", "1500000");
    type("grant", "1000000");
    type("actualPrice", "400000");
    await save();

    expect(listedWarnings()).toEqual([...rowOneKept, ...rowTen, "행 1 (Z1, 10일): 가격 계산 불일치"]);

    await openEditor(1);
    await waitFor(() => expect(input("actualPrice")).toHaveValue("400000"));
    type("actualPrice", "500000");
    await save();

    expect(listedWarnings()).toEqual([...rowOneKept, ...rowTen]);
  });

  it.each([null, undefined, Number.NaN])(
    "leaves the duration out of the mismatch line it builds when the row's duration is %s",
    async (duration) => {
      const durationLine = "행 1 (A가1형): 서비스 기간이 유효하지 않습니다";
      await openPreview({
        parsedData: [row({ duration: duration as unknown as number, actualPrice: "300000" })],
        warnings: [
          "행 1 (A가1형): 가격 계산 불일치 - 서비스가격(1,500,000) ≠ 정부지원금(1,000,000) + 본인부담금(300,000) = 1,300,000",
          durationLine,
        ],
      });

      await openEditor(1);
      await waitFor(() => expect(input("actualPrice")).toHaveValue("300000"));
      type("actualPrice", "400000");
      await save();

      expect(listedWarnings()).toEqual([durationLine, "행 1 (A가1형): 가격 계산 불일치"]);
      expectBlocked(1);
    },
  );

  it("keeps the duration in the mismatch line it builds when the row's duration is readable", async () => {
    await openPreview({
      parsedData: [row({ actualPrice: "300000" })],
      warnings: [
        "행 1 (A가1형, 10일): 가격 계산 불일치 - 서비스가격(1,500,000) ≠ 정부지원금(1,000,000) + 본인부담금(300,000) = 1,300,000",
      ],
    });

    await openEditor(1);
    await waitFor(() => expect(input("actualPrice")).toHaveValue("300000"));
    type("actualPrice", "400000");
    await save();

    expect(listedWarnings()).toEqual(["행 1 (A가1형, 10일): 가격 계산 불일치"]);
  });

  it("still allows an update when a row only has a sum mismatch", async () => {
    await openPreview({
      parsedData: [row({ actualPrice: "400000" })],
      warnings: ["행 1 (A가1형, 10일): 가격 계산 불일치"],
    });

    expect(screen.getByText(WARNING_TEXT)).toBeInTheDocument();
    expect(screen.getByText("1개 경고")).toBeInTheDocument();
    expectNotBlocked(1);
    expect(await tooltipOf(1)).toContain(MISMATCH_TOOLTIP);
  });

  it("does not show an earlier update failure on the next preview", async () => {
    bulkUpdate = () => Promise.reject(new Error("refused"));
    await openPreview({ parsedData: [row()] }, { parsedData: [row()] });
    fireEvent.click(updateButton());
    expect(await screen.findByText(/^업데이트 실패/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "다른 이미지 업로드" }));
    await parseImage();

    expect(screen.queryByText(/^업데이트 실패/)).not.toBeInTheDocument();
  });

  it("keeps the update button disabled on the next preview while an update is running", async () => {
    bulkUpdate = () => new Promise(() => {});
    await openPreview({ parsedData: [row()] }, { parsedData: [row()] });
    fireEvent.click(updateButton());
    await screen.findByRole("button", { name: "업데이트 중" });

    fireEvent.click(screen.getByRole("button", { name: "다른 이미지 업로드" }));
    await parseImage();

    expect(screen.getByRole("button", { name: "업데이트 중" })).toBeDisabled();
    expect(bulkCalls()).toHaveLength(1);
  });
});
