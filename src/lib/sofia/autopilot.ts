// Piloto automático: every morning Sofía looks at the whole business for the owner and either does the low-risk
// things herself (purchase-order drafts, follow-up tasks for the sellers, a nudge to the warehouse) or lists what
// she proposes, numbered. The owner answers "1 y 3", "todas" or "ninguna". Nothing that moves money happens alone,
// and she never writes to a customer: collection messages come to the owner, ready to forward.
import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, assistantNotices, customerActivities, sofiaActions, sofiaWatches, users } from "@/db/schema";
import { replenishment } from "@/lib/replenish";
import { createPurchaseOrder, poLabel } from "@/lib/purchase-orders";
import { customersToCall, quietCustomers } from "@/lib/home";
import { payables } from "@/lib/import-finance";
import { usd } from "@/lib/import-costing";
import { logActivity } from "@/lib/crm";
import { lastReminders, recordReminder, reminderFor } from "@/lib/reminders";
import { orderLabel } from "@/lib/sales";
import { quoteLabel } from "@/lib/quotes";
import { money, todayISO } from "@/lib/format";
import { getAllSettings, type Settings } from "@/lib/settings";
import { deliver, realSender, type Built, type NoticeUser, type Sender } from "@/lib/sofia/notices";
import { ToolError, isAdmin, norm, obj, type Outgoing, type ToolDef } from "@/lib/sofia/toolkit";

export const PILOT_HEADER = "🤖 *Piloto automático*";
const TZ = "America/Bogota";
/** An open list can be answered for a day and a half; after that it is old news. */
const OPEN_HOURS = 36;
/** Days before the same thing is proposed again once it was done or turned down. */
const REPEAT: Record<ActionKind, number> = {
  orden_compra: 7, seguimiento_cotizacion: 30, reactivar_clientes: 30, despacho_atrasado: 1, cobros: 1, pagar_proveedor: 7,
};
/** How much goes into one morning. Tests raise them to see their own data among everything else. */
export const LIMITS = { po: 3, poLines: 25, quotes: 6, quiet: 4, collect: 5, pay: 5, late: 40 };

export type ActionKind = "orden_compra" | "seguimiento_cotizacion" | "reactivar_clientes" | "despacho_atrasado" | "cobros" | "pagar_proveedor";
export interface Draft { kind: ActionKind; key: string; title: string; detail?: string; payload: Record<string, unknown>; auto: boolean }
interface Owner { id: number; name: string }
interface ExecCtx { owner: Owner; sender: Sender; s: Settings; outbox: Outgoing[] }

