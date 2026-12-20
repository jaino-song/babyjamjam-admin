const PAGE_WIDTH_PT = 595;
const PAGE_HEIGHT_PT = 842;

export async function buildServiceRecordFormPdf(pages: readonly Uint8Array[]): Promise<Uint8Array> {
    const { PDFDocument } = await import("pdf-lib");
    const document = await PDFDocument.create();
    for (const png of pages) {
        const image = await document.embedPng(png);
        // Embed now so pdf-lib can release the decoded raster before the next page.
        await image.embed();
        const page = document.addPage([PAGE_WIDTH_PT, PAGE_HEIGHT_PT]);
        page.drawImage(image, { x: 0, y: 0, width: PAGE_WIDTH_PT, height: PAGE_HEIGHT_PT });
    }
    return document.save();
}
