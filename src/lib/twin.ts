// Bodega virtual (server side): the saved floor plan of each warehouse, what is stored in each rack section,
// and where Sofía and the team are working right now.
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, productBins, products, stockMovements, users, warehouseLayouts } from "@/db/schema";
import { listStock } from "@/lib/inventory";
import { unitShort } from "@/lib/units";
import { autoLayout, cleanLayout, locateBin, type Layout, type Rack, type Spot, type ZoneRole } from "@/lib/twin-shape";

export async function getLayout(locationId: number): Promise<{ layout: Layout; saved: boolean; updatedAt: Date | null; updatedBy: number | null }> {
  const [row] = await db.select().from(warehouseLayouts).where(eq(warehouseLayouts.locationId, locationId));
  if (row) {
    try {
      return { layout: cleanLayout({ widthM: row.widthM, depthM: row.depthM, elements: row.elements }), saved: true, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
    } catch { /* a plan that no longer validates: start again from the bins */ }
  }
  const bins = await db.select({ bin: productBins.bin }).from(productBins).where(eq(productBins.locationId, locationId));
  return { layout: autoLayout(bins.map((b) => b.bin)), saved: false, updatedAt: null, updatedBy: null };
}

export async function saveLayout(locationId: number, raw: unknown, userId: number) {
  const l = cleanLayout(raw);
  await db.insert(warehouseLayouts).values({ locationId, widthM: l.widthM, depthM: l.depthM, elements: l.elements, updatedBy: userId })
    .onConflictDoUpdate({ target: warehouseLayouts.locationId, set: { widthM: l.widthM, depthM: l.depthM, elements: l.elements, updatedBy: userId, updatedAt: new Date() } });
  return l;
}

export async function resetLayout(locationId: number) {
  await db.delete(warehouseLayouts).where(eq(warehouseLayouts.locationId, locationId));
}

export interface TwinItem { id: number; sku: string; name: string; qty: number; unit: string; bin: string | null; level: number | null; low: boolean }

/** What each rack section holds ("rackId:module" → products), and what can't be placed on the plan. */
export async function twinStock(locationId: number, layout: Layout) {
  const racks = layout.elements.filter((e): e is Rack => e.kind === "rack");
  const [stock, bins] = await Promise.all([
    listStock(locationId),
    db.select({ productId: productBins.productId, bin: productBins.bin }).from(productBins).where(eq(productBins.locationId, locationId)),
  ]);
  const binOf = new Map(bins.map((b) => [b.productId, b.bin]));
  const cells: Record<string, TwinItem[]> = {};
  const unplaced: TwinItem[] = [];
  let units = 0;
  for (const p of stock) {
    if (!p.active || p.qty <= 0) continue;
    units += p.qty;
    const bin = binOf.get(p.id) ?? null;
    const spot = locateBin(bin, racks);
    const item: TwinItem = { id: p.id, sku: p.sku, name: p.name, qty: p.qty, unit: unitShort(p.unit), bin, level: spot?.level ?? null, low: p.reorderPoint > 0 && p.qty <= p.reorderPoint };
    if (spot?.rackId) (cells[`${spot.rackId}:${spot.module}`] ??= []).push(item);
    else unplaced.push(item);
  }
  for (const k of Object.keys(cells)) cells[k].sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || a.name.localeCompare(b.name, "es"));
  unplaced.sort((a, b) => b.qty - a.qty);
  return { cells, unplaced, units, skus: stock.filter((p) => p.active && p.qty > 0).length };
}

/* ───────────────────────── Live activity ───────────────────────── */

export interface Actor {
  key: string; kind: "sofia" | "persona"; name: string; initials: string;
  spot: Spot; text: string; at: string; active: boolean; viaSofia?: boolean;
}
export interface FeedItem { id: string; who: string; kind: "sofia" | "persona"; text: string; at: string; spot: Spot; viaSofia?: boolean }

const MOVE_ZONE: Record<string, ZoneRole> = {
  purchase: "recepcion", transfer_in: "recepcion", sale: "despacho", transfer_out: "despacho", return: "devoluciones",
};
const MOVE_VERB: Record<string, string> = {
  purchase: "Recibió", transfer_in: "Recibió traslado de", sale: "Despachó", transfer_out: "Envió traslado de",
  return: "Recibió devolución de", adjustment: "Ajustó",
};