const today = () => todayISO();
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const first = (name: string) => name.split(" ")[0];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const list3 = (xs: string[]) => xs.slice(0, 3).join(", ") + (xs.length > 3 ? ` y ${xs.length - 3} más` : "");
const dayName = (d: string) => new Intl.DateTimeFormat("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(d + "T00:00:00Z"));

/* ───────────── What there is to do ───────────── */

/** The warehouse that sells the most: where a purchase-order draft is delivered. */
async function mainWarehouse(): Promise<number | null> {
  const [r] = await db.execute<{ id: number }>(sql`
    select l.id from locations l
    left join stock_movements m on m.location_id = l.id and m.type = 'sale' and m.created_at > now() - interval '90 days'
    where l.active group by l.id order by count(m.id) desc, l.id limit 1`);
  return r?.id ?? null;
}

/** National suppliers with products at or under their reorder level: one draft each. Imported ones only as a note. */
async function purchaseDrafts(): Promise<{ drafts: Draft[]; notes: string[] }> {
  const rows = (await replenishment()).filter((r) => (r.state === "urgent" || r.state === "order") && r.suggest > 0);
  const notes: string[] = [];
  const imported = rows.filter((r) => !r.national);
  if (imported.length) notes.push(`📦 ${plural(imported.length, "producto importado está", "productos importados están")} en el mínimo (${list3(imported.map((r) => r.name))}): tenlos en cuenta para el próximo contenedor.`);
  const loc = await mainWarehouse();
  if (!loc) return { drafts: [], notes };
  const bySupplier = new Map<number, typeof rows>();
  for (const r of rows) if (r.national && r.supplierId) bySupplier.set(r.supplierId, [...(bySupplier.get(r.supplierId) ?? []), r]);
  const groups = [...bySupplier.entries()].map(([supplierId, xs]) => {
    xs.sort((a, b) => (a.state === b.state ? (a.daysLeft ?? 9e9) - (b.daysLeft ?? 9e9) : a.state === "urgent" ? -1 : 1));
    const lines = xs.slice(0, LIMITS.poLines);
    const value = lines.reduce((s, r) => s + Math.round(r.suggest * r.costCents), 0);
    return { supplierId, name: xs[0].supplierName ?? "proveedor", xs, lines, value, urgent: xs.filter((r) => r.state === "urgent").length };
  }).sort((a, b) => b.urgent - a.urgent || b.value - a.value).slice(0, LIMITS.po);
  const noSupplier = rows.filter((r) => r.national && !r.supplierId);
  if (noSupplier.length) notes.push(`🏷️ ${plural(noSupplier.length, "producto para pedir no tiene", "productos para pedir no tienen")} proveedor asignado (${list3(noSupplier.map((r) => r.name))}): asígnalo en Productos y la próxima vez te armo la orden.`);
  return {
    notes,
    drafts: groups.map((g) => ({
      kind: "orden_compra", key: `oc:${g.supplierId}`, auto: true,
      title: `Orden de compra a ${g.name}: ${plural(g.lines.length, "producto", "productos")} por ${money(g.value)}`,
      detail: g.urgent ? `${plural(g.urgent, "se agota", "se agotan")} antes de que llegue un pedido nuevo: ${list3(g.xs.filter((r) => r.state === "urgent").map((r) => r.name))}` : `en el mínimo: ${list3(g.xs.map((r) => r.name))}`,
      payload: { supplierId: g.supplierId, supplier: g.name, locationId: loc, value: g.value, lines: g.lines.map((r) => ({ productId: r.id, qty: r.suggest, unitCostCents: r.costCents })) },
    })),
  };
}

/** Open quotes with no answer after N days and no contact with the customer since: a call for their seller. */
async function quoteDrafts(days: number): Promise<Draft[]> {
  const rows = await db.execute<{ id: number; customer_id: number; customer: string; seller: number | null; seller_name: string | null; total: number; days: number; viewed: boolean }>(sql`
    select q.id, q.customer_id, c.name as customer, coalesce(q.seller_id, q.created_by) as seller, u.name as seller_name, q.total_cents::float8 as total,
      ((now() at time zone ${TZ})::date - (q.created_at at time zone 'UTC' at time zone ${TZ})::date)::int as days, q.viewed_at is not null as viewed
    from quotes q join customers c on c.id = q.customer_id left join users u on u.id = coalesce(q.seller_id, q.created_by)
    where q.status = 'abierta' and q.valid_until >= (now() at time zone ${TZ})::date and q.created_at < now() - make_interval(days => ${days})
      and not exists (select 1 from customer_activities a where a.customer_id = q.customer_id and a.created_at > q.created_at)
    order by q.total_cents desc limit ${LIMITS.quotes}`);
  return [...rows].map((q) => ({
    kind: "seguimiento_cotizacion", key: `cot:${q.id}`, auto: true,
    title: `Seguimiento a la ${quoteLabel(q.id)} de ${q.customer} (${money(q.total)}): ${q.days} días sin respuesta${q.viewed ? ", ya la abrió" : ""}`,
    payload: { quoteId: q.id, customerId: q.customer_id, customer: q.customer, sellerId: q.seller, seller: q.seller_name, total: q.total, days: q.days },
  }));
}

/** Good customers who stopped buying and nobody is following: a call for the seller who sold to them last. */
async function quietDrafts(): Promise<Draft[]> {
  const quiet = await quietCustomers(undefined, 12);
  if (!quiet.length) return [];
  const ids = quiet.map((c) => c.id);
  const [sellers, busy] = await Promise.all([
    db.execute<{ customer_id: number; seller: number | null; name: string | null }>(sql`
      select distinct on (o.customer_id) o.customer_id, o.created_by as seller, u.name from orders o left join users u on u.id = o.created_by
      where o.status = 'dispatched' and o.customer_id in ${sql.raw(`(${ids.map(Number).join(",")})`)} order by o.customer_id, o.dispatched_at desc`),
    db.select({ id: customerActivities.customerId }).from(customerActivities)
      .where(and(inArray(customerActivities.customerId, ids), isNull(customerActivities.doneAt), sql`${customerActivities.dueOn} is not null`)),
  ]);
  const seller = new Map([...sellers].map((r) => [r.customer_id, r]));
  const taken = new Set(busy.map((b) => b.id));
  return quiet.filter((c) => !taken.has(c.id)).slice(0, LIMITS.quiet).map((c) => ({
    kind: "reactivar_clientes", key: `quieto:${c.id}`, auto: true,
    title: `Reactivar a ${c.name}: compraba cada ${c.gap} días y lleva ${c.since} sin comprar (pedido promedio ${money(c.avg)})`,
    payload: { customerId: c.id, customer: c.name, sellerId: seller.get(c.id)?.seller ?? null, seller: seller.get(c.id)?.name ?? null, since: c.since },
  }));
}

/** Confirmed orders still waiting after N days: one nudge per warehouse. */
async function lateDrafts(days: number): Promise<Draft[]> {
  const rows = await db.execute<{ id: number; location_id: number; loc: string; customer: string; days: number }>(sql`
    select o.id, o.location_id, l.name as loc, c.name as customer,
      ((now() at time zone ${TZ})::date - (o.created_at at time zone 'UTC' at time zone ${TZ})::date)::int as days
    from orders o join customers c on c.id = o.customer_id join locations l on l.id = o.location_id
    where o.status = 'confirmed' and o.created_at < now() - make_interval(days => ${days}) order by o.created_at limit ${LIMITS.late}`);
  const byLoc = new Map<number, typeof rows[number][]>();
  for (const r of rows) byLoc.set(r.location_id, [...(byLoc.get(r.location_id) ?? []), r]);
  return [...byLoc.entries()].map(([loc, xs]) => ({
    kind: "despacho_atrasado", key: `desp:${loc}`, auto: true,
    title: `Avisar a ${xs[0].loc}: ${plural(xs.length, "pedido lleva", "pedidos llevan")} más de ${days} días sin despachar (${list3(xs.map((x) => `${orderLabel(x.id)} ${x.customer}`))})`,
    payload: { locationId: loc, location: xs[0].loc, orders: xs.map((x) => ({ id: x.id, customer: x.customer, days: x.days })) },
  }));
}

/** Customers with overdue invoices not reminded this week: messages for the owner to forward. */
async function collectDrafts(): Promise<Draft[]> {
  const [due, last] = await Promise.all([customersToCall(undefined, 60), lastReminders()]);
  const weekAgo = Date.now() - 7 * 864e5;
  const pick = due.filter((c) => c.days >= 1 && (last.get(c.id)?.getTime() ?? 0) < weekAgo).slice(0, LIMITS.collect);
  if (!pick.length) return [];
  const total = pick.reduce((s, c) => s + c.total, 0);
  return [{
    kind: "cobros", key: `cobros:${pick.map((c) => c.id).sort((a, b) => a - b).join(",")}`.slice(0, 300), auto: false,
    title: `Preparar los mensajes de cobro para ${plural(pick.length, "cliente", "clientes")} (${money(total)} pendiente): ${list3(pick.map((c) => c.name))}. Te los mando para que los reenvíes`,
    payload: { customers: pick.map((c) => c.id) },
  }];
}

/** Supplier payments due in the next N days (or already late). */
async function payDrafts(days: number): Promise<Draft[]> {
  const t = today(), limit = addDays(t, days);
  const rows = (await payables()).rows.filter((p) => p.status.balance > 0 && p.dueOn && p.dueOn <= limit).slice(0, LIMITS.pay);
  return rows.map((p) => {
    const when = p.dueOn! < t ? `vencido hace ${Math.round((Date.parse(t) - Date.parse(p.dueOn!)) / 864e5)} días` : p.dueOn === t ? "vence hoy" : `vence el ${dayName(p.dueOn!)}`;
    const amount = p.currency === "USD" ? `${usd(p.status.balance)}${p.status.copPending != null ? ` (≈ ${money(p.status.copPending)})` : ""}` : money(p.status.balance);
    return {
      kind: "pagar_proveedor" as const, key: `pago:${p.id}`, auto: false,
      title: `Pago a ${p.supplier ?? "proveedor"} por ${amount}, ${p.label} del contenedor ${p.container}: ${when}. ${p.dueOn! > t ? "¿Te lo recuerdo ese día a las 8 a. m.?" : "¿Te lo recuerdo mañana a las 8 a. m.?"}`,
      payload: { costId: p.id, supplier: p.supplier, amount, label: p.label, container: p.container, dueOn: p.dueOn },
    };
  });
}

/* ───────────── Doing it ───────────── */

const EXEC: Record<ActionKind, (p: Record<string, unknown>, c: ExecCtx) => Promise<string>> = {
  async orden_compra(p, c) {
    const id = await createPurchaseOrder({
      supplierId: Number(p.supplierId), locationId: Number(p.locationId), userId: c.owner.id,
      lines: p.lines as { productId: number; qty: number; unitCostCents: number }[],
      notes: "Borrador de Sofía — revisar y enviar al proveedor",
    });
    return `Creé el borrador *${poLabel(id)}* para ${p.supplier} (${money(Number(p.value))}). Revísalo y, si está bien, pídeme «mándame la ${poLabel(id)}» para enviársela al proveedor`;
  },
  async seguimiento_cotizacion(p, c) {
    const label = quoteLabel(Number(p.quoteId));
    await logActivity({
      customerId: Number(p.customerId), userId: Number(p.sellerId) || c.owner.id, kind: "nota",
      note: `Sofía: la ${label} (${money(Number(p.total))}) lleva ${p.days} días sin respuesta del cliente.`,
      nextStep: `Llamar a ${p.customer} para cerrar la ${label}`, dueOn: today(),
    });
    return `Le dejé a ${p.seller ? first(String(p.seller)) : "ti"} la tarea de llamar a ${p.customer} por la ${label}`;
  },
  async reactivar_clientes(p, c) {
    await logActivity({
      customerId: Number(p.customerId), userId: Number(p.sellerId) || c.owner.id, kind: "nota",
      note: `Sofía: lleva ${p.since} días sin comprar, más del doble de lo normal.`,
      nextStep: `Llamar a ${p.customer} para reactivarlo (novedades, existencias, precio)`, dueOn: today(),
    });
    return `Le dejé a ${p.seller ? first(String(p.seller)) : "ti"} la tarea de llamar a ${p.customer}, que dejó de comprar`;
  },
  async despacho_atrasado(p, c) {
    const orders = p.orders as { id: number; customer: string; days: number }[];
    const people = await db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, locationId: users.locationId }).from(users)
      .where(and(eq(users.active, true), eq(users.sofiaEnabled, true), eq(users.role, "bodega"), sql`${users.phone} is not null`,
        sql`(${users.locationId} = ${Number(p.locationId)} or ${users.locationId} is null)`));
    if (!people.length) return `${p.location} tiene ${plural(orders.length, "pedido atrasado", "pedidos atrasados")}, pero nadie de esa bodega tiene WhatsApp registrado: revísalo tú`;
    const body = [`📦 *Pedidos por despachar en ${p.location}*`, ...orders.slice(0, 10).map((o) => `- ${orderLabel(o.id)} · ${o.customer} · hace ${o.days} días`),
      ...(orders.length > 10 ? [`- … y ${orders.length - 10} más`] : []), "", "¿Me cuentas cuándo salen o qué los tiene detenidos? 🙏"].join("\n");
    const sent: string[] = [];
    for (const u of people) {
      const o = await deliver(u as NoticeUser, "aviso", { body, keys: [`desp:${p.locationId}:${today()}`], count: orders.length }, c.s, c.sender, true);
      if (o.status === "sent" || o.status === "queued") sent.push(first(u.name));
    }
    return sent.length ? `Le avisé a ${sent.join(" y ")} en ${p.location} de ${plural(orders.length, "pedido atrasado", "pedidos atrasados")}` : `No pude avisarle a bodega de ${p.location}: revisa los avisos en Sofía`;
  },
  async cobros(p, c) {
    const out: string[] = [];
    for (const id of (p.customers as number[]) ?? []) {
      const r = await reminderFor(id);
      if (!r || r.total <= 0) continue;
      c.outbox.push({ type: "text", body: r.message });
      await recordReminder(id, c.owner.id, r.total);
      out.push(`${r.customer.name}${r.phone ? ` (wa.me/${r.phone})` : ""}`);
    }
    return out.length ? `Te mando ${plural(out.length, "mensaje de cobro", "mensajes de cobro")} aparte, listos para reenviar: ${out.join(", ")}` : "Esos clientes ya no deben nada 🎉";
  },
  async pagar_proveedor(p, c) {
    const t = today();
    const day = String(p.dueOn) > t ? String(p.dueOn) : addDays(t, 1);
    await db.insert(sofiaWatches).values({
      userId: c.owner.id, kind: "recordatorio", dueAt: new Date(`${day}T08:00:00-05:00`),
      text: `💸 Pago a ${p.supplier ?? "proveedor"} por ${p.amount} (${p.label}, contenedor ${p.container}). Cuando pagues, mándame el comprobante y lo registro.`,
    });
    return `Te recuerdo el pago a ${p.supplier ?? "proveedor"} el ${dayName(day)} a las 8 a. m.`;
  },
};

