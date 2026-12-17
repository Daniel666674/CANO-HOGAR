// Bank statement → customer payments in one go. The owner sends the PDF or screenshots of the statement; the model
// reads the credits and passes them here. Each credit is matched to a customer by name or NIT in the description,
// or by an amount that equals exactly what one customer owes (one remisión or the whole balance). Credits already
// recorded in the app are only linked; repeated lines are skipped. Nothing is saved until the owner says "sí".
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankLines, customers, moneyAccounts, payments } from "@/db/schema";
import { importStatement, matchLine, registerFromLine, MATCH_DAYS } from "@/lib/reconcile";
import { openReceivables } from "@/lib/sales";
import { money, todayISO } from "@/lib/format";
import { InventoryError } from "@/lib/errors";
import { ToolError, int, isAdmin, norm, obj, propose, str, type SofiaUser, type ToolDef } from "@/lib/sofia/toolkit";

const MAX_ROWS = 60;
/** Words that appear in every transfer description and say nothing about who paid. */
const NOISE = new Set(["transferencia", "transf", "pago", "abono", "consignacion", "deposito", "recibido", "recibida", "desde", "cuenta", "ahorros", "corriente",
  "bancolombia", "davivienda", "bogota", "occidente", "nequi", "daviplata", "banco", "sucursal", "virtual", "electronica", "interbancaria", "ach", "pse", "credito",
  "nit", "cc", "sas", "s.a.s", "ltda", "y", "de", "del", "la", "el", "los", "las", "cia", "compania", "comercializadora", "distribuidora", "almacen", "hogar", "cano"]);

export interface Credit { postedOn: string; description: string; reference: string; amountCents: number; customerId?: number | null }
export type Plan =
  | { kind: "nuevo"; row: Credit; customerId: number; customer: string; why: string }
  | { kind: "conciliar"; row: Credit; paymentId: number; customer: string }
  | { kind: "repetido"; row: Credit }
  | { kind: "sin_cliente"; row: Credit; options: { id: number; name: string; why: string }[] };

const words = (s: string) => norm(s).replace(/[^a-z0-9ñ ]+/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !NOISE.has(w) && !/^\d+$/.test(w));
const digits = (s: string | null) => (s ?? "").replace(/\D/g, "");

