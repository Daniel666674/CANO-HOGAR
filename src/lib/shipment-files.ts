// Files of a container (BL, factura comercial, lista de empaque, declaración de importación…): PDF, photos, Word or Excel.
// Stored in the database like product photos. Attaching a file to a document of the checklist marks it received.
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { shipmentDocs, shipmentFiles, shipments, users } from "@/db/schema";
import { InventoryError } from "@/lib/inventory";
import { todayISO } from "@/lib/format";

/** In the app the request itself is capped (~4.5 MB on Vercel); by WhatsApp files come straight from Meta. */
export const MAX_FILE_BYTES = 8_000_000;
export const MAX_UPLOAD_BYTES = 4_000_000;
export const MAX_FILES_PER_SHIPMENT = 60;

export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const DOC = "application/msword";
export const XLS = "application/vnd.ms-excel";
export type FileType = "application/pdf" | "image/jpeg" | "image/png" | "image/webp" | typeof DOCX | typeof XLSX | typeof DOC | typeof XLS;
const EXT: Record<FileType, string> = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", [DOCX]: "docx", [XLSX]: "xlsx", [DOC]: "doc", [XLS]: "xls",
};
/** What people call each kind of file. */
export const KIND_LABEL: Record<FileType, string> = {
  "application/pdf": "PDF", "image/jpeg": "foto", "image/png": "foto", "image/webp": "foto", [DOCX]: "Word", [XLSX]: "Excel", [DOC]: "Word", [XLS]: "Excel",
};
export const isOffice = (mime: string) => mime === DOCX || mime === XLSX || mime === DOC || mime === XLS;
/** For the file picker and WhatsApp: everything we keep. */
export const ACCEPT = "application/pdf,image/*,.doc,.docx,.xls,.xlsx";
export const OFFICE_NAME = /\.(docx?|xlsx?)$/i;

const has = (b: Buffer, text: string, utf16 = false) => b.includes(Buffer.from(text, utf16 ? "utf16le" : "latin1"));

/**
 * What the file really is, from its content (the name or the browser's type can lie). Word and Excel files with
 * macros (code that runs when opened) are not kept: null.
 */
export function sniff(b: Buffer): FileType | null {
  if (b.length < 12) return null;
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  // .docx / .xlsx are zip files whose parts are named word/… or xl/…
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    if (has(b, "vbaProject.bin") || has(b, "macroEnabled")) return null;
    if (has(b, "word/")) return DOCX;
    if (has(b, "xl/")) return XLSX;
    return null;
  }
  // .doc / .xls (Office 97–2003): a compound file with a WordDocument or Workbook stream.
  if (b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
    if (has(b, "_VBA_PROJECT", true) || has(b, "Macros", true)) return null;
    if (has(b, "WordDocument", true)) return DOC;
    if (has(b, "Workbook", true) || has(b, "Book", true)) return XLS;
    return null;
  }
  return null;
}

/** A clean file name with the right extension: "BL MSKU 2207814.pdf". */
export function fileName(raw: string | null | undefined, type: FileType, fallback: string) {
  const base = String(raw ?? "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || fallback;
  return `${base}.${EXT[type]}`;
}

/**
 * The document of the checklist with this name, created if the container does not have it yet
 * ("Certificado de origen", "Póliza", "Declaración de importación"…). Matching ignores case and accents.
 */
export async function ensureDoc(shipmentId: number, label: string) {
  const clean = label.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!clean) throw new InventoryError("Falta el nombre del documento.");
  const key = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s*\(.*\)$/, "").trim();
  const docs = await db.select().from(shipmentDocs).where(eq(shipmentDocs.shipmentId, shipmentId));
  const found = docs.find((d) => key(d.label) === key(clean));
  if (found) return { id: found.id, label: found.label, created: false };
  const [d] = await db.insert(shipmentDocs).values({ shipmentId, kind: "other", label: clean, required: false }).returning({ id: shipmentDocs.id });
  return { id: d.id, label: clean, created: true };
}

export async function addShipmentFile(input: { shipmentId: number; docId?: number | null; name?: string | null; data: Buffer; userId: number; source?: "app" | "whatsapp"; waMediaId?: string | null }) {
  const type = sniff(input.data);
  if (!type) throw new InventoryError("Solo se pueden guardar PDF, fotos (JPG, PNG, WEBP), Word o Excel, y sin macros.");
  if (input.data.length > MAX_FILE_BYTES) throw new InventoryError(`El archivo pesa más de ${Math.round(MAX_FILE_BYTES / 1e6)} MB.`);
  const [s] = await db.select({ id: shipments.id, container: shipments.container }).from(shipments).where(eq(shipments.id, input.shipmentId));
  if (!s) throw new InventoryError("Contenedor no encontrado.");
  let doc: typeof shipmentDocs.$inferSelect | undefined;
  if (input.docId) {
    [doc] = await db.select().from(shipmentDocs).where(and(eq(shipmentDocs.id, input.docId), eq(shipmentDocs.shipmentId, s.id)));
    if (!doc) throw new InventoryError("Ese documento no es de este contenedor.");
  }
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(shipmentFiles).where(eq(shipmentFiles.shipmentId, s.id));
  if (n >= MAX_FILES_PER_SHIPMENT) throw new InventoryError(`Este contenedor ya tiene ${n} archivos: borra alguno antes de subir más.`);
  const name = fileName(input.name, type, `${doc?.label.replace(/\s*\(.*\)$/, "") ?? "Documento"} ${s.container}`);
  return db.transaction(async (tx) => {
    const [f] = await tx.insert(shipmentFiles).values({
      shipmentId: s.id, docId: doc?.id ?? null, name, mime: type, bytes: input.data.length, data: input.data, source: input.source ?? "app", waMediaId: input.waMediaId ?? null, createdBy: input.userId,
    }).returning({ id: shipmentFiles.id });
    if (doc && !doc.receivedOn) await tx.update(shipmentDocs).set({ receivedOn: todayISO() }).where(eq(shipmentDocs.id, doc.id));
    return { id: f.id, name, docLabel: doc?.label ?? null, marked: !!doc && !doc.receivedOn };
  });
}

/** The files of a container, without their content. */
export async function listShipmentFiles(shipmentId: number) {
  return db.select({
    id: shipmentFiles.id, docId: shipmentFiles.docId, name: shipmentFiles.name, mime: shipmentFiles.mime, bytes: shipmentFiles.bytes,
    source: shipmentFiles.source, createdAt: shipmentFiles.createdAt, by: users.name,
  }).from(shipmentFiles).leftJoin(users, eq(users.id, shipmentFiles.createdBy))
    .where(eq(shipmentFiles.shipmentId, shipmentId)).orderBy(asc(shipmentFiles.docId), desc(shipmentFiles.id));
}
export type ShipmentFile = Awaited<ReturnType<typeof listShipmentFiles>>[number];

export async function getShipmentFile(id: number) {
  const [f] = await db.select().from(shipmentFiles).where(eq(shipmentFiles.id, id));
  return f ?? null;
}

export async function deleteShipmentFile(id: number, shipmentId: number) {
  await db.delete(shipmentFiles).where(and(eq(shipmentFiles.id, id), eq(shipmentFiles.shipmentId, shipmentId)));
}

/** Files not tied to any document of the checklist. */
export const looseFiles = (files: ShipmentFile[]) => files.filter((f) => f.docId == null);
export const filesOf = (files: ShipmentFile[], docId: number) => files.filter((f) => f.docId === docId);
export const sizeLabel = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
