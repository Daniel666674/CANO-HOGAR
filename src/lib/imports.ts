// Imports from China and India through Buenaventura.
//   transit (on the water) -> port (arrived; the document deadline starts) -> received (goods enter the warehouse)
// Documents (BL, packing list, commercial invoice) must be delivered within `docDays` (15) days of arrival.
// Receiving creates "purchase" movements at landed cost: every cost item of the container (src/lib/import-finance.ts),
// real for what was paid and at the estimated TRM for the rest, spread over the products by value.
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { locations, products, shipmentDocs, shipmentLines, shipments, suppliers, users } from "@/db/schema";
import { InventoryError, recordMovementTx } from "@/lib/inventory";
import { todayISO } from "@/lib/format";
import { allowsDecimals, round3, unitShort } from "@/lib/units";
import { costLinesOf, costsOf, validFx } from "@/lib/import-finance";
import { costShipment } from "@/lib/import-costing";

export const SHIPMENT_STATUS_LABEL = { transit: "En tránsito", port: "En puerto", received: "Recibido", cancelled: "Anulado" } as const;
export type ShipmentStatus = keyof typeof SHIPMENT_STATUS_LABEL;
export const DEFAULT_DOCS = [["bl", "BL (conocimiento de embarque)"], ["packing", "Lista de empaque"], ["invoice", "Factura comercial"]] as const;

/** Whole days from a to b ("YYYY-MM-DD"). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

/** Where a shipment stands on its document deadline. */
export function docClock(s: { status: ShipmentStatus; arrivedOn: string | null; docDays: number }, missing: number, today = todayISO()) {
  if (s.status === "cancelled") return { state: "none" as const, label: "Anulado" };
  if (missing === 0) return { state: "done" as const, label: "Documentos completos" };
  if (!s.arrivedOn) return { state: "waiting" as const, label: "El plazo empieza al llegar a puerto" };
  const due = addDays(s.arrivedOn, s.docDays);
  const left = daysBetween(today, due);
  const day = Math.min(s.docDays, Math.max(0, daysBetween(s.arrivedOn, today)));
  if (left < 0) return { state: "late" as const, label: `Plazo vencido hace ${-left} ${-left === 1 ? "día" : "días"}`, due, left, day };
  return { state: left <= 5 ? ("soon" as const) : ("ok" as const), label: left === 0 ? "Vence hoy" : `Quedan ${left} ${left === 1 ? "día" : "días"}`, due, left, day };
}

const opt = (v?: string | null) => (v && v.trim() ? v.trim() : null);

export const NO_NUMBER = "POR ASIGNAR";

/** What the container still lacks, to tell the person after creating it (they can complete it later). */
export function missingInfo(s: { container: string; supplierId: number | null; eta: string | null; etd: string | null; blNumber: string | null; arrivedOn?: string | null }) {
  const out: string[] = [];
  if (s.container.startsWith(NO_NUMBER)) out.push("número de contenedor");
  if (!s.supplierId) out.push("proveedor");
  if (!s.etd && !s.arrivedOn) out.push("zarpe");
  if (!s.eta && !s.arrivedOn) out.push("llegada estimada");
  if (!s.blNumber) out.push("BL");
  return out;
}

