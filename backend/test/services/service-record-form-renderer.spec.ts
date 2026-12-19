import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import type { SKRSContext2D } from "@napi-rs/canvas";

import {
    buildServiceRecordFormPages,
    type ServiceRecordFormDay,
    type ServiceRecordFormPage,
    type ServiceRecordFormSource,
} from "../../application/services/service-record-form-pages";
import {
    SERVICE_RECORD_FORM_BOXES as boxes,
    type ServiceRecordFormArea,
    type ServiceRecordFormBox,
} from "../../infrastructure/pdf/service-record-form-map";
import * as formRenderer from "../../infrastructure/pdf/service-record-form-renderer";
import {
    decodeSignaturePng,
    ServiceRecordFormPageOutOfRangeError,
    ServiceRecordFormRenderer,
    ServiceRecordFormUnavailableError,
} from "../../infrastructure/pdf/service-record-form-renderer";

const canvas = jest.requireActual<typeof import("@napi-rs/canvas")>("@napi-rs/canvas");
// Pixel oracles independently decode the pinned template and renderer-generated PNGs, never stored data.
const readTrustedPng = canvas.loadImage;
const WIDTH = 1654;
const HEIGHT = 2341;
const S = 1654 / 595;
const TEMPLATE = join(__dirname, "../../infrastructure/pdf/templates/service-record-form.png");
const SOURCE_PDF = join(__dirname, "../../infrastructure/pdf/templates/service-record-form-05.pdf");
const FONT = join(__dirname, "../../infrastructure/pdf/fonts/NanumMyeongjo.ttf");
const PNG_BYTES = readFileSync(TEMPLATE);
const TEMPLATE_HASH = "0ce35a0416ba2c70dcc84f1b821c9fb04ed47162528a32d3279bcea42b8a2ac2";

const HEADER = {
    momName: "김산모",
    momBirth: "900101",
    babyName: "이새봄",
    babyBirth: "2026-07-01",
    deliveryType: "자연분만",
    babyWeight: "3.15",
};
const NO_HEADER = { momName: null, momBirth: null, babyName: null, babyBirth: null, deliveryType: null, babyWeight: null };
function day(index: number, overrides: Partial<ServiceRecordFormDay> = {}): ServiceRecordFormDay {
    return {
        caseSessionIndex: index,
        scheduleId: null,
        employeeId: 1,
        employeeNameSnapshot: "김제공",
        serviceDate: new Date("2026-07-09T00:00:00Z"),
        etcService: null,
        notes: null,
        answers: {},
        paymentConfirmed: false,
        clientSignature: null,
        ...overrides,
    };
}

function source(days: ServiceRecordFormDay[], options: Partial<ServiceRecordFormSource> = {}): ServiceRecordFormSource {
    return { days, assignments: [], header: HEADER, providerName: "새봄점", ...options };
}

function build(days: ServiceRecordFormDay[], options?: Partial<ServiceRecordFormSource>) {
    return buildServiceRecordFormPages(source(days, options));
}

type Pixels = Uint32Array;
type TextCall = [text: string, x: number, y: number, font: string];

async function pixels(png: Buffer, continuation = false): Promise<Pixels> {
    const image = await readTrustedPng(png);
    if (image.width !== WIDTH || image.height !== HEIGHT) throw new Error("Unexpected test raster dimensions");
    const ctx = canvas.createCanvas(WIDTH, HEIGHT).getContext("2d", { alpha: false });
    ctx.drawImage(image, 0, 0);
    if (continuation) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, WIDTH, Math.round(150 * S));
    }
    const rgba = ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
    return new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength / 4);
}

const renderer = new ServiceRecordFormRenderer();
let blank: Pixels;
let continuationBlank: Pixels;
let loadSpy: jest.SpiedFunction<typeof canvas.loadImage>;
let imageSpy: jest.SpiedClass<typeof canvas.Image>;

beforeAll(async () => {
    expect(createHash("sha256").update(PNG_BYTES).digest("hex")).toBe(TEMPLATE_HASH);
    blank = await pixels(PNG_BYTES);
    continuationBlank = await pixels(PNG_BYTES, true);
    loadSpy = jest.spyOn(canvas, "loadImage");
    imageSpy = jest.spyOn(canvas, "Image");
    await renderer.render(build([]), 1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
});

afterEach(() => {
    for (const [input] of loadSpy.mock.calls) {
        expect(Buffer.isBuffer(input) && input.equals(PNG_BYTES)).toBe(true);
    }
    // Renderer uses loadImage for the pinned file, not the exported Image constructor directly.
    expect(imageSpy).not.toHaveBeenCalled();
});

afterAll(() => {
    loadSpy.mockRestore();
    imageSpy.mockRestore();
});

async function capture(
    pages: ServiceRecordFormPage[], page = 1, subject = renderer, draw = (_index: number) => true,
) {
    const ctx = canvas.createCanvas(1, 1).getContext("2d");
    const prototype = Object.getPrototypeOf(ctx) as SKRSContext2D;
    const original = prototype.fillText;
    const calls: TextCall[] = [];
    const fillText = jest.spyOn(prototype, "fillText").mockImplementation(function (this: SKRSContext2D, text, x, y, maxWidth) {
        calls.push([text, x, y, this.font]);
        if (draw(calls.length - 1)) original.call(this, text, x, y, maxWidth);
    });
    try {
        const result = await subject.render(pages, page);
        return { ...result, calls };
    } finally {
        fillText.mockRestore();
    }
}

function inside(x: number, y: number, [left, top, right, bottom]: ServiceRecordFormBox): boolean {
    return x >= left && x < right && y >= top && y < bottom;
}

function boxFor(id: string): ServiceRecordFormBox {
    const entry = boxes.get(id);
    if (!entry) throw new Error(`No declared box for ${id}`);
    return entry.box;
}

function textAt(calls: TextCall[], id: string): string[] {
    const box = boxFor(id);
    return calls.filter(([, x, y]) => inside(x, y, box)).map(([text]) => text);
}

function differs(before: Pixels, after: Pixels, [left, top, right, bottom]: ServiceRecordFormBox): boolean {
    for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
            const offset = y * WIDTH + x;
            if (before[offset] !== after[offset]) return true;
        }
    }
    return false;
}

function violations(
    before: Pixels,
    rendered: Pixels,
    declared: ReadonlyMap<string, ServiceRecordFormArea>,
    valuedIds: ReadonlySet<string>,
) {
    let outside = 0;
    const missing: string[] = [];
    const unexpected: string[] = [];
    const union = new Uint8Array(WIDTH * HEIGHT);
    for (const [id, { box }] of declared) {
        const [left, top, right, bottom] = box;
        for (let y = top; y < bottom; y++) union.fill(1, y * WIDTH + left, y * WIDTH + right);
        const changed = differs(before, rendered, box);
        if (valuedIds.has(id) && !changed) missing.push(id);
        if (!valuedIds.has(id) && changed) unexpected.push(id);
    }
    for (let i = 0; i < rendered.length; i++) {
        if (rendered[i] !== before[i] && !union[i]) outside++;
    }
    return { outside, missing, unexpected };
}

