// Many containers at once: the list of incoming containers (from an Excel, a PDF, a photo or text) becomes containers
// with their products in one go, all or nothing. A later version of the same list updates dates, BL and status.
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { locations, products, shipmentLines, shipments, suppliers } from "@/db/schema";
import { INCOTERMS, NO_NUMBER, insertShipmentTx, markArrived, updateShipment } from "@/lib/imports";
import { parseAmount } from "@/lib/csv";
import { excelDate } from "@/lib/sheet";
import { InventoryError } from "@/lib/errors";
import { allowsDecimals, normalizeUnit, round3, unitShort } from "@/lib/units";
import { todayISO } from "@/lib/format";

export interface BatchLine { ref: string; desc: string; qty: number; usd: number | null; productId?: number | null }
export interface BatchItem {
  container: string; bl: string | null; supplier: string | null; origin: string | null; port: string | null;
  orderedOn: string | null; etd: string | null; eta: string | null; arrivedOn: string | null; nationalized: boolean | null;
  incoterm: string | null; notes: string | null; lines: BatchLine[];
}

/** The columns a list can bring (Spanish names, as Sofía passes them). */
export const FIELDS = ["contenedor", "bl", "proveedor", "origen", "puerto", "fecha_pedido", "etd", "eta", "llegada", "nacionalizado", "incoterm", "notas", "referencia", "descripcion", "cantidad", "precio_usd"] as const;
export type Field = (typeof FIELDS)[number];
export type Mapping = Partial<Record<Field, string>>;

export const MAX_CONTAINERS = 40, MAX_LINES = 1500;

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
/** "MSKU 220781-4" and "msku2207814" are the same container. */
export const containerKey = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const itemKey = (it: { container: string; bl: string | null }) => {
  const c = containerKey(it.container);
  return c && !c.startsWith(containerKey(NO_NUMBER)) ? c : it.bl ? `BL:${containerKey(it.bl)}` : "";
};
const clean = (v: unknown, max = 120) => { const s = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max); return s || null; };

const MONTHS: Record<string, number> = { ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12, dec: 12 };
const iso = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y > 2000 && y < 2100 ? t.toISOString().slice(0, 10) : null;
};
/** Dates as lists write them: 2027-01-12, 12/01/2027, 12-ene-27, or an Excel day number. Day first, as in Colombia. */
export function toDate(raw: unknown): string | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 36000 && +s < 80000) return excelDate(+s);
  m = s.match(/^(\d{1,2})[\s/.\-]+(\d{1,2}|[a-z]{3,})\.?[\s/.\-]+(\d{2,4})$/);
  if (m) {
    const month = /^\d+$/.test(m[2]) ? +m[2] : MONTHS[m[2].slice(0, 3)];
    const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return month ? iso(year, month, +m[1]) : null;
  }
  return null;
}
export function toNumber(raw: unknown): number | null {
  const s = String(raw ?? "").replace(/[^\d.,\-]/g, "");
  if (!s || !/\d/.test(s)) return null;
  const v = parseAmount(s);
  return Number.isFinite(v) ? v : null;
}
const toBool = (raw: unknown) => { const s = norm(String(raw ?? "")); return !s ? null : /^(si|s|x|yes|true|verdadero|1|ok|nacionalizado)/.test(s) ? true : /^(no|n|false|falso|0|pendiente)/.test(s) ? false : null; };

