// Reads spreadsheets sent to Sofía (Excel .xlsx and CSV/TXT) into plain rows of text. No external library: an .xlsx
// is a zip of XML files, so we unzip the parts we need and read the cells. Dates come out as AAAA-MM-DD.
import { inflateRawSync } from "node:zlib";
import { parseCsv } from "@/lib/csv";

export interface Sheet { name: string; rows: string[][] }

const MAX_ROWS = 3000, MAX_COLS = 60;

/** The files inside a zip, by name (only the ones `want` accepts). */
function unzip(b: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("no es un archivo de Excel válido");
  const entries = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  for (let k = 0; k < entries && p + 46 <= b.length; k++) {
    if (b.readUInt32LE(p) !== 0x02014b50) break;
    const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20);
    const nameLen = b.readUInt16LE(p + 28), extraLen = b.readUInt16LE(p + 30), commentLen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const name = b.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (!want(name) || b.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(start, start + size);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, inflateRawSync(raw, { maxOutputLength: 60_000_000 }));
  }
  return out;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m);
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join("");

const colIndex = (ref: string) => {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "A";
  return [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
};

/** Excel day number → AAAA-MM-DD (Excel counts from 1899-12-30). */
export const excelDate = (n: number) => new Date(Date.UTC(1899, 11, 30) + Math.round(n * 864e5)).toISOString().slice(0, 10);
const BUILTIN_DATES = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

export function readXlsx(b: Buffer): Sheet[] {
  const files = unzip(b, (n) => n === "xl/workbook.xml" || n === "xl/_rels/workbook.xml.rels" || n === "xl/sharedStrings.xml" || n === "xl/styles.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(n));
  const wb = files.get("xl/workbook.xml")?.toString("utf8");
  if (!wb) throw new Error("no es un archivo de Excel válido");
  const rels = new Map([...(files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "").matchAll(/<Relationship\b[^>]*>/g)]
    .map((m) => [attr(m[0], "Id") ?? "", attr(m[0], "Target") ?? ""]));
  const shared = [...(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
  // Which cell styles are dates: built-in date formats, or custom ones with d / m / y in the code.
  const styles = files.get("xl/styles.xml")?.toString("utf8") ?? "";
  const custom = new Map([...styles.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [Number(attr(m[0], "numFmtId")), unxml(attr(m[0], "formatCode") ?? "")]));
  const xfs = styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "";
  const isDate = [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    const code = custom.get(id)?.replace(/"[^"]*"|\[[^\]]*\]/g, "").toLowerCase();
    return BUILTIN_DATES.has(id) || (!!code && /[dy]/.test(code) && !/^[#0.,%\s]*$/.test(code));
  });

  const out: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unxml(attr(m[0], "name") ?? `Hoja ${out.length + 1}`);
    const target = (rels.get(attr(m[0], "r:id") ?? "") ?? "").replace(/^\/?(xl\/)?/, "");
    const xml = files.get(`xl/${target}`)?.toString("utf8");
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (rows.length >= MAX_ROWS) break;
      const row: string[] = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = c[1], body = c[2] ?? "";
        const at = colIndex(attr(tag, "r") ?? "");
        if (at >= MAX_COLS) continue;
        const t = attr(tag, "t"), v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let val = "";
        if (t === "s") val = shared[Number(v)] ?? "";
        else if (t === "inlineStr") val = texts(body);
        else if (t === "b") val = v === "1" ? "VERDADERO" : "FALSO";
        else if (v != null) {
          const n = Number(v);
          val = t !== "str" && t !== "e" && isDate[Number(attr(tag, "s") ?? 0)] && Number.isFinite(n) && n > 0 ? excelDate(n) : unxml(v);
        }
        while (row.length < at) row.push("");
        row[at] = val.replace(/\s+/g, " ").trim();
      }
      rows.push(row);
    }
    out.push({ name, rows });
  }
  return out;
}

const isXlsx = (b: Buffer) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b.includes("xl/");

/** Any spreadsheet we can read: .xlsx, or CSV / plain text (UTF-8 or Latin-1). Null if it is not one. */
export function readSheets(b: Buffer, name = ""): Sheet[] | null {
  if (isXlsx(b)) return readXlsx(b);
  if (b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return null; // old .xls
  if (b.includes(0)) return null; // binary
  const utf = b.toString("utf8");
  const text = utf.includes("\uFFFD") ? b.toString("latin1") : utf;
  if (!/\.(csv|txt|tsv)$/i.test(name) && !/[,;\t]/.test(text.slice(0, 2000))) return null;
  return [{ name: name || "CSV", rows: parseCsv(text).slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map((c) => c.trim())) }];
}

/** The sheets as text for Sofía: one line per row, cells separated by « | », column letters in the header. */
export function sheetsText(sheets: Sheet[], maxChars = 60_000) {
  const letter = (i: number): string => (i >= 26 ? letter(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
  const parts: string[] = [];
  let used = 0, cut = false;
  for (const s of sheets) {
    const rows = s.rows.map((r, i) => ({ n: i + 1, r })).filter((x) => x.r.some(Boolean));
    if (!rows.length) continue;
    const width = Math.max(...rows.map((x) => x.r.length));
    parts.push(`Hoja «${s.name}» (${rows.length} filas con datos). Columnas: ${Array.from({ length: width }, (_, i) => letter(i)).join(" ")}`);
    for (const { n, r } of rows) {
      const line = `fila ${n}: ${r.join(" | ")}`;
      if (used + line.length > maxChars) { cut = true; break; }
      parts.push(line); used += line.length;
    }
    if (cut) break;
  }
  if (cut) parts.push("…(el archivo sigue; para crear contenedores desde él usa el archivo con columnas: el sistema lee todas las filas)");
  return parts.join("\n");
}