function identityIssues(calls: TextCall[], expected: ReadonlyMap<string, string>) {
    const wrong = [...expected].filter(([id, value]) => textAt(calls, id).join("") !== value).map(([id]) => id);
    const outside = calls.filter(([, x, y]) => ![...boxes.values()].some(({ box }) => inside(x, y, box)));
    return { wrong, outside };
}

const identityDays = [
    { md: "01-11", meal: 3, snack: 2, temp: 36.1, check: ["열상"], id: "회음절개부위 열상" },
    { md: "02-12", meal: 4, snack: 7, temp: 36.2, check: ["혈종"], id: "회음절개부위 혈종" },
    { md: "03-13", meal: 5, snack: 8, temp: 36.3, check: ["불편감"], id: "회음절개부위 불편감" },
    { md: "04-14", meal: 6, snack: 9, temp: 36.4, check: ["이상없음"], id: "회음절개부위 이상없음" },
    { md: "05-15", meal: 11, snack: 21, temp: 36.5, check: ["열상", "혈종"], id: "회음절개부위 열상|회음절개부위 혈종" },
    { md: "06-16", meal: 12, snack: 22, temp: 36.6, check: ["열상", "불편감"], id: "회음절개부위 열상|회음절개부위 불편감" },
    { md: "07-17", meal: 13, snack: 23, temp: 36.7, check: ["열상", "이상없음"], id: "회음절개부위 열상|회음절개부위 이상없음" },
    { md: "08-18", meal: 14, snack: 24, temp: 36.8, check: ["혈종", "불편감"], id: "회음절개부위 혈종|회음절개부위 불편감" },
    { md: "09-19", meal: 15, snack: 25, temp: 36.9, check: ["혈종", "이상없음"], id: "회음절개부위 혈종|회음절개부위 이상없음" },
    { md: "10-20", meal: 16, snack: 26, temp: 37.1, check: ["불편감", "이상없음"], id: "회음절개부위 불편감|회음절개부위 이상없음" },
];

function placementFixture() {
    const pages = build(identityDays.map(({ md, meal, snack, temp, check }, i) => day(i + 1, {
        serviceDate: new Date(`2026-${md}T00:00:00Z`),
        answers: {
            meals_meal: meal, meals_snack: snack, temperature_temp: temp, perineum: check,
            breastFeeding_count: 31 + i, formulaFeeding_count: 41 + i, formulaFeeding_ml: 51 + i,
            stool_color: `색${i + 1}`,
        },
        etcService: `서비스${i + 1}`,
        notes: `특이${i + 1}`,
        paymentConfirmed: i % 2 === 0,
    })));
    const expected = [0, 1].map((pageIndex) => {
        const texts = new Map<string, string>();
        const marks: string[] = [];
        if (pageIndex === 0) {
            texts.set("제공기관 이름", "새봄점");
            texts.set("제공인력 이름", "김제공");
            texts.set("산모 이름", "김산모");
            texts.set("산모 생년월일", "1990-01-01");
            texts.set("신생아 이름", "이새봄");
            texts.set("신생아 출생일자", "2026-07-01");
            texts.set("신생아 몸무게", "3.15");
            marks.push("자연분만");
        }
        identityDays.slice(pageIndex * 5, pageIndex * 5 + 5).forEach(({ md, meal, snack, temp, id }, col) => {
            const i = pageIndex * 5 + col;
            const slot = col + 1;
            const values = {
                월: md.slice(0, 2), 일: md.slice(3), 식사: meal, 간식: snack, 체온: temp,
                모유수유횟수: 31 + i, 분유수유횟수: 41 + i, 분유수유ml: 51 + i,
                색깔: `색${i + 1}`, 기타서비스: `서비스${i + 1}`, 특이사항: `특이${i + 1}`,
            };
            Object.entries(values).forEach(([id, value]) => texts.set(`${id} ${slot}`, String(value)));
            marks.push(...id.split("|").map((id) => `${id} ${slot}`));
            if (i % 2 === 0) marks.push(`결제 확인 ${slot}`);
        });
        return { texts, valuedIds: new Set([...texts.keys(), ...marks]) };
    });
    return { pages, expected };
}

function swapped(first: string, second: string): ReadonlyMap<string, ServiceRecordFormArea> {
    const variant = new Map(boxes);
    variant.set(first, boxes.get(second)!);
    variant.set(second, boxes.get(first)!);
    return variant;
}

it("draws exactly the expected named boxes on the header and continuation pages", async () => {
    const { pages, expected } = placementFixture();
    for (const page of [1, 2]) {
        const result = await capture(pages, page);
        const want = expected[page - 1]!;
        expect(result.pageCount).toBe(2);
        expect(identityIssues(result.calls, want.texts)).toEqual({ wrong: [], outside: [] });
        expect(violations(page === 1 ? blank : continuationBlank, await pixels(result.png), boxes, want.valuedIds))
            .toEqual({ outside: 0, missing: [], unexpected: [] });
    }
});

it("the placement oracle names a shifted temperature and swapped delivery boxes", async () => {
    const { pages, expected: [expected] } = placementFixture();
    const temperature = boxes.get("체온 1")!;
    const [l, t, r, b] = temperature.box;
    const shifted = new Map(boxes).set("체온 1", { ...temperature, box: [l + 40, t, r + 40, b] });
    const shiftedResult = await capture(pages, 1, new ServiceRecordFormRenderer({ boxes: shifted }));
    expect(violations(blank, await pixels(shiftedResult.png), boxes, expected!.valuedIds).missing).toContain("체온 1");

    const wrong = await capture(pages, 1, new ServiceRecordFormRenderer({ boxes: swapped("자연분만", "제왕절개") }));
    const issues = violations(blank, await pixels(wrong.png), boxes, expected!.valuedIds);
    expect(issues.missing).toContain("자연분만");
    expect(issues.unexpected).toContain("제왕절개");
});

it("the identity oracle names column swaps and swaps between two valued boxes in one column", async () => {
    const { pages, expected: [expected] } = placementFixture();
    const columns = new Map(boxes);
    for (const id of boxes.keys()) {
        if (id.endsWith(" 1")) columns.set(id, boxes.get(id.slice(0, -1) + "2")!);
        if (id.endsWith(" 2")) columns.set(id, boxes.get(id.slice(0, -1) + "1")!);
    }
    const wrongColumn = await capture(pages, 1, new ServiceRecordFormRenderer({ boxes: columns }));
    expect(identityIssues(wrongColumn.calls, expected!.texts).wrong).toContain("월 1");

    const wrongMeal = await capture(pages, 1, new ServiceRecordFormRenderer({ boxes: swapped("식사 1", "간식 1") }));
    expect(textAt(wrongMeal.calls, "식사 1")).toEqual(["2"]);
    expect(textAt(wrongMeal.calls, "간식 1")).toEqual(["3"]);
    expect(identityIssues(wrongMeal.calls, expected!.texts).wrong).toEqual(expect.arrayContaining(["식사 1", "간식 1"]));
});

