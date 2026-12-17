// Guardián nocturno: at 9 p.m. Sofía reviews the day the way a careful administrator would and writes to the owner
// only when something looks wrong: a sale under cost, a discount far from the customer's price, a payment recorded
// twice, a large inventory adjustment, payments without their receipt, stock below zero. Only reads.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { customerPricer } from "@/lib/price-lists";
import { money } from "@/lib/format";
import { orderLabel } from "@/lib/sales";
import { getAllSettings, type Settings } from "@/lib/settings";
import { deliver, isSunday, realSender, type Sender } from "@/lib/sofia/notices";
import { owners } from "@/lib/sofia/autopilot";
import { ToolError, isAdmin, obj, type ToolDef } from "@/lib/sofia/toolkit";

const TZ = "America/Bogota";
const TODAY = sql.raw(`(now() at time zone '${TZ}')::date`);
const local = (col: string) => sql.raw(`(${col} at time zone 'UTC' at time zone '${TZ}')::date`);
/** Lines per finding in the message. Tests raise it to find their own data. */
export const REVIEW = { max: 5 };

export interface Finding { kind: string; title: string; lines: string[] }

const more = (xs: string[]) => (xs.length > REVIEW.max ? [...xs.slice(0, REVIEW.max), `… y ${xs.length - REVIEW.max} más`] : xs);

/** Today's findings, worst first. Empty = a clean day. */
export async function review(s?: Settings): Promise<Finding[]> {
  s ??= await getAllSettings();
  const out: Finding[] = [];

  // Lines of today's orders with their cost and the price the customer should get.
  const lines = [...await db.execute<{ order_id: number; customer_id: number; customer: string; seller: string | null; product_id: number; product: string; qty: number; price: number; cost: number; list: number }>(sql`
    select o.id as order_id, o.customer_id, c.name as customer, u.name as seller, p.id as product_id, p.name as product, l.qty::float8 as qty,
      l.unit_price_cents as price, p.cost_cents as cost, p.price_cents as list
    from orders o join order_lines l on l.order_id = o.id join products p on p.id = l.product_id
    join customers c on c.id = o.customer_id left join users u on u.id = o.created_by
    where o.status <> 'cancelled' and ${local("o.created_at")} = ${TODAY}`)];

  const under = lines.filter((l) => l.cost > 0 && l.price < l.cost);
  if (under.length) out.push({
    kind: "bajo_costo", title: `🔻 *${under.length === 1 ? "Una venta" : `${under.length} líneas vendidas`} por debajo del costo*`,
    lines: more(under.map((l) => `${orderLabel(l.order_id)} ${l.customer}: ${l.product} a ${money(l.price)} (costo ${money(l.cost)})${l.seller ? ` · ${l.seller.split(" ")[0]}` : ""}`)),
  });

  const pct = Number(s.guardian_discount_pct) || 20;
  const byCustomer = new Map<number, typeof lines>();
  for (const l of lines) byCustomer.set(l.customer_id, [...(byCustomer.get(l.customer_id) ?? []), l]);
  const disc: string[] = [];
  for (const [cid, ls] of byCustomer) {
    const pr = await customerPricer(cid, ls.map((l) => l.product_id));
    for (const l of ls) {
      const expected = pr.price({ id: l.product_id, priceCents: l.list });
      if (expected > 0 && l.price < expected * (1 - pct / 100) && !(l.cost > 0 && l.price < l.cost)) {
        disc.push(`${orderLabel(l.order_id)} ${l.customer}: ${l.product} a ${money(l.price)} (su precio es ${money(expected)}, −${Math.round((1 - l.price / expected) * 100)}%)${l.seller ? ` · ${l.seller.split(" ")[0]}` : ""}`);
      }
    }
  }
  if (disc.length) out.push({ kind: "descuento", title: `🏷️ *Descuentos de más del ${pct}%*`, lines: more(disc) });

  const dup = [...await db.execute<{ id: number; other: number; customer: string; amount: number; on: string }>(sql`
    select p.id, q.id as other, c.name as customer, p.amount_cents::float8 as amount, to_char(p.received_on, 'YYYY-MM-DD') as on
    from payments p join payments q on q.customer_id = p.customer_id and q.amount_cents = p.amount_cents and q.id <> p.id
      and q.voided_at is null and abs(q.received_on - p.received_on) <= 3 and (q.id < p.id or ${local("q.created_at")} < ${TODAY})
    join customers c on c.id = p.customer_id
    where p.voided_at is null and ${local("p.created_at")} = ${TODAY}`)];
  const seenDup = new Set<number>();
  const dupLines = dup.filter((d) => !seenDup.has(d.id) && seenDup.add(d.id)).map((d) => `${d.customer}: ${money(d.amount)} registrado dos veces (pagos ${d.other} y ${d.id})`);
  if (dupLines.length) out.push({ kind: "pago_repetido", title: "👯 *Pagos que parecen repetidos*", lines: more(dupLines) });

  const floor = Math.max(1, Number(s.adjust_approval_pesos) || 500_000) * 100;
  const adj = [...await db.execute<{ product: string; loc: string; qty: number; value: number; who: string | null; reason: string | null }>(sql`
    select p.name as product, l.name as loc, m.qty_change::float8 as qty, abs(m.qty_change * coalesce(m.unit_cost_cents, p.cost_cents))::float8 as value, u.name as who, m.reason
    from stock_movements m join products p on p.id = m.product_id join locations l on l.id = m.location_id left join users u on u.id = m.user_id
    where m.type = 'adjustment' and ${local("m.created_at")} = ${TODAY} and abs(m.qty_change * coalesce(m.unit_cost_cents, p.cost_cents)) >= ${floor}
    order by value desc`)];
  if (adj.length) out.push({
    kind: "ajuste", title: `📦 *Ajustes de inventario grandes (desde ${money(floor)})*`,
    lines: more(adj.map((a) => `${a.product} en ${a.loc}: ${a.qty > 0 ? "+" : ""}${a.qty.toLocaleString("es-CO")} (${money(a.value)})${a.reason ? ` · ${a.reason}` : ""}${a.who ? ` · ${a.who.split(" ")[0]}` : ""}`)),
  });

  const neg = [...await db.execute<{ product: string; loc: string; qty: number }>(sql`
    select p.name as product, l.name as loc, sum(m.qty_change)::float8 as qty
    from stock_movements m join products p on p.id = m.product_id join locations l on l.id = m.location_id
    group by p.id, l.id having sum(m.qty_change) < 0 order by 3 limit 20`)];
  if (neg.length) out.push({ kind: "negativo", title: "➖ *Existencias en negativo*", lines: more(neg.map((n) => `${n.product} en ${n.loc}: ${n.qty.toLocaleString("es-CO")}`)) });

  const [np] = await db.execute<{ cust: number; cust_sum: number; sup: number }>(sql`
    select (select count(*) from payments where voided_at is null and proof_id is null and method in ('transferencia', 'consignacion') and ${local("created_at")} = ${TODAY})::int as cust,
      (select coalesce(sum(amount_cents), 0) from payments where voided_at is null and proof_id is null and method in ('transferencia', 'consignacion') and ${local("created_at")} = ${TODAY})::float8 as cust_sum,
      (select count(*) from supplier_payments where voided_at is null and proof_id is null and ${local("created_at")} = ${TODAY})::int as sup`);
  if (np && (np.cust || np.sup)) out.push({
    kind: "sin_comprobante", title: "📎 *Pagos de hoy sin comprobante*",
    lines: [
      ...(np.cust ? [`${np.cust} de clientes por ${money(np.cust_sum)} (transferencias o consignaciones)`] : []),
      ...(np.sup ? [`${np.sup} ${np.sup === 1 ? "transferencia" : "transferencias"} a proveedores`] : []),
      "Si me mandas la foto del comprobante, la adjunto.",
    ],
  });
  return out;
}