const isDate = (v?: string | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const dateOrNull = (v?: string | null) => (isDate(v) ? v! : null);

/**
 * Creates a container with whatever is known. Nothing is required: a missing number becomes "POR ASIGNAR n",
 * unreadable dates or TRM are left empty, a future "arrived" date is taken as the estimated arrival, and the
 * destination falls back to the main warehouse. Everything can be completed later in "Editar datos".
 */
export interface NewShipment {
  container: string; supplierId?: number | null; origin?: string | null; port?: string | null; blNumber?: string | null;
  eta?: string | null; arrivedOn?: string | null; locationId?: number | null; notes?: string | null; userId: number;
  orderedOn?: string | null; etd?: string | null; incoterm?: string | null; fxRate?: number | null; fxAuto?: boolean; nationalized?: boolean;
}
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function createShipment(input: NewShipment) {
  let [loc] = input.locationId ? await db.select().from(locations).where(eq(locations.id, input.locationId)) : [];
  if (!loc || !loc.active) [loc] = await db.select().from(locations).where(eq(locations.active, true)).orderBy(asc(locations.id)).limit(1);
  if (!loc) throw new InventoryError("Primero crea una bodega activa.");
  return db.transaction((tx) => insertShipmentTx(tx, input, loc.id));
}

/** Inserts one container with its three basic documents, inside a transaction (also used to create many at once). */
export async function insertShipmentTx(tx: Tx, input: NewShipment, locationId: number) {
  const orderedOn = dateOrNull(input.orderedOn), etd = dateOrNull(input.etd);
  let eta = dateOrNull(input.eta), arrivedOn = dateOrNull(input.arrivedOn);
  if (arrivedOn && arrivedOn > todayISO()) { eta = eta ?? arrivedOn; arrivedOn = null; }
  const fxRate = input.fxRate != null && validFx(input.fxRate) ? input.fxRate : null;
  const incoterm = INCOTERMS.includes((input.incoterm ?? "").toUpperCase()) ? input.incoterm!.toUpperCase() : "FOB";
  let container = input.container.trim().toUpperCase().replace(/\s+/g, " ");
  if (!container) {
    const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(shipments).where(sql`${shipments.container} like ${NO_NUMBER + "%"}`);
    container = `${NO_NUMBER} ${r.n + 1}`;
  }
  const [s] = await tx.insert(shipments).values({
    container, supplierId: input.supplierId || null, origin: opt(input.origin), port: opt(input.port) ?? "Buenaventura",
    blNumber: opt(input.blNumber), eta, arrivedOn, status: arrivedOn ? "port" : "transit",
    locationId, notes: opt(input.notes), createdBy: input.userId,
    orderedOn, etd, incoterm, nationalized: !!input.nationalized, fxRate, fxAuto: !!input.fxAuto || fxRate == null, // no usable fixed TRM: follow the official one
  }).returning({ id: shipments.id });
  await tx.insert(shipmentDocs).values(DEFAULT_DOCS.map(([kind, label]) => ({ shipmentId: s.id, kind, label })));
  return s.id;
}

const INCOTERMS = ["EXW", "FOB", "CFR", "CIF", "DAP", "DDP"];
function checkDates(d: { orderedOn?: string | null; etd?: string | null; eta?: string | null; arrivedOn?: string | null; releasedOn?: string | null; incoterm?: string | null }) {
  for (const [k, label] of [["orderedOn", "pedido"], ["etd", "zarpe"], ["eta", "llegada estimada"], ["arrivedOn", "llegada"], ["releasedOn", "levante"]] as const) {
    const v = d[k];
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new InventoryError(`Fecha de ${label} inválida.`);
  }
  if (d.releasedOn && d.releasedOn > todayISO()) throw new InventoryError("La fecha de levante no puede ser futura.");
  // Dates out of order are accepted (one may be a guess); they are corrected later, not a reason to lose the record.
  if (d.incoterm && !INCOTERMS.includes(d.incoterm.toUpperCase())) throw new InventoryError(`Incoterm inválido. Usa ${INCOTERMS.join(", ")}.`);
}
export { INCOTERMS };

async function openShipment(id: number) {
  const [s] = await db.select().from(shipments).where(eq(shipments.id, id));
  if (!s) throw new InventoryError("Contenedor no encontrado.");
  return s;
}

export async function updateShipment(id: number, f: {
  container?: string; supplierId?: number | null; origin?: string | null; port?: string; blNumber?: string | null; eta?: string | null;
  locationId?: number; notes?: string | null; docDays?: number;
  orderedOn?: string | null; etd?: string | null; releasedOn?: string | null; incoterm?: string; fxRate?: number | null; fxAuto?: boolean; nationalized?: boolean;
}) {
  const s = await openShipment(id);
  checkDates({ ...f, arrivedOn: s.arrivedOn });
  if (f.fxRate != null && !validFx(f.fxRate)) throw new InventoryError("La TRM estimada no parece válida (ej. 4.050).");
  if (f.incoterm) f.incoterm = f.incoterm.toUpperCase();
  if (f.releasedOn) f.nationalized = true; // a levante means it was nationalized
  if (f.container !== undefined) {
    f.container = f.container.trim().toUpperCase().replace(/\s+/g, " ");
    if (!f.container) delete f.container; // left empty: keep the current one
  }
  if (s.status === "received" && f.locationId && f.locationId !== s.locationId) throw new InventoryError("Ya se recibió: no se puede cambiar la bodega.");
  if (f.locationId && f.locationId !== s.locationId) {
    const [loc] = await db.select().from(locations).where(eq(locations.id, f.locationId));
    if (!loc || !loc.active) throw new InventoryError("Elige una bodega de destino activa.");
  }
  await db.update(shipments).set(f).where(eq(shipments.id, id));
}

export async function markArrived(id: number, on: string) {
  const s = await openShipment(id);
  if (s.status === "received" || s.status === "cancelled") throw new InventoryError("Este contenedor ya está cerrado.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) throw new InventoryError("Fecha de llegada inválida.");
  if (on > todayISO()) throw new InventoryError("La fecha de llegada no puede ser futura.");
  await db.update(shipments).set({ arrivedOn: on, status: "port" }).where(eq(shipments.id, id));
}

export async function setDoc(docId: number, f: { receivedOn: string | null; number?: string | null; note?: string | null }) {
  if (f.receivedOn && !/^\d{4}-\d{2}-\d{2}$/.test(f.receivedOn)) throw new InventoryError("Fecha inválida.");
  if (f.receivedOn && f.receivedOn > todayISO()) throw new InventoryError("La fecha de recibido no puede ser futura.");
  await db.update(shipmentDocs).set({ receivedOn: f.receivedOn, number: opt(f.number), note: opt(f.note) }).where(eq(shipmentDocs.id, docId));
}

export async function addDoc(shipmentId: number, label: string, required: boolean) {
  if (!label.trim()) throw new InventoryError("Escribe el nombre del documento.");
  await openShipment(shipmentId);
  await db.insert(shipmentDocs).values({ shipmentId, kind: "other", label: label.trim(), required });
}

export async function removeDoc(docId: number) {
  const [d] = await db.select().from(shipmentDocs).where(eq(shipmentDocs.id, docId));
  if (!d) return;
  if (d.kind !== "other") throw new InventoryError("Los tres documentos básicos no se pueden quitar.");
  await db.delete(shipmentDocs).where(eq(shipmentDocs.id, docId));
}

export async function addLine(shipmentId: number, productId: number, qtyExpected: number, unitCostCents: number | null, unitPriceUsd: number | null = null) {
  const s = await openShipment(shipmentId);
  if (s.status === "received" || s.status === "cancelled") throw new InventoryError("El contenedor ya está cerrado.");
  const [p] = await db.select().from(products).where(eq(products.id, productId));
  if (!p) throw new InventoryError("Producto no encontrado.");
  const q = round3(qtyExpected);
  if (!(q > 0)) throw new InventoryError("La cantidad debe ser mayor que cero.");
  if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se maneja por ${unitShort(p.unit)}: usa un número entero.`);
  if (unitPriceUsd != null && !(unitPriceUsd >= 0 && unitPriceUsd < 1e6)) throw new InventoryError("Precio en dólares inválido.");
  const [l] = await db.insert(shipmentLines).values({ shipmentId, productId, qtyExpected: q, unitCostCents: unitCostCents ?? p.costCents, unitPriceUsd }).returning({ id: shipmentLines.id });
  return l.id;
}

/** Corrects the quantity or supplier price of a line while the container is open. */
export async function updateLine(lineId: number, f: { qtyExpected?: number; unitPriceUsd?: number | null }) {
  const [l] = await db.select().from(shipmentLines).where(eq(shipmentLines.id, lineId));
  if (!l) throw new InventoryError("Línea no encontrada.");
  const s = await openShipment(l.shipmentId);
  if (s.status === "received" || s.status === "cancelled") throw new InventoryError("El contenedor ya está cerrado.");
  const set: Partial<typeof shipmentLines.$inferInsert> = {};
  if (f.qtyExpected !== undefined) {
    const [p] = await db.select().from(products).where(eq(products.id, l.productId));
    const q = round3(f.qtyExpected);
    if (!(q > 0)) throw new InventoryError("La cantidad debe ser mayor que cero.");
    if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se maneja por ${unitShort(p.unit)}: usa un número entero.`);
    set.qtyExpected = q;
  }
  if (f.unitPriceUsd !== undefined) {
    if (f.unitPriceUsd != null && !(f.unitPriceUsd >= 0 && f.unitPriceUsd < 1e6)) throw new InventoryError("Precio en dólares inválido.");
    set.unitPriceUsd = f.unitPriceUsd;
  }
  await db.update(shipmentLines).set(set).where(eq(shipmentLines.id, lineId));
}

