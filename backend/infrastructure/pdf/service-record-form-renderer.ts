import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { createCanvas, GlobalFonts, ImageData, loadImage, type Canvas, type Image, type SKRSContext2D } from "@napi-rs/canvas";

import type { ServiceRecordFormPage } from "../../application/services/service-record-form-pages";
import { CHECKBOX_CHECKED_VALUE } from "../../application/usecases/eformsign-doc/service-record-field-ids";
import {
    SERVICE_RECORD_FORM_BOXES,
    SERVICE_RECORD_FORM_HEIGHT as HEIGHT,
    SERVICE_RECORD_FORM_SCALE as S,
    SERVICE_RECORD_FORM_WIDTH as WIDTH,
    type ServiceRecordFormArea,
    type ServiceRecordFormBox,
} from "./service-record-form-map";
import { readNanumMyeongjoCoverage } from "./standalone-receipt-renderer";

export const SERVICE_RECORD_FORM_TEMPLATE_SHA256 = "0ce35a0416ba2c70dcc84f1b821c9fb04ed47162528a32d3279bcea42b8a2ac2";
export const RENDER_CONTRACT: string = "service-record-form/1";

const TEMPLATE_PATH = join(__dirname, "templates", "service-record-form.png");
const FONT_PATH = join(__dirname, "fonts", "NanumMyeongjo.ttf");
const CONTINUATION_BAND_PX = Math.round(150 * S);
const INK_GUARD = 1;
const MIN_POINTS = 5;
const MAX_POINTS = 8;
const POINT_STEP = 0.5;
const OVERFLOW_MARK = "※";
const MISSING_GLYPH = "□";
const ANNEX_POINTS = 10;
const ANNEX_WIDTH = 515 * S;
const ANNEX_LEADING = 14 * S;
const ANNEX_LINES = 52;

export class ServiceRecordFormUnavailableError extends Error {
    constructor() {
        super("Service record form assets are unavailable");
        this.name = "ServiceRecordFormUnavailableError";
    }
}

export class ServiceRecordFormPageOutOfRangeError extends Error {
    constructor() {
        super("Service record form page is out of range");
        this.name = "ServiceRecordFormPageOutOfRangeError";
    }
}

const SIGNATURE_PREFIX = "data:image/png;base64,";
const SIGNATURE_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_SIGNATURE_LENGTH = 262_166;
const MAX_SIGNATURE_SIDE = 2048;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) {
        crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return crc;
});

function pngCrc(bytes: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
    return (crc ^ 0xffffffff) >>> 0;
}

interface SignatureRaster {
    width: number;
    height: number;
    pixels: Uint8ClampedArray<ArrayBuffer>;
}

interface SignaturePng {
    width: number;
    height: number;
    bpp: number;
    compressed: Buffer;
}

function paeth(left: number, above: number, upperLeft: number): number {
    const predicted = left + above - upperLeft;
    const a = Math.abs(predicted - left);
    const b = Math.abs(predicted - above);
    const c = Math.abs(predicted - upperLeft);
    if (a <= b && a <= c) return left;
    return b <= c ? above : upperLeft;
}

function unfilter(rows: Buffer, { width, height, bpp }: SignaturePng): boolean {
    const stride = width * bpp + 1;
    for (let y = 0; y < height; y++) {
        const start = y * stride + 1;
        const filter = rows[start - 1];
        if (filter === undefined || filter > 4) return false;
        if (filter === 0) continue;

        for (let x = 0; x < stride - 1; x++) {
            const offset = start + x;
            // Previously reconstructed bytes supply the predictors.
            const left = x >= bpp ? rows[offset - bpp]! : 0;
            const above = y > 0 ? rows[offset - stride]! : 0;
            const upperLeft = y > 0 && x >= bpp ? rows[offset - stride - bpp]! : 0;
            let predictor = 0;
            switch (filter) {
                case 1: predictor = left; break;
                case 2: predictor = above; break;
                case 3: predictor = (left + above) >>> 1; break;
                case 4: predictor = paeth(left, above, upperLeft); break;
            }
            rows[offset] = (rows[offset]! + predictor) & 0xff;
        }
    }

    return true;
}

