// Payments with their receipt from WhatsApp: transfers to suppliers (abonos, in dollars or pesos), the proof of a
// customer payment, and a receipt sent after the payment was registered. Administrators only; saved on "sí".
import { and, desc, eq, ilike, isNull } from "drizzle-orm";
import { db } from "@/db";
import { customers, moneyAccounts, payments, shipments, suppliers } from "@/db/schema";
import { InventoryError } from "@/lib/inventory";
import { fxFmt, inCurrency, type Currency } from "@/lib/import-costing";
import { payables } from "@/lib/import-finance";
import { supplierHistory } from "@/lib/supplier-history";
import { advancesBySupplier, attachProof, listSupplierPayments, MAX_PROOF_BYTES, openItems, paySupplier, spread } from "@/lib/supplier-payments";
import { trmOn } from "@/lib/trm";
import { money, todayISO } from "@/lib/format";
import { downloadMedia } from "@/lib/sofia/whatsapp";
import { ToolError, int, isAdmin, num, obj, propose, str, type Attachment, type SofiaUser, type ToolCtx, type ToolDef } from "@/lib/sofia/toolkit";

const bool = (description: string) => ({ type: "boolean", description });
const enm = (values: string[], description?: string) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
const txt = (v: unknown, max = 60) => String(v ?? "").trim().slice(0, max) || null;
const day = (v: unknown) => {
  const s = String(v ?? "").trim();
  if (!s) return todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ToolError("La fecha debe ir como AAAA-MM-DD (o vacía para hoy).");
  if (s > todayISO()) throw new ToolError("La fecha no puede ser futura.");
  return s;
};
export const MAX_ABONOS = 6;

/** A receipt from the list «Archivos que te mandó»: a photo or a PDF. */
export function proofFile(ctx: ToolCtx, n: number): Attachment & { label: string } {
  const list = ctx.attachments ?? [];
  const a = list[n - 1];
  if (!a) throw new ToolError(list.length ? `No hay archivo número ${n}: la lista tiene ${list.length}.` : "No veo fotos ni PDF recientes sin guardar: pídele la foto del comprobante.");
  const pdf = a.kind === "document" && (/pdf/i.test(a.mime ?? "") || /\.pdf$/i.test(a.name ?? ""));
  if (a.kind !== "image" && !pdf) throw new ToolError(`El archivo ${n} no es foto ni PDF: el comprobante debe ser una foto o un PDF.`);
  return { ...a, label: a.kind === "image" ? `foto ${n}` : `«${a.name ?? `PDF ${n}`}»` };
}

/** Downloads the receipt when the person confirms. */
export async function fetchProof(p: { mediaId: string; name?: string | null }) {
  const got = await downloadMedia(p.mediaId, MAX_PROOF_BYTES);
  if (!got.ok) throw new ToolError(`no pude descargar el comprobante de WhatsApp (${got.why}); mándamelo otra vez`);
  return { data: got.data, name: p.name ?? null, source: "whatsapp" as const, waMediaId: p.mediaId };
}

async function account(id: number) {
  if (!id) return null;
  const [a] = await db.select().from(moneyAccounts).where(eq(moneyAccounts.id, id));
  if (!a || !a.active) throw new ToolError("Esa cuenta no existe. Usa cuentas_de_dinero.");
  return a;
}

async function supplier(v: unknown) {
  const id = Number(v) || 0;
  const [s] = id ? await db.select().from(suppliers).where(eq(suppliers.id, id)) : [];
  if (!s) throw new ToolError(`No existe el proveedor ${id}. Búscalo con cuentas_por_pagar.`);
  return s;
}

const cur = (v: unknown): Currency => (String(v ?? "").toUpperCase() === "COP" ? "COP" : "USD");