/* ───────────── The list ───────────── */

/** Keys handled recently (done or turned down): not proposed again yet. Items still open are listed again, renumbered. */
async function memory() {
  const rows = await db.select({ key: sofiaActions.key, kind: sofiaActions.kind, at: sofiaActions.createdAt, status: sofiaActions.status }).from(sofiaActions)
    .where(and(gte(sofiaActions.createdAt, new Date(Date.now() - 31 * 864e5)), inArray(sofiaActions.status, ["done", "skipped", "running"])));
  const seen = new Set<string>();
  for (const r of rows) if (Date.now() - r.at.getTime() < (REPEAT[r.kind as ActionKind] ?? 7) * 864e5 - 3600e3) seen.add(r.key);
  return seen;
}

export async function gather(s: Settings): Promise<{ drafts: Draft[]; notes: string[]; errors: string[] }> {
  const errors: string[] = [];
  const safe = async <T,>(what: string, f: () => Promise<T>, empty: T): Promise<T> => {
    try { return await f(); } catch (e) { errors.push(`${what}: ${(e as Error).message}`.slice(0, 200)); return empty; }
  };
  const [po, quotes, quiet, late, collect, pay] = await Promise.all([
    safe("compras", purchaseDrafts, { drafts: [], notes: [] }),
    safe("cotizaciones", () => quoteDrafts(s.autopilot_quote_days), []),
    safe("clientes", quietDrafts, []),
    safe("despachos", () => lateDrafts(s.autopilot_late_days), []),
    safe("cobros", collectDrafts, []),
    safe("pagos", () => payDrafts(s.autopilot_payables_days), []),
  ]);
  return { drafts: [...late, ...po.drafts, ...quotes, ...quiet, ...collect, ...pay], notes: po.notes, errors };
}

