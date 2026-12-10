import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";

import {
    SERVICE_RECORD_HEADER_FIELD_IDS,
    serviceRecordDayFieldIds,
} from "../../application/usecases/eformsign-doc/service-record-field-ids";
import { SERVICE_RECORD_FORM_BOXES as boxes, type ServiceRecordFormBox } from "../../infrastructure/pdf/service-record-form-map";
import { SERVICE_RECORD_FORM_TEMPLATE_SHA256 } from "../../infrastructure/pdf/service-record-form-renderer";

const TEMPLATE = "infrastructure/pdf/templates/service-record-form.png";
const HASH = "0ce35a0416ba2c70dcc84f1b821c9fb04ed47162528a32d3279bcea42b8a2ac2";
const WIDTH = 1654;
const HEIGHT = 2341;
const S = 1654 / 595;
const DARK = 200;
const backend = join(__dirname, "../..");
const png = readFileSync(join(backend, TEMPLATE));
let pixels: Uint8ClampedArray;

function x(point: number) { return Math.round(point * S); }
function y(point: number) { return Math.round((842 - point) * S); }
function grey(x: number, y: number) {
    return pixels[(y * WIDTH + x) * 4]!;
}

function darkSamples(fixed: number, first: number, end: number, vertical: boolean): boolean[] {
    return Array.from({ length: end - first }, (_, i) =>
        [-2, -1, 0, 1, 2].some((delta) => vertical
            ? grey(fixed + delta, first + i) < DARK
            : grey(first + i, fixed + delta) < DARK));
}

function coverage(values: boolean[]): number {
    return values.filter(Boolean).length / values.length;
}

function declaredCell(x0: number, x1: number, y0: number, y1: number): ServiceRecordFormBox {
    return [x(x0), y(y1), x(x1), y(y0)];
}

function contained(box: ServiceRecordFormBox, cell: ServiceRecordFormBox): boolean {
    return box[0] >= cell[0] - 2 && box[1] >= cell[1] - 2 && box[2] <= cell[2] + 2 && box[3] <= cell[3] + 2;
}

function findInk(
    [left, top, right, bottom]: ServiceRecordFormBox,
    exclude?: ServiceRecordFormBox,
): [number, number] | null {
    for (let py = top; py < bottom; py++) {
        for (let px = left; px < right; px++) {
            if (exclude && px >= exclude[0] && px < exclude[2] && py >= exclude[1] && py < exclude[3]) continue;
            if (grey(px, py) !== 255) return [px, py];
        }
    }
    return null;
}

beforeAll(async () => {
    expect(createHash("sha256").update(png).digest("hex")).toBe(HASH);
    const image = await loadImage(png);
    expect([image.width, image.height]).toEqual([WIDTH, HEIGHT]);
    const context = createCanvas(WIDTH, HEIGHT).getContext("2d");
    context.drawImage(image, 0, 0);
    pixels = context.getImageData(0, 0, WIDTH, HEIGHT).data;
});

it("T1 pins each printed rule and checks where the ten partial rules end", () => {
    const horizontal = [
        { rules: [682.7, 656.3, 415.2, 199.5, 161, 87.6, 59.5, 27.5], left: 28.4, right: 566.7 },
        { rules: [599.6, 551.4, 506, 463.5, 385.7, 348.5, 319, 285.3, 233.2], left: 57.6, right: 566.7 },
        { rules: [774.7, 752, 730.4, 708.8], left: 64.5, right: 536.7 },
    ];
    for (const { rules, left, right } of horizontal) {
        for (const rule of rules) {
            expect(coverage(darkSamples(y(rule), x(left), x(right) + 1, false))).toBeGreaterThanOrEqual(0.95);
            if (left === 57.6) {
                expect(darkSamples(y(rule), x(left) - 19, x(left) - 3, false)).not.toContain(true);
            }
        }
    }
    const vertical = [
        { rules: [28.4, 138.9, 231.2, 315.1, 399, 482.8, 566.7], top: 682.7, bottom: 27.5 },
        { rules: [57.6], top: 682.7, bottom: 199.5 },
        { rules: [64.5, 121.8, 215.7, 278.6, 375.4, 432.7, 536.7], top: 774.7, bottom: 708.8 },
    ];
    for (const { rules, top, bottom } of vertical) {
        for (const rule of rules) {
            expect(coverage(darkSamples(x(rule), y(top), y(bottom) + 1, true))).toBeGreaterThanOrEqual(0.95);
            if (rule === 57.6) {
                expect(darkSamples(x(rule), y(bottom) + 4, y(bottom) + 20, true)).not.toContain(true);
            }
        }
    }
});

