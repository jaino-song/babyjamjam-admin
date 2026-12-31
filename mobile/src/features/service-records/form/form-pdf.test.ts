/** @jest-environment node */
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from "pdf-lib";

import { buildServiceRecordFormPdf } from "./form-pdf";
import { decodePngToRgb, encodeTestPng, readPdfPageImages } from "./form-pixels.testing";

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
    return [
        a * g + b * i, a * h + b * j,
        c * g + d * i, c * h + d * j,
        e * g + f * i + k, e * h + f * j + l,
    ];
}

function imageDrawMatrices(operators: string): Matrix[] {
    let current = IDENTITY;
    const stack: Matrix[] = [];
    const draws: Matrix[] = [];
    const operands: string[] = [];

    // Read the subset of PDF operators emitted by pdf-lib's drawImage.
    for (const token of operators.trim().split(/\s+/)) {
        if (token === "q" && operands.length === 0) {
            stack.push(current);
        } else if (token === "Q" && operands.length === 0) {
            const saved = stack.pop();
            if (!saved) throw new Error("Unbalanced PDF graphics state");
            current = saved;
        } else if (token === "cm" && operands.length === 6) {
            // The operand transform is applied first: M × CTM.
            current = multiply(operands.map(Number) as Matrix, current);
            operands.length = 0;
        } else if (token === "Do" && operands.length === 1 && operands[0].startsWith("/")) {
            draws.push(current);
            operands.length = 0;
        } else if (token.startsWith("/") || /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) {
            operands.push(token);
        } else {
            throw new Error(`Unexpected PDF draw token: ${token}`);
        }
    }
    if (stack.length || operands.length) throw new Error("Incomplete PDF graphics state");
    return draws;
}

it("uses the restored graphics state for a draw after Q", () => {
    expect(imageDrawMatrices("q 595 0 0 842 0 0 cm Q /X Do")).toEqual([[1, 0, 0, 1, 0, 0]]);
});

it("applies each cm operand before the current matrix", () => {
    expect(imageDrawMatrices("q 2 0 0 3 0 0 cm 1 0 0 1 4 5 cm /X Do Q"))
        .toEqual([[2, 0, 0, 3, 8, 15]]);
});

// Built with Python struct/zlib from two hand-filtered Paeth rows. At the
// bottom-right red channel, left=25, up=40, upper-left=30 gives distances 10, 5, 5.
const PAETH_TIE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGORk1fg4uJi+f37N5ACABS7A5OemRCAAAAAAElFTkSuQmCC";

it("decodes a standalone RGBA PNG with all five row filters to known RGB pixels", () => {
    // Constructed independently with Python struct/zlib, with filters 0–4 in row order.
    const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAAFCAYAAABvsz2cAAAAM0lEQVR4nGPgEpH7r2Fk08DIJ6F0Ql5efhcTCzOjJSsrKyMzt6D4LxERkWMsTMws30AiAMaFCBJ65OxOAAAAAElFTkSuQmCC",
        "base64",
    );

    expect(decodePngToRgb(png)).toEqual({
        width: 2, height: 5,
        rgb: Uint8Array.of(
            10, 20, 30, 40, 50, 60,
            14, 24, 34, 45, 55, 65,
            18, 27, 35, 50, 60, 70,
            20, 30, 40, 55, 65, 75,
            22, 33, 44, 60, 70, 80,
        ),
    });
});

it("decodes Paeth rows by choosing up when up and upper-left tie for closest", () => {
    const png = Buffer.from(PAETH_TIE_PNG, "base64");

    expect(decodePngToRgb(png)).toEqual({
        width: 2, height: 2,
        rgb: Uint8Array.of(
            30, 31, 32, 40, 41, 42,
            25, 26, 27, 50, 51, 52,
        ),
    });
});

it("rejects the Paeth PNG when one byte of the IEND CRC changes", () => {
    const png = Buffer.from(PAETH_TIE_PNG, "base64");
    png[png.length - 1] ^= 1;

    expect(() => decodePngToRgb(png)).toThrow("Invalid PNG chunk");
});

it("draws the input PNGs full-page with their original pixels in order", async () => {
    const inputs = [
        encodeTestPng(3, 2, (x, y) => [60 + x * 10, y * 80, 39]),
        encodeTestPng(3, 2, (x, y) => [60 + x * 10, 100 + y * 30, 40]),
        encodeTestPng(3, 2, (x, y) => [20 + y * 40, x * 100, 41]),
    ];
    const expected = inputs.map(decodePngToRgb);
    expect(new Set(expected.map(({ rgb }) => Buffer.from(rgb).toString("hex"))).size).toBe(3);

    const bytes = await buildServiceRecordFormPdf(inputs);
    const document = await PDFDocument.load(bytes);

    expect(document.getPages().map((page) => page.getSize())).toEqual([
        { width: 595, height: 842 }, { width: 595, height: 842 }, { width: 595, height: 842 },
    ]);
    for (const page of document.getPages()) {
        const contents = page.node.Contents();
        const streams = contents instanceof PDFArray
            ? contents.asArray().map((ref) => document.context.lookup(ref)) : [contents];
        const operators = streams.map((stream) => {
            if (!(stream instanceof PDFRawStream)) throw new Error("Expected a page content stream");
            return Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
        }).join("\n");
        expect(imageDrawMatrices(operators)).toEqual([[595, 0, 0, 842, 0, 0]]);
    }
    expect(await readPdfPageImages(bytes)).toEqual(expected);
});

it.each([0, 2])("rejects a PDF page with %d image objects", async (count) => {
    const document = await PDFDocument.create();
    const page = document.addPage();
    for (let i = 0; i < count; i += 1) {
        page.drawImage(await document.embedPng(encodeTestPng(1, 1, () => [i, 0, 0])));
    }

    await expect(readPdfPageImages(await document.save())).rejects.toThrow();
});
