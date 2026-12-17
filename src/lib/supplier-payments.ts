// Transfers to suppliers and the proof of every payment (customer or supplier).
// One transfer pays the supplier's open items oldest-due first (or a chosen container first). Whatever is left
// over stays as an advance (anticipo) and pays the supplier's next items in that currency as they are registered.
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { importCosts, importPayments, moneyAccounts, paymentProofs, payments, shipments, supplierPayments, suppliers, users } from "@/db/schema";
import { InventoryError, type Tx } from "@/lib/inventory";
import { conceptLabel, type Currency } from "@/lib/import-costing";
import { todayISO } from "@/lib/format";
import { sniff } from "@/lib/shipment-files";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const opt = (v?: string | null) => (v && v.trim() ? v.trim().slice(0, 200) : null);
const validFx = (fx: number | null | undefined) => fx != null && Number.isFinite(fx) && fx >= 100 && fx <= 100000;
export const MAX_PROOF_BYTES = 8_000_000;
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/* ───────────── Proofs ───────────── */

export interface NewProof { data: Buffer; name?: string | null; source?: "app" | "whatsapp"; waMediaId?: string | null; userId: number }

/** Checks a receipt: a photo or a PDF, not empty, not huge. Returns its type. */
export function checkProof(data: Buffer) {
  if (!data.length) throw new InventoryError("El comprobante está vacío.");
  if (data.length > MAX_PROOF_BYTES) throw new InventoryError(`El comprobante pesa ${Math.round(data.length / 1e6)} MB: el máximo es ${MAX_PROOF_BYTES / 1e6} MB.`);
  const mime = sniff(data);
  if (!mime || !(mime === "application/pdf" || mime.startsWith("image/"))) throw new InventoryError("El comprobante debe ser una foto (JPG, PNG) o un PDF.");
  return mime;
}

export async function saveProofTx(tx: Tx, p: NewProof) {
  const mime = checkProof(p.data);
  const base = opt(p.name)?.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\\/:*?"<>|]+/g, " ") || `Comprobante ${todayISO()}`;
  const [r] = await tx.insert(paymentProofs).values({
    name: `${base}.${EXT[mime] ?? "bin"}`, mime, bytes: p.data.length, data: p.data, source: p.source ?? "app", waMediaId: p.waMediaId ?? null, createdBy: p.userId,
  }).returning({ id: paymentProofs.id });
  return r.id;
}

export async function getProof(id: number) {
  const [r] = await db.select().from(paymentProofs).where(eq(paymentProofs.id, id));
  return r ?? null;
}

/** WhatsApp files already saved as a payment proof (Sofía stops offering them). */
export async function savedProofMedia(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await db.select({ id: paymentProofs.waMediaId }).from(paymentProofs).where(inArray(paymentProofs.waMediaId, ids));
  return new Set(rows.map((r) => r.id!));
}

/* ───────────── Open items and how a transfer spreads ───────────── */

export interface OpenItem { costId: number; shipmentId: number; container: string; label: string; dueOn: string | null; balance: number }

/** The supplier's items with a balance in one currency: the ones in its name, and unassigned goods of its containers. */
export async function openItems(supplierId: number, currency: Currency, q: Pick<typeof db, "select"> = db): Promise<OpenItem[]> {
  const rows = await q.select({
    id: importCosts.id, shipmentId: importCosts.shipmentId, container: shipments.container, concept: importCosts.concept, description: importCosts.description,
    dueOn: importCosts.dueOn, amount: importCosts.amountCents,
    paid: sql<number>`coalesce((select sum(p.amount_cents) from import_payments p where p.cost_id = "import_costs"."id" and p.voided_at is null), 0)::float8`,
  }).from(importCosts).innerJoin(shipments, eq(shipments.id, importCosts.shipmentId))
    .where(and(isNull(importCosts.voidedAt), eq(importCosts.currency, currency), sql`${shipments.status} <> 'cancelled'`,
      or(eq(importCosts.supplierId, supplierId), and(isNull(importCosts.supplierId), eq(shipments.supplierId, supplierId), eq(importCosts.concept, "mercancia")))))
    .orderBy(sql`${importCosts.dueOn} asc nulls last`, asc(importCosts.id));
  return rows.map((r) => ({ costId: r.id, shipmentId: r.shipmentId, container: r.container, label: r.description || conceptLabel(r.concept), dueOn: r.dueOn, balance: r.amount - r.paid }))
    .filter((r) => r.balance > 0);
}

/** How an amount spreads over the items: a chosen container (or item) first, then oldest due. Pure. */
export function spread(items: OpenItem[], amount: number, first?: { shipmentId?: number | null; costId?: number | null }) {
  const rank = (i: OpenItem) => (first?.costId && i.costId === first.costId ? 0 : first?.shipmentId && i.shipmentId === first.shipmentId ? 1 : 2);
  const order = items.map((i, k) => ({ i, k })).sort((a, b) => rank(a.i) - rank(b.i) || a.k - b.k).map((x) => x.i);
  let left = Math.round(amount);
  const parts: (OpenItem & { amount: number })[] = [];
  for (const i of order) {
    if (left <= 0) break;
    const a = Math.min(i.balance, left);
    parts.push({ ...i, amount: a });
    left -= a;
  }
  return { parts, advance: left };
}