/** Reads a sheet's rows with the columns Sofía chose (header text or column letter). Rows of one container can repeat or leave the container cell empty. */
export function itemsFromSheet(rows: string[][], map: Mapping, headerRow = 0): { items: BatchItem[]; unknown: string[]; header: number } {
  const wanted = (Object.entries(map) as [Field, string][]).filter(([, v]) => v && v.trim());
  // The header row: the one (among the first 30) where most chosen headers appear.
  const score = (r: string[]) => wanted.filter(([, v]) => r.some((c) => norm(c) === norm(v))).length;
  let h = headerRow > 0 ? headerRow - 1 : -1;
  if (h < 0) {
    let best = 0;
    for (let i = 0; i < Math.min(30, rows.length); i++) { const sc = score(rows[i] ?? []); if (sc > best) { best = sc; h = i; } }
  }
  const head = (rows[h] ?? []).map((c) => norm(c));
  const col = new Map<Field, number>();
  const unknown: string[] = [];
  for (const [f, v] of wanted) {
    const t = norm(v);
    let i = head.findIndex((c) => c === t);
    if (i < 0) i = head.findIndex((c) => c && c.includes(t));
    if (i < 0) i = head.findIndex((c) => c.length >= 3 && t.includes(c));
    if (i < 0 && /^[A-Z]{1,2}$/.test(v.trim())) i = [...v.trim()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
    if (i < 0) unknown.push(`${f} («${v}»)`); else col.set(f, i);
  }
  const items = new Map<string, BatchItem>();
  let current: BatchItem | null = null;
  for (const r of rows.slice(h + 1)) {
    const get = (f: Field) => { const i = col.get(f); return i == null ? "" : (r[i] ?? "").trim(); };
    if (!r.some((c) => c && c.trim())) continue;
    const raw: BatchItem = {
      container: get("contenedor"), bl: clean(get("bl"), 60), supplier: clean(get("proveedor")), origin: clean(get("origen"), 60), port: clean(get("puerto"), 60),
      orderedOn: toDate(get("fecha_pedido")), etd: toDate(get("etd")), eta: toDate(get("eta")), arrivedOn: toDate(get("llegada")), nationalized: toBool(get("nacionalizado")),
      incoterm: clean(get("incoterm"), 10), notes: clean(get("notas"), 300), lines: [],
    };
    const k = itemKey(raw);
    const target = k ? (items.get(k) ?? null) : current;
    let it: BatchItem;
    if (target) { it = target; fill(it, raw); }
    else if (k) { it = raw; items.set(k, it); }
    else continue; // a line before any container
    current = it;
    const desc = get("descripcion"), ref = get("referencia");
    if ((desc || ref) && !/^(sub)?total/i.test(norm(desc || ref))) {
      const q = toNumber(get("cantidad"));
      const u = toNumber(get("precio_usd"));
      it.lines.push({ ref: ref.slice(0, 40), desc: desc.slice(0, 120), qty: q ?? 0, usd: u != null && u > 0 ? Math.round(u * 10000) / 10000 : null });
    }
  }
  return { items: [...items.values()], unknown, header: h + 1 };
}

/** Fills what one copy of a container lacks from another (the same container in several rows or parts). */
function fill(a: BatchItem, b: BatchItem) {
  for (const k of ["bl", "supplier", "origin", "port", "orderedOn", "etd", "eta", "arrivedOn", "incoterm", "notes"] as const) if (!a[k] && b[k]) a[k] = b[k];
  if (a.nationalized == null && b.nationalized != null) a.nationalized = b.nationalized;
  if (!containerKey(a.container) && b.container) a.container = b.container;
}

/** Joins two lists of containers (a long list sent in parts): same container → its products add up. */
export function mergeItems(a: BatchItem[], b: BatchItem[]) {
  const out = a.map((x) => ({ ...x, lines: [...x.lines] }));
  for (const it of b) {
    const k = itemKey(it);
    const same = k ? out.find((x) => itemKey(x) === k) : null;
    if (same) { fill(same, it); same.lines.push(...it.lines); } else out.push({ ...it, lines: [...it.lines] });
  }
  return out;
}

/** What Sofía passes for a PDF, photo or text: one object per container. */
export function itemsFromInput(list: Record<string, unknown>[]): BatchItem[] {
  return list.map((c) => ({
    container: String(c.contenedor ?? "").trim().slice(0, 40), bl: clean(c.bl, 60), supplier: clean(c.proveedor), origin: clean(c.origen, 60), port: clean(c.puerto, 60),
    orderedOn: toDate(c.fecha_pedido), etd: toDate(c.etd), eta: toDate(c.eta), arrivedOn: toDate(c.llegada), nationalized: typeof c.nacionalizado === "boolean" ? c.nacionalizado : toBool(c.nacionalizado),
    incoterm: clean(c.incoterm, 10), notes: clean(c.notas, 300),
    lines: (Array.isArray(c.lineas) ? (c.lineas as Record<string, unknown>[]) : []).map((l) => ({
      ref: String(l.referencia ?? "").trim().slice(0, 40), desc: String(l.descripcion ?? "").trim().slice(0, 120),
      qty: Number(l.cantidad) || 0, usd: Number(l.precio_usd) > 0 ? Math.round(Number(l.precio_usd) * 10000) / 10000 : null, productId: Number(l.producto_id) || null,
    })),
  }));
}

/** What the owner decided about a product not found: use an existing one, or create it. */
export interface Decision { key: string; productId?: number | null; create?: { name: string; unit: string; sku?: string | null } | null }
export const lineKey = (l: { ref: string; desc: string }) => norm(l.ref) || norm(l.desc);

type Prod = typeof products.$inferSelect;
export type Matcher = (l: { producto_id?: number; referencia?: string; descripcion?: string }) => Promise<{ p: Prod | null; options: Prod[] }>;

export interface PlanLine { productId: number | null; newKey: string | null; name: string; unit: string; qty: number; usd: number | null }
export interface PlanItem {
  container: string; bl: string | null; supplierId: number | null; supplierName: string | null; origin: string | null; port: string | null;
  orderedOn: string | null; etd: string | null; eta: string | null; arrivedOn: string | null; nationalized: boolean; incoterm: string | null; notes: string | null; lines: PlanLine[];
}
export interface Plan { items: PlanItem[]; newProducts: { key: string; sku: string | null; name: string; unit: string }[]; newSuppliers: string[] }
export interface Missing { key: string; referencia: string; descripcion: string; contenedores: string[]; opciones: { producto_id: number; sku: string; nombre: string; unidad: string }[] }
export interface Existing { container: string; id: number; status: string }

/** Open (not cancelled) containers by number and by BL. */
async function existingIndex() {
  const rows = await db.select({ id: shipments.id, container: shipments.container, bl: shipments.blNumber, status: shipments.status }).from(shipments).where(ne(shipments.status, "cancelled"));
  const idx = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const c = containerKey(r.container);
    if (c && !c.startsWith(containerKey(NO_NUMBER))) idx.set(c, r);
    if (r.bl) idx.set(`BL:${containerKey(r.bl)}`, r);
  }
  const find = (it: { container: string; bl: string | null }) => idx.get(containerKey(it.container)) ?? (it.bl ? idx.get(`BL:${containerKey(it.bl)}`) : undefined);
  return find;
}