export async function removeLine(lineId: number) {
  const [l] = await db.select().from(shipmentLines).where(eq(shipmentLines.id, lineId));
  if (!l) return;
  const s = await openShipment(l.shipmentId);
  if (s.status === "received") throw new InventoryError("El contenedor ya se recibió.");
  await db.delete(shipmentLines).where(eq(shipmentLines.id, lineId));
}

export async function cancelShipment(id: number) {
  const s = await openShipment(id);
  if (s.status === "received") throw new InventoryError("Ya se recibió en bodega: no se puede anular.");
  await db.update(shipments).set({ status: "cancelled" }).where(eq(shipments.id, id));
}

/**
 * Landed unit cost per line: supplier cost plus freight and duties prorated by line value
 * (by quantity when no supplier cost was entered).
 */
export function landedCosts(lines: { id: number; qty: number; unitCostCents: number }[], extraCents: number) {
  const value = lines.reduce((s, l) => s + l.qty * l.unitCostCents, 0);
  const units = lines.reduce((s, l) => s + l.qty, 0);
  return new Map(lines.map((l) => {
    if (l.qty <= 0) return [l.id, l.unitCostCents];
    const share = value > 0 ? (l.qty * l.unitCostCents) / value : units > 0 ? l.qty / units : 0;
    return [l.id, Math.round(l.unitCostCents + (extraCents * share) / l.qty)];
  }));
}