function changedChecks(after: Pixels, slot: number): string[] {
    return [...boxes].filter(([id, area]) =>
        id.endsWith(` ${slot}`) && area.kind === "check" && differs(blank, after, area.box)).map(([id]) => id);
}

it("draws only selected values, ignores malformed answers, and preserves zero and UTC date", async () => {
    const pages = build([
        day(1, { answers: { perineum: ["혈종", "이상없음"], sitzBath: "미실시", meals_meal: 0, temperature_temp: 36.5 }, paymentConfirmed: true }),
        day(2, { answers: { perineum: ["constructor", "__proto__", "toString"], sitzBath: "hasOwnProperty", meals_meal: { a: 1 }, breast: "통증" } }),
        day(3, { answers: "x" }),
    ], { header: { ...HEADER, babyBirth: "2026-02-30" } });
    const { calls, png } = await capture(pages);
    const image = await pixels(png);
    expect(changedChecks(image, 1)).toEqual(["회음절개부위 혈종 1", "회음절개부위 이상없음 1", "좌욕 미실시 1", "결제 확인 1"]);
    expect(changedChecks(image, 2)).toEqual([]);
    expect(changedChecks(image, 3)).toEqual([]);
    expect(textAt(calls, "식사 1")).toEqual(["0"]);
    expect(textAt(calls, "체온 1")).toEqual(["36.5"]);
    expect(textAt(calls, "월 1")).toEqual(["07"]);
    expect(textAt(calls, "일 1")).toEqual(["09"]);
    expect(textAt(calls, "산모 생년월일")).toEqual(["1990-01-01"]);
    expect(textAt(calls, "신생아 출생일자")).toEqual([]);
    expect(calls.map(([text]) => text)).not.toContain("[object Object]");
    for (const id of ["식사 2", "식사 3", "결제 확인 2", "신생아 출생일자"]) {
        expect(differs(blank, image, boxFor(id))).toBe(false);
    }
});

it("checks only the exact mark and ignores an unknown id and a non-string id", async () => {
    const [empty] = build([]);
    const page: ServiceRecordFormPage = {
        ...empty!,
        fields: ["false", "true", "1", "체크1"].map((value, i) => ({ id: `결제 확인 ${i + 1}`, value })),
    };
    const good = await capture([page]);
    const junk = await capture([{
        ...page,
        fields: [
            ...page.fields,
            { id: "외부 필드", value: "다른 값" },
            { id: (() => "산모 이름") as unknown as string, value: "다른 값" },
        ],
    }]);
    expect(junk.png.equals(good.png)).toBe(true);
    const image = await pixels(good.png);
    expect([1, 2, 3, 4].map((n) => changedChecks(image, n))).toEqual([[], [], [], ["결제 확인 4"]]);
});

it("folds multiline text without dropping a slice, normalizes jamo, and replaces uncovered graphemes", async () => {
    const eighty = "가나다라마바사아자차".repeat(8);
    const freeText = `${eighty.slice(0, 27)}\n${eighty.slice(27, 54)}\n${eighty.slice(54)}`;
    const folded = `${eighty.slice(0, 27)} ${eighty.slice(27, 54)} ${eighty.slice(54)}`;
    const color = "가나다라마바사아자차카타파";
    const days = [
        day(1, { etcService: freeText, notes: freeText }), day(2), day(3), day(4),
        day(5, { answers: { stool_color: color } }),
    ];
    const pages = build(days, { header: { ...HEADER, momName: "좋아요🙂 café \u11A2", babyName: "\u1112\u1161\u11AB" } });
    const result = await capture(pages);
    expect(result.pageCount).toBe(1);
    for (const id of ["기타서비스 1", "특이사항 1"]) {
        const lines = textAt(result.calls, id);
        expect(lines.length).toBeGreaterThan(1);
        expect(lines.join("")).toBe(folded);
    }
    expect(textAt(result.calls, "색깔 5").join("")).toBe(color);
    expect(textAt(result.calls, "산모 이름")).toEqual(["좋아요□ caf□ □"]);
    expect(textAt(result.calls, "신생아 이름")).toEqual(["한"]);
    const allText = result.calls.map(([text]) => text).join("");
    for (const forbidden of ["🙂", "é", "\u11A2", "※", "\u1112\u1161\u11AB"]) expect(allText).not.toContain(forbidden);
});

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
    return n;
});

function chunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
    const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const frame = Buffer.alloc(8);
    frame.writeUInt32BE(data.length, 0);
    let crc = -1;
    for (const byte of typeAndData) crc = (crc >>> 8) ^ CRC[(crc ^ byte) & 255]!;
    frame.writeUInt32BE(~crc >>> 0, 4);
    return Buffer.concat([frame.subarray(0, 4), typeAndData, frame.subarray(4)]);
}

function ihdr(width: number, height: number, type = 6, depth = 8, interlace = 0) {
    const b = Buffer.alloc(13);
    b.writeUInt32BE(width, 0);
    b.writeUInt32BE(height, 4);
    b[8] = depth;
    b[9] = type;
    b[12] = interlace;
    return chunk("IHDR", b);
}

function pngOf(...chunks: Buffer[]) {
    return Buffer.concat([PNG_SIGNATURE, ...chunks]);
}
const end = chunk("IEND");
const dataUrl = (value: Buffer) => `data:image/png;base64,${value.toString("base64")}`;

function filteredFixture(width: number, height: number, bpp: 3 | 4, noise = false) {
    const raw = Buffer.alloc(width * height * bpp);
    const rgba = Buffer.alloc(width * height * 4);
    let seed = 0x84afda37;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const pixel = y * width + x;
            // A coloured stripe near the top does not touch the pencil at the centre.
            for (let c = 0; c < bpp; c++) {
                seed ^= seed << 13;
                seed ^= seed >>> 17;
                seed ^= seed << 5;
                const value = noise ? seed & 255 : y >= height / 5 ? 255 : (c === 3 ? 255 : (45 * c + 3 * y + x) % 180);
                raw[pixel * bpp + c] = value;
                rgba[pixel * 4 + c] = value;
            }
            if (bpp === 3) rgba[pixel * 4 + 3] = 255;
        }
    }
    const stride = width * bpp;
    const rows = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const filter = y % 5;
        rows[y * (stride + 1)] = filter;
        for (let x = 0; x < stride; x++) {
            const source = y * stride + x;
            const left = x >= bpp ? raw[source - bpp]! : 0;
            const up = y > 0 ? raw[source - stride]! : 0;
            const corner = y > 0 && x >= bpp ? raw[source - stride - bpp]! : 0;
            const distances = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
            const paethChoice = [left, up, corner][distances.indexOf(Math.min(...distances))]!;
            const predictor = [0, left, up, Math.floor((left + up) / 2), paethChoice][filter]!;
            rows[y * (stride + 1) + 1 + x] = (raw[source]! - predictor + 256) % 256;
        }
    }
    const header = ihdr(width, height, bpp === 4 ? 6 : 2);
    const compressed = deflateSync(rows);
    const bytes = pngOf(header, chunk("IDAT", compressed), end);
    return { bytes, rgba, rows, header, compressed };
}