export interface PilotResult { body: string; count: number; done: number; asks: number; batch: string }

/**
 * Builds (and runs) one morning for the owner. With preview nothing is saved or done: it only says what it would do.
 * Returns null when there is nothing to say.
 */
export async function runAutopilot(owner: Owner, opts: { sender?: Sender; s?: Settings; preview?: boolean; extra?: string[] } = {}): Promise<PilotResult | null> {
  const s = opts.s ?? await getAllSettings();
  const seen = opts.preview ? new Set<string>() : await memory();
  const { drafts, notes, errors } = await gather(s);
  if (errors.length) console.error("[piloto]", errors.join(" | "));
  const fresh = drafts.filter((d) => !seen.has(d.key));
  const batch = crypto.randomUUID();
  const autoOn = s.sofia_autopilot_auto;
  const done: string[] = [], asks: string[] = [];
  if (!opts.preview) await db.update(sofiaActions).set({ status: "expired", decidedAt: new Date() })
    .where(and(eq(sofiaActions.userId, owner.id), eq(sofiaActions.status, "open")));
  const ctx: ExecCtx = { owner, sender: opts.sender ?? realSender, s, outbox: [] };
  for (const d of fresh) {
    if (d.auto && autoOn) {
      if (opts.preview) { done.push(`Haría sola: ${d.title}`); continue; }
      let status = "done", result: string;
      try { result = await EXEC[d.kind](d.payload, ctx); } catch (e) { status = "failed"; result = `No pude: ${(e as Error).message}`.slice(0, 300); }
      await db.insert(sofiaActions).values({ userId: owner.id, batch, n: 0, kind: d.kind, key: d.key, title: d.title, detail: d.detail ?? "", payload: d.payload, auto: true, status, result, decidedAt: new Date() });
      done.push(status === "done" ? result : `${d.title} — ${result}`);
      continue;
    }
    const n = asks.length + 1;
    asks.push(`${n}. ${d.title}${d.detail ? ` (${d.detail})` : ""}`);
    if (!opts.preview) await db.insert(sofiaActions).values({ userId: owner.id, batch, n, kind: d.kind, key: d.key, title: d.title, detail: d.detail ?? "", payload: d.payload, auto: false });
  }
  const extra = opts.extra ?? [];
  if (!done.length && !asks.length && !extra.length) return null;
  const parts = [`${PILOT_HEADER} · ${first(owner.name)}`];
  if (done.length) parts.push("", "*✅ Ya hice*", ...done.map((x) => `- ${x}`));
  if (asks.length) parts.push("", "*👉 ¿Hago esto?*", ...asks);
  if (extra.length) parts.push("", ...extra);
  if (notes.length) parts.push("", ...notes);
  if (asks.length) parts.push("", "Responde con los números (ej. «1 y 3»), «todas» o «ninguna».");
  return { body: parts.join("\n"), count: done.length + asks.length + extra.length, done: done.length, asks: asks.length, batch };
}

