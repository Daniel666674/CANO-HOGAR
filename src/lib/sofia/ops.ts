// Everything else Sofía can do from WhatsApp: orders, dispatches, payments, customers, products, prices,
// approvals, purchase orders, returns, bins, day close and containers. Each change is only PREPARED here
// (propose) and saved when the person answers "sí" (OPS_EXEC). The same role rules as the app apply,
// checked when preparing and again when saving.
import { dispatchEvidence } from "@/lib/cameras";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { customerPricer } from "@/lib/price-lists";
import { db } from "@/db";
import { customers, moneyAccounts, orders, products, purchaseOrders, suppliers } from "@/db/schema";
import { InventoryError } from "@/lib/inventory";
import { approveAdjustment, listAdjustmentRequests, rejectAdjustment, ADJUST_REASONS } from "@/lib/control";
import { countsWaiting } from "@/lib/counts";
import { cancelOrder, createOrder, dispatchOrder, getOrder, orderLabel, ORDER_STATUS_LABEL, PAYMENT_METHOD_LABEL, registerPaymentTx, remisionLabel } from "@/lib/sales";
import { getPurchaseOrder, poLabel, receivePurchaseOrder } from "@/lib/purchase-orders";
import { closeDay, decideReturn, getClose, listReturns, registerReturn, returnLabel, setBin } from "@/lib/warehouse";
import { markArrived, updateShipment } from "@/lib/imports";
import { monthPace } from "@/lib/home";
import { convertQuote, createQuote, getQuote, listQuotes, QUOTE_LABEL, quoteLabel, quoteUrl } from "@/lib/quotes";
import { ACTIVITY_KINDS, followUps, logActivity, portfolio } from "@/lib/crm";
import { getAllSettings } from "@/lib/settings";
import { saveProofTx } from "@/lib/supplier-payments";
import { fetchProof, proofFile } from "@/lib/sofia/pay-tools";
import { money, todayISO } from "@/lib/format";
import { UNITS, round3, unitShort } from "@/lib/units";
import {
  ToolError, amountText, checkLoc, checkQty, int, isAdmin, isWh, location, nf, num, obj, product, propose, seesPrices, str,
  type SofiaUser, type ToolDef,
} from "@/lib/sofia/toolkit";

const bool = (description: string) => ({ type: "boolean", description });
const enm = (values: string[], description?: string) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
const arr = (items: Record<string, unknown>, description: string) => ({ type: "array", description, items });
const txt = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max) || null;
const pesos = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ToolError(`${what}: escribe un valor en pesos válido.`);
  return Math.round(n * 100);
};
const day = (v: unknown) => {
  const s = String(v ?? "").trim();
  if (!s) return todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ToolError("La fecha debe ir como AAAA-MM-DD (o vacía para hoy).");
  if (s > todayISO()) throw new ToolError("La fecha no puede ser futura.");
  return s;
};
/** Accepts 12, "12", "PED-00012", "ped 12". */
export const orderId = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/\D/g, ""));
  if (!n) throw new ToolError("Dime el número del pedido (PED-…).");
  return n;
};

async function customer(id: number) {
  const [c] = await db.select().from(customers).where(eq(customers.id, id));
  if (!c || !c.active) throw new ToolError(`No existe un cliente activo con id ${id}. Búscalo con buscar_clientes.`);
  return c;
}
/** The order, if this person may act on it (sellers: only theirs; one-warehouse users: only from their warehouse). */
export async function orderFor(u: SofiaUser, id: number) {
  const o = await getOrder(id);
  if (!o) throw new ToolError(`No existe el pedido ${orderLabel(id)}.`);
  if (u.role === "vendedor" && o.createdBy !== u.id) throw new ToolError("Ese pedido no es tuyo: solo puedes ver y anular tus propios pedidos.");
  if (u.locationId && o.locationId !== u.locationId && u.role !== "vendedor") throw new ToolError("Ese pedido sale de otra bodega: tu usuario no trabaja allí.");
  return o;
}

export const MONEY_TOOLS = ["proponer_pago", "proponer_precio", "proponer_abono_proveedor", "proponer_adjuntar_comprobante", "proponer_pagos_extracto"];
export const MONEY_KINDS = ["pago", "precio", "abono_proveedor", "comprobante", "pagos_extracto"];