async function supplierIndex() {
  const all = await db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers);
  return (name: string | null): { id: number | null; name: string | null } => {
    if (!name) return { id: null, name: null };
    const t = norm(name);
    const exact = all.find((s) => norm(s.name) === t);
    if (exact) return { id: exact.id, name: exact.name };
    const near = all.filter((s) => { const x = norm(s.name); return x.length >= 4 && (x.includes(t) || t.includes(x)); });
    return near.length === 1 ? { id: near[0].id, name: near[0].name } : { id: null, name: name.trim() };
  };
}

/** Turns the list into what will be created: finds products and suppliers, sets apart containers that already exist and products to ask about. */
export async function planBatch(list: BatchItem[], decisions: Decision[], match: Matcher) {
  const findExisting = await existingIndex();
  const findSupplier = await supplierIndex();
  const decided = new Map(decisions.map((d) => [d.key, d]));
  const seen = new Map<string, { p: Prod | null; options: Prod[] }>();
  const existing: Existing[] = [], problems: string[] = [];
  const missing = new Map<string, Missing>();
  const newProducts = new Map<string, Plan["newProducts"][number]>();
  const items: PlanItem[] = [];
  const keys = new Set<string>();
  for (const it of list) {
    const label = it.container || (it.bl ? `BL ${it.bl}` : "sin número");
    const k = itemKey(it);
    if (k && keys.has(k)) continue; // merged earlier
    if (k) keys.add(k);
    const ex = findExisting(it);
    if (ex) { existing.push({ container: ex.container, id: ex.id, status: ex.status }); continue; }
    const sup = findSupplier(it.supplier);
    const lines = new Map<string, PlanLine>();
    for (const l of it.lines) {
      const what = l.desc || l.ref;
      if (!(l.qty > 0)) { problems.push(`${label}: «${what}» sin cantidad válida (se omite)`); continue; }
      const key = lineKey(l);
      const d = decided.get(key);
      let p: Prod | null = null;
      if (d?.productId) [p] = await db.select().from(products).where(and(eq(products.id, d.productId), eq(products.active, true)));
      if (!p && !d?.create) {
        const cacheKey = `${key}|${l.productId ?? 0}`;
        const m = seen.get(cacheKey) ?? await match({ producto_id: l.productId ?? 0, referencia: l.ref, descripcion: l.desc });
        seen.set(cacheKey, m);
        p = m.p;
        if (!p) {
          const miss = missing.get(key) ?? { key, referencia: l.ref, descripcion: l.desc, contenedores: [], opciones: m.options.map((o) => ({ producto_id: o.id, sku: o.sku, nombre: o.name, unidad: o.unit })) };
          if (!miss.contenedores.includes(label)) miss.contenedores.push(label);
          missing.set(key, miss);
          continue;
        }
      }
      let line: PlanLine;
      if (p) {
        const q = round3(l.qty);
        if (!allowsDecimals(p.unit) && !Number.isInteger(q)) { problems.push(`${label}: «${p.name}» va por ${unitShort(p.unit)}, la cantidad ${q} debe ser entera (se omite)`); continue; }
        line = { productId: p.id, newKey: null, name: p.name, unit: p.unit, qty: q, usd: l.usd };
      } else {
        const c = d!.create!;
        const unit = normalizeUnit(c.unit) ?? "und";
        const q = round3(l.qty);
        if (!allowsDecimals(unit) && !Number.isInteger(q)) { problems.push(`${label}: «${c.name}» va por ${unitShort(unit)}, la cantidad ${q} debe ser entera (se omite)`); continue; }
        if (!newProducts.has(key)) newProducts.set(key, { key, sku: clean(c.sku ?? l.ref, 40)?.toUpperCase() ?? null, name: clean(c.name) ?? what, unit });
        line = { productId: null, newKey: key, name: newProducts.get(key)!.name, unit, qty: q, usd: l.usd };
      }
      const lk = line.productId ? `p${line.productId}` : `n${line.newKey}`;
      const prev = lines.get(lk);
      if (prev) { prev.qty = round3(prev.qty + line.qty); prev.usd = prev.usd ?? line.usd; } else lines.set(lk, line);
    }
    items.push({
      container: it.container, bl: it.bl, supplierId: sup.id, supplierName: sup.name, origin: it.origin, port: it.port,
      orderedOn: it.orderedOn, etd: it.etd, eta: it.eta, arrivedOn: it.arrivedOn && it.arrivedOn <= todayISO() ? it.arrivedOn : null,
      nationalized: !!it.nationalized, incoterm: it.incoterm && INCOTERMS.includes(it.incoterm.toUpperCase()) ? it.incoterm.toUpperCase() : null, notes: it.notes, lines: [...lines.values()],
    });
  }
  const newSuppliers = [...new Set(items.filter((i) => !i.supplierId && i.supplierName).map((i) => i.supplierName!))];
  const plan: Plan = { items, newProducts: [...newProducts.values()], newSuppliers };
  return { plan, existing, missing: [...missing.values()], problems };
}

