// Assisted bank reconciliation: import a bank statement (CSV), keep the credits, and match each one
// with a recorded payment (same amount, same account, a few days apart) or record it as a new payment.
import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankLines, customers, moneyAccounts, payments } from "@/db/schema";
import { parseAmount, parseCsv } from "@/lib/csv";
import { InventoryError } from "@/lib/inventory";
import { registerPaymentTx } from "@/lib/sales";

export const MATCH_DAYS = 5;

export interface StatementRow { postedOn: string; description: string; reference: string; amountCents: number }

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const find = (head: string[], words: string[]) => head.findIndex((h) => words.some((w) => h === w || h.includes(w)));

/** "2026-12-03", "03/12/2026", "3-12-26", "20261203" -> "2026-12-03" (day first, as Colombian banks export). */
export function parseDate(raw: string): string | null {
  const s = raw.trim().split(/[ T]/)[0];
  let y: number, m: number, d: number;
  let r: RegExpMatchArray | null;
  if ((r = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) [d, m, y] = [+r[1], +r[2], +r[3] < 100 ? 2000 + +r[3] : +r[3]];
  else if ((r = s.match(/^(\d{4})(\d{2})(\d{2})$/))) [y, m, d] = [+r[1], +r[2], +r[3]];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/**
 * Reads a bank statement exported as CSV (comma, semicolon or tab separated).
 * Needs a date column and either one amount column (credits positive) or separate credit/debit columns.
 */
export function parseStatement(text: string) {
  const table = parseCsv(text);
  const hi = table.findIndex((r) => r.some((c) => /fecha|date/.test(norm(c))));
  if (hi < 0) throw new InventoryError("No encontré la columna de fecha. El archivo debe tener encabezados (Fecha, Descripción, Valor…).");
  const head = table[hi].map(norm);
  const cDate = find(head, ["fecha", "date"]);
  const cDesc = find(head, ["descripcion", "concepto", "detalle", "transaccion", "description"]);
  const cRef = find(head, ["referencia", "documento", "ref", "comprobante"]);
  const cCredit = find(head, ["credito", "abono", "entrada", "ingreso"]);
  const cDebit = find(head, ["debito", "cargo", "salida", "retiro"]);
  const cAmount = find(head, ["valor", "monto", "importe", "amount"]);
  if (cCredit < 0 && cAmount < 0) throw new InventoryError("No encontré la columna del valor (Valor, Crédito o Abono).");
  const rows: StatementRow[] = [];
  let debits = 0, bad = 0;
  for (const r of table.slice(hi + 1)) {
    const postedOn = parseDate(r[cDate] ?? "");
    const raw = cCredit >= 0 ? r[cCredit] ?? "" : r[cAmount] ?? "";
    const neg = /^\s*-|\(.*\)/.test(raw);
    const v = parseAmount(raw.replace(/[-()]/g, ""));
    if (!postedOn || !Number.isFinite(v)) { if (r.some((c) => c.trim())) bad++; continue; }
    const amount = neg ? -v : v;
    if (amount <= 0) { if (cDebit >= 0 || amount < 0) debits++; continue; }
    rows.push({ postedOn, description: (r[cDesc] ?? "").trim().slice(0, 300), reference: cRef >= 0 ? (r[cRef] ?? "").trim().slice(0, 100) : "", amountCents: Math.round(amount * 100) });
  }
  return { rows, debits, bad };
}

export async function importStatement(accountId: number, rows: StatementRow[], userId: number) {
  const [acc] = await db.select().from(moneyAccounts).where(eq(moneyAccounts.id, accountId));
  if (!acc) throw new InventoryError("Elige la cuenta bancaria del extracto.");
  if (rows.length === 0) return { added: 0, duplicates: 0 };
  const added = await db.insert(bankLines).values(rows.map((r) => ({ ...r, accountId, importedBy: userId }))).onConflictDoNothing().returning({ id: bankLines.id });
  return { added: added.length, duplicates: rows.length - added.length };
}

/** Payments not linked to any bank line yet. */
const freePayment = sql`not exists (select 1 from ${bankLines} b where b.payment_id = ${payments.id})`;

export async function listBankLines(f: { status?: "pending" | "matched" | "ignored"; accountId?: number; limit?: number } = {}) {
  return db.select({
    id: bankLines.id, accountId: bankLines.accountId, account: moneyAccounts.name, postedOn: bankLines.postedOn,
    description: bankLines.description, reference: bankLines.reference, amountCents: bankLines.amountCents, status: bankLines.status,
    paymentId: bankLines.paymentId, customer: customers.name, customerId: customers.id,
  }).from(bankLines)
    .innerJoin(moneyAccounts, eq(moneyAccounts.id, bankLines.accountId))
    .leftJoin(payments, eq(payments.id, bankLines.paymentId))
    .leftJoin(customers, eq(customers.id, payments.customerId))
    .where(and(f.status ? eq(bankLines.status, f.status) : undefined, f.accountId ? eq(bankLines.accountId, f.accountId) : undefined))
    .orderBy(f.status === "pending" ? asc(bankLines.postedOn) : desc(bankLines.postedOn), asc(bankLines.id)).limit(f.limit ?? 300);
}
export type BankLine = Awaited<ReturnType<typeof listBankLines>>[number];

/** Candidate payments for each pending line: same amount, same account (or none), within MATCH_DAYS days, not voided or linked. */
export async function candidates(lines: BankLine[]) {
  const out = new Map<number, { id: number; customer: string; receivedOn: string; reference: string | null; account: string | null }[]>();
  for (const l of lines) {
    const rows = await db.select({ id: payments.id, customer: customers.name, receivedOn: payments.receivedOn, reference: payments.reference, account: moneyAccounts.name })
      .from(payments).innerJoin(customers, eq(customers.id, payments.customerId)).leftJoin(moneyAccounts, eq(moneyAccounts.id, payments.accountId))
      .where(and(
        eq(payments.amountCents, l.amountCents), isNull(payments.voidedAt), freePayment,
        or(eq(payments.accountId, l.accountId), isNull(payments.accountId)),
        sql`abs(${payments.receivedOn} - ${l.postedOn}::date) <= ${MATCH_DAYS}`,
      ))
      .orderBy(sql`abs(${payments.receivedOn} - ${l.postedOn}::date)`).limit(5);
    out.set(l.id, rows);
  }
  return out;
}

export async function matchLine(lineId: number, paymentId: number) {
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(bankLines).where(eq(bankLines.id, lineId)).for("update");
    if (!l || l.status !== "pending") throw new InventoryError("Este movimiento ya no está pendiente.");
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for("update");
    if (!p || p.voidedAt) throw new InventoryError("El pago no existe o está anulado.");
    if (p.amountCents !== l.amountCents) throw new InventoryError("El valor del pago no coincide con el del banco.");
    const [taken] = await tx.select({ id: bankLines.id }).from(bankLines).where(eq(bankLines.paymentId, paymentId));
    if (taken) throw new InventoryError("Ese pago ya está conciliado con otro movimiento.");
    if (p.accountId == null) await tx.update(payments).set({ accountId: l.accountId }).where(eq(payments.id, p.id));
    await tx.update(bankLines).set({ status: "matched", paymentId }).where(eq(bankLines.id, lineId));
  });
}