/** Receives the goods in the destination warehouse in one transaction. `received` maps line id -> quantity counted. */
export async function receiveShipment(id: number, received: Map<number, number>, userId: number, metersByLine: Map<number, number> = new Map()) {
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, id)).for("update");
    if (!s) throw new InventoryError("Contenedor no encontrado.");
    if (s.status === "received") throw new InventoryError("Este contenedor ya se recibió.");
    if (s.status === "cancelled") throw new InventoryError("Este contenedor está anulado.");
    const lines = await tx.select().from(shipmentLines).where(eq(shipmentLines.shipmentId, id)).orderBy(asc(shipmentLines.productId));
    if (lines.length === 0) throw new InventoryError("Agrega los productos del contenedor antes de recibirlo.");
    const got = lines.map((l) => ({ ...l, qty: round3(received.get(l.id) ?? 0) }));
    if (got.some((l) => !Number.isFinite(l.qty) || l.qty < 0)) throw new InventoryError("Las cantidades recibidas deben ser 0 o más.");
    if (got.every((l) => l.qty === 0)) throw new InventoryError("No se registró ninguna cantidad recibida.");
    // Landed cost with the quantities actually received: every cost item of the container spread by value.
    const { items, payments } = await costsOf([id]);
    const priced = await costLinesOf(id, false);
    const costing = costShipment({
      items, payments, fxRate: s.fxRate, today: todayISO(),
      lines: got.map((l) => ({ id: l.id, qty: l.qty, unitPriceUsd: l.unitPriceUsd, unitCostCents: l.unitCostCents, priceCents: priced.find((x) => x.id === l.id)?.priceCents ?? 0 })),
    });
    if (costing.missingFx) throw new InventoryError("Hay valores en dólares sin TRM: escribe la TRM estimada del contenedor antes de recibir.");
    for (const l of got) {
      const cost = costing.lines.get(l.id)?.landed ?? l.unitCostCents;
      const meters = l.qty > 0 ? metersByLine.get(l.id) ?? null : null;
      await tx.update(shipmentLines).set({ qtyReceived: l.qty, landedCents: l.qty > 0 && cost > 0 ? cost : null, metersReceived: meters }).where(eq(shipmentLines.id, l.id));
      if (l.qty === 0) continue;
      await recordMovementTx(tx, {
        productId: l.productId, locationId: s.locationId, type: "purchase", quantity: l.qty,
        unitCostCents: cost > 0 ? cost : null, reference: s.container, note: `Importación ${s.container}`, userId, source: "import", meters,
      });
    }
    await tx.update(shipments).set({ status: "received", receivedAt: new Date(), receivedBy: userId, arrivedOn: s.arrivedOn ?? todayISO() }).where(eq(shipments.id, id));
    return got.filter((l) => l.qty > 0).length;
  });
}

/* ───────────────────────── Queries ───────────────────────── */

const missingSql = sql<number>`(select count(*) from ${shipmentDocs} d where d.shipment_id = ${shipments.id} and d.required and d.received_on is null)::int`;