/* ───────────── The owner's answer ───────────── */

/** "1 y 3", "la 2", "1, 2, 4", "todas", "ninguna". null when the text is something else. */
export function parseChoice(text: string): number[] | "all" | "none" | null {
  const t = norm(text).trim().replace(/[.!¡?¿👍✅]+/g, "").replace(/\s+/g, " ").trim();
  if (/^(si |dale |ok )?(todas|todos|todo|hazlas todas|haz todas|a todas|todas dale|todas por favor)$/.test(t)) return "all";
  if (/^(ninguna|ninguno|nada|ninguna gracias|nada gracias|no gracias|ninguna por ahora|nada por ahora)$/.test(t)) return "none";
  const m = t.match(/^(?:(?:dale|haz|hazme|si|solo|la|las|el|los|numero|numeros)\s+)*(\d{1,2}(?:\s*(?:,|y|e|-|&|\s)\s*(?:la |el )?\d{1,2})*)(?:\s+(?:por favor|porfa|gracias|dale))?$/);
  if (!m) return null;
  const nums = [...new Set(m[1].match(/\d{1,2}/g)!.map(Number))].filter((n) => n > 0);
  return nums.length ? nums : null;
}

/** The owner's list still waiting for an answer. */
export async function openActions(userId: number) {
  return db.select().from(sofiaActions)
    .where(and(eq(sofiaActions.userId, userId), eq(sofiaActions.status, "open"), gte(sofiaActions.createdAt, new Date(Date.now() - OPEN_HOURS * 3600e3))))
    .orderBy(asc(sofiaActions.n));
}