/** What Sofía is doing for each tool, and the zone it belongs to when no product location is known. */
const TOOL_DOING: Record<string, [string, ZoneRole]> = {
  buscar_productos: ["Buscando un producto", "oficina"], listar_bodegas: ["Revisando las bodegas", "oficina"],
  ultimos_movimientos: ["Revisando movimientos", "oficina"], pendientes_del_dia: ["Revisando pendientes del día", "oficina"],
  proponer_entrada: ["Preparando una entrada", "recepcion"], proponer_ajuste: ["Preparando un ajuste", "oficina"],
  proponer_traslado: ["Preparando un traslado", "despacho"], proponer_deshacer: ["Preparando una anulación", "oficina"],
  pedidos: ["Revisando pedidos", "despacho"], ver_pedido: ["Revisando un pedido", "despacho"],
  proponer_pedido: ["Preparando un pedido", "oficina"], proponer_despacho: ["Preparando un despacho", "despacho"],
  proponer_anular_pedido: ["Preparando anulación de pedido", "oficina"], importaciones: ["Revisando contenedores", "recepcion"],
  proponer_contenedor: ["Actualizando un contenedor", "recepcion"], ordenes_de_compra: ["Revisando órdenes de compra", "recepcion"],
  proponer_recibir_oc: ["Preparando recepción de OC", "recepcion"], devoluciones_pendientes: ["Revisando devoluciones", "devoluciones"],
  proponer_devolucion: ["Preparando una devolución", "devoluciones"], proponer_revisar_devolucion: ["Revisando una devolución", "devoluciones"],
  proponer_ubicacion: ["Cambiando una ubicación", "oficina"], proponer_cierre_dia: ["Preparando el cierre del día", "oficina"],
  cotizaciones: ["Revisando cotizaciones", "oficina"], seguimiento_clientes: ["Revisando clientes por llamar", "oficina"],
  proponer_cotizacion: ["Preparando una cotización", "oficina"], proponer_convertir_cotizacion: ["Convirtiendo una cotización en pedido", "oficina"],
  proponer_contacto: ["Registrando un contacto con un cliente", "oficina"],
};

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";

/** Product and warehouse ids mentioned in a tool call (its input and its result). */
function idsIn(v: unknown, depth = 0, out = { products: new Set<number>(), locations: new Set<number>() }) {
  if (depth > 4 || v == null) return out;
  if (Array.isArray(v)) { for (const x of v.slice(0, 10)) idsIn(x, depth + 1, out); return out; }
  if (typeof v === "object") {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (typeof x === "number" && x > 0) {
        if (k === "producto_id") out.products.add(x);
        if (k === "bodega_id" || k === "desde_bodega_id" || k === "hacia_bodega_id") out.locations.add(x);
      } else idsIn(x, depth + 1, out);
    }
  }
  return out;
}

/**
 * Where Sofía and each person are working in one warehouse: people stand where their latest movement happened
 * (the product's rack section, or the zone for that kind of work); Sofía goes where her latest action points.
 */