/* ───────────── Transfers ───────────── */

export interface NewSupplierPayment {
  supplierId: number; currency: Currency; amountCents: number; fxRate?: number | null; paidOn: string;
  accountId?: number | null; reference?: string | null; note?: string | null; shipmentId?: number | null; costId?: number | null;
  proof?: Omit<NewProof, "userId"> | null; userId: number;
}

function check(p: NewSupplierPayment) {
  if (p.currency !== "USD" && p.currency !== "COP") throw new InventoryError("Moneda inválida.");
  if (!Number.isFinite(p.amountCents) || p.amountCents <= 0) throw new InventoryError("El valor de la transferencia debe ser mayor que cero.");
  if (!ISO.test(p.paidOn)) throw new InventoryError("Fecha de pago inválida.");
  if (p.paidOn > todayISO()) throw new InventoryError("La fecha de pago no puede ser futura.");
  if (p.currency === "USD" && !validFx(p.fxRate)) throw new InventoryError("Escribe la TRM a la que se pagó (ej. 4.050,50).");
}

/** Registers one transfer (with its receipt), pays open items and keeps the rest as an advance. */
export async function paySupplier(p: NewSupplierPayment) {
  check(p);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(suppliers).where(eq(suppliers.id, p.supplierId)).for("update");
    if (!s) throw new InventoryError("Proveedor no encontrado.");
    if (p.accountId) {
      const [a] = await tx.select().from(moneyAccounts).where(eq(moneyAccounts.id, p.accountId));
      if (!a) throw new InventoryError("Cuenta no encontrada.");
    }
    const proofId = p.proof ? await saveProofTx(tx, { ...p.proof, userId: p.userId }) : null;
    const [row] = await tx.insert(supplierPayments).values({
      supplierId: s.id, currency: p.currency, amountCents: Math.round(p.amountCents), fxRate: p.currency === "USD" ? p.fxRate! : null, paidOn: p.paidOn,
      accountId: p.accountId || null, reference: opt(p.reference), note: opt(p.note), proofId, createdBy: p.userId,
    }).returning({ id: supplierPayments.id });
    const applied = await applyAdvancesTx(tx, s.id, p.currency, { shipmentId: p.shipmentId, costId: p.costId });
    const mine = applied.filter((a) => a.paymentId === row.id);
    return { id: row.id, proofId, parts: mine, advance: Math.round(p.amountCents) - mine.reduce((t, a) => t + a.amount, 0) };
  });
}

/** What is still unapplied of each live transfer of a supplier in a currency (oldest first). */
async function unapplied(q: Pick<typeof db, "select">, supplierId: number, currency: string) {
  const rows = await q.select({
    id: supplierPayments.id, amount: supplierPayments.amountCents, fxRate: supplierPayments.fxRate, paidOn: supplierPayments.paidOn,
    accountId: supplierPayments.accountId, reference: supplierPayments.reference, createdBy: supplierPayments.createdBy,
    used: sql<number>`coalesce((select sum(p.amount_cents) from import_payments p where p.supplier_payment_id = "supplier_payments"."id" and p.voided_at is null), 0)::float8`,
  }).from(supplierPayments)
    .where(and(eq(supplierPayments.supplierId, supplierId), eq(supplierPayments.currency, currency), isNull(supplierPayments.voidedAt)))
    .orderBy(asc(supplierPayments.paidOn), asc(supplierPayments.id));
  return rows.map((r) => ({ ...r, left: r.amount - r.used })).filter((r) => r.left > 0);
}

/**
 * Applies the supplier's advances to its open items. Runs after a transfer and after a new item is registered
 * (call it inside a transaction that locked the supplier row, or use applyAdvances).
 */
export async function applyAdvancesTx(tx: Tx, supplierId: number, currency: Currency, first?: { shipmentId?: number | null; costId?: number | null }) {
  const out: { paymentId: number; costId: number; container: string; label: string; amount: number }[] = [];
  const credit = await unapplied(tx, supplierId, currency);
  if (!credit.length) return out;
  let items = await openItems(supplierId, currency, tx);
  for (const c of credit) {
    const { parts } = spread(items, c.left, first);
    for (const part of parts) {
      await tx.insert(importPayments).values({
        costId: part.costId, paidOn: c.paidOn, amountCents: part.amount, fxRate: c.fxRate, copCents: c.fxRate ? Math.round(part.amount * c.fxRate) : part.amount,
        accountId: c.accountId, reference: c.reference, note: "Transferencia al proveedor", createdBy: c.createdBy, supplierPaymentId: c.id,
      });
      out.push({ paymentId: c.id, costId: part.costId, container: part.container, label: part.label, amount: part.amount });
    }
    const used = new Map(parts.map((x) => [x.costId, x.amount]));
    items = items.map((i) => ({ ...i, balance: i.balance - (used.get(i.costId) ?? 0) })).filter((i) => i.balance > 0);
    if (!items.length) break;
  }
  return out;
}

