import { deflateSync, inflateSync } from "node:zlib";
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";

type Pixel = readonly [red: number, green: number, blue: number];
interface RgbImage {
    width: number;
    height: number;
    rgb: Uint8Array;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_POLYNOMIAL = 0xedb88320;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc >>> 1) ^ (crc & 1 ? CRC_POLYNOMIAL : 0);
    }
    return crc;
});

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(name: string, data: Uint8Array): Buffer {
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length, 0);
    chunk.write(name, 4, 4, "ascii");
    chunk.set(data, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return chunk;
}

export function encodeTestPng(width: number, height: number, paint: (x: number, y: number) => Pixel): Uint8Array {
    return encodeTestPngWithWhiteRows(width, height, height, paint);
}

export function encodeTestPngWithWhiteRows(
    width: number, height: number, paintedRows: number, paint: (x: number, y: number) => Pixel,
): Uint8Array {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;

    const rowSize = width * 3 + 1;
    const rows = Buffer.alloc(rowSize * height);
    for (let y = 0; y < paintedRows; y += 1) {
        let offset = y * rowSize + 1; // Filter 0.
        for (let x = 0; x < width; x += 1) {
            const pixel = paint(x, y);
            rows[offset++] = pixel[0];
            rows[offset++] = pixel[1];
            rows[offset++] = pixel[2];
        }
    }
    for (let row = paintedRows * rowSize; row < rows.length; row += rowSize) {
        rows.fill(255, row + 1, row + rowSize); // Leave the scanline filter at 0.
    }
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", deflateSync(rows)),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function paeth(left: number, up: number, upperLeft: number): number {
    const prediction = left + up - upperLeft;
    const dl = Math.abs(prediction - left);
    const du = Math.abs(prediction - up);
    const dul = Math.abs(prediction - upperLeft);
    if (dl <= du && dl <= dul) return left;
    return du <= dul ? up : upperLeft;
}

function unfilterRows(rows: Buffer, stride: number, bytesPerPixel: number): void {
    for (let row = 0; row < rows.length; row += stride + 1) {
        const filter = rows[row];
        if (filter === 0) continue;
        if (filter > 4) throw new Error("Invalid PNG row filter");
        for (let x = 0; x < stride; x += 1) {
            const offset = row + 1 + x;
            const left = x >= bytesPerPixel ? rows[offset - bytesPerPixel] : 0;
            const up = row > 0 ? rows[offset - stride - 1] : 0;
            const upperLeft = row > 0 && x >= bytesPerPixel ? rows[offset - stride - 1 - bytesPerPixel] : 0;
            const predictor = filter === 1 ? left : filter === 2 ? up : filter === 3
                ? (left + up) >>> 1 : paeth(left, up, upperLeft);
            rows[offset] = (rows[offset] + predictor) & 255;
        }
    }
}

export function decodePngToRgb(bytes: Uint8Array): RgbImage {
    const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)
        || png.readUInt32BE(8) !== 13 || png.toString("latin1", 12, 16) !== "IHDR") {
        throw new Error("Missing PNG header");
    }
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const color = png[25];
    if (!width || !height || png[24] !== 8 || (color !== 2 && color !== 6)
        || png[26] !== 0 || png[27] !== 0 || png[28] !== 0) {
        throw new Error("Expected an 8-bit, non-interlaced RGB or RGBA PNG");
    }

    const idat: Buffer[] = [];
    let ended = false;
    for (let offset = 8; offset + 12 <= png.length;) {
        const length = png.readUInt32BE(offset);
        const crcOffset = offset + 8 + length;
        const next = crcOffset + 4;
        if (next > png.length || crc32(png.subarray(offset + 4, crcOffset)) !== png.readUInt32BE(crcOffset)) {
            throw new Error("Invalid PNG chunk");
        }
        const type = png.toString("latin1", offset + 4, offset + 8);
        if (type === "IDAT") idat.push(png.subarray(offset + 8, crcOffset));
        if (type === "IEND") {
            ended = length === 0 && next === png.length;
            break;
        }
        offset = next;
    }
    if (!ended || idat.length === 0) throw new Error("Incomplete PNG image");

    const bytesPerPixel = color === 2 ? 3 : 4;
    const stride = width * bytesPerPixel;
    const expectedSize = height * (stride + 1);
    const rows = inflateSync(Buffer.concat(idat), { maxOutputLength: expectedSize });
    if (rows.length !== expectedSize) throw new Error("Invalid PNG raster length");
    unfilterRows(rows, stride, bytesPerPixel);

    const rgb = new Uint8Array(width * height * 3);
    let destination = 0;
    for (let y = 0; y < height; y += 1) {
        const row = y * (stride + 1) + 1;
        for (let source = row; source < row + stride; source += bytesPerPixel) {
            rgb[destination++] = rows[source];
            rgb[destination++] = rows[source + 1];
            rgb[destination++] = rows[source + 2];
        }
    }
    return { width, height, rgb };
}

export async function readPdfPageImages(pdfBytes: Uint8Array): Promise<RgbImage[]> {
    const document = await PDFDocument.load(pdfBytes);
    return document.getPages().map((page, index) => {
        const objects = page.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
        const images = (objects?.keys() ?? [])
            .map((key) => objects?.lookup(key))
            .filter((object): object is PDFRawStream => object instanceof PDFRawStream
                && object.dict.lookup(PDFName.of("Subtype")) === PDFName.of("Image"));
        const [image] = images;
        if (images.length !== 1) throw new Error(`Expected one image on PDF page ${index + 1}, found ${images.length}`);

        const width = image.dict.lookup(PDFName.of("Width"), PDFNumber).asNumber();
        const height = image.dict.lookup(PDFName.of("Height"), PDFNumber).asNumber();
        const rgb = Uint8Array.from(decodePDFRawStream(image).decode());
        if (image.dict.lookup(PDFName.of("ColorSpace")) !== PDFName.of("DeviceRGB")
            || image.dict.lookup(PDFName.of("BitsPerComponent"), PDFNumber).asNumber() !== 8
            || rgb.length !== width * height * 3) {
            throw new Error(`Expected 8-bit RGB image on PDF page ${index + 1}`);
        }
        return { width, height, rgb };
    });
}