function writeRgba(rows: Buffer, { width, height, bpp }: SignaturePng, pixels: Uint8ClampedArray, pixelWidth: number) {
    const stride = width * bpp + 1;
    for (let y = 0; y < height; y++) {
        let target = y * pixelWidth * 4;
        const end = (y + 1) * stride;
        const start = y * stride + 1;
        if (bpp === 4) {
            pixels.set(rows.subarray(start, end), target);
        } else {
            for (let source = start; source < end; source += 3) {
                pixels[target++] = rows[source]!;
                pixels[target++] = rows[source + 1]!;
                pixels[target++] = rows[source + 2]!;
                pixels[target++] = 255;
            }
        }
    }
}

function parseSignaturePng(bytes: Buffer): SignaturePng | null {
    if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null;

    let width = 0;
    let height = 0;
    let bpp = 0;
    let idatClosed = false;
    let hasEnd = false;
    const idat: Buffer[] = [];

    for (let start = PNG_SIGNATURE.length; start + 12 <= bytes.length;) {
        const length = bytes.readUInt32BE(start);
        const offset = start + 8;
        const dataEnd = offset + length;
        const end = dataEnd + 4;
        if (end > bytes.length || pngCrc(bytes.subarray(start + 4, dataEnd)) !== bytes.readUInt32BE(dataEnd)) {
            return null;
        }
        const type = bytes.toString("latin1", start + 4, offset);
        if (start === PNG_SIGNATURE.length) {
            if (type !== "IHDR" || length !== 13) return null;
            width = bytes.readUInt32BE(offset);
            height = bytes.readUInt32BE(offset + 4);
            const color = bytes[offset + 9];
            if (width < 1 || width > MAX_SIGNATURE_SIDE || height < 1 || height > MAX_SIGNATURE_SIDE
                || bytes[offset + 8] !== 8 || (color !== 2 && color !== 6)
                || bytes[offset + 10] !== 0 || bytes[offset + 11] !== 0 || bytes[offset + 12] !== 0) {
                return null;
            }
            bpp = color === 6 ? 4 : 3;
        } else if (type === "IHDR") {
            return null;
        } else if (type === "IDAT") {
            if (idatClosed) return null;
            idat.push(bytes.subarray(offset, dataEnd));
        } else if (type === "IEND") {
            if (length !== 0 || end !== bytes.length) return null;
            hasEnd = true;
            break;
        } else if (idat.length > 0) {
            idatClosed = true;
        }
        start = end;
    }
    if (!hasEnd || idat.length === 0) return null;

    const compressed = idat.length === 1 ? idat[0]! : Buffer.concat(idat);
    return { width, height, bpp, compressed };
}

function decodeSignatureRows(png: SignaturePng): Buffer | null {
    const { width, height, bpp, compressed } = png;
    const expectedLength = height * (width * bpp + 1);
    let rows: Buffer;
    try {
        // Leave space for stream termination so zlib returns one buffer without concatenating chunks.
        const result = inflateSync(compressed, {
            chunkSize: Math.max(64, expectedLength + 1),
            maxOutputLength: expectedLength,
            info: true,
        }) as unknown as {
            buffer: Buffer;
            engine: { bytesWritten: number };
        };
        if (result.engine.bytesWritten !== compressed.length || result.buffer.length !== expectedLength) return null;
        rows = result.buffer;
    } catch {
        return null;
    }
    return unfilter(rows, png) ? rows : null;
}