it("repaints every box after a fully filled page with five signatures", async () => {
    const signature = dataUrl(filteredFixture(100, 40, 4).bytes);
    const fields = Array.from(boxes, ([id, { kind }]) => ({
        id,
        value: kind === "signature" ? signature : kind === "check" ? "체크1" : "3",
    }));
    expect(fields.filter(({ value }) => value === signature)).toHaveLength(5);
    const pages: ServiceRecordFormPage[] = [
        { withHeader: true, runFirstSessionIndex: 1, sessions: [], fields },
        { withHeader: false, runFirstSessionIndex: 1, sessions: [], fields: [] },
    ];

    const reused = new ServiceRecordFormRenderer();
    const filled = await reused.render(pages, 1);
    const afterFilled = await reused.render(pages, 2);
    const fresh = await new ServiceRecordFormRenderer().render(pages, 2);
    expect(filled.png.equals(fresh.png)).toBe(false);
    expect(afterFilled.png.equals(fresh.png)).toBe(true);
    expect(afterFilled.stamp).toBe(fresh.stamp);
});

it("repaints an annex after rendering a filled and signed form on the same instance", async () => {
    const pages = build([day(1, {
        answers: { meals_meal: 3 },
        etcService: "가".repeat(400),
        paymentConfirmed: true,
        clientSignature: dataUrl(filteredFixture(100, 40, 4).bytes),
    })]);
    const annexPage = pages.length + 1;
    const reused = new ServiceRecordFormRenderer();
    const form = await reused.render(pages, 1);
    expect(form.pageCount).toBe(annexPage);
    expectReplacedPencil(await pixels(form.png), 1);

    const annex = await reused.render(pages, annexPage);
    const fresh = await new ServiceRecordFormRenderer().render(pages, annexPage);
    expect(annex.png.equals(fresh.png)).toBe(true);
});

it("shrinks the signature scratch canvas within a page and grows the pixel buffer across renders", async () => {
    const large = dataUrl(filteredFixture(800, 300, 4).bytes);
    const small = dataUrl(filteredFixture(100, 40, 3).bytes);
    const mixed = build([day(1, { clientSignature: large }), day(2, { clientSignature: small })]);

    const reused = new ServiceRecordFormRenderer();
    const mixedResult = await reused.render(mixed, 1);
    const freshMixed = await new ServiceRecordFormRenderer().render(mixed, 1);
    expect(mixedResult.png.equals(freshMixed.png)).toBe(true);

    // Both mixed renders reuse scratch within the page. Isolate the small cell to test that reuse.
    const onlySmall = build([day(1), day(2, { clientSignature: small })]);
    const freshSmall = await new ServiceRecordFormRenderer().render(onlySmall, 1);
    const smallPixels = await pixels(freshSmall.png);
    expectReplacedPencil(smallPixels, 2);
    expect(differs(smallPixels, await pixels(mixedResult.png), boxFor("산모확인서명 2"))).toBe(false);

    const larger = dataUrl(filteredFixture(1200, 600, 3).bytes);
    const largerPage = build([day(1, { clientSignature: larger })]);
    const largerResult = await reused.render(largerPage, 1);
    const freshLarger = await new ServiceRecordFormRenderer().render(largerPage, 1);
    expect(largerResult.png.equals(freshLarger.png)).toBe(true);
});

it("encodes overlapping renders on one instance just like sequential renders", async () => {
    const { pages } = placementFixture();
    const subject = new ServiceRecordFormRenderer();
    const first = await subject.render(pages, 1);
    const second = await subject.render(pages, 2);
    expect(first.png.equals(second.png)).toBe(false);

    for (const [a, b] of [[1, 2], [2, 1], [1, 2]] as const) {
        const [one, two] = await Promise.all([subject.render(pages, a), subject.render(pages, b)]);
        expect(one.png.equals(a === 1 ? first.png : second.png)).toBe(true);
        expect(two.png.equals(b === 1 ? first.png : second.png)).toBe(true);
        expect([one.stamp, two.stamp]).toEqual([first.stamp, second.stamp]);
    }
});

function expectDecoded(bytes: Buffer, width: number, height: number, rgba: Buffer) {
    const decoded = decodeSignaturePng(bytes);
    expect(decoded).toMatchObject({ width, height });
    expect(decoded && Buffer.from(decoded.pixels).equals(rgba)).toBe(true);
}

function expectReplacedPencil(image: Pixels, slot: number) {
    const box = boxFor(`산모확인서명 ${slot}`);
    expect(differs(blank, image, box)).toBe(true);
    const [l, t, r, b] = box;
    let templatePencilPixels = 0;
    for (let y = t; y < b; y++) {
        for (let x = l; x < r; x++) {
            const i = y * WIDTH + x;
            if ((blank[i]! & 0xff) < 128) {
                templatePencilPixels++;
                expect(image[i]).toBe(0xffffffff);
            }
        }
    }
    expect(templatePencilPixels).toBeGreaterThan(20);
}

it("decodes each PNG row filter, consecutive IDATs, RGB with opaque alpha, and canvas PNG exactly", async () => {
    const rgba = filteredFixture(100, 40, 4);
    expectDecoded(rgba.bytes, 100, 40, rgba.rgba);
    const mid = Math.ceil(rgba.compressed.length / 2);
    expectDecoded(pngOf(rgba.header, chunk("IDAT", rgba.compressed.subarray(0, mid)),
        chunk("IDAT", rgba.compressed.subarray(mid)), end), 100, 40, rgba.rgba);

    const rgb = filteredFixture(300, 120, 3);
    expectDecoded(rgb.bytes, 300, 120, rgb.rgba);
    expectDecoded(pngOf(rgb.header, chunk("tRNS", Buffer.from([0, 255, 0, 255, 0, 255])),
        chunk("IDAT", rgb.compressed), end), 300, 120, rgb.rgba);

    const signature = canvas.createCanvas(1305, 563);
    const ctx = signature.getContext("2d");
    ctx.fillStyle = "black";
    ctx.fillRect(100, 15, 900, 30);
    const canvasPng = signature.toBuffer("image/png");
    expectDecoded(canvasPng, 1305, 563, Buffer.from(ctx.getImageData(0, 0, 1305, 563).data));

    const { png } = await capture(build([
        day(1, { clientSignature: dataUrl(canvasPng) }),
        day(2, { clientSignature: dataUrl(rgb.bytes) }),
        day(3, { clientSignature: dataUrl(rgba.bytes) }),
        day(4),
    ]));
    const image = await pixels(png);
    [1, 2, 3].forEach((slot) => expectReplacedPencil(image, slot));
    expect(differs(blank, image, boxFor("산모확인서명 4"))).toBe(false);
});

it("breaks Paeth ties in favour of left, then above, before upper left", () => {
    const rows = Buffer.from([
        0, 20, 20, 20, 10, 40, 10,
        4, 20, 246, 20, 3, 4, 5,
    ]);
    // By hand: the filtered row starts with (40, 10, 40). At its second pixel
    // the Paeth estimate is 30 in every channel but the distance ties are left/corner,
    // above/corner, left/corner. The chosen bytes (40, 40, 40) get deltas (3, 4, 5).
    expectDecoded(pngOf(ihdr(2, 2, 2), chunk("IDAT", deflateSync(rows)), end), 2, 2, Buffer.from([
        20, 20, 20, 255, 10, 40, 10, 255,
        40, 10, 40, 255, 43, 44, 45, 255,
    ]));
});

