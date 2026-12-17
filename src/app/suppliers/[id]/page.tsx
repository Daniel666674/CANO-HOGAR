import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { importCosts, shipments, suppliers } from "@/db/schema";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { defaultLeadDays, replenishment, supplierMetrics } from "@/lib/replenish";
import { PO_STATUS_LABEL, listPurchaseOrders, poLabel } from "@/lib/purchase-orders";
import { payables, recentPayments } from "@/lib/import-finance";
import { advancesBySupplier } from "@/lib/supplier-payments";
import { supplierHistory, supplierYears } from "@/lib/supplier-history";
import { SUPPLIER_KINDS, conceptLabel, fxFmt, inCurrency, usd } from "@/lib/import-costing";
import { supplierRow, supplierSchema } from "@/lib/supplier-form";
import { fmtQty, money } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { ShipmentPill } from "@/components/imports-ui";
import { DueBadge } from "@/components/import-finance-ui";
import { SupplierFields } from "@/components/SupplierFields";
import { taxIdProblem } from "@/lib/tax-id";
import { waLink, waPhone } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";

async function save(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id")), back = `/suppliers/${id}`;
  const parsed = supplierSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(msg(back, "error", parsed.error.issues[0]?.message ?? "Revisa los datos"));
  const row: Partial<ReturnType<typeof supplierRow>> = supplierRow(parsed.data);
  // Bodega does not see payment terms or bank details: keep what is stored.
  if (!seesFinance(me)) { delete row.paymentTerms; delete row.bankInfo; delete row.depositPct; }
  const dup = await taxIdProblem("supplier", parsed.data.taxId, formData, id);
  if (dup) redirect(msg(back, "error", dup));
  let failed = false;
  try { await db.update(suppliers).set(row).where(eq(suppliers.id, id)); } catch { failed = true; }
  if (failed) redirect(msg(back, "error", "Ya existe un proveedor con ese nombre"));
  redirect(msg(back, "ok", "Proveedor actualizado"));
}

async function toggle(formData: FormData) {
  "use server";
  await requireUser();
  const id = Number(formData.get("id"));
  await db.update(suppliers).set({ active: formData.get("activate") === "1" }).where(eq(suppliers.id, id));
  redirect(`/suppliers/${id}`);
}

