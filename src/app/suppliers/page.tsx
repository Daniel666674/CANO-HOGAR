import Link from "next/link";
import { supplierMetrics } from "@/lib/replenish";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { suppliers } from "@/db/schema";
import { listStock, listSuppliers, stockStatus } from "@/lib/inventory";
import { payables } from "@/lib/import-finance";
import { SUPPLIER_KINDS, inCurrency, usd } from "@/lib/import-costing";
import { advancesBySupplier } from "@/lib/supplier-payments";
import { supplierHistory } from "@/lib/supplier-history";
import { shortDate } from "@/components/sales-ui";
import { supplierRow, supplierSchema } from "@/lib/supplier-form";
import { money } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { SupplierFields } from "@/components/SupplierFields";
import { taxIdProblem } from "@/lib/tax-id";

export const dynamic = "force-dynamic";

async function createSupplier(formData: FormData) {
  "use server";
  await requireUser();
  const parsed = supplierSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(msg("/suppliers", "error", parsed.error.issues[0]?.message ?? "Revisa los datos"));
  const dup = await taxIdProblem("supplier", parsed.data.taxId, formData);
  if (dup) redirect(msg("/suppliers", "error", dup));
  let id = 0;
  try { [{ id }] = await db.insert(suppliers).values(supplierRow(parsed.data)).returning({ id: suppliers.id }); }
  catch { redirect(msg("/suppliers", "error", "Ya existe un proveedor con ese nombre")); }
  redirect(msg(`/suppliers/${id}`, "ok", "Proveedor creado"));
}

const KINDS = Object.entries(SUPPLIER_KINDS) as [keyof typeof SUPPLIER_KINDS, string][];

export default async function Suppliers({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const fin = seesFinance(await currentUser());
  const sp = await searchParams;
  const kind = KINDS.find(([k]) => k === one(sp.k))?.[0];
  const [list, stock, owed, metrics, credits, hist] = await Promise.all([listSuppliers(true), listStock(), fin ? payables() : Promise.resolve(null), supplierMetrics(), fin ? advancesBySupplier() : Promise.resolve([]), supplierHistory()]);
  const shown = list.filter((s) => !kind || s.kind === kind);
  const debt = new Map<number, { cop: number; usd: number; late: number; n: number }>();
  for (const r of owed?.rows ?? []) {
    if (!r.supplierId) continue;
    const e = debt.get(r.supplierId) ?? { cop: 0, usd: 0, late: 0, n: 0 };
    e.cop += r.status.copPending ?? 0; e.n++; if (r.currency === "USD") e.usd += r.status.balance; if (r.bucket === "vencido") e.late += r.status.copPending ?? 0;
    debt.set(r.supplierId, e);
  }

  return (
    <>
      <PageHead title="Proveedores" sub="Fabricantes, navieras y agentes de carga, agencias de aduanas y transportadores: contacto, condiciones de pago y lo que se les debe.">
        <a className="btn" href="#nuevo">Nuevo proveedor</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="chips">
        <Link className={"chip" + (!kind ? " on" : "")} href="/suppliers">Todos ({list.length})</Link>
        {KINDS.map(([k, l]) => { const n = list.filter((s) => s.kind === k).length; return n ? <Link key={k} className={"chip" + (kind === k ? " on" : "")} href={`/suppliers?k=${k}`}>{l} ({n})</Link> : null; })}
      </div>

      {shown.length === 0 ? <div className="card"><Empty title="Aún no hay proveedores" /></div> : (
        <div className="card flush">
          <div className="table-wrap"><table>
            <thead><tr><th>Proveedor</th><th className="hide-sm">Contacto</th><th className="hide-sm">Condiciones</th><th className="num" title="Contenedores en que ha participado: los que vendió y los que se le pagan (flete, aduana, transporte)">Contenedores</th>{fin && <th className="num hide-sm" title="Todo lo facturado por este proveedor, desde el primer contenedor">Comprado</th>}<th className="num hide-sm" title="Días de entrega · % de lo pedido que llegó">Entrega</th>{fin && <th className="num">Por pagar</th>}<th className="num">Productos</th></tr></thead>
            <tbody>{shown.map((s) => {
              const items = stock.filter((p) => p.supplierId === s.id && p.active);
              const low = items.filter((p) => stockStatus(p) !== "ok").length;
              const d = debt.get(s.id);
              return (
                <tr key={s.id} style={s.active ? undefined : { opacity: 0.55 }}>
                  <td><Link className="row" href={`/suppliers/${s.id}`}>{s.name}</Link>
                    <div className="muted small">{SUPPLIER_KINDS[s.kind as keyof typeof SUPPLIER_KINDS] ?? s.kind}{s.country ? ` · ${s.country}` : ""}{!s.active ? " · inactivo" : ""}</div></td>
                  <td className="hide-sm">{s.contactName ?? "—"}<div className="muted small">{[s.phone, s.email].filter(Boolean).join(" · ")}</div></td>
                  <td className="hide-sm wrap">{s.paymentTerms ?? <span className="muted">—</span>}<div className="muted small">Factura en {s.currency === "USD" ? "dólares" : "pesos"}</div></td>
                  {(() => { const h = hist.get(s.id); return <>
                    <td className="num">{h ? <><b>{h.containers}</b>{(h.inTransit + h.atPort) > 0 && <div className="small" style={{ color: "var(--in)" }}>{h.inTransit + h.atPort} en camino</div>}{h.lastOn && <div className="muted small">último {shortDate(h.lastOn)}</div>}</> : <span className="muted">—</span>}</td>
                    {fin && <td className="num hide-sm">{h && (h.billedUsd || h.billedCop) ? <>{h.billedUsd ? <b>{usd(h.billedUsd)}</b> : null}{h.billedCop ? <div className={h.billedUsd ? "muted small" : ""}>{h.billedUsd ? "+ " : ""}{money(h.billedCop)}</div> : null}{h.onTime != null && <div className="muted small">a tiempo {h.onTime}%</div>}</> : <span className="muted">—</span>}</td>}
                  </>; })()}
                  <td className="num hide-sm">{(() => { const m = metrics.get(s.id); const lead = s.leadTimeDays ?? m?.leadDays; return <>{lead != null ? `${lead} d` : <span className="muted">—</span>}{m?.fillRate != null && <div className="muted small">cumple {Math.round(m.fillRate)}%</div>}</>; })()}</td>
                  {fin && <td className="num">{d ? <><b>{money(d.cop)}</b>{d.usd > 0 && <div className="muted small">{usd(d.usd)}</div>}{d.late > 0 && <div><span className="pill out">Vencido {money(d.late)}</span></div>}</> : <span className="muted">—</span>}
                    {credits.filter((c) => c.supplierId === s.id).map((c) => <div key={c.currency} className="small" style={{ color: "var(--in)" }}>A favor {inCurrency(c.cents, c.currency)}</div>)}</td>}
                  <td className="num">{items.length || "—"}{low > 0 && <div><span className="pill low">{low} por pedir</span></div>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </div>
      )}

      <div className="card" id="nuevo">
        <h2>Nuevo proveedor</h2>
        <form action={createSupplier} className="fields">
          <SupplierFields finance={fin} s={{ kind: kind ?? "fabricante" }} />
          <button>Agregar</button>
        </form>
      </div>
    </>
  );
}