export const OPS: ToolDef[] = [
  /* ─────────── Lookups ─────────── */
  {
    name: "ver_pedido",
    description: "Detalle de un pedido: cliente, bodega, estado, líneas (con linea_id para despachos parciales), remisión y saldo. Úsala antes de despachar o anular.",
    schema: obj({ pedido: str("Número del pedido, ej. 'PED-00012' o '12'") }),
    allowed: () => true,
    async run(i, { user }) {
      const o = await orderFor(user, orderId(i.pedido));
      return {
        pedido_id: o.id, pedido: orderLabel(o.id), estado: ORDER_STATUS_LABEL[o.status], cliente: o.customer.name, cliente_id: o.customerId, bodega: o.location?.name,
        remision: o.remisionNumber ? remisionLabel(o.remisionNumber) : null, referencia_cliente: o.customerRef, notas: o.notes, creado_por: o.createdByName,
        lineas: o.lines.map((l) => ({ linea_id: l.id, producto: l.name, sku: l.sku, cantidad: nf(l.qty, l.unit), ubicacion: l.bin, ...(seesPrices(user) ? { precio: money(l.unitPriceCents) } : {}) })),
        ...(seesPrices(user) ? { total: money(o.totalCents) } : {}),
        ...(isAdmin(user) && o.status === "dispatched" ? { pagado: money(o.paidCents), saldo: money(o.balanceCents) } : {}),
      };
    },
  },
  {
    name: "ordenes_de_compra",
    description: "Órdenes de compra a proveedores abiertas o parciales, con lo que falta por llegar por línea (linea_id). Úsala antes de recibir mercancía de una orden.",
    schema: obj({ texto: str("Proveedor u OC-…; vacío = todas las abiertas") }),
    allowed: isWh,
    async run(i, { user }) {
      const t = String(i.texto ?? "").trim();
      const idNum = Number(t.replace(/\D/g, "")) || 0;
      const rows = await db.select({ id: purchaseOrders.id, supplier: suppliers.name, locationId: purchaseOrders.locationId, expected: purchaseOrders.expectedOn, status: purchaseOrders.status })
        .from(purchaseOrders).innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
        .where(and(inArray(purchaseOrders.status, ["open", "partial"]), user.locationId ? eq(purchaseOrders.locationId, user.locationId) : undefined,
          t ? (idNum ? eq(purchaseOrders.id, idNum) : sql`${suppliers.name} ilike ${"%" + t + "%"}`) : undefined))
        .orderBy(desc(purchaseOrders.id)).limit(8);
      const out = [];
      for (const r of rows) {
        const po = await getPurchaseOrder(r.id);
        out.push({
          oc_id: r.id, oc: poLabel(r.id), proveedor: r.supplier, bodega: po?.location, llega: r.expected, estado: r.status,
          lineas: (po?.lines ?? []).filter((l) => l.qtyReceived < l.qtyOrdered).map((l) => ({ linea_id: l.id, producto: l.name, pedido: nf(l.qtyOrdered, l.unit), recibido: nf(l.qtyReceived, l.unit), falta: round3(l.qtyOrdered - l.qtyReceived) })),
        });
      }
      return { ordenes: out };
    },
  },
  {
    name: "aprobaciones_pendientes",
    description: "Lo que espera aprobación de un administrador: ajustes de bodega que superan el límite (con solicitud_id) y conteos físicos por revisar.",
    schema: obj({}),
    allowed: isAdmin,
    async run(_i, { user }) {
      if (!isAdmin(user)) throw new ToolError("Solo los administradores aprueban.");
      const [reqs, counts] = await Promise.all([listAdjustmentRequests("pending", 15), countsWaiting()]);
      return {
        ajustes: reqs.map((r) => ({ solicitud_id: r.id, producto: r.product, bodega: r.location, cantidad: `${r.qty > 0 ? "+" : ""}${nf(r.qty, r.unit)}`,
          motivo: ADJUST_REASONS[r.reason as keyof typeof ADJUST_REASONS]?.label ?? r.reason, valor: money(Math.abs(r.valueCents)), pidio: r.requestedBy, nota: r.note })),
        conteos_por_aprobar: counts, nota_conteos: counts ? "Los conteos se aprueban en la app (hay que revisar las diferencias línea por línea)." : undefined,
      };
    },
  },
  {
    name: "devoluciones_pendientes",
    description: "Devoluciones de clientes en revisión (con devolucion_id): qué llegó y de quién. Se resuelven con proponer_revisar_devolucion.",
    schema: obj({}),
    allowed: isWh,
    async run(_i, { user }) {
      const rows = await listReturns({ status: "pending", limit: 15, locationId: user.locationId });
      return { devoluciones: rows.map((r) => ({ devolucion_id: r.id, codigo: returnLabel(r.id), producto: r.product, cantidad: nf(r.qty, r.unit), bodega: r.location, cliente: r.customer, remision: r.remision ? remisionLabel(r.remision) : null, nota: r.note, fecha: r.createdAt.toISOString().slice(0, 10) })) };
    },
  },
  {
    name: "ventas_del_mes",
    description: "Ventas del mes en curso contra el mes pasado: despachado, pedidos, clientes, cobrado, margen y proyección. Solo administradores.",
    schema: obj({}),
    allowed: isAdmin,
    async run(_i, { user }) {
      if (!isAdmin(user)) throw new ToolError("Las ventas totales solo las ven los administradores.");
      const p = await monthPace(null);
      return { despachado_mes: money(p.cur), mes_pasado_a_la_fecha: money(p.prev), pedidos: p.curOrders, clientes: p.customers, cobrado: money(p.collected), margen_pct: p.marginPct, proyeccion_mes: money(p.projection) };
    },
  },
  {
    name: "cuentas_de_dinero",
    description: "Cuentas bancarias y cajas (cuenta_id) para registrar un pago.",
    schema: obj({}),
    allowed: isAdmin,
    async run() {
      const rows = await db.select().from(moneyAccounts).where(eq(moneyAccounts.active, true)).orderBy(moneyAccounts.name);
      return { cuentas: rows.map((a) => ({ cuenta_id: a.id, nombre: a.name, tipo: a.kind })) };
    },
  },

  {
    name: "cotizaciones",
    description: "Cotizaciones activas (enviadas sin vencer y aceptadas por el cliente) con cotizacion_id, si el cliente ya la abrió, y su enlace. Vendedores ven las suyas. Para un cliente puntual, pasa cliente_id.",
    schema: obj({ cliente_id: int("0 = todas"), ver: enm(["activas", "aceptada", "vencida", "ganada", "perdida"], "Cuáles; por defecto activas") }),
    allowed: seesPrices,
    async run(i, { user }) {
      const rows = await listQuotes({ view: (String(i.ver || "activas")) as "activas", sellerId: user.role === "vendedor" ? user.id : undefined, customerId: Number(i.cliente_id) || undefined, limit: 15 });
      return { cotizaciones: await Promise.all(rows.map(async (q) => ({ cotizacion_id: q.id, codigo: quoteLabel(q.id), cliente: q.customer, total: money(q.totalCents), estado: QUOTE_LABEL[q.view],
        vence: q.validUntil, vista_por_el_cliente: q.viewedAt ? q.viewedAt.toISOString().slice(0, 16).replace("T", " ") : "no", vendedor: q.seller, enlace_cliente: await quoteUrl(q.id) }))) };
    },
  },
  {
    name: "seguimiento_clientes",
    description: "Para vender más: los seguimientos pendientes para hoy (llamadas, visitas) y los clientes que dejaron de comprar (más tiempo del que suelen tardar), ordenados por lo que compran al año. Vendedores: sus clientes.",
    schema: obj({}),
    allowed: seesPrices,
    async run(_i, { user }) {
      const mine = user.role === "vendedor" ? user.id : undefined;
      const [tasks, rows] = await Promise.all([followUps(mine), portfolio(mine)]);
      const dormant = rows.filter((r) => r.dormant && r.orders > 0).sort((a, b) => b.sales365 - a.sales365).slice(0, 10);
      return {
        para_hoy: tasks.slice(0, 15).map((t) => ({ cliente: t.customer, cliente_id: t.customerId, proximo_paso: t.nextStep, fecha: t.dueOn, nota: t.note })),
        dejaron_de_comprar: dormant.map((r) => ({ cliente: r.name, cliente_id: r.id, ultima_compra_hace_dias: r.daysSince, suele_comprar_cada_dias: r.avgGap, compras_12_meses: money(r.sales365), telefono: r.phone })),
      };
    },
  },

  /* ─────────── Changes (prepared, confirmed with «sí») ─────────── */
  {
    name: "proponer_cotizacion",
    description: "Prepara una COTIZACIÓN para un cliente (no aparta mercancía). Precio 0 = el precio del cliente según su lista (solo un administrador pone otro). Al guardarla devuelve el enlace para enviárselo al cliente, que puede aceptarla desde su celular. NO guarda hasta confirmar.",
    schema: obj({
      cliente_id: int("id de buscar_clientes"),
      lineas: arr(obj({ producto_id: int("id de buscar_productos"), cantidad: num("en la unidad del producto"), precio_unitario: num("pesos; 0 = precio del cliente") }), "Productos"),
      dias_validez: int("0 = el valor por defecto"), nota: str("Nota para el cliente; vacío si no hay"),
    }),
    allowed: seesPrices,
    async run(i, ctx) {
      const u = ctx.user;
      if (!seesPrices(u)) throw new ToolError("Tu rol no hace cotizaciones.");
      const c = await customer(Number(i.cliente_id));
      const raw = (i.lineas as { producto_id: number; cantidad: number; precio_unitario: number }[]) ?? [];
      if (!raw.length) throw new ToolError("Dime qué productos y cuántos.");
      if (raw.length > 30) throw new ToolError("Máximo 30 productos por cotización.");
      const pricer = await customerPricer(c.id, raw.map((r) => Number(r.producto_id)).filter((n) => n > 0));
      const lines: { productId: number; qty: number; unitPriceCents: number | null }[] = [];
      const desc: string[] = [];
      let total = 0;
      for (const r of raw) {
        const p = await product(Number(r.producto_id));
        const q = checkQty(r.cantidad, p.unit);
        const base = pricer.price(p);
        if (!isAdmin(u) && Number(r.precio_unitario) > 0 && Math.round(Number(r.precio_unitario) * 100) !== base) throw new ToolError(`Solo un administrador puede cotizar un precio distinto al del cliente (${money(base)}).`);
        const custom = isAdmin(u) && Number(r.precio_unitario) > 0 ? pesos(r.precio_unitario, p.name) : null;
        const price = custom ?? base;
        total += Math.round(q * price);
        lines.push({ productId: p.id, qty: q, unitPriceCents: custom });
        desc.push(`${await amountText(p, q)} a ${money(price)}`);
      }
      const days = Number(i.dias_validez) > 0 ? Math.min(180, Math.round(Number(i.dias_validez))) : (await getAllSettings()).quote_valid_days;
      return propose(ctx, "cotizacion", { customerId: c.id, lines, validDays: days, notes: txt(i.nota) },
        `Cotización para ${c.name}: ${desc.join("; ")} · total ${money(total)} · válida ${days} días`);
    },
  },
  {
    name: "proponer_convertir_cotizacion",
    description: "Prepara convertir una cotización en PEDIDO con los precios cotizados (aparta la mercancía). NO guarda hasta confirmar.",
    schema: obj({ cotizacion: str("Número, ej. 'COT-00012' o '12'"), bodega_id: int("bodega desde donde sale (listar_bodegas)") }),
    allowed: seesPrices,
    async run(i, ctx) {
      const id = Number(String(i.cotizacion ?? "").replace(/\D/g, ""));
      const q = id ? await getQuote(id) : null;
      if (!q) throw new ToolError("No encontré esa cotización. Míralas con cotizaciones.");
      if (q.status === "ganada" || q.status === "perdida") throw new ToolError(`Esa cotización ya está ${QUOTE_LABEL[q.view].toLowerCase()}.`);
      const l = await location(Number(i.bodega_id));
      if (ctx.user.role !== "vendedor") checkLoc(ctx.user, l.id);
      return propose(ctx, "convertir_cotizacion", { quoteId: q.id, locationId: l.id }, `Convertir ${quoteLabel(q.id)} de ${q.customer.name} (${money(q.totalCents)}) en pedido desde ${l.name}`);
    },
  },
  {
    name: "proponer_contacto",
    description: "Registra un CONTACTO con un cliente (llamada, visita, WhatsApp…) y, si lo dicen, el próximo paso con fecha para recordarlo. NO guarda hasta confirmar.",
    schema: obj({
      cliente_id: int("id de buscar_clientes"), tipo: enm(Object.keys(ACTIVITY_KINDS), "Tipo de contacto"), que_paso: str("Lo que pasó, en una línea"),
      proximo_paso: str("Qué hacer después; vacío si nada"), fecha_proximo: str("AAAA-MM-DD; vacío si no hay próximo paso"),
    }),
    allowed: seesPrices,
    async run(i, ctx) {
      const c = await customer(Number(i.cliente_id));
      const note = txt(i.que_paso, 1000);
      if (!note) throw new ToolError("¿Qué pasó con el cliente?");
      const next = txt(i.proximo_paso), due = txt(i.fecha_proximo, 10);
      if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || due < todayISO())) throw new ToolError("La fecha del próximo paso va como AAAA-MM-DD y no puede ser pasada.");
      if (next && !due) throw new ToolError("¿Para qué fecha es el próximo paso?");
      const kind = String(i.tipo || "nota");
      return propose(ctx, "contacto", { customerId: c.id, kind, note, nextStep: next, dueOn: due },
        `${ACTIVITY_KINDS[kind as keyof typeof ACTIVITY_KINDS] ?? "Nota"} con ${c.name}: ${note}${next ? ` · próximo: ${next} el ${due}` : ""}`);
    },
  },
  {
    name: "proponer_pedido",
    description: "Prepara un PEDIDO de cliente (aparta la mercancía). NO guarda nada hasta que confirmen. Precio 0 = el precio del cliente según su lista de precios (solo un administrador puede poner otro precio). Si es de bodega o administrador y dicen que sale ya, marca despachar_de_una.",
    schema: obj({
      cliente_id: int("id de buscar_clientes"), bodega_id: int("bodega desde donde sale (listar_bodegas)"),
      lineas: arr(obj({ producto_id: int("id de buscar_productos"), cantidad: num("en la unidad del producto"), precio_unitario: num("pesos por unidad; 0 = precio de lista") }), "Productos del pedido"),
      referencia_cliente: str("Orden de compra del cliente; vacío si no hay"), nota: str("Nota; vacío si no hay"),
      autorizar_sobrecupo: bool("Solo administrador: crear aunque supere el cupo de crédito"), despachar_de_una: bool("Bodega/administrador: despachar apenas se cree"),
    }),
    allowed: () => true,
    async run(i, ctx) {
      const u = ctx.user;
      const c = await customer(Number(i.cliente_id));
      const l = await location(Number(i.bodega_id));
      if (u.role !== "vendedor") checkLoc(u, l.id);
      const raw = (i.lineas as { producto_id: number; cantidad: number; precio_unitario: number }[]) ?? [];
      if (!raw.length) throw new ToolError("Dime qué productos y cuántos.");
      if (raw.length > 30) throw new ToolError("Máximo 30 productos por pedido.");
      const lines: { productId: number; qty: number; unitPriceCents: number | null }[] = [];
      const desc: string[] = [];
      let total = 0;
      const pricer = await customerPricer(c.id, raw.map((r) => Number(r.producto_id)).filter((n) => n > 0));
      for (const r of raw) {
        const p = await product(Number(r.producto_id));
        const q = checkQty(r.cantidad, p.unit);
        const custom = isAdmin(u) && Number(r.precio_unitario) > 0 ? pesos(r.precio_unitario, p.name) : null;
        const base = pricer.price(p);
        if (!isAdmin(u) && Number(r.precio_unitario) > 0 && Math.round(Number(r.precio_unitario) * 100) !== base) throw new ToolError(`Solo un administrador puede poner un precio distinto al del cliente (${money(base)}${pricer.rule ? `, lista ${pricer.rule.name}` : ""}).`);
        const price = custom ?? base;
        total += Math.round(q * price);
        lines.push({ productId: p.id, qty: q, unitPriceCents: custom });
        desc.push(`${await amountText(p, q)}${seesPrices(u) ? ` a ${money(price)}` : ""}`);
      }
      const now = Boolean(i.despachar_de_una) && isWh(u);
      return propose(ctx, "pedido", {
        customerId: c.id, locationId: l.id, lines, customerRef: txt(i.referencia_cliente, 60), notes: txt(i.nota),
        overrideCredit: isAdmin(u) && Boolean(i.autorizar_sobrecupo), dispatchNow: now,
      }, `Pedido para ${c.name} desde ${l.name}: ${desc.join("; ")}${seesPrices(u) ? ` · total ${money(total)}` : ""}${now ? " · y despacharlo de una vez" : ""}`);
    },
  },
  {
    name: "proponer_despacho",
    description: "Prepara el DESPACHO de un pedido por despachar (sale la mercancía y se numera la remisión). Para despachar solo una parte, pon las líneas con su cantidad; vacío = todo. NO guarda hasta confirmar.",
    schema: obj({
      pedido: str("Número del pedido"), lineas_parciales: arr(obj({ linea_id: int("linea_id de ver_pedido"), cantidad: num("cuánto sale ahora") }), "Vacío = despachar todo"),
      factura: str("Número de factura si se despacha con factura; vacío = remisión"),
    }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no despacha pedidos.");
      const o = await orderFor(ctx.user, orderId(i.pedido));
      if (o.status !== "confirmed") throw new ToolError(`Ese pedido ya está ${ORDER_STATUS_LABEL[o.status].toLowerCase()}.`);
      const parts = ((i.lineas_parciales as { linea_id: number; cantidad: number }[]) ?? []).filter((x) => x.linea_id);
      for (const x of parts) if (!o.lines.some((l) => l.id === x.linea_id)) throw new ToolError(`La línea ${x.linea_id} no es de este pedido. Usa ver_pedido.`);
      const what = parts.length
        ? o.lines.map((l) => { const x = parts.find((y) => y.linea_id === l.id); return `${nf(x ? x.cantidad : 0, l.unit)} de ${l.name}`; }).join("; ") + " (lo demás queda como saldo)"
        : o.lines.map((l) => `${nf(l.qty, l.unit)} de ${l.name}`).join("; ");
      const inv = txt(i.factura, 40);
      return propose(ctx, "despacho", { orderId: o.id, quantities: parts.map((x) => [x.linea_id, x.cantidad]), invoice: inv },
        `Despachar ${orderLabel(o.id)} a ${o.customer.name}: ${what}${inv ? ` · factura ${inv}` : ""}`);
    },
  },
  {
    name: "proponer_anular_pedido",
    description: "Prepara la ANULACIÓN de un pedido que aún no ha salido (libera la mercancía apartada). Los vendedores solo anulan los suyos. NO guarda hasta confirmar.",
    schema: obj({ pedido: str("Número del pedido"), motivo: str("Por qué se anula") }),
    allowed: () => true,
    async run(i, ctx) {
      const o = await orderFor(ctx.user, orderId(i.pedido));
      if (o.status !== "confirmed") throw new ToolError("Solo se anula así un pedido que no ha salido. Un despacho se anula en la app.");
      const why = txt(i.motivo);
      if (!why || why.length < 3) throw new ToolError("Pregunta por qué se anula.");
      return propose(ctx, "anular_pedido", { orderId: o.id, why }, `Anular ${orderLabel(o.id)} de ${o.customer.name} · motivo: ${why.slice(0, 80)}`);
    },
  },
  {
    name: "proponer_pago",
    description: "Prepara el REGISTRO de un pago de un cliente (abona a sus remisiones más viejas, o primero a la que indiquen), con la foto o PDF del comprobante si la mandaron (comprobante = número en «Archivos que te mandó»). Solo administradores. NO guarda hasta confirmar.",
    schema: obj({
      cliente_id: int("id de buscar_clientes"), valor: num("Valor en pesos"), fecha: str("AAAA-MM-DD; vacío = hoy"),
      metodo: enm(Object.keys(PAYMENT_METHOD_LABEL)), cuenta_id: int("id de cuentas_de_dinero; 0 = sin cuenta"),
      referencia: str("Número de la transferencia o consignación; vacío si no hay"), pedido_remision: str("Pedido (PED-…) cuya remisión se paga primero; vacío = las más viejas"),
      comprobante: int("Número del archivo con la foto o PDF del comprobante; 0 = sin comprobante"),
    }, ["cliente_id", "valor", "fecha", "metodo", "cuenta_id", "referencia", "pedido_remision"]),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores registran pagos.");
      const c = await customer(Number(i.cliente_id));
      const cents = pesos(i.valor, "Valor del pago");
      if (!cents) throw new ToolError("El valor del pago debe ser mayor que cero.");
      const on = day(i.fecha);
      const method = String(i.metodo) as keyof typeof PAYMENT_METHOD_LABEL;
      if (!(method in PAYMENT_METHOD_LABEL)) throw new ToolError("Método de pago inválido.");
      const acc = Number(i.cuenta_id) || null;
      let accName = "";
      if (acc) {
        const [a] = await db.select().from(moneyAccounts).where(eq(moneyAccounts.id, acc));
        if (!a || !a.active) throw new ToolError("Esa cuenta no existe. Usa cuentas_de_dinero.");
        accName = a.name;
      }
      const oid = String(i.pedido_remision ?? "").trim() ? orderId(i.pedido_remision) : null;
      if (oid) {
        const [o] = await db.select({ c: orders.customerId, s: orders.status }).from(orders).where(eq(orders.id, oid));
        if (!o || o.c !== c.id || o.s !== "dispatched") throw new ToolError("Ese pedido no es de este cliente o no está despachado.");
      }
      const n = Number(i.comprobante) || 0;
      const f = n ? proofFile(ctx, n) : null;
      return propose(ctx, "pago", { customerId: c.id, amountCents: cents, receivedOn: on, method, accountId: acc, reference: txt(i.referencia, 60), orderId: oid,
        proof: f ? { mediaId: f.mediaId, name: `Pago ${c.name} ${on}` } : null },
        `Pago de ${c.name}: ${money(cents)} por ${PAYMENT_METHOD_LABEL[method].toLowerCase()}${accName ? ` a ${accName}` : ""} el ${on}${oid ? ` · primero a ${orderLabel(oid)}` : ""} · ${f ? `comprobante: ${f.label}` : "sin comprobante"}`);
    },
  },
  {
    name: "proponer_cliente",
    description: "Prepara la CREACIÓN de un cliente nuevo. Administradores y vendedores. Los días de crédito y el cupo solo los pone un administrador. NO guarda hasta confirmar.",
    schema: obj({
      nombre: str("Razón social o nombre"), nit: str("NIT o cédula; vacío si no lo dieron"), ciudad: str(""), contacto: str("Persona de contacto"),
      telefono: str(""), direccion: str(""), correo: str(""),
      dias_credito: int("Solo administrador; -1 = el valor por defecto"), cupo: num("Solo administrador: cupo en pesos; 0 = sin cupo"),
    }),
    allowed: (u) => u.role !== "bodega",
    async run(i, ctx) {
      if (ctx.user.role === "bodega") throw new ToolError("Tu rol no crea clientes.");
      const name = txt(i.nombre, 120);
      if (!name) throw new ToolError("¿Cuál es el nombre o razón social del cliente?");
      const nit = txt(i.nit, 30)?.replace(/\s+/g, "") ?? null;
      let dup = "";
      if (nit) {
        const [d] = await db.select({ name: customers.name }).from(customers).where(eq(customers.nit, nit)).limit(1);
        if (d) dup = ` ⚠️ Ya existe «${d.name}» con ese NIT`;
      }
      const days = isAdmin(ctx.user) && Number(i.dias_credito) >= 0 ? Math.min(365, Math.round(Number(i.dias_credito))) : null;
      const limit = isAdmin(ctx.user) && Number(i.cupo) > 0 ? pesos(i.cupo, "Cupo") : null;
      const f = { name, nit, city: txt(i.ciudad, 60), contact: txt(i.contacto, 80), phone: txt(i.telefono, 40), address: txt(i.direccion, 120), email: txt(i.correo, 100), creditDays: days, creditLimitCents: limit };
      return propose(ctx, "cliente", f, `Cliente nuevo: ${name}${nit ? ` · NIT ${nit}` : ""}${f.city ? ` · ${f.city}` : ""}${f.contact ? ` · ${f.contact}` : ""}${days != null ? ` · ${days} días` : ""}${limit ? ` · cupo ${money(limit)}` : ""}${dup}`);
    },
  },
  {
    name: "proponer_precio",
    description: "Prepara el CAMBIO del precio de lista de un producto. Solo administradores. NO guarda hasta confirmar.",
    schema: obj({ producto_id: int("id de buscar_productos"), nuevo_precio: num("Precio de lista en pesos") }),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores cambian precios.");
      const p = await product(Number(i.producto_id));
      const cents = pesos(i.nuevo_precio, "Precio");
      if (!cents) throw new ToolError("El precio debe ser mayor que cero.");
      const warn = cents < p.costCents ? ` ⚠️ queda por debajo del costo (${money(p.costCents)})` : "";
      return propose(ctx, "precio", { productId: p.id, priceCents: cents }, `Precio de ${p.name}: de ${money(p.priceCents)} a ${money(cents)} por ${unitShort(p.unit)}${warn}`);
    },
  },
  {
    name: "proponer_producto",
    description: `Prepara la CREACIÓN de un producto nuevo en el catálogo. Solo administradores. Unidades: ${UNITS.map((x) => x.code).join(", ")}. NO guarda hasta confirmar.`,
    schema: obj({
      sku: str("Referencia única"), nombre: str(""), unidad: enm(UNITS.map((x) => x.code)), categoria: str("vacío si no hay"),
      precio: num("Precio de lista en pesos; 0 si no lo dieron"), costo: num("Costo en pesos; 0 si no lo dieron"), minimo: num("Existencia mínima; 0 si no"), codigo_barras: str("vacío si no tiene"),
    }),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores crean productos.");
      const sku = txt(i.sku, 40)?.toUpperCase();
      const name = txt(i.nombre, 120);
      if (!sku || !name) throw new ToolError("Necesito la referencia (SKU) y el nombre.");
      const [d] = await db.select({ name: products.name }).from(products).where(sql`upper(${products.sku}) = ${sku}`).limit(1);
      if (d) throw new ToolError(`Ya existe la referencia ${sku}: «${d.name}».`);
      const unit = UNITS.some((x) => x.code === i.unidad) ? String(i.unidad) : "und";
      const f = { sku, name, unit, category: txt(i.categoria, 60), priceCents: pesos(i.precio, "Precio"), costCents: pesos(i.costo, "Costo"), reorderPoint: Math.max(0, Number(i.minimo) || 0), barcode: txt(i.codigo_barras, 48)?.replace(/\s+/g, "") ?? null };
      return propose(ctx, "producto", f, `Producto nuevo: ${sku} · ${name} (${unitShort(unit)})${f.category ? ` · ${f.category}` : ""} · precio ${money(f.priceCents)} · costo ${money(f.costCents)}`);
    },
  },
  {
    name: "proponer_decidir_ajuste",
    description: "Prepara APROBAR o RECHAZAR un ajuste de bodega que espera aprobación (solicitud_id de aprobaciones_pendientes). Solo administradores. NO guarda hasta confirmar.",
    schema: obj({ solicitud_id: int(""), decision: enm(["aprobar", "rechazar"]), nota: str("Motivo si se rechaza; vacío si no") }),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores aprueban ajustes.");
      const r = (await listAdjustmentRequests("pending", 200)).find((x) => x.id === Number(i.solicitud_id));
      if (!r) throw new ToolError("Esa solicitud no existe o ya se decidió. Usa aprobaciones_pendientes.");
      const ok = i.decision === "aprobar";
      return propose(ctx, "decidir_ajuste", { requestId: r.id, approve: ok, note: txt(i.nota) },
        `${ok ? "Aprobar" : "Rechazar"} ajuste de ${r.requestedBy ?? "bodega"}: ${r.qty > 0 ? "+" : ""}${nf(r.qty, r.unit)} de ${r.product} en ${r.location} (${money(Math.abs(r.valueCents))})`);
    },
  },
  {
    name: "proponer_recibir_oc",
    description: "Prepara la RECEPCIÓN de mercancía de una orden de compra (lo que llegó por línea; linea_id de ordenes_de_compra). NO guarda hasta confirmar.",
    schema: obj({ oc_id: int("id de ordenes_de_compra"), lineas: arr(obj({ linea_id: int(""), cantidad: num("cuánto llegó") }), "Lo que llegó"), remision_proveedor: str("Remisión o factura del proveedor; vacío si no") }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no recibe mercancía.");
      const po = await getPurchaseOrder(Number(i.oc_id));
      if (!po) throw new ToolError("Esa orden de compra no existe.");
      if (po.status !== "open" && po.status !== "partial") throw new ToolError("Esa orden ya está cerrada o anulada.");
      checkLoc(ctx.user, po.locationId);
      const got = ((i.lineas as { linea_id: number; cantidad: number }[]) ?? []).filter((x) => Number(x.cantidad) > 0);
      if (!got.length) throw new ToolError("Dime cuánto llegó de cada producto.");
      const parts: string[] = [];
      for (const x of got) {
        const l = po.lines.find((y) => y.id === x.linea_id);
        if (!l) throw new ToolError(`La línea ${x.linea_id} no es de esta orden.`);
        const q = checkQty(x.cantidad, l.unit);
        const left = round3(l.qtyOrdered - l.qtyReceived);
        if (q > left) throw new ToolError(`De ${l.name} faltan ${nf(left, l.unit)} por recibir: no se pueden recibir ${nf(q, l.unit)}.`);
        parts.push(`${nf(q, l.unit)} de ${l.name}`);
      }
      const ref = txt(i.remision_proveedor, 60);
      return propose(ctx, "recibir_oc", { poId: po.id, lines: got.map((x) => [x.linea_id, round3(Number(x.cantidad))]), ref },
        `Recibir de ${poLabel(po.id)} (${po.supplier}) en ${po.location}: ${parts.join("; ")}${ref ? ` · ref. ${ref}` : ""}`);
    },
  },
  {
    name: "proponer_devolucion",
    description: "Prepara el REGISTRO de una devolución de un cliente: la mercancía queda en revisión (no vuelve al inventario hasta revisarla). NO guarda hasta confirmar.",
    schema: obj({ producto_id: int(""), bodega_id: int(""), cantidad: num(""), pedido: str("Pedido (PED-…) de donde salió; vacío si no se sabe"), cliente_id: int("0 si no se sabe o se usa el pedido"), nota: str("") }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no registra devoluciones.");
      const p = await product(Number(i.producto_id)); const l = await location(Number(i.bodega_id));
      checkLoc(ctx.user, l.id);
      const q = checkQty(i.cantidad, p.unit);
      const oid = String(i.pedido ?? "").trim() ? orderId(i.pedido) : null;
      const cid = Number(i.cliente_id) || null;
      let who = "";
      if (cid) who = (await customer(cid)).name;
      if (oid) { const o = await getOrder(oid); if (!o) throw new ToolError("Ese pedido no existe."); who = o.customer.name; }
      return propose(ctx, "devolucion", { productId: p.id, locationId: l.id, qty: q, orderId: oid, customerId: cid, note: txt(i.nota) },
        `Devolución: ${await amountText(p, q)} a ${l.name}${who ? ` · de ${who}` : ""}${oid ? ` · ${orderLabel(oid)}` : ""} (queda en revisión)`);
    },
  },
  {
    name: "proponer_revisar_devolucion",
    description: "Prepara el RESULTADO de revisar una devolución: cuánto vuelve bueno al inventario y cuánto está dañado (sale como pérdida). La suma debe ser lo devuelto. NO guarda hasta confirmar.",
    schema: obj({ devolucion_id: int("de devoluciones_pendientes"), buenas: num(""), danadas: num(""), nota: str("") }),
    allowed: isWh,
    async run(i, ctx) {
      if (!isWh(ctx.user)) throw new ToolError("Tu rol no revisa devoluciones.");
      const r = (await listReturns({ status: "pending", limit: 500 })).find((x) => x.id === Number(i.devolucion_id));
      if (!r) throw new ToolError("Esa devolución no existe o ya se revisó.");
      checkLoc(ctx.user, r.locationId);
      const g = round3(Number(i.buenas) || 0), d = round3(Number(i.danadas) || 0);
      if (g < 0 || d < 0 || round3(g + d) !== round3(r.qty)) throw new ToolError(`Buenas + dañadas debe dar ${nf(r.qty, r.unit)}.`);
      return propose(ctx, "revisar_devolucion", { returnId: r.id, good: g, damaged: d, note: txt(i.nota) },
        `${returnLabel(r.id)} (${r.product}): ${nf(g, r.unit)} vuelven al inventario${d ? `, ${nf(d, r.unit)} dañadas (pérdida)` : ""}`);
    },
  },
  {
    name: "proponer_ubicacion",
    description: "Prepara el CAMBIO de la ubicación (estantería) de un producto en una bodega, ej. 'A-03-2'. Vacío = quitar la ubicación. NO guarda hasta confirmar.",
    schema: obj({ producto_id: int(""), bodega_id: int(""), ubicacion: str("Ej. A-03-2; vacío = quitar") }),
    allowed: isWh,
    async run(i, ctx) {
      const p = await product(Number(i.producto_id)); const l = await location(Number(i.bodega_id));
      checkLoc(ctx.user, l.id);
      const bin = String(i.ubicacion ?? "").trim().toUpperCase().slice(0, 20);
      return propose(ctx, "ubicacion", { productId: p.id, locationId: l.id, bin }, bin ? `Ubicación de ${p.name} en ${l.name}: ${bin}` : `Quitar la ubicación de ${p.name} en ${l.name}`);
    },
  },
  {
    name: "proponer_cierre_dia",
    description: "Prepara el CIERRE del día (deja constancia de quién revisó los movimientos del día). NO guarda hasta confirmar.",
    schema: obj({ fecha: str("AAAA-MM-DD; vacío = hoy"), nota: str("") }),
    allowed: isWh,
    async run(i, ctx) {
      const d = day(i.fecha);
      if (await getClose(d, ctx.user.locationId)) throw new ToolError("Ese día ya está cerrado.");
      return propose(ctx, "cierre", { day: d, locationId: ctx.user.locationId, note: txt(i.nota) }, `Cerrar el día ${d}${ctx.user.locationId ? " de tu bodega" : " (todas las bodegas)"}`);
    },
  },
  {
    name: "proponer_contenedor",
    description: "Prepara marcar un contenedor como LLEGADO a puerto (con la fecha) o como NACIONALIZADO. Usa el contenedor_id de importaciones. La recepción en bodega con costos se hace en la app. NO guarda hasta confirmar.",
    schema: obj({ contenedor_id: int(""), accion: enm(["llego", "nacionalizado"]), fecha: str("AAAA-MM-DD; vacío = hoy") }),
    allowed: (u) => u.role !== "vendedor",
    async run(i, ctx) {
      if (ctx.user.role === "vendedor") throw new ToolError("Tu rol no maneja importaciones.");
      const [s] = await db.execute<{ id: number; container: string; status: string; nationalized: boolean }>(sql`select id, container, status, nationalized from shipments where id = ${Number(i.contenedor_id)}`);
      if (!s) throw new ToolError("Ese contenedor no existe. Usa importaciones.");
      if (s.status === "received" || s.status === "cancelled") throw new ToolError("Ese contenedor ya está cerrado.");
      const d = day(i.fecha);
      if (i.accion === "nacionalizado") {
        if (s.nationalized) throw new ToolError("Ya está marcado como nacionalizado.");
        return propose(ctx, "contenedor", { shipmentId: s.id, action: "nacionalizado" }, `Marcar el contenedor ${s.container} como nacionalizado`);
      }
      return propose(ctx, "contenedor", { shipmentId: s.id, action: "llego", on: d }, `Marcar que el contenedor ${s.container} llegó a puerto el ${d}`);
    },
  },
];