/** Creates every container of the plan, with its products, new suppliers and new products. All or nothing. */
export async function createBatch(plan: Plan, locationId: number, userId: number) {
  const [loc] = await db.select().from(locations).where(eq(locations.id, locationId));
  if (!loc || !loc.active) throw new InventoryError("Esa bodega de destino no existe o está inactiva.");
  const findExisting = await existingIndex();
  return db.transaction(async (tx) => {
    const supplierIds = new Map<string, number>();
    for (const name of plan.newSuppliers) {
      await tx.insert(suppliers).values({ name, notes: "Creado al cargar contenedores (Sofía)" }).onConflictDoNothing();
      const [s] = await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.name, name));
      supplierIds.set(name, s.id);
    }
    const productIds = new Map<string, number>();
    for (const [n, np] of plan.newProducts.entries()) {
      const sku = np.sku || `IMP-${Date.now().toString(36).toUpperCase()}${n}`;
      const [p] = await tx.insert(products).values({ sku, name: np.name, unit: np.unit, priceCents: 0, costCents: 0, reorderPoint: 0 })
        .onConflictDoNothing().returning({ id: products.id });
      if (!p) throw new InventoryError(`Ya existe un producto con la referencia ${sku}: úsalo en vez de crear «${np.name}».`);
      productIds.set(np.key, p.id);
    }
    const costs = new Map((await tx.select({ id: products.id, cost: products.costCents }).from(products)).map((p) => [p.id, p.cost]));
    const created: { id: number; container: string }[] = [];
    for (const it of plan.items) {
      const ex = findExisting(it);
      if (ex) throw new InventoryError(`El contenedor ${ex.container} ya existe (se creó mientras tanto). No se creó ninguno: vuelve a revisar la lista.`);
      const id = await insertShipmentTx(tx, {
        container: it.container, blNumber: it.bl, supplierId: it.supplierId ?? (it.supplierName ? supplierIds.get(it.supplierName) : null) ?? null,
        origin: it.origin, port: it.port, orderedOn: it.orderedOn, etd: it.etd, eta: it.eta, arrivedOn: it.arrivedOn, incoterm: it.incoterm,
        nationalized: it.nationalized, notes: [it.notes, "Creado por Sofía desde la lista de contenedores"].filter(Boolean).join(" · "), userId,
      }, locationId);
      if (it.lines.length) await tx.insert(shipmentLines).values(it.lines.map((l) => {
        const productId = l.productId ?? productIds.get(l.newKey!)!;
        return { shipmentId: id, productId, qtyExpected: l.qty, unitCostCents: costs.get(productId) ?? 0, unitPriceUsd: l.usd };
      }));
      const [s] = await tx.select({ container: shipments.container }).from(shipments).where(eq(shipments.id, id));
      created.push({ id, container: s.container });
    }
    return created;
  });
}

