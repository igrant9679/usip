/**
 * The text of an uploaded document, for reading a client's brief or RFP
 * (proposals step 2, MissionForge review P3).
 *
 *   PDF   → unpdf (knowledgeBase.pdfPages); no OCR, so a scanned PDF has none
 *   DOCX  → word/document.xml out of the zip (node:zlib), paragraphs kept
 *   HTML  → knowledgeBase.htmlToText
 *   text, Markdown, .eml → as written
 *
 * No new dependency: a .docx is a zip, and the one file needed is read from
 * its central directory.
 */
import { inflateRawSync } from "node:zlib";
import { htmlToText, pdfPages } from "./knowledgeBase";

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

/** One file out of a zip archive, or null when it is not there. */
export function zipEntry(buf: Buffer, name: string): Buffer | null {
  // End of central directory: signature 0x06054b50, within the last 64 KB + 22 bytes.
  const min = Math.max(0, buf.length - 65_557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (entry === name) {
      if (buf.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + compressed);
      if (method === 0) return Buffer.from(data);
      // A small file can unpack into gigabytes: past this it is no document.
      if (method === 8) return inflateRawSync(data, { maxOutputLength: 100 * 1024 * 1024 });
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** A Word document's paragraphs as lines. */
export function docxText(buf: Buffer): string {
  const xml = zipEntry(buf, "word/document.xml");
  if (!xml) throw new Error("That Word file could not be read. Save it again as .docx or PDF, or paste the text.");
  return decode(
    xml.toString("utf8")
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<w:br[^>]*\/>/g, "\n")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  ).replace(/\n{3,}/g, "\n\n").trim();
}

/** The text of an uploaded file. Throws a message a person can act on. */
export async function documentText(file: { fileName: string; mimeType?: string; bytes: Buffer }): Promise<string> {
  const name = file.fileName.toLowerCase();
  const type = (file.mimeType ?? "").toLowerCase();
  if (file.bytes.length > MAX_DOCUMENT_BYTES) throw new Error("That file is over 15 MB. Paste the text instead.");
  let text: string;
  if (name.endsWith(".pdf") || type.includes("pdf")) {
    text = (await pdfPages(new Uint8Array(file.bytes))).join("\n\n");
    if (!text.trim()) throw new Error("That PDF has no text in it (it may be a scan). Paste the text instead.");
  } else if (name.endsWith(".docx") || type.includes("officedocument.wordprocessingml")) {
    text = docxText(file.bytes);
  } else if (name.endsWith(".doc")) {
    throw new Error("Old .doc files can't be read. Save it as .docx or PDF, or paste the text.");
  } else if (name.endsWith(".html") || name.endsWith(".htm") || type.includes("html")) {
    text = htmlToText(file.bytes.toString("utf8")).text;
  } else {
    text = file.bytes.toString("utf8");
  }
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
}