async function expectRejectedInDecoderAndCell(cases: readonly Buffer[], valid: Buffer) {
    expect(decodeSignaturePng(valid)).not.toBeNull();
    for (const bytes of cases) expect(decodeSignaturePng(bytes)).toBeNull();
    await expectRejectedInCell(cases.map(dataUrl), valid);
}

async function expectRejectedInCell(stored: readonly (string | null)[], valid: Buffer) {
    for (let offset = 0; offset < stored.length; offset += 4) {
        const batch = stored.slice(offset, offset + 4);
        const { png } = await capture(build([
            ...batch.map((clientSignature, i) => day(i + 1, { clientSignature })),
            day(batch.length + 1, { clientSignature: dataUrl(valid) }),
        ]));
        const image = await pixels(png);
        for (let slot = 1; slot <= batch.length; slot++) {
            expect(differs(blank, image, boxFor(`산모확인서명 ${slot}`))).toBe(false);
        }
        expectReplacedPencil(image, batch.length + 1);
    }
}

it("leaves the pencil for invalid or missing data URLs and never trims stored signature input", async () => {
    const valid = filteredFixture(100, 40, 4).bytes;
    await expectRejectedInCell([
        null, "", "data:image/png;base64,AAAA",
        dataUrl(Buffer.from("ffd8ffe000104a46494600010100ffd9", "hex")),
        "data:image/png;base64,====", " " + dataUrl(valid), dataUrl(valid) + " ",
    ], valid);
});

it("refuses incomplete or damaged PNGs without sending their bytes to the native decoder", async () => {
    const good = filteredFixture(100, 40, 4);
    const flipped = Buffer.from(good.bytes);
    for (let i = 41; i < 41 + good.compressed.length; i += 3) flipped[i] = flipped[i]! ^ 0x80;
    await expectRejectedInDecoderAndCell([
        pngOf(good.header, end), good.bytes.subarray(0, 33), flipped, good.bytes.subarray(0, good.bytes.length / 2),
    ], good.bytes);
});

it("refuses bad zlib streams, decompression sizes, and a filter outside 0..4 with valid CRCs", async () => {
    const good = filteredFixture(100, 40, 4);
    const badFilter = Buffer.from(good.rows);
    badFilter[0] = 5;
    const invalid = [
        Buffer.from("not a zlib stream"),
        deflateSync(good.rows.subarray(0, -1)),
        deflateSync(Buffer.concat([good.rows, Buffer.from([0])])),
        deflateSync(badFilter),
    ].map((data) => pngOf(good.header, chunk("IDAT", data), end));
    await expectRejectedInDecoderAndCell(invalid, good.bytes);
});

it("refuses duplicate headers, split runs of IDAT, a nonempty IEND, and zlib trailing bytes", async () => {
    const good = filteredFixture(100, 40, 4);
    const data = chunk("IDAT", good.compressed);
    const mid = Math.ceil(good.compressed.length / 2);
    await expectRejectedInDecoderAndCell([
        pngOf(good.header, good.header, data, end),
        pngOf(good.header, chunk("IDAT", good.compressed.subarray(0, mid)),
            chunk("tEXt", Buffer.from("x\0y")), chunk("IDAT", good.compressed.subarray(mid)), end),
        pngOf(good.header, data, chunk("IEND", Buffer.alloc(4))),
        pngOf(good.header, chunk("IDAT", Buffer.concat([good.compressed, Buffer.from([0])])), end),
    ], good.bytes);
});

it("refuses a single wrong CRC without changing the valid zlib stream", () => {
    const good = filteredFixture(2, 2, 4);
    const idat = chunk("IDAT", good.compressed);
    expectDecoded(pngOf(good.header, idat, end), 2, 2, good.rgba);
    idat[idat.length - 1] = idat[idat.length - 1]! ^ 1;
    expect(decodeSignaturePng(pngOf(good.header, idat, end))).toBeNull();
});

it("refuses one byte after an otherwise valid IEND", () => {
    const good = filteredFixture(2, 2, 4);
    expectDecoded(good.bytes, 2, 2, good.rgba);
    expect(decodeSignaturePng(Buffer.concat([good.bytes, Buffer.from([0])]))).toBeNull();
});

it("refuses dimensions, colour types, bit depths, or interlacing outside the approved PNG subset", async () => {
    const cases: Buffer[] = [];
    const good = filteredFixture(100, 40, 4);
    function validSizePng(width: number, height: number, bpp: number, depth: number) {
        return chunk("IDAT", deflateSync(Buffer.alloc(height * (Math.ceil(width * bpp * depth / 8) + 1))));
    }
    cases.push(pngOf(ihdr(2049, 10), validSizePng(2049, 10, 4, 8), end));
    cases.push(pngOf(ihdr(0, 10), validSizePng(0, 10, 4, 8), end));
    for (const type of [2, 6]) {
        cases.push(pngOf(ihdr(100, 40, type, 16), validSizePng(100, 40, type === 2 ? 3 : 4, 16), end));
    }
    const palette = chunk("PLTE", Buffer.from([255, 255, 255]));
    for (const depth of [1, 2, 4, 8]) {
        cases.push(pngOf(ihdr(100, 40, 0, depth), validSizePng(100, 40, 1, depth), end));
        cases.push(pngOf(ihdr(100, 40, 3, depth), palette, validSizePng(100, 40, 1, depth), end));
    }
    cases.push(pngOf(ihdr(100, 40, 4), validSizePng(100, 40, 2, 8), end));
    cases.push(pngOf(ihdr(100, 40, 6, 8, 1), chunk("IDAT", good.compressed), end));
    await expectRejectedInDecoderAndCell(cases, good.bytes);
});

it.each([
    ["palette", 3, 8, 0],
    ["greyscale", 0, 8, 0],
    ["16-bit RGBA", 6, 16, 0],
    ["interlaced RGBA", 6, 8, 1],
] as const)("refuses the %s header even with decodable 8-bit rows", (_name, color, depth, interlace) => {
    const bpp = color === 6 ? 4 : 3;
    const good = filteredFixture(2, 2, bpp);
    const data = chunk("IDAT", good.compressed);
    expectDecoded(pngOf(good.header, data, end), 2, 2, good.rgba);
    expect(decodeSignaturePng(pngOf(ihdr(2, 2, color, depth, interlace), data, end))).toBeNull();
});

it("leaves a valid but overlong stored signature untouched", async () => {
    const large = filteredFixture(600, 200, 4, true);
    const stored = dataUrl(large.bytes);
    expect(stored.length).toBeGreaterThan(262_166);
    expectDecoded(large.bytes, 600, 200, large.rgba);
    await expectRejectedInCell([stored], filteredFixture(100, 40, 4).bytes);
});