const OK = (summary: string) => `Listo ✅ ${summary}`;

/** Saves a confirmed change of one of the kinds above. Returns the text for the person; throws on business errors. */
export const OPS_EXEC: Record<string, (d: Record<string, unknown>, u: SofiaUser, summary: string) => Promise<string>> = {
  async pedido(d, u, summary) {
    if (u.role !== "vendedor") checkLoc(u, Number(d.locationId));
    const id = await createOrder({
      customerId: Number(d.customerId), locationId: Number(d.locationId), lines: d.lines as { productId: number; qty: number; unitPriceCents: number | null }[],
      customerRef: d.customerRef as string | null, notes: [d.notes, "Creado por WhatsApp (Sofía)"].filter(Boolean).join(" · "),
      userId: u.id, allowPrices: isAdmin(u), overrideCredit: isAdmin(u) && Boolean(d.overrideCredit),
    });
    if (d.dispatchNow && isWh(u)) {
      try {
        const r = await dispatchOrder({ orderId: id, userId: u.id, onlyLocationId: u.locationId });
        await dispatchEvidence(id, u.id).catch(() => 0);
        return `Listo ✅ ${orderLabel(id)} creado y despachado con la ${remisionLabel(r.n)}.`;
      } catch (e) {
        if (e instanceof InventoryError) return `${orderLabel(id)} quedó creado ✅ pero no se pudo despachar: ${e.message}`;
        throw e;
      }
    }
    return `Listo ✅ ${orderLabel(id)} creado. ${summary.replace(/^Pedido /, "")}`;
  },
  async despacho(d, u) {
    if (!isWh(u)) throw new ToolError("Tu rol no despacha pedidos.");
    const q = (d.quantities as [number, number][]) ?? [];
    const o = await getOrder(Number(d.orderId));
    // Lines not mentioned in a partial dispatch stay pending (0 now).
    const map = q.length && o ? new Map(o.lines.map((l) => [l.id, q.find((x) => x[0] === l.id)?.[1] ?? 0])) : undefined;
    const r = await dispatchOrder({ orderId: Number(d.orderId), userId: u.id, onlyLocationId: u.locationId, quantities: map, docType: d.invoice ? "factura" : "remision", invoiceNumber: (d.invoice as string) ?? null });
    await dispatchEvidence(Number(d.orderId), u.id).catch(() => 0);
    return `Listo ✅ ${orderLabel(Number(d.orderId))} despachado con la ${remisionLabel(r.n)}.${r.backorderId ? ` Lo que faltó quedó en ${orderLabel(r.backorderId)}.` : ""}`;
  },
  async anular_pedido(d, u, summary) {
    const o = await orderFor(u, Number(d.orderId));
    await cancelOrder(o.id, u.id, String(d.why));
    return OK(summary);
  },
  async pago(d, u, summary) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores registran pagos.");
    const proof = d.proof ? await fetchProof(d.proof as { mediaId: string; name: string | null }) : null;
    await db.transaction(async (tx) => {
      const proofId = proof ? await saveProofTx(tx, { ...proof, userId: u.id }) : null;
      await registerPaymentTx(tx, { customerId: Number(d.customerId), amountCents: Number(d.amountCents), receivedOn: String(d.receivedOn), method: d.method as keyof typeof PAYMENT_METHOD_LABEL,
        accountId: (d.accountId as number) ?? null, reference: (d.reference as string) ?? null, note: "Registrado por WhatsApp (Sofía)", orderId: (d.orderId as number) ?? null, userId: u.id, proofId });
    });
    return OK(summary.replace(/ · comprobante: .*$/, " 📎 con comprobante").replace(/ · sin comprobante$/, ""));
  },
  async cliente(d, u, summary) {
    if (u.role === "bodega") throw new ToolError("Tu rol no crea clientes.");
    const [c] = await db.insert(customers).values({
      name: String(d.name), nit: (d.nit as string) ?? null, city: (d.city as string) ?? null, contact: (d.contact as string) ?? null, phone: (d.phone as string) ?? null,
      address: (d.address as string) ?? null, email: (d.email as string) ?? null, notes: "Creado por WhatsApp (Sofía)",
      ...(isAdmin(u) && d.creditDays != null ? { creditDays: Number(d.creditDays) } : {}),
      ...(isAdmin(u) && d.creditLimitCents ? { creditLimitCents: Number(d.creditLimitCents) } : {}),
    }).returning({ id: customers.id });
    return `${OK(summary)} (cliente_id ${c.id})`;
  },
  async precio(d, u, summary) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores cambian precios.");
    await db.update(products).set({ priceCents: Number(d.priceCents) }).where(eq(products.id, Number(d.productId)));
    return OK(summary);
  },
  async producto(d, u, summary) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores crean productos.");
    try {
      await db.insert(products).values({ sku: String(d.sku), name: String(d.name), unit: String(d.unit), category: (d.category as string) ?? null,
        priceCents: Number(d.priceCents), costCents: Number(d.costCents), reorderPoint: Number(d.reorderPoint), barcode: (d.barcode as string) ?? null });
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new ToolError("Ya existe un producto con esa referencia o código de barras.");
      throw e;
    }
    return OK(summary);
  },
  async decidir_ajuste(d, u, summary) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores aprueban ajustes.");
    if (d.approve) await approveAdjustment(Number(d.requestId), u.id);
    else await rejectAdjustment(Number(d.requestId), u.id, (d.note as string) ?? null);
    return OK(summary);
  },
  async recibir_oc(d, u, summary) {
    if (!isWh(u)) throw new ToolError("Tu rol no recibe mercancía.");
    const po = await getPurchaseOrder(Number(d.poId));
    if (!po) throw new ToolError("Esa orden ya no existe.");
    checkLoc(u, po.locationId);
    const r = await receivePurchaseOrder(po.id, new Map(d.lines as [number, number][]), u.id, (d.ref as string) ?? null);
    return `${OK(summary)}${r.closed ? " La orden quedó completa." : " Aún falta mercancía de esa orden."}`;
  },
  async devolucion(d, u, summary) {
    if (!isWh(u)) throw new ToolError("Tu rol no registra devoluciones.");
    checkLoc(u, Number(d.locationId));
    const id = await registerReturn({ productId: Number(d.productId), locationId: Number(d.locationId), qty: Number(d.qty), orderId: (d.orderId as number) ?? null,
      customerId: (d.customerId as number) ?? null, note: (d.note as string) ?? "Registrada por WhatsApp (Sofía)", userId: u.id });
    return `${OK(summary)} Código ${returnLabel(id)}.`;
  },
  async revisar_devolucion(d, u, summary) {
    if (!isWh(u)) throw new ToolError("Tu rol no revisa devoluciones.");
    await decideReturn(Number(d.returnId), Number(d.good), Number(d.damaged), u.id, (d.note as string) ?? null);
    return OK(summary);
  },
  async ubicacion(d, u, summary) {
    if (!isWh(u)) throw new ToolError("Tu rol no cambia ubicaciones.");
    checkLoc(u, Number(d.locationId));
    await setBin(Number(d.productId), Number(d.locationId), String(d.bin ?? ""));
    return OK(summary);
  },
  async cierre(d, u, summary) {
    if (!isWh(u)) throw new ToolError("Tu rol no cierra el día.");
    await closeDay(String(d.day), u.locationId, u.id, (d.note as string) ?? "Cerrado por WhatsApp (Sofía)");
    return OK(summary);
  },
  async cotizacion(d, u, summary) {
    if (!seesPrices(u)) throw new ToolError("Tu rol no hace cotizaciones.");
    const id = await createQuote({ customerId: Number(d.customerId), lines: d.lines as { productId: number; qty: number; unitPriceCents: number | null }[],
      validDays: Number(d.validDays), notes: (d.notes as string) ?? null, userId: u.id, allowPrices: isAdmin(u) });
    return `Listo ✅ ${quoteLabel(id)} creada. Envíale este enlace al cliente (la ve en el celular y puede aceptarla): ${await quoteUrl(id)}`;
  },
  async convertir_cotizacion(d, u) {
    if (!seesPrices(u)) throw new ToolError("Tu rol no convierte cotizaciones.");
    const oid = await convertQuote(Number(d.quoteId), u, Number(d.locationId));
    return `Listo ✅ ${quoteLabel(Number(d.quoteId))} ganada: quedó como ${orderLabel(oid)} con la mercancía apartada.`;
  },
  async contacto(d, u, summary) {
    if (!seesPrices(u)) throw new ToolError("Tu rol no registra contactos con clientes.");
    await logActivity({ customerId: Number(d.customerId), userId: u.id, kind: String(d.kind), note: String(d.note), nextStep: (d.nextStep as string) ?? null, dueOn: (d.dueOn as string) ?? null, closeOpen: true });
    return OK(summary);
  },
  async contenedor(d, u, summary) {
    if (u.role === "vendedor") throw new ToolError("Tu rol no maneja importaciones.");
    if (d.action === "nacionalizado") await updateShipment(Number(d.shipmentId), { nationalized: true });
    else await markArrived(Number(d.shipmentId), String(d.on));
    return OK(summary);
  },
};