/* ── A newer version of the list: update what changed ── */

export interface Change { id: number; container: string; set: Record<string, string | number | boolean | null>; arrivedOn: string | null; lines: string[] }

const SHORT = (d: string | null) => d ?? "—";

/** Compares the list with the containers already created: only what changed (and what was empty) is updated. */
export async function planUpdates(list: BatchItem[]) {
  const findExisting = await existingIndex();
  const findSupplier = await supplierIndex();
  const changes: Change[] = [], notFound: string[] = [], closed: string[] = [];
  for (const it of list) {
    const ex = findExisting(it);
    if (!ex) { if (it.container || it.bl) notFound.push(it.container || `BL ${it.bl}`); continue; }
    if (changes.some((c) => c.id === ex.id)) continue;
    const [s] = await db.select().from(shipments).where(eq(shipments.id, ex.id));
    if (s.status === "received") { closed.push(s.container); continue; }
    const set: Change["set"] = {}, lines: string[] = [];
    const diff = (field: keyof typeof s, value: string | null | undefined, label: string) => {
      if (!value || value === s[field]) return;
      set[field] = value; lines.push(`${label}: ${SHORT(s[field] as string | null)} → ${value}`);
    };
    // A container created without number ("POR ASIGNAR") gets its real number when the list brings it.
    if (containerKey(s.container).startsWith(containerKey(NO_NUMBER)) && containerKey(it.container) && !containerKey(it.container).startsWith(containerKey(NO_NUMBER)))
      diff("container", it.container.toUpperCase().replace(/\s+/g, " "), "Número");
    diff("blNumber", it.bl, "BL");
    diff("etd", it.etd, "Zarpe (ETD)");
    diff("eta", it.eta, "Llegada estimada (ETA)");
    diff("orderedOn", it.orderedOn, "Fecha de pedido");
    diff("port", it.port, "Puerto");
    diff("origin", it.origin, "Origen");
    if (it.incoterm && INCOTERMS.includes(it.incoterm.toUpperCase())) diff("incoterm", it.incoterm.toUpperCase(), "Incoterm");
    if (!s.supplierId && it.supplier) {
      const sup = findSupplier(it.supplier);
      if (sup.id) { set.supplierId = sup.id; lines.push(`Proveedor: — → ${sup.name}`); }
    }
    if (it.nationalized && !s.nationalized) { set.nationalized = true; lines.push("Nacionalizado: no → sí"); }
    const arrived = it.arrivedOn && it.arrivedOn <= todayISO() && s.status === "transit" ? it.arrivedOn : null;
    if (arrived) lines.push(`Llegó a puerto: ${arrived}`);
    if (lines.length) changes.push({ id: s.id, container: s.container, set, arrivedOn: arrived, lines });
  }
  return { changes, notFound, closed };
}