function overflowMetric() {
    const font = readFileSync(FONT);
    const family = "ServiceRecordFormOverflowOracle";
    if (!canvas.GlobalFonts.has(family)) expect(canvas.GlobalFonts.register(font, family)).toBeTruthy();
    const ctx = canvas.createCanvas(1, 1).getContext("2d");
    ctx.font = `${5 * S}px ${family}`;
    return ctx;
}

it("draws short text at 8 pt, steps down to 7.5 pt, and marks text that only fits at 4.5 pt", async () => {
    const text = "가나다라마바사아자차";
    const metric = overflowMetric();
    const family = "ServiceRecordFormOverflowOracle";
    const minimumWidth = (points: number) => {
        metric.font = `${points * S}px ${family}`;
        const ink = metric.measureText(text);
        return ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight + 2;
    };
    const fitWidth = Math.ceil(minimumWidth(7.5));
    const overflowWidth = Math.ceil(minimumWidth(4.5));
    expect(fitWidth).toBeLessThan(minimumWidth(8));
    expect(overflowWidth).toBeLessThan(minimumWidth(5));

    const [empty] = build([]);
    const areas = new Map<string, ServiceRecordFormArea>([
        ["short", { kind: "text", box: [0, 0, 200, 50] }],
        ["step", { kind: "text", box: [0, 50, fitWidth, 100] }],
        ["overflow", { kind: "text", box: [0, 100, overflowWidth, 150] }],
    ]);
    const { calls } = await capture([{
        ...empty!,
        fields: [
            { id: "short", value: "가" },
            { id: "step", value: text },
            { id: "overflow", value: text },
        ],
    }], 1, new ServiceRecordFormRenderer({ boxes: areas }));
    expect(calls.map(([value, , , font]) => [value, Number.parseFloat(font)])).toEqual([
        ["가", 8 * S],
        [text, 7.5 * S],
        ["※", 5 * S],
    ]);
});

function expectNameDoesNotFit(text: string, id: string) {
    const [left, , right] = boxFor(id);
    const ink = overflowMetric().measureText(text);
    expect(ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight + 2).toBeGreaterThan(right - left);
}

function annexText(calls: TextCall[]): string[] {
    const lines = calls.map(([text]) => text);
    expect(lines[0]).toBe("별지");
    return lines.slice(1);
}

function changedInk(before: Pixels, after: Pixels, rows: readonly [number, number] = [0, HEIGHT]): ServiceRecordFormBox {
    let [left, top, right, bottom] = [WIDTH, HEIGHT, 0, 0];
    for (let y = rows[0]; y < rows[1]; y++) {
        for (let x = 0; x < WIDTH; x++) {
            const i = y * WIDTH + x;
            if (before[i] === after[i]) continue;
            left = Math.min(left, x);
            right = Math.max(right, x + 1);
            top = Math.min(top, y);
            bottom = y + 1;
        }
    }
    return [left, top, right, bottom];
}

function expectInkInside([left, top, right, bottom]: ServiceRecordFormBox, box: ServiceRecordFormBox) {
    expect(right - left).toBeGreaterThan(0);
    expect(bottom - top).toBeGreaterThan(0);
    expect(left).toBeGreaterThanOrEqual(box[0]);
    expect(top).toBeGreaterThanOrEqual(box[1]);
    expect(right).toBeLessThanOrEqual(box[2]);
    expect(bottom).toBeLessThanOrEqual(box[3]);
}

describe("mixed-script pixel layout", () => {
    const [empty] = build([]);
    const emptyPage = { ...empty!, fields: [] };
    const colorOverflow = "QA-" + "가".repeat(77);
    let withoutValue: Pixels;

    beforeAll(async () => {
        withoutValue = await pixels((await renderer.render([emptyPage], 1)).png);
    });

    async function singleField(id: string, value: string) {
        const pages = [{ ...emptyPage, fields: [{ id, value }] }];
        const form = await capture(pages);
        const ink = changedInk(withoutValue, await pixels(form.png));
        expectInkInside(ink, boxFor(id));
        return { pages, form, ink };
    }

    it("keeps an overflowing first-column color inside its box and moves the whole value to an annex", async () => {
        const id = "색깔 1";
        const { pages, form } = await singleField(id, colorOverflow);
        expect(textAt(form.calls, id)).toEqual(["※"]);
        expect(form.pageCount).toBe(2);
        const [, ...body] = annexText((await capture(pages, 2)).calls);
        expect(body.join("")).toBe(colorOverflow);
    });

    it("fits mixed color and notes without spilling from columns one and five", async () => {
        for (const slot of [1, 5]) {
            for (const [id, value] of [
                [`색깔 ${slot}`, "A형 황색"],
                [`특이사항 ${slot}`, "BCG 접종 후 38.5도, 수유량 80 ml"],
            ] as const) {
                const { form } = await singleField(id, value);
                expect(form.pageCount).toBe(1);
                expect(textAt(form.calls, id).join("")).toBe(value);
            }
        }
    });

    it("keeps 80 alternating characters inside the other-services and notes boxes", async () => {
        const value = "A가".repeat(40);
        for (const id of ["기타서비스 1", "특이사항 1"]) {
            const { form } = await singleField(id, value);
            expect(form.pageCount).toBe(1);
            const lines = textAt(form.calls, id);
            expect(lines.length).toBeGreaterThan(1);
            expect(lines.join("")).toBe(value);
        }
    });

    it("centers the ink of each mixed name in its header box", async () => {
        for (const [id, value] of [
            ["산모 이름", "QA산모"], ["제공기관 이름", "개발QA점"], ["제공인력 이름", "김Anna"],
        ] as const) {
            const { ink } = await singleField(id, value);
            const [left, , right] = boxFor(id);
            expect(Math.abs((ink[0] - left) - (right - ink[2]))).toBeLessThanOrEqual(2);
        }
    });

    it("wraps every annex slice of alternating scripts inside the right margin", async () => {
        // Force an annex even with the old metrics so this also tests the annex's own wrapping.
        const value = "가".repeat(240) + "Aa가Bb나".repeat(40);
        const id = "특이사항 1";
        const { pages, form } = await singleField(id, value);
        expect(textAt(form.calls, id)).toEqual(["※"]);
        expect(form.pageCount).toBe(2);
        const annex = await capture(pages, 2);
        // Leave the same heading and title on the comparison page, but remove the value's ink.
        const headingOnly = await capture(pages, 2, renderer, (index) => index < 2);
        const ink = changedInk(await pixels(headingOnly.png), await pixels(annex.png));
        const annexWidth = 515 * S;
        expectInkInside(ink, [0, 0, Math.ceil((WIDTH + annexWidth) / 2), HEIGHT]);
        const [, ...body] = annexText(annex.calls);
        expect(body.length).toBeGreaterThan(1);
        expect(body.join("")).toBe(value);
    });

    it("keeps mixed-script annex lines with an inset first glyph inside the fixed-origin right margin", async () => {
        // The Hangul prefix forces overflow. The mixed tail yields an annex line starting
        // with Ⅰ, whose inset ink can fit by total width but cross the fixed right margin.
        const syllables = "가나다라마바사";
        const mixedTail = Array.from({ length: 150 }, (_, i) =>
            (i % 3 === 0 ? "Ⅰ" : "") + "A" + syllables[i % syllables.length] + "b가",
        ).join("");
        const value = ("가".repeat(300) + mixedTail).slice(0, 900);
        const { pages, form } = await singleField("특이사항 1", value);
        expect(form.pageCount).toBe(2);

        const annex = await capture(pages, 2);
        const headingOnly = await capture(pages, 2, renderer, (index) => index < 2);
        const ink = changedInk(await pixels(headingOnly.png), await pixels(annex.png));
        const annexWidth = 515 * S;
        const rightMargin = (WIDTH - annexWidth) / 2 + annexWidth;
        expectInkInside(ink, [0, 0, Math.ceil(rightMargin), HEIGHT]);
        const [, ...body] = annexText(annex.calls);
        expect(body.join("")).toBe(value);
    });

    it("agrees with pixel right edges in wide boxes across the measurement table", async () => {
        const values = [
            colorOverflow, "QA-가", "가QA", "개발QA점", "QA산모", "김Anna", "BCG 접종", "황색 ml",
            "가 a 나", "Aa가Bb나", "3회 구토", "38.5도", "황색(묽음)", "황색, 녹색", "①가", "가3",
            "ml", "가".repeat(80), "y겨울", "밝은 B", "두 g 모금", "맥박 mL 2회", "가α", "Ж나", "한あア",
        ];
        const areas = new Map<string, ServiceRecordFormArea>();
        const fields = values.map((value, i) => {
            const id = `sample ${i}`;
            areas.set(id, { kind: "text", box: [8, i * 56, WIDTH - 8, (i + 1) * 56] });
            return { id, value };
        });
        const subject = new ServiceRecordFormRenderer({ boxes: areas });
        const form = await capture([{ ...emptyPage, fields }], 1, subject);
        const baseline = await pixels((await subject.render([emptyPage], 1)).png);
        const raster = await pixels(form.png);
        expect(form.calls.map(([value]) => value)).toEqual(values);
        const errors = fields.flatMap(({ id, value }) => {
            const box = areas.get(id)!.box;
            const ink = changedInk(baseline, raster, [box[1], box[3]]);
            expectInkInside(ink, box);
            // Centered layout puts the measured edges at equal distances from the box center.
            // Reflect the observed left edge to predict its computed right edge without measureText.
            const predictedRight = box[0] + box[2] - ink[0];
            const horizontal = Math.abs(ink[2] - predictedRight);
            const vertical = Math.abs(ink[3] - (box[1] + box[3] - ink[1]));
            return horizontal > 2 || vertical > 2 ? [{ value, horizontal, vertical }] : [];
        });
        expect(errors).toEqual([]);
    });
});