export const PAY_TOOLS: ToolDef[] = [
  {
    name: "cuentas_por_pagar",
    description: "Lo que se le debe a cada proveedor (naviera, agencia, transportador…) por los contenedores: saldo por moneda, cada obligación con su contenedor y vencimiento, el saldo a favor de cada proveedor (lo pagado de más, que paga sus próximas facturas) y, al buscar uno por nombre, su historial completo: contenedores, facturado, pagado, TRM promedio pagada, tránsito y % a tiempo. Con proveedor = nombre o parte; vacío = el resumen de todos. Úsala para encontrar el proveedor_id antes de registrar un abono. Solo administradores.",
    schema: obj({ proveedor: str("Nombre o parte del nombre; vacío = todos") }),
    allowed: isAdmin,
    async run(i, { user }) {
      if (!isAdmin(user)) throw new ToolError("Las cuentas por pagar son solo para administradores.");
      const q = String(i.proveedor ?? "").trim();
      const found = q ? await db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(ilike(suppliers.name, `%${q}%`)).limit(6) : [];
      if (q && !found.length) return { proveedores: [], nota: `No hay un proveedor que se llame «${q}». Se crea en la app (Proveedores).` };
      const { rows } = await payables();
      const adv = await advancesBySupplier();
      const hist = q ? await supplierHistory() : null;
      const ids = q ? new Set(found.map((s) => s.id)) : null;
      const bySup = new Map<number, { proveedor_id: number; proveedor: string; usd: number; cop: number; vencido: number; obligaciones: Record<string, unknown>[] }>();
      for (const r of rows) {
        if (!r.supplierId || (ids && !ids.has(r.supplierId))) continue;
        const e = bySup.get(r.supplierId) ?? { proveedor_id: r.supplierId, proveedor: r.supplier ?? "", usd: 0, cop: 0, vencido: 0, obligaciones: [] };
        if (r.currency === "USD") e.usd += r.status.balance; else e.cop += r.status.balance;
        if (r.bucket === "vencido") e.vencido++;
        e.obligaciones.push({ costo_id: r.id, contenedor_id: r.shipmentId, contenedor: r.container, concepto: r.label, saldo: inCurrency(r.status.balance, r.currency), vence: r.dueOn ?? "sin fecha", vencida: r.bucket === "vencido", abonado: r.status.paid ? inCurrency(r.status.paid, r.currency) : null });
        bySup.set(r.supplierId, e);
      }
      for (const s of found) if (!bySup.has(s.id)) bySup.set(s.id, { proveedor_id: s.id, proveedor: s.name, usd: 0, cop: 0, vencido: 0, obligaciones: [] });
      return {
        proveedores: [...bySup.values()].slice(0, q ? 6 : 15).map((e) => ({
          proveedor_id: e.proveedor_id, proveedor: e.proveedor,
          saldo_usd: e.usd ? inCurrency(e.usd, "USD") : null, saldo_pesos: e.cop ? inCurrency(e.cop, "COP") : null, obligaciones_vencidas: e.vencido,
          saldo_a_favor: adv.filter((a) => a.supplierId === e.proveedor_id).map((a) => inCurrency(a.cents, a.currency)),
          ...(hist?.get(e.proveedor_id) ? (({ containers, inTransit, atPort, received, firstOn, lastOn, billedUsd, billedCop, paidCop, units, products, transitDays, leadDays, onTime, fxPaid }) => ({ historial: {
            contenedores: containers, en_camino: inTransit + atPort, recibidos: received, desde: firstOn, ultimo: lastOn,
            facturado_usd: billedUsd ? inCurrency(billedUsd, "USD") : null, facturado_pesos: billedCop ? inCurrency(billedCop, "COP") : null, pagado_pesos: inCurrency(paidCop, "COP"),
            trm_promedio_pagada: fxPaid, unidades_recibidas: units, productos: products, dias_transito: transitDays, dias_pedido_a_llegada: leadDays, a_tiempo_pct: onTime,
          } }))(hist.get(e.proveedor_id)!) : {}),
          ...(q ? { obligaciones: e.obligaciones.slice(0, 12) } : { obligaciones: e.obligaciones.length }),
        })),
      };
    },
  },
  {
    name: "pagos_registrados",
    description: "Los últimos pagos registrados de un cliente (cliente_id) o transferencias a un proveedor (proveedor_id), con su número y si tienen comprobante. Úsala para adjuntar un comprobante que llegó después o para confirmar que un pago quedó. Solo administradores.",
    schema: obj({ cliente_id: int("0 si es de un proveedor"), proveedor_id: int("0 si es de un cliente") }),
    allowed: isAdmin,
    async run(i, { user }) {
      if (!isAdmin(user)) throw new ToolError("Solo para administradores.");
      const cid = Number(i.cliente_id) || 0, sid = Number(i.proveedor_id) || 0;
      if (sid) {
        const rows = await listSupplierPayments({ supplierId: sid, limit: 10 });
        return { transferencias: rows.map((r) => ({ pago_id: r.id, fecha: r.paidOn, valor: inCurrency(r.amountCents, r.currency), trm: r.fxRate ? fxFmt(r.fxRate) : null,
          aplicado: inCurrency(r.used, r.currency), saldo_a_favor: r.advance > 0 ? inCurrency(r.advance, r.currency) : null, referencia: r.reference, comprobante: !!r.proofId })) };
      }
      if (!cid) throw new ToolError("Dime el cliente_id o el proveedor_id.");
      const rows = await db.select({ id: payments.id, on: payments.receivedOn, cents: payments.amountCents, ref: payments.reference, proof: payments.proofId })
        .from(payments).where(and(eq(payments.customerId, cid), isNull(payments.voidedAt))).orderBy(desc(payments.receivedOn), desc(payments.id)).limit(10);
      return { pagos: rows.map((r) => ({ pago_id: r.id, fecha: r.on, valor: money(r.cents), referencia: r.ref, comprobante: !!r.proof })) };
    },
  },
  {
    name: "proponer_abono_proveedor",
    description: "Prepara el REGISTRO de uno o varios abonos (transferencias) a un proveedor, cada uno con la foto o PDF de su comprobante (número de la lista «Archivos que te mandó»). Cada transferencia paga primero el contenedor indicado (si lo dicen) y luego lo más viejo por vencer; si sobra, queda como saldo a favor de ESE proveedor y paga solo las próximas facturas de ese proveedor. En dólares pide la TRM a la que se pagó (está en el comprobante del banco); si no la saben, usar_trm_oficial = true usa la oficial de ese día. Solo administradores. NO guarda hasta confirmar.",
    schema: obj({
      proveedor_id: int("De cuentas_por_pagar"),
      moneda: enm(["USD", "COP"], "USD = dólares, COP = pesos"),
      contenedor_id: int("Contenedor que se paga primero; 0 = lo más viejo"),
      abonos: {
        type: "array", description: `Una transferencia por elemento (máximo ${MAX_ABONOS})`,
        items: obj({
          valor: num("Valor en la moneda (ej. 30000 = US$ 30.000)"),
          trm: num("TRM a la que se pagó (solo USD); 0 si no la dieron"),
          usar_trm_oficial: bool("Si no saben la TRM: usar la oficial del día del pago"),
          fecha: str("AAAA-MM-DD; vacío = hoy"),
          cuenta_id: int("De cuentas_de_dinero; 0 = sin cuenta"),
          referencia: str("Número de la transferencia o SWIFT; vacío si no hay"),
          comprobante: int("Número del archivo con la foto o PDF del comprobante; 0 = sin comprobante"),
        }, ["valor"]),
      },
    }, ["proveedor_id", "moneda", "abonos"]),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores registran pagos.");
      const s = await supplier(i.proveedor_id);
      const currency = cur(i.moneda);
      const raw = Array.isArray(i.abonos) ? (i.abonos as Record<string, unknown>[]) : [];
      if (!raw.length) throw new ToolError("Dime el valor de cada transferencia.");
      if (raw.length > MAX_ABONOS) throw new ToolError(`Son ${raw.length} transferencias; el máximo por vez es ${MAX_ABONOS}.`);
      const sid = Number(i.contenedor_id) || 0;
      let container = "";
      if (sid) {
        const [sh] = await db.select({ c: shipments.container }).from(shipments).where(eq(shipments.id, sid));
        if (!sh) throw new ToolError("Ese contenedor no existe.");
        container = sh.c;
      }
      const usedFiles = new Set<number>();
      const list: Record<string, unknown>[] = [];
      const lines: string[] = [];
      let items = await openItems(s.id, currency);
      for (const [k, a] of raw.entries()) {
        const value = Number(a.valor);
        if (!Number.isFinite(value) || value <= 0) throw new ToolError(`Transferencia ${k + 1}: el valor debe ser mayor que cero.`);
        const cents = Math.round(value * 100);
        const on = day(a.fecha);
        let fx: number | null = null, fxNote = "";
        if (currency === "USD") {
          fx = Number(a.trm) > 0 ? Math.round(Number(a.trm) * 100) / 100 : null;
          if (fx && (fx < 1000 || fx > 20000)) throw new ToolError(`Transferencia ${k + 1}: la TRM ${a.trm} no parece válida (ej. 4050,50).`);
          if (!fx) {
            const off = await trmOn(on);
            if (!a.usar_trm_oficial) throw new ToolError(`Transferencia ${k + 1}: falta la TRM a la que se pagó. Pregúntala (sale en el comprobante del banco)${off ? `; si no la saben, puedo usar la oficial del ${off.day}: ${fxFmt(off.rate)}` : ""}.`);
            if (!off) throw new ToolError("No tengo la TRM oficial de ese día: pregunta la TRM a la que se pagó.");
            fx = off.rate; fxNote = " (oficial)";
          }
        }
        const acc = await account(Number(a.cuenta_id) || 0);
        const n = Number(a.comprobante) || 0;
        let proof: { mediaId: string; name: string | null } | null = null, proofLabel = "sin comprobante";
        if (n) {
          if (usedFiles.has(n)) throw new ToolError(`El archivo ${n} está en dos transferencias.`);
          usedFiles.add(n);
          const f = proofFile(ctx, n);
          proof = { mediaId: f.mediaId, name: `Abono ${s.name} ${on}${raw.length > 1 ? ` (${k + 1})` : ""}` };
          proofLabel = `comprobante: ${f.label}`;
        }
        const { parts, advance } = spread(items, cents, { shipmentId: sid || null });
        const used = new Map(parts.map((p) => [p.costId, p.amount]));
        items = items.map((x) => ({ ...x, balance: x.balance - (used.get(x.costId) ?? 0) })).filter((x) => x.balance > 0);
        list.push({ amountCents: cents, fxRate: fx, paidOn: on, accountId: acc?.id ?? null, reference: txt(a.referencia), proof });
        lines.push(`${raw.length > 1 ? `${k + 1}. ` : ""}${inCurrency(cents, currency)}${fx ? ` a TRM ${fxFmt(fx)}${fxNote} = ${money(Math.round(cents * fx))}` : ""} el ${on}${acc ? ` desde ${acc.name}` : ""}${txt(a.referencia) ? ` · ref. ${txt(a.referencia)}` : ""} · ${proofLabel}`);
        for (const p of parts) lines.push(`   → ${inCurrency(p.amount, currency)} a ${p.label} · ${p.container}`);
        if (advance > 0) lines.push(`   → ${inCurrency(advance, currency)} queda como saldo a favor del proveedor (paga sus próximas facturas en ${currency === "USD" ? "dólares" : "pesos"})`);
      }
      const total = list.reduce((t, x) => t + Number(x.amountCents), 0);
      const head = `Abono${list.length > 1 ? "s" : ""} a ${s.name}${container ? ` (primero ${container})` : ""}: ${inCurrency(total, currency)}`;
      const missingProof = list.some((x) => !x.proof);
      return {
        ...(await propose(ctx, "abono_proveedor", { supplierId: s.id, currency, shipmentId: sid || null, items: list }, `${head}\n${lines.join("\n")}`)),
        ...(missingProof ? { aviso: "Hay transferencias sin comprobante: si la persona lo tiene, pídele la foto antes de confirmar (también se puede adjuntar después)." } : {}),
      };
    },
  },
  {
    name: "proponer_adjuntar_comprobante",
    description: "Prepara ADJUNTAR la foto o PDF del comprobante a un pago ya registrado: de un cliente (tipo cliente) o una transferencia a proveedor (tipo proveedor). El pago_id sale de pagos_registrados. Solo administradores. NO guarda hasta confirmar.",
    schema: obj({ tipo: enm(["cliente", "proveedor"]), pago_id: int("De pagos_registrados"), comprobante: int("Número del archivo en «Archivos que te mandó»") }),
    allowed: isAdmin,
    async run(i, ctx) {
      if (!isAdmin(ctx.user)) throw new ToolError("Solo los administradores registran pagos.");
      const kind = i.tipo === "proveedor" ? "proveedor" : "cliente";
      const id = Number(i.pago_id) || 0;
      const f = proofFile(ctx, Number(i.comprobante) || 0);
      let what: string;
      if (kind === "cliente") {
        const [p] = await db.select({ cents: payments.amountCents, on: payments.receivedOn, name: customers.name, proof: payments.proofId, voided: payments.voidedAt })
          .from(payments).innerJoin(customers, eq(customers.id, payments.customerId)).where(eq(payments.id, id));
        if (!p || p.voided) throw new ToolError("Ese pago no existe o está anulado. Búscalo con pagos_registrados.");
        what = `el pago de ${p.name} por ${money(p.cents)} del ${p.on}${p.proof ? " (reemplaza el que tenía)" : ""}`;
      } else {
        const [p] = await listSupplierPayments({ ids: [id], limit: 1 });
        if (!p) throw new ToolError("Esa transferencia no existe o está anulada. Búscala con pagos_registrados.");
        what = `la transferencia a ${p.supplier} por ${inCurrency(p.amountCents, p.currency)} del ${p.paidOn}${p.proofId ? " (reemplaza el que tenía)" : ""}`;
      }
      return propose(ctx, "comprobante", { kind, id, proof: { mediaId: f.mediaId, name: `Comprobante ${kind} ${id}` } }, `Adjuntar ${f.label} como comprobante a ${what}`);
    },
  },
];

