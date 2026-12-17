import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { moneyAccounts } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import { listAccounts, listCustomers, listPayments, openReceivables, receivedByAccount, registerPaymentTx, remisionLabel, voidPayment, PAYMENT_METHOD_LABEL } from "@/lib/sales";
import { attachProof, proofFromForm, saveProofTx } from "@/lib/supplier-payments";
import { parseAmount } from "@/lib/csv";
import { daysAgoISO, money, todayISO } from "@/lib/format";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";

export const dynamic = "force-dynamic";

const METHODS = Object.keys(PAYMENT_METHOD_LABEL) as (keyof typeof PAYMENT_METHOD_LABEL)[];

async function addPayment(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const s = (k: string) => String(formData.get(k) ?? "").trim();
  const amount = parseAmount(s("amount"));
  const method = s("method") as (typeof METHODS)[number];
  const customerId = Number(s("customerId"));
  const back = `/payments?customer=${customerId}`;
  if (!customerId) redirect(msg("/payments", "error", "Elige el cliente que pagó."));
  if (!METHODS.includes(method)) redirect(msg(back, "error", "Elige el medio de pago."));
  try {
    const proof = await proofFromForm(formData, `Pago ${s("receivedOn")}`);
    await db.transaction(async (tx) => {
      const proofId = proof ? await saveProofTx(tx, { ...proof, userId: me.id }) : null;
      await registerPaymentTx(tx, {
        customerId, amountCents: Math.round(amount * 100), receivedOn: s("receivedOn"), method,
        accountId: Number(s("accountId")) || null, reference: s("reference") || null, note: s("note") || null,
        orderId: Number(s("orderId")) || null, userId: me.id, proofId,
      });
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(`/customers/${customerId}`, "ok", `Pago de ${money(Math.round(amount * 100))} registrado y aplicado a las remisiones más antiguas.`));
}

async function voidIt(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  try { await voidPayment(Number(formData.get("id")), me.id); }
  catch (e) { if (e instanceof InventoryError) redirect(msg("/payments", "error", e.message)); throw e; }
  redirect(msg("/payments", "ok", "Pago anulado. Las remisiones que cubría vuelven a quedar por cobrar."));
}

async function addProof(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  try {
    const proof = await proofFromForm(formData);
    if (!proof) redirect(msg("/payments", "error", "Elige la foto o el PDF del comprobante."));
    await attachProof("cliente", Number(formData.get("id")), { ...proof, userId: me.id });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/payments", "error", e.message)); throw e; }
  redirect(msg("/payments", "ok", "Comprobante adjuntado."));
}

async function addAccount(formData: FormData) {
  "use server";
  await requireAdmin();
  const name = String(formData.get("name") ?? "").trim();
  const kind = formData.get("kind") === "caja" ? "caja" : "banco";
  if (!name) redirect(msg("/payments", "error", "Escribe el nombre de la cuenta."));
  let dup = false;
  try { await db.insert(moneyAccounts).values({ name, kind }); } catch { dup = true; }
  redirect(msg("/payments", dup ? "error" : "ok", dup ? "Ya existe una cuenta con ese nombre." : "Cuenta agregada."));
}

async function toggleAccount(formData: FormData) {
  "use server";
  await requireAdmin();
  await db.update(moneyAccounts).set({ active: formData.get("activate") === "1" }).where(eq(moneyAccounts.id, Number(formData.get("id"))));
  redirect("/payments");
}

export default async function Payments({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const customerId = numParam(sp.customer);
  const orderId = numParam(sp.order);
  const from = one(sp.from) ?? daysAgoISO(30);
  const to = one(sp.to) ?? todayISO();
  const [custs, accounts, allAccounts, pays, byAcc, open] = await Promise.all([
    listCustomers(), listAccounts(), listAccounts(true), listPayments({ from, to, limit: 200 }), receivedByAccount(from, to),
    customerId ? openReceivables(customerId) : Promise.resolve([]),
  ]);
  const owed = open.reduce((s, r) => s + r.balance, 0);
  const preBal = orderId ? open.find((r) => r.id === orderId)?.balance : undefined;
  const received = byAcc.reduce((s, a) => s + a.total, 0);

  return (
    <>
      <PageHead title="Pagos" sub="Registra lo que entra por transferencia, consignación o efectivo. Cada pago se aplica solo a las remisiones más antiguas del cliente." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="grid2">
        <div className="card" id="registrar">
          <h2>Registrar pago</h2>
          {customerId ? (
            <p className="muted small">{open.length ? `Debe ${money(owed)} en ${open.length} remisiones.` : "Este cliente no tiene remisiones abiertas: el pago quedará como saldo a favor."}</p>
          ) : null}
          <form action={addPayment} className="fields">
            <label>Cliente
              <select name="customerId" required defaultValue={customerId ?? ""}>
                <option value="" disabled>— Elegir cliente —</option>
                {custs.map((c) => <option key={c.id} value={c.id}>{c.name}{c.nit ? ` · ${c.nit}` : ""}</option>)}
              </select>
            </label>
            <label>Valor (COP)<input name="amount" required inputMode="numeric" placeholder="Ej. 2.500.000" defaultValue={preBal ? String(preBal / 100) : ""} /></label>
            <label>Fecha en que llegó<input name="receivedOn" type="date" required defaultValue={todayISO()} max={todayISO()} /></label>
            <label>Medio<select name="method" defaultValue="transferencia">{METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}</select></label>
            <label>Cuenta / caja<select name="accountId" defaultValue=""><option value="">— Sin especificar —</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
            <label>Referencia<input name="reference" placeholder="N.º de transferencia o recibo" /></label>
            {customerId && open.length > 0 ? (
              <label>Aplicar primero a
                <select name="orderId" defaultValue={orderId ?? ""}>
                  <option value="">La más antigua (automático)</option>
                  {open.map((r) => <option key={r.id} value={r.id}>{remisionLabel(r.remision_number)} · saldo {money(r.balance)}</option>)}
                </select>
              </label>
            ) : null}
            <label>Nota<input name="note" /></label>
            <label>Comprobante (foto o PDF, opcional)<input type="file" name="proof" accept="image/*,application/pdf" /></label>
            <button>Registrar pago</button>
          </form>
          {!customerId && <p className="muted small" style={{ marginTop: 8 }}>Para elegir una remisión específica, entra desde la ficha del cliente o desde Cartera.</p>}
        </div>

        <div className="card">
          <h2>Recibido del {shortDate(from)} al {shortDate(to)}</h2>
          <form className="filters" action="/payments" style={{ marginBottom: 10 }}>
            <label>Desde<input type="date" name="from" defaultValue={from} /></label>
            <label>Hasta<input type="date" name="to" defaultValue={to} /></label>
            <button>Ver</button>
          </form>
          {byAcc.length === 0 ? <p className="muted">No hay pagos en este periodo.</p> : (
            <div className="table-wrap"><table><tbody>
              {byAcc.map((a) => <tr key={a.account}><td>{a.account}</td><td className="num muted small">{a.n} pagos</td><td className="num"><b>{money(a.total)}</b></td></tr>)}
              <tr><td><b>Total</b></td><td /><td className="num"><b>{money(received)}</b></td></tr>
            </tbody></table></div>
          )}
          <h2 style={{ marginTop: 22 }}>Cuentas y cajas</h2>
          {allAccounts.length === 0 && <p className="muted small">Agrega tus cuentas bancarias y la caja de efectivo para saber por dónde entra cada pago.</p>}
          <ul className="plain">{allAccounts.map((a) => (
            <li key={a.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, opacity: a.active ? 1 : .55 }}>
              <span>{a.name} <span className="muted small">· {a.kind === "caja" ? "Efectivo" : "Banco"}</span></span>
              <form action={toggleAccount}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="activate" value={a.active ? "0" : "1"} />
                <button className="ghost sm">{a.active ? "Desactivar" : "Activar"}</button></form>
            </li>
          ))}</ul>
          <form action={addAccount} className="inline" style={{ marginTop: 10 }}>
            <label>Nueva cuenta<input name="name" placeholder="Bancolombia ahorros 1234" /></label>
            <label>Tipo<select name="kind"><option value="banco">Banco</option><option value="caja">Efectivo</option></select></label>
            <button className="sm">Agregar</button>
          </form>
        </div>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Pagos del periodo</h2></div>
        {pays.length === 0 ? <Empty title="Sin pagos en este periodo" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Cliente</th><th className="num">Valor</th><th>Medio</th><th className="hide-sm">Cuenta</th><th className="hide-sm">Aplicado a</th><th className="hide-sm">Registró</th><th /></tr></thead>
            <tbody>{pays.map((p) => (
              <tr key={p.id} style={p.voidedAt ? { opacity: .5 } : undefined}>
                <td>{shortDate(p.receivedOn)}</td>
                <td><Link href={`/customers/${p.customerId}`}>{p.customer}</Link></td>
                <td className="num" style={p.voidedAt ? { textDecoration: "line-through" } : undefined}>{money(p.amountCents)}{!p.voidedAt && p.applied < p.amountCents && <div className="small" style={{ color: "var(--in)" }}>A favor {money(p.amountCents - p.applied)}</div>}</td>
                <td>{PAYMENT_METHOD_LABEL[p.method]}{p.reference && <div className="muted small">{p.reference}</div>}
                  {p.proofId ? <div className="small"><a href={`/api/comprobantes/${p.proofId}`} target="_blank" rel="noopener">📎 Comprobante</a></div> : null}</td>
                <td className="hide-sm">{p.account ?? "—"}</td>
                <td className="hide-sm wrap small">{p.voidedAt ? "Anulado" : p.applyTo ?? "—"}</td>
                <td className="hide-sm muted small">{p.recordedBy ?? "—"}</td>
                <td>{!p.voidedAt && (<>
                  {!p.proofId && (
                    <details className="edit"><summary className="small">Comprobante</summary>
                      <form action={addProof}><input type="hidden" name="id" value={p.id} /><input type="file" name="proof" accept="image/*,application/pdf" required /><button className="sm">Adjuntar</button></form>
                    </details>
                  )}
                  <details className="edit"><summary className="small">Anular</summary>
                    <form action={voidIt}><input type="hidden" name="id" value={p.id} /><button className="danger sm">Confirmar anulación</button></form>
                  </details>
                </>)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