/** After an item is registered or changed: its supplier's advances pay it. */
export async function applyAdvances(supplierId: number | null | undefined, currency: Currency) {
  if (!supplierId) return [];
  return db.transaction(async (tx) => {
    await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, supplierId)).for("update");
    return applyAdvancesTx(tx, supplierId, currency);
  });
}

/** Annuls a transfer and everything it paid: those items go back to owing. */
export async function voidSupplierPayment(id: number, userId: number) {
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(supplierPayments).where(eq(supplierPayments.id, id)).for("update");
    if (!p) throw new InventoryError("Transferencia no encontrada.");
    if (p.voidedAt) throw new InventoryError("Esta transferencia ya estaba anulada.");
    const now = new Date();
    await tx.update(supplierPayments).set({ voidedAt: now, voidedBy: userId }).where(eq(supplierPayments.id, id));
    await tx.update(importPayments).set({ voidedAt: now, voidedBy: userId }).where(and(eq(importPayments.supplierPaymentId, id), isNull(importPayments.voidedAt)));
  });
}

/** Attaches (or replaces) the receipt of a payment already registered. */
export async function attachProof(kind: "cliente" | "proveedor", id: number, proof: NewProof) {
  return db.transaction(async (tx) => {
    const table = kind === "cliente" ? payments : supplierPayments;
    const [p] = await tx.select({ id: table.id, voidedAt: table.voidedAt }).from(table).where(eq(table.id, id)).for("update");
    if (!p) throw new InventoryError(kind === "cliente" ? "Pago no encontrado." : "Transferencia no encontrada.");
    if (p.voidedAt) throw new InventoryError("Ese pago está anulado.");
    const proofId = await saveProofTx(tx, proof);
    await tx.update(table).set({ proofId }).where(eq(table.id, id));
    return proofId;
  });
}

/* ───────────── Loading ───────────── */

export async function listSupplierPayments(f: { supplierId?: number; limit?: number; ids?: number[] } = {}) {
  const rows = await db.select({
    id: supplierPayments.id, supplierId: supplierPayments.supplierId, supplier: suppliers.name, currency: supplierPayments.currency,
    amountCents: supplierPayments.amountCents, fxRate: supplierPayments.fxRate, paidOn: supplierPayments.paidOn, reference: supplierPayments.reference,
    account: moneyAccounts.name, proofId: supplierPayments.proofId, by: users.name, createdAt: supplierPayments.createdAt,
    used: sql<number>`coalesce((select sum(p.amount_cents) from import_payments p where p.supplier_payment_id = "supplier_payments"."id" and p.voided_at is null), 0)::float8`,
  }).from(supplierPayments).innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .leftJoin(moneyAccounts, eq(moneyAccounts.id, supplierPayments.accountId)).leftJoin(users, eq(users.id, supplierPayments.createdBy))
    .where(and(isNull(supplierPayments.voidedAt), f.supplierId ? eq(supplierPayments.supplierId, f.supplierId) : undefined, f.ids ? inArray(supplierPayments.id, f.ids) : undefined))
    .orderBy(desc(supplierPayments.paidOn), desc(supplierPayments.id)).limit(f.limit ?? 30);
  return rows.map((r) => ({ ...r, advance: r.amountCents - r.used }));
}

/** Advances not yet applied, per supplier and currency. */
export async function advancesBySupplier(supplierId?: number) {
  const rows = await db.execute<{ supplier_id: number; supplier: string; currency: string; left: number }>(sql`
    select sp.supplier_id, s.name as supplier, sp.currency,
      sum(sp.amount_cents - coalesce((select sum(p.amount_cents) from import_payments p where p.supplier_payment_id = sp.id and p.voided_at is null), 0))::float8 as left
    from supplier_payments sp join suppliers s on s.id = sp.supplier_id
    where sp.voided_at is null ${supplierId ? sql`and sp.supplier_id = ${supplierId}` : sql``}
    group by sp.supplier_id, s.name, sp.currency`);
  return [...rows].filter((r) => r.left > 0).map((r) => ({ supplierId: r.supplier_id, supplier: r.supplier, currency: r.currency as Currency, cents: r.left }));
}

/** The receipt uploaded in an app form (field "proof"), or null when none was chosen. */
export async function proofFromForm(f: FormData, name?: string | null): Promise<Omit<NewProof, "userId"> | null> {
  const file = f.get("proof");
  if (!file || typeof file === "string" || !file.size) return null;
  if (file.size > MAX_PROOF_BYTES) throw new InventoryError(`El comprobante pesa ${Math.round(file.size / 1e6)} MB: el máximo es ${MAX_PROOF_BYTES / 1e6} MB.`);
  const data = Buffer.from(await file.arrayBuffer());
  checkProof(data);
  return { data, name: name ?? file.name, source: "app" };
}