/** Records the bank credit as a new payment from a customer and links it, all or nothing. */
export async function registerFromLine(lineId: number, customerId: number, userId: number) {
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(bankLines).where(eq(bankLines.id, lineId)).for("update");
    if (!l || l.status !== "pending") throw new InventoryError("Este movimiento ya no está pendiente.");
    const pid = await registerPaymentTx(tx, {
      customerId, amountCents: l.amountCents, receivedOn: l.postedOn, method: "transferencia", accountId: l.accountId,
      reference: l.reference || l.description.slice(0, 80) || null, note: "Registrado desde el extracto bancario", userId,
    });
    await tx.update(bankLines).set({ status: "matched", paymentId: pid }).where(eq(bankLines.id, lineId));
    return pid;
  });
}

export async function setLineStatus(lineId: number, status: "pending" | "ignored") {
  await db.update(bankLines).set({ status, paymentId: null }).where(eq(bankLines.id, lineId));
}

export async function reconcileSummary() {
  const [r] = await db.execute<{ pending: number; pending_amount: number; oldest: string | null; matched: number; unmatched_payments: number }>(sql`
    select (select count(*) from ${bankLines} where status = 'pending')::int as pending,
      coalesce((select sum(amount_cents) from ${bankLines} where status = 'pending'), 0)::float8 as pending_amount,
      (select to_char(min(posted_on), 'YYYY-MM-DD') from ${bankLines} where status = 'pending') as oldest,
      (select count(*) from ${bankLines} where status = 'matched')::int as matched,
      (select count(*) from ${payments} p join ${moneyAccounts} m on m.id = p.account_id
        where p.voided_at is null and m.kind = 'banco' and p.received_on >= current_date - 60
        and not exists (select 1 from ${bankLines} b where b.payment_id = p.id))::int as unmatched_payments`);
  return r;
}
