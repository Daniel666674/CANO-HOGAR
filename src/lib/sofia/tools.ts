// Sofía's tools: what she can look up, and the changes she can PREPARE (never save) for the person to confirm.
// Every tool re-checks the user's role: the model only sees the tools the role allows, and each one checks again.
import type Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantPending, customers, locations, productPacks, products, stockMovements, users } from "@/db/schema";
import { InventoryError, listLocations, recordMovement, stockByLocation, transferStock } from "@/lib/inventory";
import { ADJUST_REASONS, cannotReverse, getMovement, movementLabel, requestAdjustment, reverseMovement } from "@/lib/control";
import { checkReason } from "@/lib/reasons";
import { customerSummaries, listOrders, openReceivables, orderLabel, ORDER_STATUS_LABEL, remisionLabel } from "@/lib/sales";
import { listShipments, SHIPMENT_STATUS_LABEL } from "@/lib/imports";
import { todayTasks } from "@/lib/home";
import { assertLocation } from "@/lib/scope";
import { packSplit } from "@/lib/warehouse";
import { MOVEMENT_LABEL, money, qty as fq } from "@/lib/format";
import { round3, unitShort, allowsDecimals } from "@/lib/units";
import type { Role } from "@/db/schema";

export interface SofiaUser { id: number; name: string; role: Role; locationId: number | null; enabled?: boolean }
export interface ToolCtx { user: SofiaUser; conv: string; runId: string; dryRun: boolean; allowChanges?: boolean }

const isAdmin = (u: SofiaUser) => u.role === "admin";
const isWh = (u: SofiaUser) => u.role === "admin" || u.role === "bodega";
const seesPrices = (u: SofiaUser) => u.role === "admin" || u.role === "vendedor";

/** An error the model reads and explains to the person (wrong id, not allowed, not enough stock...). */
export class ToolError extends Error {}

type Schema = Anthropic.Beta.Messages.BetaTool["input_schema"];
interface ToolDef {
  name: string;
  description: string;
  schema: Schema;
  allowed: (u: SofiaUser) => boolean;
  run: (input: Record<string, unknown>, ctx: ToolCtx) => Promise<unknown>;
}

const obj = (properties: Record<string, unknown>, required = Object.keys(properties)): Schema =>
  ({ type: "object", properties, required, additionalProperties: false }) as Schema;
const int = (description: string) => ({ type: "integer", description });
const num = (description: string) => ({ type: "number", description });
const str = (description: string) => ({ type: "string", description });

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const nf = (n: number, unit: string) => `${fq(n)} ${unitShort(unit)}`;

async function product(id: number) {
  const [p] = await db.select().from(products).where(eq(products.id, id));
  if (!p) throw new ToolError(`No existe el producto con id ${id}. Búscalo primero con buscar_productos.`);
  if (!p.active) throw new ToolError(`«${p.name}» está inactivo: no se le pueden registrar movimientos.`);
  return p;
}
async function location(id: number) {
  const [l] = await db.select().from(locations).where(eq(locations.id, id));
  if (!l || !l.active) throw new ToolError(`No existe una bodega activa con id ${id}. Usa listar_bodegas.`);
  return l;
}
async function packs(productId: number) {
  return db.select({ name: productPacks.name, qty: productPacks.qty }).from(productPacks)
    .where(and(eq(productPacks.productId, productId), eq(productPacks.active, true)));
}
async function stockAt(productId: number, locationId: number) {
  return (await stockByLocation(productId)).find((l) => l.id === locationId)?.qty ?? 0;
}
function checkQty(q: unknown, unit: string) {
  const n = round3(Number(q));
  if (!Number.isFinite(n) || n <= 0) throw new ToolError("La cantidad debe ser un número mayor que cero.");
  if (!allowsDecimals(unit) && !Number.isInteger(n)) throw new ToolError(`Este producto se maneja en ${unit}: la cantidad debe ser entera.`);
  return n;
}
function checkLoc(u: SofiaUser, locationId: number) {
  try { assertLocation(u, locationId); } catch (e) { throw new ToolError((e as Error).message); }
}
const amountText = async (p: { id: number; name: string; unit: string }, n: number) => {
  const split = packSplit(n, p.unit, await packs(p.id));
  return `${nf(n, p.unit)} de ${p.name}${split ? ` (${split})` : ""}`;
};