/** Was the last thing Sofía said in this chat the autopilot list? Then a bare "2" means item 2. */
export async function listIsLast(conv: string) {
  const [r] = await db.select({ text: assistantEvents.text }).from(assistantEvents)
    .where(and(eq(assistantEvents.conv, conv), eq(assistantEvents.type, "out"))).orderBy(desc(assistantEvents.id)).limit(1);
  return !!r?.text?.includes(PILOT_HEADER);
}

/** Runs the chosen items. Returns what to answer and the messages to forward (collection texts). */
export async function runChoice(owner: Owner, choice: number[] | "all" | "none", opts: { sender?: Sender; s?: Settings } = {}): Promise<{ text: string; outbox: Outgoing[] } | null> {
  const open = await openActions(owner.id);
  if (!open.length) return null;
  if (choice === "none") {
    await db.update(sofiaActions).set({ status: "skipped", decidedAt: new Date() }).where(inArray(sofiaActions.id, open.map((a) => a.id)));
    return { text: "Listo, no hago nada de la lista de hoy 👍 Mañana te traigo lo nuevo.", outbox: [] };
  }
  const pick = choice === "all" ? open : open.filter((a) => choice.includes(a.n));
  const unknown = choice === "all" ? [] : choice.filter((n) => !open.some((a) => a.n === n));
  if (!pick.length) return { text: `En la lista de hoy no hay ${unknown.length === 1 ? `un número ${unknown[0]}` : "esos números"}: van del 1 al ${open[open.length - 1].n}.`, outbox: [] };
  const ctx: ExecCtx = { owner, sender: opts.sender ?? realSender, s: opts.s ?? await getAllSettings(), outbox: [] };
  const lines: string[] = [];
  for (const a of pick) {
    // Claim it first, so a double answer does not run it twice.
    const [mine] = await db.update(sofiaActions).set({ status: "running", decidedAt: new Date() })
      .where(and(eq(sofiaActions.id, a.id), eq(sofiaActions.status, "open"))).returning({ id: sofiaActions.id });
    if (!mine) continue;
    try {
      const r = await EXEC[a.kind as ActionKind](a.payload as Record<string, unknown>, ctx);
      await db.update(sofiaActions).set({ status: "done", result: r }).where(eq(sofiaActions.id, a.id));
      lines.push(`${a.n}. ✅ ${r}`);
    } catch (e) {
      const why = (e as Error).message.slice(0, 300);
      await db.update(sofiaActions).set({ status: "failed", result: why }).where(eq(sofiaActions.id, a.id));
      lines.push(`${a.n}. ⚠️ No pude: ${why}`);
    }
  }
  if (!lines.length) return { text: "Eso ya lo había hecho 👍", outbox: [] };
  const left = open.length - pick.length;
  return {
    text: ["Listo:", ...lines, ...(unknown.length ? [`(No hay número ${unknown.join(", ")} en la lista.)`] : []), ...(left ? ["", `Quedan ${plural(left, "pendiente", "pendientes")} de la lista; me dices si los hago.`] : [])].join("\n"),
    outbox: ctx.outbox,
  };
}

