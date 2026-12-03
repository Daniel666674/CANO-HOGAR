import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import { listAccounts, listCustomers } from "@/lib/sales";
import {
  MATCH_DAYS, candidates, importStatement, listBankLines, matchLine, parseStatement, reconcileSummary, registerFromLine, setLineStatus,
} from "@/lib/reconcile";
import { money } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";

export const dynamic = "force-dynamic";
const BACK = "/reconcile";

/** Bank exports are often Latin-1 (Excel in Spanish); fall back when UTF-8 shows broken characters. */
function decode(buf: ArrayBuffer) {
  const utf = new TextDecoder("utf-8").decode(buf);
  return utf.includes("�") ? new TextDecoder("latin1").decode(buf) : utf;
}

async function guard(fn: () => Promise<unknown>, ok: string) {
  try { await fn(); } catch (e) { if (e instanceof InventoryError) redirect(msg(BACK, "error", e.message)); throw e; }
  redirect(msg(BACK, "ok", ok));
}

async function upload(f: FormData) {
  "use server";
  const me = await requireAdmin();
  const file = f.get("file");
  const text = file instanceof File && file.size > 0 ? decode(await file.arrayBuffer()) : String(f.get("text") ?? "");
  if (!text.trim()) redirect(msg(BACK, "error", "Sube el extracto en CSV o pega su contenido."));
  let out = "";
  try {
    const p = parseStatement(text);
    const r = await importStatement(Number(f.get("accountId")), p.rows, me.id);
    out = `Extracto cargado: ${r.added} abonos nuevos` + (r.duplicates ? `, ${r.duplicates} ya estaban` : "") + (p.debits ? `, ${p.debits} débitos ignorados` : "") + (p.bad ? `, ${p.bad} filas sin fecha o valor` : "") + ".";
  } catch (e) { if (e instanceof InventoryError) redirect(msg(BACK, "error", e.message)); throw e; }
  redirect(msg(BACK, "ok", out));
}

async function match(f: FormData) { "use server"; await requireAdmin(); await guard(() => matchLine(Number(f.get("line")), Number(f.get("payment"))), "Conciliado."); }
async function register(f: FormData) {
  "use server";
  const me = await requireAdmin();
  const c = Number(f.get("customerId"));
  if (!c) redirect(msg(BACK, "error", "Elige de qué cliente es el abono."));
  await guard(() => registerFromLine(Number(f.get("line")), c, me.id), "Pago registrado en la cartera del cliente y conciliado.");
}
async function ignore(f: FormData) { "use server"; await requireAdmin(); await guard(() => setLineStatus(Number(f.get("line")), "ignored"), "Movimiento marcado como no relacionado con clientes."); }
async function reopen(f: FormData) { "use server"; await requireAdmin(); await guard(() => setLineStatus(Number(f.get("line")), "pending"), "Movimiento devuelto a pendientes. El pago sigue registrado."); }

const TABS = [["pending", "Pendientes"], ["matched", "Conciliados"], ["ignored", "Ignorados"]] as const;

