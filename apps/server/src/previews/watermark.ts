/**
 * Watermark of a security class with `watermark` on (ISO 19650-5, #279; docs/features/SECURITY_CLASSES.md):
 * PDFs downloaded or opened in the PDF viewer carry one line — class · person · time — repeated
 * diagonally over each page and once along the bottom edge. Other formats get the line laid over
 * them in the viewers (FileDto.watermark), not burnt in.
 */
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont } from "pdf-lib";
import { pdfFontBytes } from "../core/formats/pdf-fonts.js";

const TR_ASCII: Record<string, string> = { ı: "i", İ: "I", ş: "s", Ş: "S", ğ: "g", Ğ: "G" }; // i18n-ok: transliteration table

async function readAll(stream: NodeJS.ReadableStream | Uint8Array): Promise<Uint8Array> {
  if (stream instanceof Uint8Array) return stream;
  const chunks: Buffer[] = [];
  for await (const c of stream as AsyncIterable<Buffer | string>) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

/** The PDF with the watermark line on every page. Throws when the PDF cannot be read (encrypted, broken). */
export async function watermarkPdf(source: NodeJS.ReadableStream | Uint8Array, text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await readAll(source), { updateMetadata: false });
  const bytes = pdfFontBytes();
  let font: PDFFont;
  let line = text;
  if (bytes) {
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(bytes.regular, { subset: true });
  } else {
    font = await doc.embedFont(StandardFonts.Helvetica);
    line = text.replace(/[ıİşŞğĞ]/g, (ch) => TR_ASCII[ch] ?? ch).replace(/[^\x20-\x7e -ÿ]/g, "?");
  }
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const diag = Math.hypot(width, height);
    const size = Math.max(10, Math.min(28, (diag * 0.6) / Math.max(1, font.widthOfTextAtSize(line, 1))));
    const angle = Math.atan2(height, width);
    const w = font.widthOfTextAtSize(line, size);
    // Three diagonal copies across the page, light enough to read the drawing through.
    for (const f of [0.3, 0.5, 0.7]) {
      const cx = width * f;
      const cy = height * f;
      page.drawText(line, {
        x: cx - (Math.cos(angle) * w) / 2,
        y: cy - (Math.sin(angle) * w) / 2,
        size,
        font,
        color: rgb(0.75, 0.1, 0.1),
        opacity: 0.18,
        rotate: degrees((angle * 180) / Math.PI),
      });
    }
    page.drawText(line, { x: 12, y: 8, size: 7, font, color: rgb(0.6, 0.05, 0.05), opacity: 0.8 });
  }
  return doc.save();
}