it("T2 puts all text boxes in blank cells and the entire pencil in each signature box", () => {
    const headerCells = new Map([
        ["산모 이름", declaredCell(121.8, 215.7, 752, 774.7)],
        ["산모 생년월일", declaredCell(278.6, 375.4, 752, 774.7)],
        ["신생아 이름", declaredCell(121.8, 215.7, 730.4, 752)],
        ["신생아 출생일자", declaredCell(278.6, 375.4, 730.4, 752)],
        ["신생아 몸무게", declaredCell(432.7, 536.7, 730.4, 752)],
        ["제공인력 이름", declaredCell(121.8, 215.7, 708.8, 730.4)],
        ["제공기관 이름", declaredCell(278.6, 375.4, 708.8, 730.4)],
    ]);
    const columnRules = [138.9, 231.2, 315.1, 399, 482.8, 566.7];
    const sessionRows = new Map([
        ["월", [656.3, 682.7]], ["일", [656.3, 682.7]],
        ["식사", [415.2, 463.5]], ["간식", [415.2, 463.5]], ["체온", [385.7, 415.2]],
        ["모유수유횟수", [319, 348.5]], ["분유수유횟수", [285.3, 319]], ["분유수유ml", [285.3, 319]],
        ["색깔", [233.2, 285.3]], ["기타서비스", [161, 199.5]], ["특이사항", [87.6, 161]],
        ["산모확인서명", [27.5, 59.5]],
    ]);
    const issues: unknown[] = [];
    let testedCount = 0;
    for (const [id, { box, kind }] of boxes) {
        if (kind === "check") continue;
        testedCount++;
        const suffix = / ([1-5])$/.exec(id);
        let cell = headerCells.get(id);
        if (suffix) {
            const slot = Number(suffix[1]);
            const row = sessionRows.get(id.slice(0, -2));
            if (row) cell = declaredCell(columnRules[slot - 1]!, columnRules[slot]!, row[0]!, row[1]!);
        }
        if (!cell || !contained(box, cell)) {
            issues.push({ id, box, cell });
            continue;
        }

        if (kind === "signature") {
            const [left, top, right, bottom] = cell;
            const outsideInk = findInk([left + 2, top + 2, right - 2, bottom - 2], box);
            if (outsideInk || !findInk(box)) issues.push({ id, outsideInk, missingPencil: !findInk(box) });
        } else {
            const strayInk = findInk(box);
            if (strayInk) issues.push({ id, strayInk });
        }
    }
    expect(testedCount).toBe(67);
    expect(issues).toEqual([]);
});

it("T3 finds the edge ring of all 92 check squares within two pixels", () => {
    const coverageById = [...boxes].flatMap(([id, { box: [l, t, r, b], kind }]) => {
        if (kind !== "check") return [];
        const ring = [
            ...darkSamples(t, l, r, false),
            ...darkSamples(b, l, r, false),
            ...darkSamples(l, t, b, true),
            ...darkSamples(r, t, b, true),
        ];
        return [{ id, coverage: coverage(ring) }];
    });
    expect(coverageById).toHaveLength(92);
    expect(coverageById.filter(({ coverage }) => coverage < 0.8)).toEqual([]);
});

it("T4 pins the committed file and the renderer to the reference template hash", () => {
    expect(createHash("sha256").update(png).digest("hex")).toBe(HASH);
    expect(SERVICE_RECORD_FORM_TEMPLATE_SHA256).toBe(HASH);
});

it("T5 maps exactly the 159 declared ids", () => {
    const dayIds = [1, 2, 3, 4, 5].flatMap((n) =>
        Object.values(serviceRecordDayFieldIds(n)).flatMap((value) =>
            typeof value === "string" ? [value] : Object.values(value)));
    expect(boxes.size).toBe(159);
    expect([...boxes.keys()].sort()).toEqual([...Object.values(SERVICE_RECORD_HEADER_FIELD_IDS), ...dayIds].sort());
});

it("T6 lists the PNG among the build assets", () => {
    const nestConfig = JSON.parse(readFileSync(join(backend, "nest-cli.json"), "utf8"));
    expect(nestConfig.compilerOptions.assets).toContain(TEMPLATE);
});

it("T7 fits the actual font's 5 pt ※ ink plus the one-pixel guard in each text box", () => {
    const font = readFileSync(join(backend, "infrastructure/pdf/fonts/NanumMyeongjo.ttf"));
    expect(GlobalFonts.register(font, "ServiceRecordFormMapOracle")).toBeTruthy();
    const context = createCanvas(1, 1).getContext("2d");
    context.font = `${5 * S}px ServiceRecordFormMapOracle`;
    const ink = context.measureText("※");
    expect(ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight).toBeGreaterThan(0);
    expect(ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent).toBeGreaterThan(0);
    let count = 0;
    for (const { kind, box: [l, t, r, b] } of boxes.values()) {
        if (kind !== "text" && kind !== "multiline") continue;
        count++;
        expect(r - l).toBeGreaterThanOrEqual(ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight + 2);
        expect(b - t).toBeGreaterThanOrEqual(ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent + 2);
    }
    expect(count).toBe(62);
});