export default async function Reconcile({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const tab = TABS.find(([k]) => k === one(sp.s))?.[0] ?? "pending";
  const [lines, accounts, custs, sum] = await Promise.all([listBankLines({ status: tab }), listAccounts(), listCustomers(), reconcileSummary()]);
  const cands = tab === "pending" ? await candidates(lines) : new Map();
  const banks = accounts.filter((a) => a.kind === "banco");

  return (
    <>
      <PageHead title="Conciliación bancaria" sub="Sube el extracto del banco y cruza cada abono con los pagos de clientes registrados." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="stats">
        <div className={"stat" + (sum.pending ? " warn" : " good")}><span>Abonos sin conciliar</span><b>{sum.pending}</b><small>{sum.pending ? `${money(sum.pending_amount)} · desde ${shortDate(sum.oldest)}` : "Todo al día"}</small></div>
        <div className="stat"><span>Conciliados</span><b>{sum.matched}</b><small>Movimientos del banco ya cruzados</small></div>
        <div className={"stat" + (sum.unmatched_payments ? " warn" : "")}><span>Pagos sin ver en el banco</span><b>{sum.unmatched_payments}</b><small>Pagos a cuentas bancarias, últimos 60 días</small></div>
      </div>

      <div className="chips">{TABS.map(([k, l]) => <Link key={k} className={"chip" + (tab === k ? " on" : "")} href={`/reconcile?s=${k}`}>{l}</Link>)}</div>

      <div className="card flush">
        {lines.length === 0 ? (
          <Empty title={tab === "pending" ? "No hay abonos pendientes" : "Nada por aquí"}>{tab === "pending" ? "Sube un extracto abajo para empezar." : ""}</Empty>
        ) : (
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Movimiento del banco</th><th className="num">Valor</th><th>{tab === "pending" ? "Cruzar con" : tab === "matched" ? "Cliente" : ""}</th></tr></thead>
            <tbody>{lines.map((l) => {
              const opts = cands.get(l.id) ?? [];
              return (
                <tr key={l.id}>
                  <td>{shortDate(l.postedOn)}<div className="muted small">{l.account}</div></td>
                  <td>{l.description || "—"}{l.reference && <div className="muted small">Ref. {l.reference}</div>}</td>
                  <td className="num"><b>{money(l.amountCents)}</b></td>
                  <td style={{ minWidth: 260 }}>
                    {tab === "pending" && (
                      <div className="recon">
                        {opts.map((p: { id: number; customer: string; receivedOn: string; reference: string | null }) => (
                          <form key={p.id} action={match} className="inline">
                            <input type="hidden" name="line" value={l.id} /><input type="hidden" name="payment" value={p.id} />
                            <button className="sm">Conciliar con {p.customer}</button>
                            <span className="muted small">pago del {shortDate(p.receivedOn)}{p.reference ? ` · ${p.reference}` : ""}</span>
                          </form>
                        ))}
                        <form action={register} className="inline">
                          <input type="hidden" name="line" value={l.id} />
                          <select name="customerId" defaultValue="" aria-label="Cliente"><option value="">{opts.length ? "…o es otro pago de" : "Registrar como pago de"}</option>{custs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                          <button className="ghost sm">Registrar pago</button>
                        </form>
                        <form action={ignore}><input type="hidden" name="line" value={l.id} /><button className="ghost sm">No es de un cliente</button></form>
                      </div>
                    )}
                    {tab === "matched" && <>{l.customerId ? <Link href={`/customers/${l.customerId}`}>{l.customer}</Link> : "—"} <form action={reopen} style={{ display: "inline" }}><input type="hidden" name="line" value={l.id} /><button className="ghost sm">Deshacer</button></form></>}
                    {tab === "ignored" && <form action={reopen}><input type="hidden" name="line" value={l.id} /><button className="ghost sm">Volver a pendientes</button></form>}
                  </td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </div>

      <div className="card">
        <h2>Subir extracto</h2>
        {banks.length === 0 ? <p className="muted">Primero crea una cuenta de tipo banco en <Link href="/payments">Pagos</Link>.</p> : (
          <form action={upload} className="fields">
            <label>Cuenta<select name="accountId" defaultValue={banks[0].id}>{banks.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
            <label>Archivo CSV del banco<input type="file" name="file" accept=".csv,.txt,text/csv,text/plain" /></label>
            <label style={{ gridColumn: "1 / -1" }}>…o pega el contenido<textarea name="text" rows={4} placeholder={"Fecha;Descripción;Referencia;Valor\n02/12/2026;TRANSF CONFECCIONES ABC;88231;4.250.000"} /></label>
            <button>Cargar extracto</button>
          </form>
        )}
        <p className="muted small" style={{ marginBottom: 0 }}>
          Descarga los movimientos desde la banca en línea como CSV (Bancolombia, Davivienda, BBVA… sirven con columnas Fecha, Descripción, Referencia y Valor o Crédito).
          Solo se toman los abonos; los débitos se ignoran. Si subes el mismo extracto dos veces no se duplica.
          Sugerimos pagos con el mismo valor y una fecha dentro de {MATCH_DAYS} días.
        </p>
      </div>
    </>
  );
}