/** Decode the bounded PNG subset used for signatures without a native image decoder. */
export function decodeSignaturePng(bytes: Buffer): SignatureRaster | null {
    const png = parseSignaturePng(bytes);
    if (!png) return null;
    const rows = decodeSignatureRows(png);
    if (!rows) return null;
    const { width, height } = png;
    const pixels = new Uint8ClampedArray(width * height * 4);
    writeRgba(rows, png, pixels, width);
    return { width, height, pixels };
}

interface SignatureSurface {
    scratch: Canvas;
    imageData: ImageData;
}

function drawSignature(
    context: SKRSContext2D,
    png: SignaturePng,
    rows: Buffer,
    { scratch, imageData }: SignatureSurface,
    [left, top, right, bottom]: ServiceRecordFormBox,
) {
    const { width, height } = png;
    writeRgba(rows, png, imageData.data, imageData.width);
    // Exact scratch dimensions keep drawImage's sampling at the signature's edges unchanged.
    if (scratch.width !== width) scratch.width = width;
    if (scratch.height !== height) scratch.height = height;
    scratch.getContext("2d").putImageData(imageData, 0, 0);

    const scale = Math.min((right - left) / width, (bottom - top) / height);
    const fitWidth = width * scale;
    const fitHeight = height * scale;
    context.save();
    context.fillStyle = "#ffffff";
    context.fillRect(left, top, right - left, bottom - top);
    context.drawImage(scratch, (left + right - fitWidth) / 2, (top + bottom - fitHeight) / 2, fitWidth, fitHeight);
    context.restore();
}

function drawCheck(context: SKRSContext2D, [left, top, right, bottom]: ServiceRecordFormBox) {
    const w = right - left;
    const h = bottom - top;
    context.beginPath();
    context.moveTo(left + 0.23 * w, top + 0.53 * h);
    context.lineTo(left + 0.44 * w, top + 0.73 * h);
    context.lineTo(left + 0.78 * w, top + 0.28 * h);
    context.lineWidth = Math.min(w, h) * 0.095;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.stroke();
}

function sha256(bytes: Buffer): string {
    return createHash("sha256").update(bytes).digest("hex");
}

interface LoadedFont {
    hash: string;
    family: string;
    coverage: ReadonlySet<number>;
}

const templates = new Map<string, Promise<Image>>();
const fonts = new Map<string, Promise<LoadedFont>>();

async function readTemplate(path: string): Promise<Image> {
    try {
        const bytes = await readFile(path);
        if (sha256(bytes) !== SERVICE_RECORD_FORM_TEMPLATE_SHA256
            || bytes.readUInt32BE(16) !== WIDTH || bytes.readUInt32BE(20) !== HEIGHT) {
            throw new ServiceRecordFormUnavailableError();
        }
        const image = await loadImage(bytes);
        if (image.width === WIDTH && image.height === HEIGHT) return image;
    } catch {
        // Do not expose a filesystem path or the native decoder error to callers.
    }
    throw new ServiceRecordFormUnavailableError();
}

async function readFont(path: string): Promise<LoadedFont> {
    try {
        const bytes = await readFile(path);
        const coverage = readNanumMyeongjoCoverage(bytes);
        const hash = sha256(bytes);
        const family = `ServiceRecordFormNanumMyeongjo-${hash}`;
        if (coverage?.has(OVERFLOW_MARK.codePointAt(0)!) && coverage.has(MISSING_GLYPH.codePointAt(0)!)
            && (GlobalFonts.has(family) || GlobalFonts.register(bytes, family))) {
            return { hash, family, coverage };
        }
    } catch {
        // Malformed cmap data may throw while parsing the font directory.
    }
    throw new ServiceRecordFormUnavailableError();
}

async function loadOnce<T>(cache: Map<string, Promise<T>>, path: string, read: (path: string) => Promise<T>): Promise<T> {
    let pending = cache.get(path);
    if (!pending) {
        pending = read(path);
        cache.set(path, pending);
    }
    try {
        return await pending;
    } catch (error) {
        if (cache.get(path) === pending) cache.delete(path);
        throw error;
    }
}