export async function applyUpdates(changes: Change[]) {
  let ok = 0;
  const bad: string[] = [];
  for (const c of changes) {
    try {
      if (Object.keys(c.set).length) await updateShipment(c.id, c.set as Parameters<typeof updateShipment>[1]);
      if (c.arrivedOn) await markArrived(c.id, c.arrivedOn);
      ok++;
    } catch (e) {
      if (e instanceof InventoryError) bad.push(`${c.container}: ${e.message}`); else throw e;
    }
  }
  return { ok, bad };
}

/* ── Stock on its way ── */

/** Units of each product coming in open containers (on the water or in port), with the container and its ETA. */
export async function incoming(productIds: number[]) {
  if (!productIds.length) return new Map<number, { container: string; qty: number; eta: string | null; status: string }[]>();
  const rows = await db.select({ productId: shipmentLines.productId, qty: shipmentLines.qtyExpected, container: shipments.container, eta: shipments.eta, status: shipments.status })
    .from(shipmentLines).innerJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
    .where(and(inArray(shipmentLines.productId, productIds), ne(shipments.status, "received"), ne(shipments.status, "cancelled")));
  const out = new Map<number, { container: string; qty: number; eta: string | null; status: string }[]>();
  for (const r of rows) {
    const list = out.get(r.productId) ?? [];
    list.push({ container: r.container, qty: Number(r.qty), eta: r.eta, status: r.status });
    out.set(r.productId, list);
  }
  for (const l of out.values()) l.sort((a, b) => (a.eta ?? "9999").localeCompare(b.eta ?? "9999"));
  return out;
}

/* ── Morning news for the owner ── */

const DOC_SHORT: Record<string, string> = { bl: "BL", packing: "lista de empaque", invoice: "factura" };

/**
 * Lines for the morning summary: containers arriving in 3 days or today, and containers that arrived or arrive
 * within a week still missing required documents.
 */
export async function importNews(today = todayISO()): Promise<string[]> {
  const rows = await db.execute<{ id: number; container: string; eta: string | null; status: string; missing: string | null }>(sql`
    select s.id, s.container, to_char(s.eta, 'YYYY-MM-DD') as eta, s.status,
      (select string_agg(case d.kind when 'other' then d.label else d.kind end, '|' order by d.id) from shipment_docs d
        where d.shipment_id = s.id and d.required and d.received_on is null) as missing
    from shipments s
    where s.status in ('transit', 'port') and (s.status = 'port' or (s.eta is not null and s.eta <= ${today}::date + 7))
    order by s.eta nulls last, s.id`);
  const in3 = addDaysISO(today, 3);
  const out: string[] = [];
  for (const r of rows) {
    if (r.status === "transit" && r.eta === in3) out.push(`🚢 ${r.container} llega en 3 días (${r.eta})`);
    else if (r.status === "transit" && r.eta === today) out.push(`🚢 ${r.container} debería llegar hoy`);
  }
  for (const r of rows) {
    if (!r.missing) continue;
    const docs = r.missing.split("|").map((k) => DOC_SHORT[k] ?? k);
    out.push(`📄 ${r.container}${r.status === "port" ? " (en puerto)" : ""}: faltan ${docs.join(", ")}`);
  }
  return out;
}
const addDaysISO = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