export function nightBody(name: string, f: Finding[]) {
  return [`🌙 *Revisión de la noche* · ${name.split(" ")[0]}`, "Revisé lo de hoy y esto me llamó la atención:", ...f.flatMap((x) => ["", x.title, ...x.lines.map((l) => `- ${l}`)]),
    "", "Si algo está bien así, no hay que hacer nada. Pregúntame si quieres el detalle."].join("\n");
}

export interface GuardianRun { findings: number; sent: number; queued: number; failed: number; skipped?: string }

/** The 9 p.m. run: findings go to the owner(s); a clean day sends nothing. */
export async function runGuardian(opts: { sender?: Sender; now?: Date } = {}): Promise<GuardianRun> {
  const s = await getAllSettings();
  const res: GuardianRun = { findings: 0, sent: 0, queued: 0, failed: 0 };
  if (!s.sofia_notices || !s.sofia_guardian) return { ...res, skipped: "Revisión de la noche apagada" };
  if (isSunday(opts.now)) return { ...res, skipped: "Domingo" };
  const f = await review(s);
  res.findings = f.length;
  if (!f.length) return res;
  for (const o of await owners()) {
    const r = await deliver(o, "guardian", { body: nightBody(o.name, f), keys: f.map((x) => `noche:${x.kind}`), count: f.length }, s, opts.sender ?? realSender);
    if (r.status === "sent") res.sent++; else if (r.status === "queued") res.queued++; else if (r.status === "failed") res.failed++;
  }
  return res;
}

export const GUARDIAN_TOOLS: ToolDef[] = [
  {
    name: "revision_del_dia",
    description: "Revisa lo de hoy buscando cosas raras (solo administradores): ventas bajo costo, descuentos grandes frente al precio del cliente, pagos repetidos, ajustes de inventario grandes, existencias negativas y pagos sin comprobante. Es la misma revisión que llega a las 9 p. m. Para «¿algo raro hoy?», «¿todo en orden?», «revisa el día».",
    schema: obj({}, []),
    allowed: isAdmin,
    async run(_i, { user }) {
      if (!isAdmin(user)) throw new ToolError("La revisión del día es solo para administradores.");
      const f = await review();
      return f.length ? { hallazgos: f.map((x) => ({ que: x.title.replace(/\*/g, ""), detalle: x.lines })) } : { hallazgos: [], nota: "Todo en orden hoy: nada raro. ✅" };
    },
  },
];