export default async function SupplierPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const id = Number(raw);
  if (!Number.isInteger(id)) notFound();
  const [s] = await db.select().from(suppliers).where(eq(suppliers.id, id));
  if (!s) notFound();
  const fin = seesFinance(await currentUser());
  // Containers where it is the supplier, or where it is paid for something (freight, customs, trucking).
  const ships = await db.select({ id: shipments.id, container: shipments.container, status: shipments.status, eta: shipments.eta, arrivedOn: shipments.arrivedOn, orderedOn: shipments.orderedOn })
    .from(shipments).where(and(sql`${shipments.status} <> 'cancelled'`, or(eq(shipments.supplierId, id),
      sql`exists (select 1 from ${importCosts} c where c.shipment_id = ${shipments.id} and c.supplier_id = ${id} and c.voided_at is null)`)))
    .orderBy(desc(shipments.id));
  const [stock, owed, paid, totals, metrics, pos, credit, histMap, years] = await Promise.all([
    replenishment(), fin ? payables({ supplierId: id }) : Promise.resolve(null), fin ? recentPayments(20, id) : Promise.resolve([]),
    fin ? db.select({ currency: importCosts.currency, n: sql<number>`coalesce(sum(${importCosts.amountCents}), 0)::float8` }).from(importCosts)
      .where(and(eq(importCosts.supplierId, id), isNull(importCosts.voidedAt))).groupBy(importCosts.currency) : Promise.resolve([]),
    supplierMetrics(), listPurchaseOrders({ supplierId: id, limit: 10 }), fin ? advancesBySupplier(id) : Promise.resolve([]),
    supplierHistory(id), supplierYears(id),
  ]);
  const h = histMap.get(id);
  const m = metrics.get(id);
  const lead = s.leadTimeDays ?? m?.leadDays ?? defaultLeadDays(s);
  const items = stock.filter((p) => p.supplierId === id && p.active);
  const rows = owed?.rows ?? [];
  const owedCop = rows.reduce((t, r) => t + (r.status.copPending ?? 0), 0);
  const owedUsd = rows.filter((r) => r.currency === "USD").reduce((t, r) => t + r.status.balance, 0);
  const late = rows.filter((r) => r.bucket === "vencido");
  const billedUsd = totals.find((t) => t.currency === "USD")?.n ?? 0;
  const billedCop = totals.find((t) => t.currency === "COP")?.n ?? 0;
  const paidCop = paid.reduce((t, p) => t + p.copCents, 0);
  const phone = waPhone(s.phone);
  const wa = phone ? waLink(phone, `Hola ${s.contactName ?? s.name},`) : null;

  return (
    <>
      <PageHead title={s.name} sub={[SUPPLIER_KINDS[s.kind as keyof typeof SUPPLIER_KINDS] ?? s.kind, s.country, s.taxId && `NIT ${s.taxId}`].filter(Boolean).join(" · ")}>
        {!s.active && <span className="pill">Inactivo</span>}
        {wa && <a className="btn ghost wa" href={wa} target="_blank" rel="noreferrer">WhatsApp</a>}
        <Link className="btn ghost" href="/suppliers">← Proveedores</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      {fin && (
        <div className="stats">
          <div className={"stat" + (owedCop > 0 ? " warn" : "")}><span>Le debemos</span><b>{money(owedCop)}</b><small>{owedUsd ? usd(owedUsd) : "Nada en dólares"}</small></div>
          <div className={"stat" + (late.length ? " bad" : "")}><span>Vencido</span><b>{money(late.reduce((t, r) => t + (r.status.copPending ?? 0), 0))}</b><small>{late.length ? `${late.length} pagos atrasados` : "Al día"}</small></div>
          <div className="stat"><span>Facturado</span><b>{billedUsd ? usd(billedUsd) : money(billedCop)}</b><small>{billedUsd && billedCop ? `+ ${money(billedCop)}` : `${ships.length} contenedores`}</small></div>
          <div className={"stat" + (credit.length ? " good" : "")} title="Lo pagado de más: se aplica solo a sus próximas facturas"><span>Saldo a favor</span><b>{credit.length ? credit.map((c) => inCurrency(c.cents, c.currency)).join(" · ") : "—"}</b><small>{credit.length ? "Paga sus próximas facturas" : "Nada pagado de más"}</small></div>
          <div className="stat"><span>Abonado (últimos)</span><b>{money(paidCop)}</b><small>{paid.length} abonos</small></div>
        </div>
      )}

      <div className="stats">
        <div className="stat" title="Días desde que se pide hasta que llega a bodega"><span>Tiempo de entrega</span><b>{lead} días</b><small>{s.leadTimeDays != null ? `fijado${m?.leadDays != null ? ` · real ${m.leadDays} días` : ""}` : m?.leadDays != null ? "promedio real de sus entregas" : "estimado: fíjalo en «Editar proveedor»"}</small></div>
        <div className={"stat" + (m?.fillRate == null ? "" : m.fillRate >= 95 ? " good" : m.fillRate >= 85 ? " warn" : " bad")} title="Cuánto de lo pedido llegó"><span>Cumplimiento</span><b>{m?.fillRate == null ? "—" : `${Math.round(m.fillRate)}%`}</b><small>{m ? `${m.orders} entregas en 12 meses` : "sin entregas en 12 meses"}</small></div>
        <div className={"stat" + (m?.late ? " warn" : "")}><span>Entregas tarde</span><b>{m?.late ?? 0}</b><small>órdenes de compra después de la fecha</small></div>
      </div>

      {h && (
        <div className="card flush" style={{ marginBottom: 16 }}>
          <div className="card-head"><h2>Historial con Cano Hogar</h2><span className="muted small">{h.firstOn ? `Desde ${shortDate(h.firstOn)}` : ""}</span></div>
          <div className="stats" style={{ padding: "0 16px" }}>
            <div className="stat"><span>Contenedores</span><b>{h.containers}</b><small>{[h.received && `${h.received} recibidos`, h.inTransit && `${h.inTransit} navegando`, h.atPort && `${h.atPort} en puerto`].filter(Boolean).join(" · ") || "—"}</small></div>
            {fin && <div className="stat"><span>Facturado total</span><b>{h.billedUsd ? usd(h.billedUsd) : money(h.billedCop)}</b><small>{h.billedUsd && h.billedCop ? `+ ${money(h.billedCop)}` : h.fobUsd ? `FOB de las líneas ${usd(h.fobUsd)}` : "todo su historial"}</small></div>}
            {fin && <div className="stat"><span>Pagado total</span><b>{money(h.paidCop)}</b><small>{h.fxPaid ? `TRM promedio pagada ${fxFmt(h.fxPaid)}` : "en pesos"}</small></div>}
            {h.units > 0 && <div className="stat"><span>Unidades recibidas</span><b>{fmtQty(h.units)}</b><small>{h.products} productos distintos</small></div>}
            <div className={"stat" + (h.onTime == null ? "" : h.onTime >= 80 ? " good" : h.onTime >= 60 ? " warn" : " bad")} title="Contenedores que llegaron en o antes de la ETA"><span>Llegó a tiempo</span><b>{h.onTime == null ? "—" : `${h.onTime}%`}</b><small>{h.measured ? `de ${h.measured} con ETA y llegada` : "aún sin llegadas medidas"}</small></div>
            <div className="stat" title="Desde que zarpa hasta que llega · desde el pedido hasta que llega"><span>Tránsito</span><b>{h.transitDays != null ? `${h.transitDays} días` : "—"}</b><small>{h.leadDays != null ? `${h.leadDays} días desde el pedido` : "pedido → llegada sin datos"}</small></div>
          </div>
          {years.length > 0 && (
            <div className="table-wrap"><table>
              <thead><tr><th>Año</th><th className="num">Contenedores</th>{fin && <th className="num">Facturado</th>}{fin && <th className="num">Pagado</th>}<th className="num">Unidades</th></tr></thead>
              <tbody>{years.map((y) => (
                <tr key={y.year}><td>{y.year}</td><td className="num">{y.containers}</td>
                  {fin && <td className="num">{y.billedUsd ? usd(y.billedUsd) : null}{y.billedCop ? <div className={y.billedUsd ? "muted small" : ""}>{y.billedUsd ? "+ " : ""}{money(y.billedCop)}</div> : null}{!y.billedUsd && !y.billedCop ? "—" : null}</td>}
                  {fin && <td className="num">{y.paidCop ? money(y.paidCop) : "—"}</td>}
                  <td className="num">{y.units ? fmtQty(y.units) : "—"}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}

      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Datos</h2>
          <dl className="kv">
            <dt>Contacto</dt><dd>{s.contactName ?? "—"}</dd>
            <dt>Teléfono</dt><dd>{s.phone ?? "—"}</dd>
            <dt>Correo</dt><dd>{s.email ? <a href={`mailto:${s.email}`}>{s.email}</a> : "—"}</dd>
            <dt>Días de entrega</dt><dd>{s.leadTimeDays ?? "—"}</dd>
            <dt>Factura en</dt><dd>{s.currency === "USD" ? "Dólares (US$)" : "Pesos"}</dd>
            {fin && <><dt>Condiciones de pago</dt><dd>{s.paymentTerms ?? "—"}{s.depositPct != null ? ` (anticipo ${s.depositPct}%)` : ""}</dd></>}
            {fin && <><dt>Datos bancarios</dt><dd className="wrap">{s.bankInfo ?? "—"}</dd></>}
            {s.notes && <><dt>Notas</dt><dd className="wrap">{s.notes}</dd></>}
          </dl>
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Contenedores</h2>{ships.length > 0 && <span className="muted small">{ships.length} en total</span>}</div>
          {ships.length === 0 ? <Empty title="Sin contenedores" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Contenedor</th><th>Estado</th><th className="hide-sm">Fecha</th></tr></thead>
              <tbody>{ships.map((x) => (
                <tr key={x.id}><td><Link className="row" href={`/imports/${x.id}`}>{x.container}</Link></td><td><ShipmentPill status={x.status} /></td>
                  <td className="hide-sm">{x.arrivedOn ? `Llegó ${shortDate(x.arrivedOn)}` : x.eta ? `ETA ${shortDate(x.eta)}` : x.orderedOn ? `Pedido ${shortDate(x.orderedOn)}` : "—"}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      </div>

      {fin && (
        <div className="card flush" style={{ marginBottom: 16 }}>
          <div className="card-head"><h2>Por pagar</h2>{rows.length > 0 && <Link className="small" href={`/payables?p=${id}`}>Abonar en Cuentas por pagar →</Link>}</div>
          {rows.length === 0 ? <Empty title="No le debemos nada" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Concepto</th><th>Contenedor</th><th>Vence</th><th className="num">Saldo</th><th className="num">En pesos</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.id}><td>{r.label}<div className="muted small">{conceptLabel(r.concept)}</div></td>
                  <td><Link href={`/imports/${r.shipmentId}?tab=costos`}>{r.container}</Link></td>
                  <td><DueBadge dueOn={r.dueOn} st={r.status} /></td>
                  <td className="num"><b>{inCurrency(r.status.balance, r.currency)}</b></td>
                  <td className="num">{r.status.copPending != null ? money(r.status.copPending) : "—"}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}

      {fin && paid.length > 0 && (
        <div className="card flush" style={{ marginBottom: 16 }}>
          <div className="card-head"><h2>Abonos</h2></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Concepto</th><th className="num">Valor</th><th className="num hide-sm">TRM</th><th className="num">En pesos</th></tr></thead>
            <tbody>{paid.map((p) => (
              <tr key={p.id}><td>{shortDate(p.paidOn)}</td><td>{p.description || conceptLabel(p.concept)}<div className="muted small">{p.container}{p.reference ? ` · ${p.reference}` : ""}</div></td>
                <td className="num">{inCurrency(p.amountCents, p.currency)}</td><td className="num hide-sm">{p.fxRate ? fxFmt(p.fxRate) : "—"}</td><td className="num">{money(p.copCents)}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      {pos.length > 0 && (
        <div className="card flush" style={{ marginBottom: 16 }}>
          <div className="card-head"><h2>Órdenes de compra</h2><Link className="small" href={`/purchase-orders/new?supplier=${id}`}>Nueva orden</Link></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Orden</th><th>Estado</th><th className="num">Recibido</th><th>Entrega</th></tr></thead>
            <tbody>{pos.map((o) => (
              <tr key={o.id}><td><Link className="row" href={`/purchase-orders/${o.id}`}>{poLabel(o.id)}</Link></td><td>{PO_STATUS_LABEL[o.status]}</td>
                <td className="num">{Math.round(o.progress * 100)}%</td><td>{o.expectedOn ? shortDate(o.expectedOn) : "—"}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      {items.length > 0 && (
        <div className="card flush" style={{ marginBottom: 16 }}>
          <div className="card-head"><h2>Productos que surte</h2><Link className="small" href="/reorder">Por reponer →</Link></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Disponible</th><th className="num hide-sm">En camino</th><th className="num hide-sm">Venta/día</th><th className="num">Sugerido pedir</th></tr></thead>
            <tbody>{items.map((p) => (
              <tr key={p.id}><td className="prod"><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}</div></td>
                <td className="num">{fmtQty(p.available)} {unitShort(p.unit)}</td><td className="num hide-sm">{p.transit ? `+${fmtQty(p.transit)}` : "—"}</td>
                <td className="num hide-sm">{p.daily ? fmtQty(p.daily) : "—"}</td>
                <td className="num">{p.suggest ? <b>{fmtQty(p.suggest)}</b> : "—"}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      <div className="card">
        <details className="edit">
          <summary>Editar proveedor</summary>
          <form action={save} className="fields" style={{ marginTop: 6 }}>
            <input type="hidden" name="id" value={s.id} />
            <SupplierFields s={s} finance={fin} />
            <button>Guardar</button>
          </form>
        </details>
        <form action={toggle} style={{ marginTop: 12 }}>
          <input type="hidden" name="id" value={s.id} /><input type="hidden" name="activate" value={s.active ? "0" : "1"} />
          <button className={s.active ? "danger sm" : "sm"}>{s.active ? "Desactivar" : "Activar"}</button>
        </form>
      </div>
    </>
  );
}