/* ───────────── Who gets it ───────────── */

/** The owner(s): people marked «Piloto». Without anyone marked, the administrators who get the morning summary. */
export async function owners(): Promise<NoticeUser[]> {
  const base = and(eq(users.active, true), eq(users.sofiaEnabled, true), eq(users.role, "admin"), sql`${users.phone} is not null`);
  const cols = { id: users.id, name: users.name, role: users.role, phone: users.phone, locationId: users.locationId };
  const marked = await db.select(cols).from(users).where(and(base, eq(users.sofiaAutopilot, true)));
  return marked.length ? marked : db.select(cols).from(users).where(and(base, eq(users.sofiaDigest, true)));
}

/**
 * Sends the list to the owner. If the morning summary already went out as a template (outside WhatsApp's 24 hours),
 * the list waits with it instead of spending a second template.
 */
export async function sendPilot(u: NoticeUser, b: Built, s: Settings, sender: Sender, digestQueued: boolean) {
  if (digestQueued) {
    await db.insert(assistantNotices).values({ userId: u.id, kind: "piloto", keys: b.keys, body: b.body, status: "queued", via: "plantilla" });
    return { status: "queued" as const };
  }
  return deliver(u, "piloto", b, s, sender);
}

/* ───────────── Tools: "¿qué hay para hacer?" and "haz la 2" ───────────── */