const Segmenter = (Intl as unknown as {
    Segmenter: new (locale?: string, options?: { granularity: "grapheme" }) => {
        segment(input: string): Iterable<{ segment: string }>;
    };
}).Segmenter;
const graphemeSegmenter = new Segmenter("ko", { granularity: "grapheme" });

// These are the strong scripts in the bundled NanumMyeongjo cmap. Common
// characters (including digits and punctuation) travel with the adjoining run.
const NEUTRAL_SCRIPTS = "\\p{Script=Common}\\p{Script=Inherited}";
const HANGUL_OR_NEUTRAL = new RegExp(`^[\\p{Script=Hangul}${NEUTRAL_SCRIPTS}]*$`, "u");
const FONT_SCRIPT_RUN = new RegExp(`[${NEUTRAL_SCRIPTS}]*(?:${
    ["Hangul", "Latin", "Greek", "Cyrillic", "Hiragana", "Katakana"].map((name) => {
        const script = `\\p{Script=${name}}`;
        return `${script}[${script}${NEUTRAL_SCRIPTS}]*`;
    }).join("|")
})`, "gu");

interface Ink {
    left: number;
    right: number;
    ascent: number;
    descent: number;
    mixedScripts?: true;
}

function inkFromMetrics(metrics: ReturnType<SKRSContext2D["measureText"]>): Ink {
    return {
        left: metrics.actualBoundingBoxLeft,
        right: metrics.actualBoundingBoxRight,
        ascent: metrics.actualBoundingBoxAscent,
        descent: metrics.actualBoundingBoxDescent,
    };
}

interface TextLine {
    text: string;
    points: number;
    x: number;
    y: number;
}

class Typesetter {
    private readonly folded = new Map<string, string[]>();
    private readonly metrics = new Map<string, Ink>();
    private readonly runMetrics = new Map<string, ReturnType<SKRSContext2D["measureText"]>>();
    private points = 0;

    constructor(private readonly font: LoadedFont, private readonly context: SKRSContext2D) {}

    glyphs(value: string): string[] {
        const memoized = this.folded.get(value);
        if (memoized) return memoized;
        const folded = value.normalize("NFC").replace(/\s+/gu, " ").trim();
        const glyphs = Array.from(graphemeSegmenter.segment(folded), ({ segment }) =>
            Array.from(segment).every((char) => this.font.coverage.has(char.codePointAt(0)!)) ? segment : MISSING_GLYPH);
        this.folded.set(value, glyphs);
        return glyphs;
    }

    private measure(text: string, points: number): Ink {
        const key = `${points}:${text}`;
        const cached = this.metrics.get(key);
        if (cached) return cached;
        if (this.points !== points) {
            this.context.font = fontCss(points, this.font.family);
            this.points = points;
        }
        const metrics = this.context.measureText(text);
        const runs = HANGUL_OR_NEUTRAL.test(text) ? null : text.match(FONT_SCRIPT_RUN);
        const ink = runs && runs.length > 1
            ? this.measureRuns(runs, points, metrics.width)
            : inkFromMetrics(metrics);
        this.metrics.set(key, ink);
        return ink;
    }