/** Decides what to do with each credit. Pure reads: nothing is saved. */
export async function planCredits(accountId: number, rows: Credit[]): Promise<Plan[]> {
  const [custs, open] = await Promise.all([
    db.select({ id: customers.id, name: customers.name, nit: customers.nit }).from(customers).where(eq(customers.active, true)),
    openReceivables(),
  ]);
  const owed = new Map<number, { total: number; docs: number[] }>();
  for (const r of open) {
    if (r.balance <= 0) continue;
    const o = owed.get(r.customer_id) ?? { total: 0, docs: [] };
    o.total += r.balance; o.docs.push(Math.round(r.balance));
    owed.set(r.customer_id, o);
  }
  const byId = new Map(custs.map((c) => [c.id, c]));
  const out: Plan[] = [];
  const taken = new Set<number>(); // payments already used by an earlier row of this statement
  for (const row of rows) {
    const [dup] = await db.select({ id: bankLines.id }).from(bankLines).where(and(eq(bankLines.accountId, accountId), eq(bankLines.postedOn, row.postedOn),
      eq(bankLines.amountCents, row.amountCents), eq(bankLines.description, row.description), eq(bankLines.reference, row.reference)));
    if (dup) { out.push({ kind: "repetido", row }); continue; }
    // Already recorded by hand (same amount, a few days around, not linked to the bank yet): link it instead of paying twice.
    const pays = await db.select({ id: payments.id, customerId: payments.customerId }).from(payments)
      .where(and(eq(payments.amountCents, row.amountCents), isNull(payments.voidedAt), or(eq(payments.accountId, accountId), isNull(payments.accountId)),
        sql`abs(${payments.receivedOn} - ${row.postedOn}::date) <= ${MATCH_DAYS}`,
        sql`not exists (select 1 from ${bankLines} b where b.payment_id = ${payments.id})`))
      .orderBy(sql`abs(${payments.receivedOn} - ${row.postedOn}::date)`).limit(5);
    const free = pays.filter((p) => !taken.has(p.id) && (!row.customerId || p.customerId === row.customerId));
    if (free.length) {
      taken.add(free[0].id);
      out.push({ kind: "conciliar", row, paymentId: free[0].id, customer: byId.get(free[0].customerId)?.name ?? "cliente" });
      continue;
    }
    if (row.customerId) {
      const c = byId.get(row.customerId);
      if (!c) throw new ToolError(`No existe un cliente activo con id ${row.customerId}.`);
      out.push({ kind: "nuevo", row, customerId: c.id, customer: c.name, why: "lo dijiste tú" });
      continue;
    }
    const text = `${row.description} ${row.reference}`;
    const tw = new Set(words(text));
    const td = digits(text);
    const scored = custs.map((c) => {
      const nit = digits(c.nit).slice(0, 9);
      const byNit = nit.length >= 6 && td.includes(nit);
      const cw = words(c.name);
      const hits = cw.filter((w) => tw.has(w)).length;
      const byName = cw.length > 0 && hits >= Math.min(2, cw.length);
      const o = owed.get(c.id);
      const exactDoc = !!o?.docs.some((d) => Math.abs(d - row.amountCents) < 100);
      const exactTotal = !!o && Math.abs(Math.round(o.total) - row.amountCents) < 100;
      const score = (byNit ? 10 : 0) + (byName ? 5 + hits : 0) + (exactDoc ? 3 : 0) + (exactTotal ? 3 : 0);
      const why = byNit ? "por el NIT" : byName ? (exactDoc || exactTotal ? "por el nombre y el valor" : "por el nombre") : exactDoc ? "el valor es igual a una remisión que debe" : exactTotal ? "el valor es igual a todo lo que debe" : "";
      return { c, score, why, named: byNit || byName, byAmount: exactDoc || exactTotal };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    const named = scored.filter((x) => x.named);
    const pick = named.length === 1 || (named.length > 1 && named[0].score > named[1].score + 2) ? named[0]
      : !named.length && scored.filter((x) => x.byAmount).length === 1 ? scored.find((x) => x.byAmount)! : null;
    if (pick) out.push({ kind: "nuevo", row, customerId: pick.c.id, customer: pick.c.name, why: pick.why });
    else out.push({ kind: "sin_cliente", row, options: scored.slice(0, 3).map((x) => ({ id: x.c.id, name: x.c.name, why: x.why })) });
  }
  return out;
}

const day = (d: string) => new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(d + "T00:00:00Z")).replace(".", "");
const rowText = (r: Credit) => `${day(r.postedOn)} ${money(r.amountCents)}${r.description ? ` «${r.description.slice(0, 40)}»` : ""}`;

export const STATEMENT_TOOLS: ToolDef[] = [
  {
    name: "proponer_pagos_extracto",
    description: "Registra en lote los pagos de clientes de un extracto bancario (PDF o pantallazos que te mandaron; solo administradores). Pasa SOLO los ingresos (abonos/créditos), nunca los débitos, con la fecha, el valor, la descripción y la referencia tal como aparecen. Sofía busca el cliente de cada uno por el nombre o NIT de la descripción, o porque el valor es exactamente lo que debe; los que ya estaban registrados en la app solo se concilian y los repetidos se saltan. Si sabes de quién es un movimiento (la persona te lo dijo), pon su cliente_id. Los que no tengan cliente quedan pendientes en Conciliación. Muestra el resumen y pregunta «¿Confirmo?».",
    schema: obj({
      cuenta_id: int("La cuenta bancaria del extracto (de cuentas_de_dinero)"),
      movimientos: {
        type: "array", maxItems: MAX_ROWS, description: "Los ingresos del extracto",
        items: obj({
          fecha: str("AAAA-MM-DD"), valor: { type: "number", description: "En pesos, positivo" },
          descripcion: str("Como aparece en el extracto"), referencia: str("Número de referencia o documento; vacío si no tiene"),
          cliente_id: int("Si se sabe de quién es; 0 = que Sofía lo busque"),
        }, ["fecha", "valor", "descripcion"]),
      },
    }),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores registran pagos.");
      const accountId = Number(i.cuenta_id) || 0;
      const [acc] = accountId ? await db.select().from(moneyAccounts).where(eq(moneyAccounts.id, accountId)) : [];
      if (!acc || !acc.active) throw new ToolError("¿De qué cuenta es el extracto? Usa cuentas_de_dinero y pasa su cuenta_id.");
      const raw = Array.isArray(i.movimientos) ? (i.movimientos as Record<string, unknown>[]) : [];
      if (!raw.length) throw new ToolError("No hay movimientos: pasa los ingresos del extracto.");
      if (raw.length > MAX_ROWS) throw new ToolError(`Son muchos movimientos: mándamelos en partes de máximo ${MAX_ROWS}.`);
      const rows: Credit[] = raw.map((m, k) => {
        const postedOn = String(m.fecha ?? "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(postedOn) || postedOn > todayISO()) throw new ToolError(`El movimiento ${k + 1} tiene una fecha inválida (${postedOn}).`);
        const v = Math.round(Number(m.valor) * 100);
        if (!Number.isFinite(v) || v <= 0) throw new ToolError(`El movimiento ${k + 1} debe tener un valor positivo (solo ingresos).`);
        return { postedOn, amountCents: v, description: String(m.descripcion ?? "").trim().slice(0, 200), reference: String(m.referencia ?? "").trim().slice(0, 80), customerId: Number(m.cliente_id) || null };
      });
      const plan = await planCredits(accountId, rows);
      const nuevos = plan.filter((p) => p.kind === "nuevo") as Extract<Plan, { kind: "nuevo" }>[];
      const conc = plan.filter((p) => p.kind === "conciliar") as Extract<Plan, { kind: "conciliar" }>[];
      const sin = plan.filter((p) => p.kind === "sin_cliente") as Extract<Plan, { kind: "sin_cliente" }>[];
      const rep = plan.filter((p) => p.kind === "repetido");
      if (!nuevos.length && !conc.length && !sin.length) return { nada: true, nota: `Los ${rep.length} movimientos ya estaban cargados de antes. No hay nada nuevo.` };
      const total = nuevos.reduce((s, p) => s + p.row.amountCents, 0);
      const lines = [`Extracto de ${acc.name}: ${plan.length} ingresos.`];
      if (nuevos.length) lines.push(`✅ Registro ${nuevos.length} ${nuevos.length === 1 ? "pago" : "pagos"} por ${money(total)}:`, ...nuevos.map((p) => `• ${rowText(p.row)} → *${p.customer}* (${p.why})`));
      if (conc.length) lines.push(`🔗 Ya estaban registrados, solo los concilio: ${conc.map((p) => `${rowText(p.row)} (${p.customer})`).join("; ")}`);
      if (sin.length) lines.push(`❓ Sin cliente (quedan pendientes en Conciliación):`, ...sin.map((p) => `• ${rowText(p.row)}${p.options.length ? ` — ¿${p.options.map((o) => `${o.name} [${o.id}]`).join(" o ")}?` : ""}`));
      if (rep.length) lines.push(`↩️ ${rep.length} ya estaban cargados de antes: los salto.`);
      const summary = lines.join("\n");
      const res = await propose(ctx, "pagos_extracto", {
        accountId, rows: plan.filter((p) => p.kind !== "repetido").map((p) => ({ ...p.row, plan: p.kind, customerId: p.kind === "nuevo" ? p.customerId : null, paymentId: p.kind === "conciliar" ? p.paymentId : null })),
      }, summary);
      return { ...res, ...(sin.length ? { sugerencia: "Si la persona sabe de quién es alguno sin cliente, vuelve a preparar el extracto con su cliente_id." } : {}) };
    },
  },
];

export const STATEMENT_EXEC: Record<string, (d: Record<string, unknown>, u: SofiaUser, summary: string) => Promise<string>> = {
  async pagos_extracto(d, u) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores registran pagos.");
    type Row = Credit & { plan: "nuevo" | "conciliar" | "sin_cliente"; paymentId: number | null };
    const accountId = Number(d.accountId);
    const rows = (d.rows as Row[]) ?? [];
    await importStatement(accountId, rows.map((r) => ({ postedOn: r.postedOn, description: r.description, reference: r.reference, amountCents: r.amountCents })), u.id);
    let paid = 0, paidSum = 0, linked = 0;
    const bad: string[] = [];
    for (const r of rows) {
      if (r.plan === "sin_cliente") continue;
      const [line] = await db.select({ id: bankLines.id, status: bankLines.status }).from(bankLines).where(and(eq(bankLines.accountId, accountId), eq(bankLines.postedOn, r.postedOn),
        eq(bankLines.amountCents, r.amountCents), eq(bankLines.description, r.description), eq(bankLines.reference, r.reference)));
      if (!line || line.status !== "pending") continue;
      try {
        if (r.plan === "conciliar" && r.paymentId) { await matchLine(line.id, r.paymentId); linked++; }
        else if (r.plan === "nuevo" && r.customerId) { await registerFromLine(line.id, r.customerId, u.id); paid++; paidSum += r.amountCents; }
      } catch (e) {
        if (e instanceof InventoryError || e instanceof ToolError) bad.push(`${rowText(r)}: ${e.message}`);
        else throw e;
      }
    }
    const waiting = rows.filter((r) => r.plan === "sin_cliente").length;
    const parts = [`Listo ✅ Registré ${paid} ${paid === 1 ? "pago" : "pagos"} por ${money(paidSum)}${linked ? ` y concilié ${linked} que ya estaban` : ""}. Cada pago se aplicó a las remisiones más viejas del cliente.`];
    if (waiting) parts.push(`${waiting} ${waiting === 1 ? "movimiento quedó" : "movimientos quedaron"} pendientes en Conciliación para asignarles el cliente.`);
    if (bad.length) parts.push(`No pude con:\n${bad.map((x) => `• ${x}`).join("\n")}`);
    return parts.join("\n");
  },
};