export const PILOT_TOOLS: ToolDef[] = [
  {
    name: "piloto_automatico",
    description: "Revisa todo el negocio para el dueño (solo administradores) y hace lo de bajo riesgo (borradores de órdenes de compra a proveedores nacionales, tareas de seguimiento para los vendedores, aviso a bodega por pedidos atrasados) y arma una lista numerada de lo que propone (cobros, pagos a proveedores…). Para «¿qué hay para hacer?», «¿qué hago hoy?», «ponte al día», «piloto automático». La lista sale aparte, justo después de tu mensaje: di solo una frase corta y NO la repitas.",
    schema: obj({}, []),
    allowed: isAdmin,
    async run(_i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("El piloto automático es solo para administradores.");
      const s = await getAllSettings();
      const extra = await import("@/lib/sofia/cash").then((c) => c.cashWarning(s)).catch(() => [] as string[]);
      const r = await runAutopilot(ctx.user, { s, preview: ctx.dryRun, extra });
      if (!r) return { nada: true, nota: "No hay nada pendiente que proponer: todo al día. 🎉" };
      (ctx.outbox ??= []).push({ type: "text", body: r.body });
      return { lista_enviada: true, ya_hice: r.done, propuestas: r.asks, ensayo: ctx.dryRun || undefined, instruccion: "La lista sale aparte. Di una frase corta («Te mando lo que hice y lo que propongo 👇») sin repetirla." };
    },
  },
  {
    name: "ejecutar_acciones",
    description: "Hace los puntos que el administrador elige de la lista del piloto automático de hoy (los números de «¿Hago esto?»), o los descarta. Úsala cuando digan cosas como «haz la 2 y la 4», «dale a los cobros», «todas menos la 3» (pasa los números que sí). La elección ES la confirmación: no preguntes «¿Confirmo?».",
    schema: obj({
      numeros: { type: "array", items: { type: "integer" }, description: "Los números de la lista a hacer" },
      todas: { type: "boolean", description: "true = todas las de la lista" },
      ninguna: { type: "boolean", description: "true = descartar la lista de hoy" },
    }, []),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo para administradores.");
      if (ctx.dryRun) return { ensayo: true, nota: "En modo ensayo no hago nada de la lista." };
      const nums = Array.isArray(i.numeros) ? (i.numeros as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
      const choice = i.ninguna ? "none" : i.todas ? "all" : nums;
      if (Array.isArray(choice) && !choice.length) throw new ToolError("¿Cuáles? Dime los números de la lista.");
      const r = await runChoice(ctx.user, choice);
      if (!r) return { nota: "No hay una lista abierta. Usa piloto_automatico para armar una nueva." };
      for (const x of r.outbox) (ctx.outbox ??= []).push(x);
      return { resultado: r.text, instruccion: "Muestra el resultado tal cual. Si hay mensajes de cobro, salen aparte: no los repitas." };
    },
  },
];
