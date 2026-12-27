/** ZIP reader for office files (xlsx, docx, pptx): entries by name, inflated on demand. */
import { inflateRawSync } from "node:zlib";
import { currentLanguage, tFor, type Translate } from "../../i18n/index.js";

/** Bytes one reader inflates, over all its entries. */
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

export class XlsxError extends Error {}

/** ZIP entries by name (lazy inflate). ZIP64 archives are not supported. */
export function readZip(buf: Buffer, t: Translate = tFor(currentLanguage())): Map<string, () => Buffer> {
  const out = new Map<string, () => Buffer>();
  let eocd = -1;
  for (let p = buf.length - 22; p >= Math.max(0, buf.length - 22 - 0xffff); p--) {
    if (buf.readUInt32LE(p) === 0x06054b50) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError(t("schedule:parse.notZip"));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let left = MAX_TOTAL_BYTES;
  for (let k = 0; k < count; k++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new XlsxError(t("schedule:parse.zipDirectoryCorrupt"));
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    out.set(name, () => {
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new XlsxError(t("schedule:parse.zipEntryCorrupt"));
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + compSize);
      if (method !== 0 && method !== 8) throw new XlsxError(t("schedule:parse.zipCompression", { method }));
      if (size > left) throw new XlsxError(t("works:errors.xlsxTooLarge"));
      let content: Buffer;
      try {
        content = method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
      } catch {
        throw new XlsxError(t("schedule:parse.zipEntryCorrupt"));
      }
      if (content.length !== size) throw new XlsxError(t("schedule:parse.zipEntryCorrupt"));
      left -= size;
      return content;
    });
  }
  return out;
}