describe("fixed-origin annex pixel layout", () => {
    async function expectAnnexBodyInsideRightMargin(pages: ServiceRecordFormPage[], id: string, value: string) {
        const form = await capture(pages);
        expect(textAt(form.calls, id)).toEqual(["※"]);
        expect(form.pageCount).toBe(2);

        const annex = await capture(pages, 2);
        const [, ...body] = annexText(annex.calls);
        expect(body.join("")).toBe(value);
        const headingOnly = await capture(pages, 2, renderer, (index) => index < 2);
        const ink = changedInk(await pixels(headingOnly.png), await pixels(annex.png));
        expectInkInside(ink, [0, 0, Math.ceil((WIDTH + 515 * S) / 2), HEIGHT]);
        return body;
    }

    it("keeps first-column stool color beginning with ʼ inside the annex right margin", async () => {
        const value = "ʼ" + "가".repeat(78);
        const pages = build([day(1, { answers: { stool_color: value } })]);
        await expectAnnexBodyInsideRightMargin(pages, "색깔 1", value);
    });

    it("keeps a line beginning with ℓ inside the annex right margin", async () => {
        const value = "ℓ" + "가".repeat(53) + "1" + "가".repeat(24);
        const pages = build([day(1, { answers: { stool_color: value } })]);
        await expectAnnexBodyInsideRightMargin(pages, "색깔 1", value);
    });

    it("keeps successive lines beginning with ℓ inside the annex right margin", async () => {
        // The next ℓ fits by ink width alone, but not at the fixed drawing origin.
        const value = ("ℓ" + "가".repeat(51) + "000").repeat(5);
        const pages = build([day(1, { notes: value })]);
        const body = await expectAnnexBodyInsideRightMargin(pages, "특이사항 1", value);
        expect(body.map((line) => line[0])).toEqual(["ℓ", "ℓ", "ℓ", "ℓ", "ℓ"]);
    });
});

it("replaces an overfull box with exactly one mark and draws the folded body once", async () => {
    const text = "가".repeat(199) + " " + "가".repeat(200);
    const [left, top, right, bottom] = boxFor("기타서비스 1");
    const metric = overflowMetric();
    const ink = metric.measureText("가");
    const sample = metric.measureText("가".repeat(22));
    expect(sample.actualBoundingBoxLeft + sample.actualBoundingBoxRight + 2).toBeGreaterThan(right - left);
    expect(Math.floor((bottom - top) / (ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent)) * 21)
        .toBeLessThan(399);

    const pages = build([day(1, { etcService: "가".repeat(199) + "\n\n" + "가".repeat(200) })]);
    const form = await capture(pages);
    expect(form.pageCount).toBe(pages.length + 1);
    expect(textAt(form.calls, "기타서비스 1")).toEqual(["※"]);
    const [heading, ...body] = annexText((await capture(pages, 2)).calls);
    expect(heading).toBe("1회차 · 07/09 · 기타서비스");
    expect(body.join("")).toBe(text);
});

it("orders entries by page, then header and slot, without deduplicating header values", async () => {
    const mom = "가".repeat(60);
    const etc = "라".repeat(400);
    const notes = "마".repeat(400);
    expectNameDoesNotFit(mom, "산모 이름");
    const pages = build([
        day(1, { etcService: etc }),
        day(2),
        day(3, { notes }),
        day(4, { employeeId: 2, employeeNameSnapshot: "이제공" }),
    ], { header: { ...HEADER, momName: mom } });

    const text = annexText((await capture(pages, 3)).calls);
    const headings = [
        "1회차부터 · 산모 이름",
        "1회차 · 07/09 · 기타서비스",
        "3회차 · 07/09 · 특이사항",
        "4회차부터 · 산모 이름",
    ];
    const boundaries = headings.map((heading) => text.indexOf(heading));
    expect(boundaries[0]).toBe(0);
    for (let i = 1; i < boundaries.length; i++) expect(boundaries[i]).toBeGreaterThan(boundaries[i - 1]!);
    expect(boundaries.map((start, i) => text.slice(start + 1, boundaries[i + 1]).join(""))).toEqual([mom, etc, notes, mom]);
});

