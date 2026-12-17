import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { InventoryError, listSuppliers } from "@/lib/inventory";
import { addPayment, payables, recentPayments } from "@/lib/import-finance";
import { AGING_LABEL, conceptLabel, fxFmt, inCurrency, usd } from "@/lib/import-costing";
import { listAccounts } from "@/lib/sales";
import { parseAmount } from "@/lib/csv";
import { money, todayISO } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { DueBadge, PayStatePill, TrmStat } from "@/components/import-finance-ui";
import { ensureTodayTrm } from "@/lib/trm";
import { advancesBySupplier, listSupplierPayments, paySupplier, proofFromForm, voidSupplierPayment } from "@/lib/supplier-payments";

export const dynamic = "force-dynamic";

const num = (v: FormDataEntryValue | null) => { const n = v ? parseAmount(String(v)) : NaN; return Number.isFinite(n) && n >= 0 ? n : null; };

async function pay(f: FormData) {
  "use server";
  const me = await requireAdmin();
  const back = String(f.get("back") || "/payables");
  try {
    await addPayment({
      costId: Number(f.get("cost")), paidOn: String(f.get("paidOn") ?? ""), amountCents: Math.round((num(f.get("amount")) ?? 0) * 100), fxRate: num(f.get("fx")),
      accountId: Number(f.get("accountId")) || null, reference: String(f.get("reference") ?? ""), userId: me.id,
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", "Abono registrado. Si pagaste más de lo que se debía, lo que sobra queda como saldo a favor del proveedor."));
}

async function transfer(f: FormData) {
  "use server";
  const me = await requireAdmin();
  const back = String(f.get("back") || "/payables");
  const currency = f.get("currency") === "COP" ? "COP" : "USD";
  let text = "";
  try {
    const r = await paySupplier({
      supplierId: Number(f.get("supplier")), currency, amountCents: Math.round((num(f.get("amount")) ?? 0) * 100), fxRate: currency === "USD" ? num(f.get("fx")) : null,
      paidOn: String(f.get("paidOn") ?? ""), accountId: Number(f.get("accountId")) || null, reference: String(f.get("reference") ?? ""),
      proof: await proofFromForm(f, `Abono ${String(f.get("paidOn") ?? "")}`), userId: me.id,
    });
    text = `Transferencia registrada${r.parts.length ? `: pagó ${r.parts.length} ${r.parts.length === 1 ? "obligación" : "obligaciones"}` : ""}${r.advance > 0 ? `${r.parts.length ? " y" : ":"} ${inCurrency(r.advance, currency)} quedan como saldo a favor del proveedor` : ""}.`;
  } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", text));
}

async function voidTransfer(f: FormData) {
  "use server";
  const me = await requireAdmin();
  const back = String(f.get("back") || "/payables");
  try { await voidSupplierPayment(Number(f.get("id")), me.id); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", "Transferencia anulada: lo que pagaba vuelve a quedar por pagar."));
}

/** Monday of the week of an ISO date. */
const weekOf = (iso: string) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

export default async function Payables({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const supplierId = Number(one(sp.p)) || undefined;
  const trm = await ensureTodayTrm(); // first, so automatic containers already carry today's TRM
  const [{ rows }, sups, accounts, recent, transfers, advances] = await Promise.all([payables({ supplierId }), listSuppliers(true), listAccounts(), recentPayments(15, supplierId),
    listSupplierPayments({ supplierId, limit: 15 }), advancesBySupplier(supplierId)]);
  const back = `/payables${supplierId ? `?p=${supplierId}` : ""}`;
  const cop = (r: (typeof rows)[number]) => r.status.copPending ?? 0;
  const sum = (xs: typeof rows) => xs.reduce((t, r) => t + cop(r), 0);
  const overdue = rows.filter((r) => r.bucket === "vencido");
  const week = rows.filter((r) => r.bucket === "semana");
  const month = rows.filter((r) => r.bucket === "mes");
  const usdPending = rows.filter((r) => r.currency === "USD").reduce((t, r) => t + r.status.balance, 0);
  const noFx = rows.some((r) => r.status.copPending == null);

  // Payment flow: next 8 weeks (overdue goes into this week).
  const thisWeek = weekOf(todayISO());
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(thisWeek, i * 7));
  const flow = weeks.map((w, i) => ({ w, cop: rows.filter((r) => r.dueOn && (i === 0 ? weekOf(r.dueOn) <= w : weekOf(r.dueOn) === w)).reduce((t, r) => t + cop(r), 0) }));
  const maxFlow = Math.max(1, ...flow.map((f) => f.cop));

  // By supplier.
  type Sup = { name: string; id: number | null; n: number; usd: number; cop: number; late: number; credit: string[] };
  const bySup = new Map<string, Sup>();
  const entry = (k: string, name: string, id: number | null) => { const e = bySup.get(k) ?? { name, id, n: 0, usd: 0, cop: 0, late: 0, credit: [] }; bySup.set(k, e); return e; };
  for (const r of rows) {
    const e = entry(String(r.supplierId ?? 0), r.supplier ?? "Sin beneficiario", r.supplierId);
    e.n++; e.cop += cop(r); if (r.currency === "USD") e.usd += r.status.balance; if (r.bucket === "vencido") e.late += cop(r);
  }
  // What was paid over what is owed stays with its supplier (saldo a favor), and pays its next invoices.
  for (const a of advances) entry(String(a.supplierId), a.supplier, a.supplierId).credit.push(inCurrency(a.cents, a.currency));
  const buckets = (["vencido", "semana", "mes", "despues", "sinfecha"] as const).map((b) => [b, rows.filter((r) => r.bucket === b)] as const).filter(([, xs]) => xs.length);

  return (
    <>
      <PageHead title="Cuentas por pagar" sub="Lo que se debe a proveedores, navieras, agencias de aduanas y transportadores por cada contenedor.">
        <a className="btn ghost" href={`/api/export/payables${supplierId ? `?p=${supplierId}` : ""}`}>Exportar CSV</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {noFx && <div className="flash error">Hay saldos en dólares sin TRM estimada: su valor en pesos no se suma. Escribe la TRM en el contenedor.</div>}

      <div className="stats">
        <div className="stat"><span>Total por pagar</span><b>{money(sum(rows))}</b><small>{rows.length} {rows.length === 1 ? "obligación" : "obligaciones"}{usdPending ? ` · ${usd(usdPending)}` : ""}</small></div>
        <div className={"stat" + (overdue.length ? " bad" : "")}><span>Vencido</span><b>{money(sum(overdue))}</b><small>{overdue.length ? `${overdue.length} sin pagar a tiempo` : "Nada vencido"}</small></div>
        <div className={"stat" + (week.length ? " warn" : "")}><span>Próximos 7 días</span><b>{money(sum(week))}</b><small>{week.length} por pagar</small></div>
        <div className="stat"><span>8 a 30 días</span><b>{money(sum(month))}</b><small>{month.length} por pagar</small></div>
        <TrmStat trm={trm} />
      </div>

      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Flujo de pagos (8 semanas)</h2>
          <div className="flow">
            {flow.map((f, i) => (
              <div key={f.w} className="flow-col" title={money(f.cop)}>
                <span className="flow-amt">{f.cop ? `$${Math.round(f.cop / 100 / 1e6)}M` : ""}</span>
                <i style={{ height: `${(f.cop / maxFlow) * 100}%` }} className={i === 0 && overdue.length ? "late" : ""} />
                <span className="muted small">{i === 0 ? "Esta sem." : shortDate(f.w).replace(/ de \d{4}| \d{4}/, "")}</span>
              </div>
            ))}
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>En pesos; los dólares a la TRM estimada de cada contenedor. Lo vencido se suma a esta semana.</p>
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Por beneficiario</h2></div>
          {bySup.size === 0 ? <Empty title="No se debe nada" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Beneficiario</th><th className="num">US$</th><th className="num">Total en pesos</th><th className="num">Saldo a favor</th></tr></thead>
              <tbody>{[...bySup.values()].sort((a, b) => b.cop - a.cop).map((e) => (
                <tr key={e.name}>
                  <td>{e.id ? <Link className="row" href={`/suppliers/${e.id}`}>{e.name}</Link> : e.name}<div className="muted small">{e.n ? `${e.n} ${e.n === 1 ? "obligación" : "obligaciones"}` : "Sin deudas: tiene saldo a favor"}</div></td>
                  <td className="num">{e.usd ? usd(e.usd) : "—"}</td>
                  <td className="num">{e.n ? <b>{money(e.cop)}</b> : <span className="muted">—</span>}{e.late > 0 && <div className="small bad-text">Vencido {money(e.late)}</div>}</td>
                  <td className="num">{e.credit.length ? <b style={{ color: "var(--in)" }}>{e.credit.join(" · ")}</b> : <span className="muted">—</span>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      </div>

      <form className="filters" action="/payables">
        <label className="grow">Beneficiario<select name="p" defaultValue={supplierId ?? ""}><option value="">Todos</option>{sups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <button>Filtrar</button>
      </form>

      {rows.length === 0 ? <div className="card"><Empty title="No hay saldos por pagar">Los gastos de cada contenedor se registran en Importaciones → contenedor → «Costos y pagos».</Empty></div> : buckets.map(([b, xs]) => (
        <div className="card flush" key={b} style={{ marginBottom: 12 }}>
          <div className="card-head"><h2>{AGING_LABEL[b]}</h2><span className={"small" + (b === "vencido" ? " bad-text" : " muted")}>{money(sum(xs))}</span></div>
          <ul className="payables">{xs.map((r) => (
            <li key={r.id}>
              <div className="pay-main">
                <div className="pay-what">
                  <b>{r.supplier ?? "Sin beneficiario"}</b>
                  <div className="small">{r.label} · <Link href={`/imports/${r.shipmentId}?tab=costos`}>{r.container}</Link>{r.label !== conceptLabel(r.concept) ? <span className="muted"> · {conceptLabel(r.concept)}</span> : null}</div>
                  <div className="small"><DueBadge dueOn={r.dueOn} st={r.status} /></div>
                </div>
                <div className="pay-nums">
                  <div><span className="muted small">Saldo</span><b>{inCurrency(r.status.balance, r.currency)}</b></div>
                  <div><span className="muted small">En pesos</span><b>{r.status.copPending != null ? money(r.status.copPending) : "—"}</b>{r.currency === "USD" && r.status.fxUsed && <span className="muted small">TRM est. {fxFmt(r.status.fxUsed)}</span>}</div>
                </div>
                <PayStatePill st={r.status} />
              </div>
              <div className="pay-actions">
                <details className="edit">
                  <summary>Registrar abono</summary>
                  <form action={pay} className="fields">
                    <input type="hidden" name="cost" value={r.id} /><input type="hidden" name="back" value={back} />
                    <label>Fecha<input type="date" name="paidOn" defaultValue={todayISO()} max={todayISO()} required /></label>
                    <label title="Si pagas más, lo que sobra queda como saldo a favor de este proveedor">Valor ({r.currency === "USD" ? "US$" : "$"})<input name="amount" inputMode="decimal" required defaultValue={String(r.status.balance / 100).replace(".", ",")} /></label>
                    {r.currency === "USD" && <label>TRM pagada<input name="fx" inputMode="decimal" required defaultValue={(trm?.rate ?? r.status.fxUsed) ? String(trm?.rate ?? r.status.fxUsed).replace(".", ",") : ""} title="Sugerida: la TRM oficial de hoy. Escribe la que te dio el banco." /></label>}
                    <label>Cuenta<select name="accountId" defaultValue=""><option value="">—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
                    <label>Referencia<input name="reference" placeholder="Swift, comprobante…" /></label>
                    <button>Guardar abono</button>
                  </form>
                </details>
              </div>
            </li>
          ))}</ul>
        </div>
      ))}

      <div className="card flush" style={{ marginBottom: 12 }}>
        <div className="card-head"><h2>Transferencias a proveedores</h2>
</div>
        <div style={{ padding: "0 16px 12px" }}>
          <details className="edit">
            <summary>Registrar transferencia con comprobante</summary>
            <p className="muted small">Paga primero lo más viejo por vencer de ese proveedor en esa moneda. Lo que sobre queda como saldo a favor de ese proveedor (se ve en su ficha) y paga solo sus próximas facturas.</p>
            <form action={transfer} className="fields">
              <input type="hidden" name="back" value={back} />
              <label>Proveedor<select name="supplier" required defaultValue={supplierId ?? ""}><option value="" disabled>— Elegir —</option>{sups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
              <label>Moneda<select name="currency" defaultValue="USD"><option value="USD">Dólares (US$)</option><option value="COP">Pesos</option></select></label>
              <label>Valor<input name="amount" inputMode="decimal" required placeholder="30.000" /></label>
              <label>TRM pagada (si es en dólares)<input name="fx" inputMode="decimal" defaultValue={trm?.rate ? String(trm.rate).replace(".", ",") : ""} /></label>
              <label>Fecha<input type="date" name="paidOn" defaultValue={todayISO()} max={todayISO()} required /></label>
              <label>Cuenta<select name="accountId" defaultValue=""><option value="">—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
              <label>Referencia<input name="reference" placeholder="Swift, comprobante…" /></label>
              <label>Comprobante (foto o PDF)<input type="file" name="proof" accept="image/*,application/pdf" /></label>
              <button>Registrar transferencia</button>
            </form>
          </details>
        </div>
        {transfers.length === 0 ? <Empty title="Aún no hay transferencias registradas">También se registran por WhatsApp: «Sofía, abono de 30 mil dólares a SINOWWAY» con la foto del comprobante.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Proveedor</th><th className="num">Valor</th><th className="num hide-sm">TRM</th><th>Aplicado</th><th className="hide-sm">Cuenta</th><th /></tr></thead>
            <tbody>{transfers.map((t) => (
              <tr key={t.id}>
                <td>{shortDate(t.paidOn)}</td>
                <td>{t.supplier}{t.by && <div className="muted small">{t.by}</div>}</td>
                <td className="num">{inCurrency(t.amountCents, t.currency)}{t.proofId ? <div className="small"><a href={`/api/comprobantes/${t.proofId}`} target="_blank" rel="noopener">📎 Comprobante</a></div> : <div className="muted small">Sin comprobante</div>}</td>
                <td className="num hide-sm">{t.fxRate ? fxFmt(t.fxRate) : "—"}</td>
                <td className="small">{inCurrency(t.used, t.currency)}{t.advance > 0 && <div style={{ color: "var(--in)" }}>Saldo a favor {inCurrency(t.advance, t.currency)}</div>}</td>
                <td className="hide-sm">{[t.account, t.reference].filter(Boolean).join(" · ") || "—"}</td>
                <td><details className="edit"><summary className="small">Anular</summary>
                  <form action={voidTransfer}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="back" value={back} /><button className="danger sm">Anular todo lo que pagó</button></form>
                </details></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Últimos abonos</h2></div>
        {recent.length === 0 ? <Empty title="Aún no hay abonos" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Beneficiario</th><th>Concepto</th><th className="num">Valor</th><th className="num hide-sm">TRM</th><th className="num">En pesos</th><th className="hide-sm">Cuenta</th></tr></thead>
            <tbody>{recent.map((p) => (
              <tr key={p.id}>
                <td>{shortDate(p.paidOn)}</td>
                <td>{p.supplier ?? "—"}<div className="muted small"><Link href={`/imports/${p.shipmentId}?tab=costos`}>{p.container}</Link></div></td>
                <td>{p.description || conceptLabel(p.concept)}</td>
                <td className="num">{inCurrency(p.amountCents, p.currency)}</td>
                <td className="num hide-sm">{p.fxRate ? fxFmt(p.fxRate) : "—"}</td>
                <td className="num">{money(p.copCents)}</td>
                <td className="hide-sm">{[p.account, p.reference].filter(Boolean).join(" · ") || "—"}{p.proofId ? <div className="small"><a href={`/api/comprobantes/${p.proofId}`} target="_blank" rel="noopener">📎</a></div> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