/** Saves a prepared change. Any earlier one still waiting in this conversation is replaced. */
async function propose(ctx: ToolCtx, kind: string, payload: Record<string, unknown>, summary: string) {
  await db.update(assistantPending).set({ status: "expired", decidedAt: new Date() })
    .where(and(eq(assistantPending.conv, ctx.conv), eq(assistantPending.status, "pending")));
  const [row] = await db.insert(assistantPending).values({
    conv: ctx.conv, userId: ctx.user.id, runId: ctx.runId, kind, payload, summary, dryRun: ctx.dryRun,
  }).returning({ id: assistantPending.id });
  return {
    preparado: true, propuesta_id: row.id, resumen: summary,
    instruccion: "NO está guardado. Muestra este resumen tal cual y pregunta «¿Confirmo?». Se guarda solo si la persona responde que sí.",
  };
}

const TOOLS: ToolDef[] = [
  {
    name: "buscar_productos",
    description: "Busca productos por nombre, referencia (SKU) o código de barras. Devuelve id, existencias por bodega, ubicación (estantería) y presentaciones (bultos, cajas). Úsala antes de cualquier movimiento para obtener el producto_id. Si hay varios parecidos, pregunta cuál.",
    schema: obj({ texto: str("Palabras del nombre, SKU o código. Ej: 'cobija burbuja', 'CB-200'") }),
    allowed: () => true,
    async run({ texto }, { user }) {
      const words = norm(String(texto ?? "")).split(/\s+/).filter((w) => w.length > 0).slice(0, 6);
      if (words.length === 0) throw new ToolError("Escribe qué producto buscar.");
      const unaccent = (col: unknown) => sql`translate(lower(${col}), 'áéíóúüñ', 'aeiouun')`;
      const rows = await db.select().from(products).where(and(
        eq(products.active, true),
        ...words.map((w) => or(
          sql`${unaccent(products.name)} like ${"%" + w + "%"}`,
          ilike(products.sku, `%${w}%`),
          eq(products.barcode, w),
        )),
      )).orderBy(products.name).limit(8);
      if (rows.length === 0) return { resultados: [], nota: "No encontré productos con esas palabras. Prueba con otra palabra o la referencia." };
      const locs = new Map((await listLocations()).map((l) => [l.id, l.name]));
      const ids = rows.map((r) => r.id);
      const stock = await db.select({ productId: stockMovements.productId, locationId: stockMovements.locationId, q: sql<number>`sum(${stockMovements.qtyChange})::float8` })
        .from(stockMovements).where(inArray(stockMovements.productId, ids)).groupBy(stockMovements.productId, stockMovements.locationId);
      const bins = await db.execute<{ product_id: number; location_id: number; bin: string }>(sql`select product_id, location_id, bin from product_bins where product_id in ${ids}`);
      const pk = await db.select().from(productPacks).where(and(inArray(productPacks.productId, ids), eq(productPacks.active, true)));
      return {
        resultados: rows.map((p) => ({
          producto_id: p.id, sku: p.sku, nombre: p.name, unidad: p.unit,
          presentaciones: pk.filter((x) => x.productId === p.id).map((x) => `${x.name} de ${fq(x.qty)} ${unitShort(p.unit)}`),
          existencias: stock.filter((s) => s.productId === p.id && s.q !== 0).map((s) => ({
            bodega_id: s.locationId, bodega: locs.get(s.locationId) ?? "?", cantidad: s.q,
            ubicacion: bins.find((b) => b.product_id === p.id && b.location_id === s.locationId)?.bin ?? null,
          })),
          total: round3(stock.filter((s) => s.productId === p.id).reduce((a, s) => a + s.q, 0)),
          minimo: p.reorderPoint,
          ...(seesPrices(user) ? { precio: money(p.priceCents) } : {}),
          ...(isAdmin(user) ? { costo: money(p.costCents) } : {}),
        })),
      };
    },
  },
  {
    name: "listar_bodegas",
    description: "Lista las bodegas activas con su id. Úsala para saber el bodega_id de un movimiento.",
    schema: obj({}),
    allowed: () => true,
    async run(_i, { user }) {
      const locs = await listLocations();
      return { bodegas: locs.map((l) => ({ bodega_id: l.id, nombre: l.name, es_la_suya: user.locationId === l.id })), nota: user.locationId ? "Este usuario solo trabaja en su bodega." : undefined };
    },
  },
  {
    name: "proponer_entrada",
    description: "Prepara una ENTRADA de mercancía (compra que llegó) a una bodega. NO guarda nada: devuelve un resumen para que la persona confirme. Para contenedores de importación no se usa (esos se reciben en la app).",
    schema: obj({
      producto_id: int("id de buscar_productos"), bodega_id: int("id de listar_bodegas"),
      cantidad: num("Cantidad en la unidad del producto (no en bultos: si dicen '3 bultos de 80', son 240)"),
      referencia: str("Factura o remisión del proveedor; vacío si no la dieron"), nota: str("Nota corta; vacío si no hay"),
    }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no registra entradas.");
      const p = await product(Number(i.producto_id)); const l = await location(Number(i.bodega_id));
      checkLoc(ctx.user, l.id);
      const n = checkQty(i.cantidad, p.unit);
      const ref = String(i.referencia ?? "").trim().slice(0, 60) || null;
      return propose(ctx, "entrada", { productId: p.id, locationId: l.id, qty: n, reference: ref, note: String(i.nota ?? "").trim().slice(0, 200) || null },
        `Entrada: ${await amountText(p, n)} en ${l.name}${ref ? ` · ref. ${ref}` : ""}`);
    },
  },
  {
    name: "proponer_ajuste",
    description: `Prepara un AJUSTE de inventario (sumar o restar) con su motivo. NO guarda nada: devuelve un resumen para confirmar. Motivos: ${Object.entries(ADJUST_REASONS).map(([k, v]) => `${k} = ${v.label} (${v.dir === "out" ? "solo restar" : v.dir === "in" ? "solo sumar" : "sumar o restar"})`).join("; ")}.`,
    schema: obj({
      producto_id: int("id de buscar_productos"), bodega_id: int("id de listar_bodegas"),
      direccion: { type: "string", enum: ["sumar", "restar"] },
      cantidad: num("Cantidad positiva en la unidad del producto"),
      motivo: { type: "string", enum: Object.keys(ADJUST_REASONS) },
      nota: str("Explicación corta; vacío si no hay"),
    }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no registra ajustes.");
      const p = await product(Number(i.producto_id)); const l = await location(Number(i.bodega_id));
      checkLoc(ctx.user, l.id);
      const n = checkQty(i.cantidad, p.unit);
      const signed = i.direccion === "restar" ? -n : n;
      let reason: string;
      try { reason = checkReason(i.motivo, signed); } catch (e) { throw new ToolError((e as Error).message); }
      if (signed < 0) {
        const have = await stockAt(p.id, l.id);
        if (have + signed < 0) throw new ToolError(`En ${l.name} solo hay ${nf(have, p.unit)} de ${p.name}: no se pueden restar ${nf(n, p.unit)}.`);
      }
      const label = ADJUST_REASONS[reason as keyof typeof ADJUST_REASONS].label;
      return propose(ctx, "ajuste", { productId: p.id, locationId: l.id, qty: signed, reason, note: String(i.nota ?? "").trim().slice(0, 200) || null },
        `Ajuste ${signed > 0 ? "+" : "−"} (${label}): ${await amountText(p, n)} en ${l.name}`);
    },
  },
  {
    name: "proponer_traslado",
    description: "Prepara un TRASLADO entre dos bodegas. NO guarda nada: devuelve un resumen para confirmar.",
    schema: obj({
      producto_id: int("id de buscar_productos"), desde_bodega_id: int("bodega de origen"), hacia_bodega_id: int("bodega de destino"),
      cantidad: num("Cantidad positiva en la unidad del producto"), nota: str("Nota corta; vacío si no hay"),
    }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no registra traslados.");
      const p = await product(Number(i.producto_id));
      const from = await location(Number(i.desde_bodega_id)); const to = await location(Number(i.hacia_bodega_id));
      if (from.id === to.id) throw new ToolError("El origen y el destino deben ser distintos.");
      checkLoc(ctx.user, from.id);
      const n = checkQty(i.cantidad, p.unit);
      const have = await stockAt(p.id, from.id);
      if (have < n) throw new ToolError(`En ${from.name} solo hay ${nf(have, p.unit)} de ${p.name}.`);
      return propose(ctx, "traslado", { productId: p.id, fromLocationId: from.id, toLocationId: to.id, qty: n, note: String(i.nota ?? "").trim().slice(0, 200) || null },
        `Traslado: ${await amountText(p, n)} de ${from.name} a ${to.name}`);
    },
  },
  {
    name: "ultimos_movimientos",
    description: "Últimos movimientos de inventario (los de esta persona, o los de un producto). Sirve para encontrar el movimiento_id que se quiere deshacer.",
    schema: obj({ producto_id: int("Filtra por producto; 0 para no filtrar"), solo_mios: { type: "boolean", description: "true = solo los que registró esta persona" } }),
    allowed: isWh,
    async run(i, { user }) {
      const pid = Number(i.producto_id) || null;
      const rows = await db.select({
        id: stockMovements.id, at: stockMovements.createdAt, type: stockMovements.type, q: stockMovements.qtyChange, ref: stockMovements.reference,
        source: stockMovements.source, reversesId: stockMovements.reversesId, product: products.name, unit: products.unit, location: locations.name, who: users.name,
      }).from(stockMovements)
        .innerJoin(products, eq(products.id, stockMovements.productId))
        .innerJoin(locations, eq(locations.id, stockMovements.locationId))
        .leftJoin(users, eq(users.id, stockMovements.userId))
        .where(and(pid ? eq(stockMovements.productId, pid) : undefined, i.solo_mios ? eq(stockMovements.userId, user.id) : undefined,
          user.locationId ? eq(stockMovements.locationId, user.locationId) : undefined))
        .orderBy(desc(stockMovements.id)).limit(10);
      return {
        movimientos: rows.map((m) => ({
          movimiento_id: m.id, codigo: movementLabel(m.id), fecha: m.at.toISOString(), tipo: MOVEMENT_LABEL[m.type] ?? m.type,
          cantidad: `${m.q > 0 ? "+" : ""}${nf(m.q, m.unit)}`, producto: m.product, bodega: m.location, quien: m.who, referencia: m.ref,
          es_anulacion: !!m.reversesId,
        })),
      };
    },
  },
  {
    name: "proponer_deshacer",
    description: "Prepara la ANULACIÓN de un movimiento registrado por error (se escribe el movimiento contrario y queda el historial). NO guarda nada: devuelve un resumen para confirmar. Ventas, recepciones de contenedor y conteos no se anulan así.",
    schema: obj({ movimiento_id: int("id de ultimos_movimientos"), motivo: str("Por qué se anula (mínimo 3 letras)") }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no anula movimientos.");
      const m = await getMovement(Number(i.movimiento_id));
      if (!m) throw new ToolError("No existe ese movimiento.");
      const why = cannotReverse(m);
      if (why) throw new ToolError(why);
      const [raw] = await db.select({ locationId: stockMovements.locationId, userId: stockMovements.userId }).from(stockMovements).where(eq(stockMovements.id, m.id));
      checkLoc(ctx.user, raw.locationId);
      if (!isAdmin(ctx.user) && raw.userId !== ctx.user.id) throw new ToolError("Solo puedes anular movimientos que registraste tú. Pídeselo a un administrador.");
      const motivo = String(i.motivo ?? "").trim();
      if (motivo.length < 3) throw new ToolError("Pregunta por qué se anula.");
      return propose(ctx, "deshacer", { movementId: m.id, why: motivo.slice(0, 200) },
        `Anular ${movementLabel(m.id)} (${MOVEMENT_LABEL[m.type] ?? m.type} ${m.qtyChange > 0 ? "+" : ""}${nf(m.qtyChange, m.unit)} de ${m.product} en ${m.location}) · motivo: ${motivo.slice(0, 80)}`);
    },
  },
  {
    name: "cartera",
    description: "Cartera por cobrar: remisiones despachadas con saldo, por cliente, con días de vencida. Solo administradores.",
    schema: obj({ dias_minimos: int("Solo las vencidas hace al menos estos días; 0 = todas las abiertas"), cliente: str("Parte del nombre del cliente; vacío = todos") }),
    allowed: isAdmin,
    async run(i, { user }) {
      if (!isAdmin(user)) throw new ToolError("La cartera solo la ven los administradores.");
      const min = Math.max(0, Number(i.dias_minimos) || 0);
      const c = norm(String(i.cliente ?? "").trim());
      const rows = (await openReceivables()).filter((r) => r.days_overdue >= min && (!c || norm(r.customer).includes(c)));
      const total = rows.reduce((s, r) => s + r.balance, 0);
      const byCustomer = new Map<string, { saldo: number; docs: number; max: number }>();
      for (const r of rows) {
        const x = byCustomer.get(r.customer) ?? { saldo: 0, docs: 0, max: 0 };
        x.saldo += r.balance; x.docs++; x.max = Math.max(x.max, r.days_overdue);
        byCustomer.set(r.customer, x);
      }
      return {
        total: money(total), remisiones: rows.length,
        por_cliente: [...byCustomer].sort((a, b) => b[1].saldo - a[1].saldo).slice(0, 15)
          .map(([k, v]) => ({ cliente: k, saldo: money(v.saldo), remisiones: v.docs, dias_vencida_max: v.max })),
        detalle: rows.slice(0, 15).map((r) => ({ remision: remisionLabel(r.remision_number), factura: r.invoice_number, cliente: r.customer, vence: r.due_date, dias_vencida: r.days_overdue, saldo: money(r.balance) })),
      };
    },
  },
  {
    name: "pedidos",
    description: "Pedidos de clientes: por despachar, despachados o anulados. Los vendedores solo ven los suyos; bodega no ve valores.",
    schema: obj({ estado: { type: "string", enum: ["por_despachar", "despachados", "anulados", "todos"] }, texto: str("Cliente, número de pedido (PED-) o remisión (REM-); vacío = todos") }),
    allowed: () => true,
    async run(i, { user }) {
      const status = ({ por_despachar: "confirmed", despachados: "dispatched", anulados: "cancelled" } as const)[String(i.estado) as "por_despachar"];
      const rows = await listOrders({
        status, q: String(i.texto ?? "").trim() || undefined, limit: 15,
        createdBy: user.role === "vendedor" ? user.id : undefined, locationId: user.locationId,
      });
      return {
        pedidos: rows.map((o) => ({
          pedido: orderLabel(o.id), estado: ORDER_STATUS_LABEL[o.status], cliente: o.customer, ciudad: o.city, bodega: o.location,
          creado: o.createdAt.toISOString().slice(0, 10), remision: o.remisionNumber ? remisionLabel(o.remisionNumber) : null, lineas: o.lines,
          ...(seesPrices(user) ? { total: money(o.totalCents) } : {}),
          ...(isAdmin(user) && o.status === "dispatched" ? { saldo: money(o.totalCents - o.paidCents) } : {}),
        })),
      };
    },
  },
  {
    name: "importaciones",
    description: "Contenedores de importación abiertos (en tránsito o en puerto): proveedor, ETA, si está nacionalizado y el reloj de documentos.",
    schema: obj({ texto: str("Contenedor, BL o proveedor; vacío = todos los abiertos") }),
    allowed: (u) => u.role !== "vendedor",
    async run(i, { user }) {
      if (user.role === "vendedor") throw new ToolError("Las importaciones no están disponibles para tu rol.");
      const rows = await listShipments({ status: "open", q: String(i.texto ?? "").trim() || undefined });
      return {
        contenedores: rows.slice(0, 15).map((s) => ({
          contenedor: s.container, estado: SHIPMENT_STATUS_LABEL[s.status], proveedor: s.supplier, origen: s.origin, puerto: s.port, eta: s.eta,
          llego: s.arrivedOn, nacionalizado: s.nationalized, documentos_faltantes: s.missing, bodega: s.location,
          reloj_documentos: s.clock ? JSON.stringify(s.clock) : null,
        })),
      };
    },
  },
  {
    name: "pendientes_del_dia",
    description: "La lista de pendientes de hoy de la app (pedidos por despachar, aprobaciones, documentos por vencer, cartera, cierre del día...).",
    schema: obj({}),
    allowed: () => true,
    async run(_i, { user }) {
      const tasks = await todayTasks({ finance: isAdmin(user), warehouse: isWh(user), locationId: user.locationId });
      return { pendientes: tasks.map((t) => ({ nivel: t.level, titulo: t.title, detalle: t.detail })) };
    },
  },
  {
    name: "buscar_clientes",
    description: "Busca clientes por nombre o NIT: ciudad, contacto, pedidos por despachar y (solo administradores) saldo y vencido.",
    schema: obj({ texto: str("Parte del nombre o NIT") }),
    allowed: (u) => u.role !== "bodega",
    async run(i, { user }) {
      if (user.role === "bodega") throw new ToolError("Los clientes no están disponibles para tu rol.");
      const t = String(i.texto ?? "").trim();
      if (!t) throw new ToolError("Escribe el nombre o NIT del cliente.");
      const rows = await db.select().from(customers).where(and(eq(customers.active, true), or(ilike(customers.name, `%${t}%`), ilike(customers.nit, `%${t}%`)))).limit(8);
      const sums = isAdmin(user) ? await customerSummaries() : null;
      return {
        clientes: rows.map((c) => {
          const s = sums?.get(c.id);
          return {
            nombre: c.name, nit: c.nit, ciudad: c.city, contacto: c.contact, telefono: c.phone,
            ...(s ? { saldo: money(s.open), vencido: money(s.overdue), dias_vencida_max: s.max_days, pedidos_por_despachar: s.pending_orders } : {}),
          };
        }),
      };
    },
  },
];