export async function listShipments(f: { status?: ShipmentStatus | "open"; q?: string; nationalized?: boolean } = {}) {
  const q = f.q?.trim();
  const rows = await db.select({
    id: shipments.id, container: shipments.container, status: shipments.status, origin: shipments.origin, port: shipments.port,
    eta: shipments.eta, arrivedOn: shipments.arrivedOn, nationalized: shipments.nationalized, docDays: shipments.docDays, blNumber: shipments.blNumber, fxRate: shipments.fxRate,
    orderedOn: shipments.orderedOn, etd: shipments.etd, releasedOn: shipments.releasedOn, receivedAt: shipments.receivedAt, supplierId: shipments.supplierId,
    costClosedAt: shipments.costClosedAt, incoterm: shipments.incoterm,
    shortages: sql<number>`(select count(*) from ${shipmentLines} l where l.shipment_id = ${shipments.id} and l.qty_received is not null and l.qty_received < l.qty_expected)::int`,
    units: sql<number>`(select coalesce(sum(coalesce(l.qty_received, l.qty_expected)), 0) from ${shipmentLines} l where l.shipment_id = ${shipments.id})::float8`,
    supplier: suppliers.name, location: locations.name, missing: missingSql,
    docs: sql<number>`(select count(*) from ${shipmentDocs} d where d.shipment_id = ${shipments.id} and d.required)::int`,
    lines: sql<number>`(select count(*) from ${shipmentLines} l where l.shipment_id = ${shipments.id})::int`,
  }).from(shipments)
    .leftJoin(suppliers, eq(suppliers.id, shipments.supplierId))
    .innerJoin(locations, eq(locations.id, shipments.locationId))
    .where(and(
      f.status === "open" ? inArray(shipments.status, ["transit", "port"]) : f.status ? eq(shipments.status, f.status) : ne(shipments.status, "cancelled"),
      f.nationalized === undefined ? undefined : eq(shipments.nationalized, f.nationalized),
      q ? sql`(${shipments.container} ilike ${"%" + q + "%"} or ${shipments.blNumber} ilike ${"%" + q + "%"} or ${suppliers.name} ilike ${"%" + q + "%"})` : undefined,
    ))
    .orderBy(desc(shipments.id));
  const today = todayISO();
  return rows.map((r) => ({ ...r, clock: docClock(r, r.missing, today) }));
}
export type ShipmentRow = Awaited<ReturnType<typeof listShipments>>[number];

export async function getShipment(id: number) {
  const [s] = await db.select().from(shipments).where(eq(shipments.id, id));
  if (!s) return null;
  const [supplier] = s.supplierId ? await db.select().from(suppliers).where(eq(suppliers.id, s.supplierId)) : [null];
  const [location] = await db.select().from(locations).where(eq(locations.id, s.locationId));
  const docs = await db.select().from(shipmentDocs).where(eq(shipmentDocs.shipmentId, id)).orderBy(asc(shipmentDocs.id));
  const lines = await db.select({
    id: shipmentLines.id, productId: shipmentLines.productId, qtyExpected: shipmentLines.qtyExpected, qtyReceived: shipmentLines.qtyReceived,
    unitCostCents: shipmentLines.unitCostCents, unitPriceUsd: shipmentLines.unitPriceUsd, landedCents: shipmentLines.landedCents, priceCents: products.priceCents,
    sku: products.sku, name: products.name, unit: products.unit, barcode: products.barcode, metersAvg: products.metersAvg, metersReceived: shipmentLines.metersReceived,
  }).from(shipmentLines).innerJoin(products, eq(products.id, shipmentLines.productId)).where(eq(shipmentLines.shipmentId, id)).orderBy(asc(shipmentLines.id));
  const [rb] = s.receivedBy ? await db.select({ name: users.name }).from(users).where(eq(users.id, s.receivedBy)) : [null];
  const missing = docs.filter((d) => d.required && !d.receivedOn).length;
  return { ...s, supplier, location, docs, lines, missing, clock: docClock(s, missing), receivedByName: rb?.name ?? null };
}
export type ShipmentDetail = NonNullable<Awaited<ReturnType<typeof getShipment>>>;

/** Open shipments whose documents are late or due within 5 days. */
export async function docAlerts() {
  return (await listShipments({ status: "open" })).filter((s) => s.clock.state === "late" || s.clock.state === "soon");
}