/* ───────────── Confirmed with «sí» ───────────── */

export const PAY_EXEC: Record<string, (d: Record<string, unknown>, u: SofiaUser, summary: string) => Promise<string>> = {
  async abono_proveedor(d, u) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores registran pagos.");
    type Item = { amountCents: number; fxRate: number | null; paidOn: string; accountId: number | null; reference: string | null; proof: { mediaId: string; name: string | null } | null };
    const items = (d.items as Item[]) ?? [];
    const currency = d.currency as Currency;
    const ok: string[] = [], bad: string[] = [];
    let adv = 0;
    for (const [k, it] of items.entries()) {
      const tag = items.length > 1 ? `${k + 1}. ` : "";
      try {
        const proof = it.proof ? await fetchProof(it.proof) : null;
        const r = await paySupplier({ supplierId: Number(d.supplierId), currency, amountCents: it.amountCents, fxRate: it.fxRate, paidOn: it.paidOn, accountId: it.accountId,
          reference: it.reference, note: "Registrado por WhatsApp (Sofía)", shipmentId: (d.shipmentId as number) ?? null, proof, userId: u.id });
        adv += r.advance;
        ok.push(`${tag}${inCurrency(it.amountCents, currency)}${r.parts.length ? ` → ${r.parts.map((p) => `${p.label} ${p.container}`).join(", ")}` : ""}${r.advance > 0 ? `${r.parts.length ? " y" : ""} ${inCurrency(r.advance, currency)} de saldo a favor` : ""}${proof ? " 📎" : ""}`);
      } catch (e) {
        if (e instanceof ToolError || e instanceof InventoryError) bad.push(`${tag}${inCurrency(it.amountCents, currency)}: ${e.message}`);
        else throw e;
      }
    }
    if (!ok.length) throw new ToolError(bad.length === 1 ? bad[0].replace(/^\d+\. [^:]*: /, "") : `no se guardó ninguna:\n${bad.join("\n")}`);
    const [s] = await db.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, Number(d.supplierId)));
    return `Listo ✅ Abono${ok.length > 1 ? "s" : ""} a ${s?.name ?? "el proveedor"} registrado${ok.length > 1 ? "s" : ""}:\n${ok.map((x) => `• ${x}`).join("\n")}`
      + (adv > 0 ? `\nEl saldo a favor se aplica solo cuando se registre la próxima factura de ${s?.name ?? "ese proveedor"}.` : "")
      + `\nYa está en la app, en Cuentas por pagar${ok.some((x) => x.endsWith("📎")) ? ", con el comprobante" : ""}.`
      + (bad.length ? `\n\nNo pude registrar:\n${bad.map((x) => `• ${x}`).join("\n")}` : "");
  },
  async comprobante(d, u, summary) {
    if (!isAdmin(u)) throw new ToolError("Solo los administradores registran pagos.");
    const proof = await fetchProof(d.proof as { mediaId: string; name: string | null });
    await attachProof(d.kind === "proveedor" ? "proveedor" : "cliente", Number(d.id), { ...proof, userId: u.id });
    return `Listo ✅ ${summary.replace(/^Adjuntar/, "Adjunté")}.`;
  },
};