export async function liveActivity(locationId: number, layout: Layout) {
  const racks = layout.elements.filter((e): e is Rack => e.kind === "rack");
  const since = new Date(Date.now() - 8 * 3600e3);
  const [moves, events, bins, people] = await Promise.all([
    db.select({
      id: stockMovements.id, type: stockMovements.type, qty: stockMovements.qtyChange, productId: stockMovements.productId,
      name: products.name, unit: products.unit, note: stockMovements.note, userId: stockMovements.userId, at: stockMovements.createdAt,
    }).from(stockMovements).innerJoin(products, eq(products.id, stockMovements.productId))
      .where(and(eq(stockMovements.locationId, locationId), gte(stockMovements.createdAt, since)))
      .orderBy(desc(stockMovements.id)).limit(60),
    db.select().from(assistantEvents)
      .where(and(gte(assistantEvents.createdAt, since), inArray(assistantEvents.type, ["tool", "proposal", "confirmed", "in"])))
      .orderBy(desc(assistantEvents.id)).limit(60),
    db.select({ productId: productBins.productId, bin: productBins.bin }).from(productBins).where(eq(productBins.locationId, locationId)),
    db.select({ id: users.id, name: users.name, locationId: users.locationId }).from(users),
  ]);
  const binOf = new Map(bins.map((b) => [b.productId, b.bin]));
  const person = new Map(people.map((u) => [u.id, u]));
  const spotOfProduct = (pid: number | null | undefined, fallback: ZoneRole): Spot => {
    const s = pid ? locateBin(binOf.get(pid), racks) : null;
    return s ?? { zone: fallback };
  };

  const feed: FeedItem[] = [];
  const actors: Actor[] = [];
  const now = Date.now();

  // People: one per user, at their latest movement.
  const seen = new Set<number>();
  for (const m of moves) {
    const who = m.userId ? person.get(m.userId)?.name ?? "Alguien" : "Sistema";
    const viaSofia = /sof[ií]a/i.test(m.note ?? "");
    const zone = MOVE_ZONE[m.type] ?? "oficina";
    const spot = m.type === "adjustment" ? spotOfProduct(m.productId, "oficina") : spotOfProduct(m.productId, zone);
    const qty = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(Math.abs(m.qty));
    const text = `${MOVE_VERB[m.type] ?? "Movió"} ${qty} ${unitShort(m.unit)} de ${m.name}`;
    feed.push({ id: "m" + m.id, who, kind: "persona", text, at: m.at.toISOString(), spot, viaSofia });
    if (m.userId && !seen.has(m.userId)) {
      seen.add(m.userId);
      const age = now - m.at.getTime();
      if (age < 3 * 3600e3) actors.push({ key: "u" + m.userId, kind: "persona", name: who, initials: initialsOf(who), spot, text, at: m.at.toISOString(), active: age < 20 * 60e3, viaSofia });
    }
  }

  // Sofía: her tool calls that concern this warehouse (or no warehouse in particular).
  const mentioned = new Set<number>();
  const parsed = events.map((e) => {
    const d = (e.data ?? {}) as Record<string, unknown>;
    const ids = e.type === "tool" ? idsIn([d.entrada, d.resultado]) : idsIn(null);
    ids.products.forEach((p) => mentioned.add(p));
    return { e, ids };
  });
  const names = mentioned.size
    ? new Map((await db.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, [...mentioned].slice(0, 100)))).map((p) => [p.id, p.name]))
    : new Map<number, string>();
  let sofia: Actor | null = null;
  for (const { e, ids } of parsed) {
    const u = e.userId ? person.get(e.userId) : undefined;
    const here = ids.locations.size ? ids.locations.has(locationId) : !u?.locationId || u.locationId === locationId;
    if (!here) continue;
    const forWhom = u ? ` para ${u.name.split(" ")[0]}` : "";
    let text = "", spot: Spot = { zone: "oficina" };
    if (e.type === "tool") {
      const [doing, zone] = TOOL_DOING[e.text ?? ""] ?? ["Consultando datos", "oficina"];
      const pid = [...ids.products][0];
      spot = spotOfProduct(pid, zone);
      text = `${doing}${pid && names.get(pid) ? `: ${names.get(pid)}` : ""}${forWhom}`;
    } else if (e.type === "proposal") { text = `Esperando «sí»${forWhom}: ${e.text ?? ""}`; }
    else if (e.type === "confirmed") { text = `Guardó${forWhom}: ${e.text ?? ""}`; }
    else { text = `Leyendo un mensaje${u ? ` de ${u.name.split(" ")[0]}` : ""}`; }
    // Proposals and confirmations happen where the last tool pointed.
    if (e.type !== "tool") {
      const prev = parsed.find((x) => x.e.runId === e.runId && x.e.type === "tool" && x.e.id < e.id);
      if (prev) spot = spotOfProduct([...prev.ids.products][0], (TOOL_DOING[prev.e.text ?? ""] ?? ["", "oficina"])[1] as ZoneRole);
    }
    if (e.type !== "in") feed.push({ id: "s" + e.id, who: "Sofía", kind: "sofia", text, at: e.createdAt.toISOString(), spot });
    if (!sofia) sofia = { key: "sofia", kind: "sofia", name: "Sofía", initials: "S", spot, text, at: e.createdAt.toISOString(), active: now - e.createdAt.getTime() < 10 * 60e3 };
  }
  if (!sofia || !sofia.active) sofia = { key: "sofia", kind: "sofia", name: "Sofía", initials: "S", spot: { zone: "oficina" }, text: "Atenta a WhatsApp en la oficina", at: sofia?.at ?? new Date().toISOString(), active: false };
  actors.unshift(sofia);

  feed.sort((a, b) => b.at.localeCompare(a.at));
  return { actors, feed: feed.slice(0, 20), at: new Date().toISOString() };
}