    private measureRuns(runs: string[], points: number, width: number): Ink {
        // Canvas 0.1.100 advances the whole string but reports only the first
        // shaping run's ink. Measure script runs separately and union their
        // ink at the advances used when fillText draws the unbroken string.
        let advance = 0;
        let left = -Infinity;
        let right = -Infinity;
        let ascent = -Infinity;
        let descent = -Infinity;
        for (const [i, run] of runs.entries()) {
            const key = `${points}:${run}`;
            let metrics = this.runMetrics.get(key);
            if (!metrics) {
                metrics = this.context.measureText(run);
                this.runMetrics.set(key, metrics);
            }
            const {
                width: runWidth, actualBoundingBoxLeft: runLeft, actualBoundingBoxRight: runRight,
                actualBoundingBoxAscent: runAscent, actualBoundingBoxDescent: runDescent,
            } = metrics;
            // Anchor the last run to the full advance to avoid cumulative rounding.
            const x = i === runs.length - 1 ? width - runWidth : advance;
            advance += runWidth;
            if (!runLeft && !runRight && !runAscent && !runDescent) continue;
            left = Math.max(left, runLeft - x);
            right = Math.max(right, runRight + x);
            ascent = Math.max(ascent, runAscent);
            descent = Math.max(descent, runDescent);
        }
        return left === -Infinity
            ? { left: 0, right: 0, ascent: 0, descent: 0 }
            : { left, right, ascent, descent, mixedScripts: true };
    }

    wrap(glyphs: readonly string[], points: number, width: number, fixedOrigin = false): string[] {
        const lines = [];
        for (let start = 0; start < glyphs.length;) {
            let length = 1;
            let line = glyphs[start]!;
            let candidate = "";
            // Grow a line only until the first unfit grapheme; whitespace is never discarded.
            for (; start + length <= glyphs.length; length++) {
                candidate += glyphs[start + length - 1]!;
                const { left, right, mixedScripts } = this.measure(candidate, points);
                // Newly corrected annex lines also need to account for overhang at their fixed origin.
                if (left + right > width || (fixedOrigin && mixedScripts && right > width)) break;
                line = candidate;
            }
            lines.push(line);
            start += Math.max(1, length - 1);
        }
        return lines;
    }

    centered(text: string, points: number, box: ServiceRecordFormBox): TextLine | null {
        const [left, top, right, bottom] = box;
        const ink = this.measure(text, points);
        if (ink.left + ink.right + 2 * INK_GUARD > right - left
            || ink.ascent + ink.descent + 2 * INK_GUARD > bottom - top) return null;
        return {
            text, points,
            x: (left + right + ink.left - ink.right) / 2,
            y: (top + bottom + ink.ascent - ink.descent) / 2,
        };
    }

    private multiline(glyphs: string[], points: number, box: ServiceRecordFormBox): TextLine[] | null {
        const [left, top, right, bottom] = box;
        const width = right - left - 2 * INK_GUARD;
        const fitted: TextLine[] = [];
        let lastBaseline = 0;
        let lastDescent = 0;
        for (const text of this.wrap(glyphs, points, width)) {
            const ink = this.measure(text, points);
            const baseline = fitted.length === 0
                ? top + INK_GUARD + Math.max(0, ink.ascent)
                : lastBaseline + Math.max(points * S * 1.12, lastDescent + ink.ascent + INK_GUARD);
            const x = Math.max(left, left + INK_GUARD + ink.left);
            if (x + ink.right + INK_GUARD > right || baseline + Math.max(0, ink.descent) + INK_GUARD > bottom) {
                return null;
            }
            fitted.push({ text, points, x, y: baseline });
            lastBaseline = baseline;
            lastDescent = ink.descent;
        }
        return fitted;
    }

    fit(glyphs: string[], { box, kind }: ServiceRecordFormArea): TextLine[] | null {
        const text = kind === "text" ? glyphs.join("") : "";
        for (let points = MAX_POINTS; points >= MIN_POINTS; points -= POINT_STEP) {
            if (kind === "multiline") {
                const lines = this.multiline(glyphs, points, box);
                if (lines) return lines;
            } else {
                const line = this.centered(text, points, box);
                if (line) return [line];
            }
        }
        return null;
    }
}

function fontCss(points: number, family: string): string {
    return `${points * S}px "${family}"`;
}

interface FormLayout {
    withHeader: boolean;
    text: TextLine[];
    marks: Array<{ area: ServiceRecordFormArea; value: string }>;
}