it("attributes each overfull caregiver name to its own run, including repeated names", async () => {
    const a = "가".repeat(60);
    const b = "나".repeat(60);
    for (const name of [a, b]) expectNameDoesNotFit(name, "제공인력 이름");
    const variants = [];
    for (const names of [[a, b, a], [a, b, b]]) {
        const assignments = names.map((employeeNameSnapshot, index) => ({
            id: `run-${index}`,
            scheduleId: 10 + index,
            employeeId: 1,
            employeeNameSnapshot,
            startDate: new Date("2026-07-01"),
            endDate: new Date("2026-07-31"),
        }));
        const days = assignments.flatMap(({ scheduleId }, i) =>
            [2 * i + 1, 2 * i + 2].map((index) => day(index, { scheduleId, employeeNameSnapshot: null })));
        const pages = build(days, { assignments });
        for (const page of [1, 2, 3]) {
            const result = await capture(pages, page);
            expect(result.pageCount).toBe(4);
            expect(textAt(result.calls, "제공인력 이름")).toEqual(["※"]);
        }
        const lines = annexText((await capture(pages, 4)).calls);
        const headings = ["1회차부터 · 제공인력 이름", "3회차부터 · 제공인력 이름", "5회차부터 · 제공인력 이름"];
        const boundaries = headings.map((title) => lines.indexOf(title));
        expect(boundaries[0]).toBe(0);
        expect(boundaries[1]).toBeGreaterThan(boundaries[0]!);
        expect(boundaries[2]).toBeGreaterThan(boundaries[1]!);
        expect(boundaries.map((start, i) => lines.slice(start + 1, boundaries[i + 1]).join(""))).toEqual(names);
        variants.push(lines);
    }
    expect(variants[0]).not.toEqual(variants[1]);
});

it("omits an absent index from zero-session and null-index headings", async () => {
    const mom = "가".repeat(60);
    const pages = build([], { header: { ...HEADER, momName: mom } });
    const [heading, ...body] = annexText((await capture(pages, 2)).calls);
    expect(heading).toBe("산모 이름");
    expect(body.join("")).toBe(mom);

    const etc = "가".repeat(400);
    const withoutIndex = build([day(1, { caseSessionIndex: null, etcService: etc })]);
    const [sessionHeading, ...sessionBody] = annexText((await capture(withoutIndex, 2)).calls);
    expect(sessionHeading).toBe("07/09 · 기타서비스");
    expect(sessionBody.join("")).toBe(etc);
});

it("flows continuous body slices across a full 52-line annex page", async () => {
    const first = Array.from({ length: 270 }, (_, i) => `가나다라마바사아자차${String(i).padStart(3, "0")}`).join("");
    const second = "하".repeat(400);
    const pages = build([day(1, { etcService: first, notes: second })]);
    const one = await capture(pages, 2);
    const two = await capture(pages, 3);
    expect(one.pageCount).toBe(3);
    const firstLines = annexText(one.calls);
    const secondLines = annexText(two.calls);
    expect(firstLines).toHaveLength(52);
    expect(secondLines.length).toBeGreaterThan(0);
    expect(firstLines[0]).toBe("1회차 · 07/09 · 기타서비스");
    const firstLength = firstLines.slice(1).join("").length;
    const before = firstLines.at(-1)!;
    const after = secondLines[0]!;
    expect(before + after).toBe(first.slice(firstLength - before.length, firstLength + after.length));

    const all = [...firstLines, ...secondLines];
    const next = all.indexOf("1회차 · 07/09 · 특이사항");
    expect(next).toBeGreaterThan(firstLines.length);
    expect(all.slice(1, next).join("")).toBe(first);
    expect(all.slice(next + 1).join("")).toBe(second);
});

it("renders both ordinary caregiver names on their own header pages", async () => {
    const pages = build([day(1), day(2, { employeeId: 2, employeeNameSnapshot: "이제공" })]);
    expect(textAt((await capture(pages, 1)).calls, "제공인력 이름")).toEqual(["김제공"]);
    expect(textAt((await capture(pages, 2)).calls, "제공인력 이름")).toEqual(["이제공"]);
});

it("pins the drawing contract version used by the form stamp", () => {
    // A change to the drawing rules bumps this version.
    expect(formRenderer.RENDER_CONTRACT).toBe("service-record-form/2");
});

it("stamps every form and annex page alike, and binds answers, box coordinates and the contract", async () => {
    const days = [day(1, { etcService: "가".repeat(400) }), day(2, { employeeId: 2, employeeNameSnapshot: "이제공" })];
    const pages = build(days);
    const expected = await renderer.render(pages, 1);
    expect(expected.pageCount).toBe(3);
    expect(expected.stamp).toMatch(/^[0-9a-f]{32}$/);
    for (const n of [2, 3]) {
        const next = await renderer.render(pages, n);
        expect(next.stamp).toBe(expected.stamp);
        expect(next.pageCount).toBe(expected.pageCount);
    }
    const changed = await renderer.render(build([{ ...days[0]!, answers: { meals_meal: 1 } }, days[1]!]), 1);
    expect(changed.stamp).not.toBe(expected.stamp);

    const area = boxes.get("월 1")!;
    const [l, t, r, b] = area.box;
    const shifted = new Map(boxes).set("월 1", { ...area, box: [l + 1, t, r + 1, b] });
    expect((await new ServiceRecordFormRenderer({ boxes: shifted }).render(pages, 1)).stamp)
        .not.toBe(expected.stamp);

    const contract = jest.replaceProperty(formRenderer, "RENDER_CONTRACT", "different-render-contract");
    try {
        expect((await renderer.render(pages, 1)).stamp).not.toBe(expected.stamp);
    } finally {
        contract.restore();
    }
});

it("binds the stamp to the font bytes rather than the path", async () => {
    const pages = build([day(1)]);
    const dir = mkdtempSync(join(tmpdir(), "sr-form-font-"));
    try {
        const original = readFileSync(FONT);
        const identical = join(dir, "identical.ttf");
        const changed = join(dir, "changed.ttf");
        writeFileSync(identical, original);
        writeFileSync(changed, Buffer.concat([original, Buffer.from([0])]));
        const { stamp } = await renderer.render(pages, 1);
        expect((await new ServiceRecordFormRenderer({ fontPath: identical }).render(pages, 1)).stamp).toBe(stamp);
        expect((await new ServiceRecordFormRenderer({ fontPath: changed }).render(pages, 1)).stamp).not.toBe(stamp);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

it("reports unavailable assets and out-of-range pages, while the pinned assets render normally", async () => {
    const pages = build([], { header: NO_HEADER });
    await expect(renderer.render(pages, 1)).resolves.toMatchObject({ pageCount: 1 });
    for (const page of [0, 2, 1.5]) {
        await expect(renderer.render(pages, page)).rejects.toBeInstanceOf(ServiceRecordFormPageOutOfRangeError);
    }
    for (const options of [{ templatePath: SOURCE_PDF }, { fontPath: SOURCE_PDF }, { fontPath: TEMPLATE + ".missing" }]) {
        await expect(new ServiceRecordFormRenderer(options).render(pages, 1)).rejects.toBeInstanceOf(ServiceRecordFormUnavailableError);
    }
});