/** The tool definitions this user may use, in the API's format. The last one carries the cache breakpoint. */
const isChange = (name: string) => name.startsWith("proponer_");
export const TOOL_NAMES = () => TOOLS.map((t) => t.name);

export function toolsFor(u: SofiaUser, allowChanges = true): Anthropic.Beta.Messages.BetaTool[] {
  const list = TOOLS.filter((t) => t.allowed(u) && (allowChanges || !isChange(t.name)));
  return list.map((t, i) => ({
    name: t.name, description: t.description, input_schema: t.schema, strict: true,
    ...(i === list.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
  }));
}

/** Runs one tool call. Business errors come back as text for the model to explain; anything else is a real failure. */
export async function runTool(name: string, input: unknown, ctx: ToolCtx): Promise<{ ok: boolean; result: unknown }> {
  const t = TOOLS.find((x) => x.name === name);
  if (!t || !t.allowed(ctx.user) || (ctx.allowChanges === false && isChange(name))) return { ok: false, result: { error: `La herramienta ${name} no está disponible para este usuario.` } };
  try {
    return { ok: true, result: await t.run((input ?? {}) as Record<string, unknown>, ctx) };
  } catch (e) {
    if (e instanceof ToolError || e instanceof InventoryError) return { ok: false, result: { error: e.message } };
    throw e;
  }
}

/* ───────────── Confirming what was prepared ───────────── */

export type PendingRow = typeof assistantPending.$inferSelect;

/**
 * Saves a confirmed change, re-checking everything (stock may have moved since it was prepared).
 * In simulator test mode ("modo ensayo") nothing is written. Returns the text for the person.
 */
export async function executePending(p: PendingRow, user: SofiaUser, allowChanges = true): Promise<{ ok: boolean; text: string }> {
  const d = p.payload as Record<string, unknown>;
  const finish = async (status: "done" | "failed", text: string) => {
    await db.update(assistantPending).set({ status, result: text, decidedAt: new Date() }).where(eq(assistantPending.id, p.id));
    return { ok: status === "done", text };
  };
  if (p.userId !== user.id) return finish("failed", "Este cambio lo preparó otra persona.");
  if (!allowChanges) return finish("failed", "Los cambios de inventario por WhatsApp están desactivados en este momento: no se guardó nada.");
  if (p.dryRun) return finish("done", `Modo ensayo: no se guardó nada. Habría quedado: ${p.summary}`);
  try {
    if (p.kind !== "deshacer" && !isWh(user)) throw new ToolError("Tu rol ya no registra movimientos.");
    if (p.kind === "entrada") {
      checkLoc(user, Number(d.locationId));
      await product(Number(d.productId));
      await recordMovement({ productId: Number(d.productId), locationId: Number(d.locationId), type: "purchase", quantity: Number(d.qty),
        reference: (d.reference as string) ?? null, note: (d.note as string) ?? "Registrado por WhatsApp (Sofía)", userId: user.id, source: "manual" });
      return finish("done", `Listo ✅ ${p.summary}`);
    }
    if (p.kind === "ajuste") {
      checkLoc(user, Number(d.locationId));
      const r = await requestAdjustment({ productId: Number(d.productId), locationId: Number(d.locationId), qty: Number(d.qty), reason: String(d.reason),
        note: (d.note as string) ?? "Registrado por WhatsApp (Sofía)", userId: user.id, isAdmin: isAdmin(user) });
      return finish("done", r.applied ? `Listo ✅ ${p.summary}` : `Enviado para aprobación ⏳ ${p.summary}. Supera el límite que bodega puede hacer sin un administrador.`);
    }
    if (p.kind === "traslado") {
      checkLoc(user, Number(d.fromLocationId));
      await transferStock({ productId: Number(d.productId), fromLocationId: Number(d.fromLocationId), toLocationId: Number(d.toLocationId), quantity: Number(d.qty),
        note: (d.note as string) ?? "Registrado por WhatsApp (Sofía)", userId: user.id });
      return finish("done", `Listo ✅ ${p.summary}`);
    }
    if (p.kind === "deshacer") {
      if (!isWh(user)) throw new ToolError("Tu rol no anula movimientos.");
      await reverseMovement(Number(d.movementId), user.id, String(d.why));
      return finish("done", `Listo ✅ ${p.summary}`);
    }
    return finish("failed", "No reconozco este tipo de cambio.");
  } catch (e) {
    if (e instanceof ToolError || e instanceof InventoryError) return finish("failed", `No se pudo guardar: ${e.message}`);
    throw e;
  }
}