function drawMarks(context: SKRSContext2D, marks: FormLayout["marks"], surface: SignatureSurface | undefined) {
    let maxWidth = 0;
    let maxHeight = 0;
    const prepared = marks.map(({ area, value }) => {
        const png = area.kind === "signature" && value.length <= MAX_SIGNATURE_LENGTH && SIGNATURE_PATTERN.test(value)
            ? parseSignaturePng(Buffer.from(value.slice(SIGNATURE_PREFIX.length), "base64"))
            : null;
        if (png) {
            maxWidth = Math.max(maxWidth, png.width);
            maxHeight = Math.max(maxHeight, png.height);
        }
        return { area, png };
    });

    // Only compressed bytes are held for multiple cells. Inflate one cell at a time.
    for (const { area, png } of prepared) {
        if (area.kind === "check") {
            drawCheck(context, area.box);
        } else if (png) {
            const rows = decodeSignatureRows(png);
            if (!rows) continue;
            surface ??= {
                scratch: createCanvas(png.width, png.height),
                imageData: new ImageData(maxWidth, maxHeight),
            };
            if (maxWidth > surface.imageData.width || maxHeight > surface.imageData.height) {
                surface.imageData = new ImageData(
                    Math.max(maxWidth, surface.imageData.width),
                    Math.max(maxHeight, surface.imageData.height),
                );
            }
            drawSignature(context, png, rows, surface, area.box);
        }
    }
    return surface;
}

interface OverflowEntry {
    heading: string;
    glyphs: string[];
}

function overflowHeading(page: ServiceRecordFormPage, id: string): string {
    const suffix = / ([1-5])$/.exec(id);
    if (suffix) {
        const session = page.sessions.find(({ slot }) => slot === Number(suffix[1]));
        if (session) {
            const index = session.sessionIndex === null ? "" : `${session.sessionIndex}회차 · `;
            return `${index}${session.month}/${session.day} · ${id.slice(0, -suffix[0].length)}`;
        }
    }
    return page.runFirstSessionIndex === null ? id : `${page.runFirstSessionIndex}회차부터 · ${id}`;
}

function layoutFormPage(
    page: ServiceRecordFormPage,
    boxes: ReadonlyMap<string, ServiceRecordFormArea>,
    typesetter: Typesetter,
    overflow: OverflowEntry[],
): FormLayout {
    const values = new Map<string, string>();
    for (const { id, value } of page.fields) {
        if (typeof id === "string" && boxes.has(id) && typeof value === "string") values.set(id, value);
    }

    const text: TextLine[] = [];
    const marks: FormLayout["marks"] = [];
    for (const [id, area] of boxes) {
        const value = values.get(id);
        if (!value) continue;
        if (area.kind === "check" || area.kind === "signature") {
            if (area.kind === "signature" || value === CHECKBOX_CHECKED_VALUE) marks.push({ area, value });
            continue;
        }

        const glyphs = typesetter.glyphs(value);
        if (glyphs.length === 0) continue;
        const lines = typesetter.fit(glyphs, area);
        if (lines) {
            text.push(...lines);
        } else {
            const mark = typesetter.centered(OVERFLOW_MARK, MIN_POINTS, area.box);
            if (!mark) throw new ServiceRecordFormUnavailableError();
            text.push(mark);
            overflow.push({ heading: overflowHeading(page, id), glyphs });
        }
    }
    return { withHeader: page.withHeader, text, marks };
}

function drawText(context: SKRSContext2D, family: string, lines: TextLine[]): void {
    let previousPoints = 0;
    for (const { text, points, x, y } of lines) {
        if (previousPoints !== points) {
            context.font = fontCss(points, family);
            previousPoints = points;
        }
        context.fillText(text, x, y);
    }
}

function drawAnnex(context: SKRSContext2D, family: string, lines: string[]): void {
    context.font = fontCss(16, family);
    const title = "별지";
    context.fillText(title, (WIDTH - context.measureText(title).width) / 2, 49 * S);
    context.font = fontCss(ANNEX_POINTS, family);
    const left = (WIDTH - ANNEX_WIDTH) / 2;
    lines.forEach((line, i) => context.fillText(line, left, 72 * S + i * ANNEX_LEADING));
}

interface ServiceRecordFormRendererOptions {
    boxes?: ReadonlyMap<string, ServiceRecordFormArea>;
    templatePath?: string;
    fontPath?: string;
}

interface RenderedServiceRecordFormPage {
    png: Buffer;
    pageCount: number;
    stamp: string;
}

export class ServiceRecordFormRenderer {
    private measureContext?: SKRSContext2D;
    private pageSurface?: { canvas: Canvas; context: SKRSContext2D };
    private signatureSurface?: SignatureSurface;

    constructor(private readonly options: ServiceRecordFormRendererOptions = {}) {}

    async render(pages: readonly ServiceRecordFormPage[], page: number): Promise<RenderedServiceRecordFormPage> {
        if (!Number.isInteger(page) || page < 1) throw new ServiceRecordFormPageOutOfRangeError();
        const [template, font] = await Promise.all([
            loadOnce(templates, this.options.templatePath ?? TEMPLATE_PATH, readTemplate),
            loadOnce(fonts, this.options.fontPath ?? FONT_PATH, readFont),
        ]);
        // Keep measurement, repaint, and PNG encoding synchronous. An overlapping
        // call must not touch these surfaces until this call has encoded its page.
        const measureContext = this.measureContext ??= createCanvas(1, 1).getContext("2d");
        const typesetter = new Typesetter(font, measureContext);
        const overflow: OverflowEntry[] = [];
        const boxes = this.options.boxes ?? SERVICE_RECORD_FORM_BOXES;
        const laidOut = pages.map((formPage) => layoutFormPage(formPage, boxes, typesetter, overflow));
        const annex = overflow.flatMap(({ heading, glyphs }) => [
            ...typesetter.wrap(typesetter.glyphs(heading), ANNEX_POINTS, ANNEX_WIDTH, true),
            ...typesetter.wrap(glyphs, ANNEX_POINTS, ANNEX_WIDTH, true),
        ]);
        const pageCount = laidOut.length + Math.ceil(annex.length / ANNEX_LINES);
        if (page > pageCount) throw new ServiceRecordFormPageOutOfRangeError();

        const stamp = createHash("sha256")
            .update(RENDER_CONTRACT)
            .update(SERVICE_RECORD_FORM_TEMPLATE_SHA256)
            .update(font.hash)
            .update(JSON.stringify([...boxes]))
            .update(JSON.stringify(pages))
            .digest("hex").slice(0, 32);

        if (!this.pageSurface) {
            const canvas = createCanvas(WIDTH, HEIGHT);
            // Set alpha once. Reapplying the option can allocate another full-size raster.
            this.pageSurface = { canvas, context: canvas.getContext("2d", { alpha: false }) };
        }
        const { canvas, context } = this.pageSurface;
        // Repaint the entire reused surface, including the blank background of annex pages.
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, WIDTH, HEIGHT);
        const layout = laidOut[page - 1];
        if (layout) {
            context.drawImage(template, 0, 0);
            if (!layout.withHeader) context.fillRect(0, 0, WIDTH, CONTINUATION_BAND_PX);
        }

        context.fillStyle = "#000000";
        context.strokeStyle = "#000000";
        context.textAlign = "left";
        context.textBaseline = "alphabetic";
        if (layout) {
            drawText(context, font.family, layout.text);
            this.signatureSurface = drawMarks(context, layout.marks, this.signatureSurface);
        } else {
            const start = (page - laidOut.length - 1) * ANNEX_LINES;
            drawAnnex(context, font.family, annex.slice(start, start + ANNEX_LINES));
        }
        return { png: canvas.toBuffer("image/png"), pageCount, stamp };
    }
}
