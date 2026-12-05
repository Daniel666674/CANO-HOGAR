import { requireAdmin } from "@/lib/session";
import { salesBySeller } from "@/lib/sales";
import { getGoals } from "@/lib/home";
import { ROLE_LABEL } from "@/lib/auth";
import Link from "next/link";
import { listStock, salesSummary, slowMovers, valuation } from "@/lib/inventory";
import { customerMonthly, lastMonths, monthLabel, monthlyTrend, productMargins } from "@/lib/reports";
import { daysAgoISO, int, money, todayISO, fmtQty } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const PRESETS: [string, string, () => [string, string]][] = [
  ["7d", "7 días", () => [daysAgoISO(6), todayISO()]],
  ["30d", "30 días", () => [daysAgoISO(29), todayISO()]],
  ["month", "Este mes", () => [todayISO().slice(0, 8) + "01", todayISO()]],
  ["90d", "90 días", () => [daysAgoISO(89), todayISO()]],
];

const TABS = [["", "Resumen"], ["productos", "Margen por producto"], ["clientes", "Ventas por cliente"]] as const;
const SORTS = [["revenue", "Ventas"], ["margin", "Margen $"], ["pct", "Margen %"], ["units", "Unidades"]] as const;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);

export default async function Reports({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const from = ISO.test(one(sp.from) ?? "") ? one(sp.from)! : daysAgoISO(29), to = ISO.test(one(sp.to) ?? "") ? one(sp.to)! : todayISO();
  const tab = TABS.some(([k]) => k === one(sp.tab)) ? one(sp.tab)! : "";
  const q = (extra: Record<string, string>) => "/reports?" + new URLSearchParams({ ...(tab ? { tab } : {}), from, to, ...extra }).toString();

  const nav = (
    <>
      <PageHead title="Reportes" sub={tab === "clientes" ? "Últimos meses, por cliente" : `Del ${from} al ${to}`}>
        {tab === "productos" && <a className="btn ghost" href={`/api/export/report?kind=productos&from=${from}&to=${to}`}>Exportar a Excel</a>}
        {tab === "clientes" && <a className="btn ghost" href={`/api/export/report?kind=clientes&m=${one(sp.m) ?? "6"}`}>Exportar a Excel</a>}
        {tab === "" && <a className="btn ghost" href={`/api/export/movements?from=${from}&to=${to}`}>Exportar movimientos</a>}
      </PageHead>
      <div className="tabs">{TABS.map(([k, l]) => <Link key={k} className={"tab" + (k === tab ? " on" : "")} href={"/reports?" + new URLSearchParams({ ...(k ? { tab: k } : {}), from, to }).toString()}>{l}</Link>)}</div>
      {tab !== "clientes" && (
        <>
          <div className="chips">
            {PRESETS.map(([k, label, fn]) => { const [f, t] = fn(); return <Link key={k} className={"chip" + (f === from && t === to ? " on" : "")} href={"/reports?" + new URLSearchParams({ ...(tab ? { tab } : {}), from: f, to: t }).toString()}>{label}</Link>; })}
          </div>
          <form className="filters" action="/reports">
            {tab && <input type="hidden" name="tab" value={tab} />}
            <label>Desde<input type="date" name="from" defaultValue={from} /></label><label>Hasta<input type="date" name="to" defaultValue={to} /></label><button>Aplicar</button>
          </form>
        </>
      )}
    </>
  );

  if (tab === "productos") {
    const sort = SORTS.some(([k]) => k === one(sp.sort)) ? one(sp.sort)! : "revenue";
    const all = await productMargins(from, to);
    const rows = [...all].sort((a, b) => sort === "pct" ? (b.pct ?? -9) - (a.pct ?? -9) : sort === "margin" ? b.margin - a.margin : sort === "units" ? b.units - a.units : b.revenue - a.revenue);
    const t = all.reduce((a, r) => ({ revenue: a.revenue + r.revenue, cost: a.cost + r.cost }), { revenue: 0, cost: 0 });
    const low = all.filter((r) => r.pct != null && r.pct < 0.15);
    return (
      <>
        {nav}
        <div className="stats">
          <div className="stat"><span>Ventas</span><b>{money(t.revenue)}</b><small>{all.length} productos vendidos</small></div>
          <div className="stat"><span>Costo de lo vendido</span><b>{money(t.cost)}</b></div>
          <div className="stat good"><span>Margen bruto</span><b>{money(t.revenue - t.cost)}</b><small>{t.revenue ? pct((t.revenue - t.cost) / t.revenue) : "—"} de las ventas</small></div>
          <div className={"stat" + (low.length ? " warn" : "")}><span>Margen bajo</span><b>{low.length}</b><small>productos con menos de 15%</small></div>
        </div>
        <div className="chips"><span className="muted small" style={{ alignSelf: "center" }}>Ordenar por:</span>{SORTS.map(([k, l]) => <Link key={k} className={"chip" + (k === sort ? " on" : "")} href={q({ sort: k })}>{l}</Link>)}</div>
        <div className="card flush">
          {rows.length === 0 ? <Empty title="Sin ventas en este periodo" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Unid.</th><th className="num">Ventas</th><th className="num hide-sm">Costo</th><th className="num">Margen</th><th className="num">%</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.id}>
                  <td><Link className="row" href={`/products/${r.id}`}>{r.name}</Link><div className="muted small">{r.sku}{r.category ? ` · ${r.category}` : ""}</div></td>
                  <td className="num">{fmtQty(r.units)}</td><td className="num">{money(r.revenue)}</td><td className="num hide-sm">{money(r.cost)}</td>
                  <td className="num">{money(r.margin)}</td>
                  <td className="num"><span className={"pill " + (r.pct == null ? "" : r.pct < 0 ? "out" : r.pct < 0.15 ? "low" : "in")}>{pct(r.pct)}</span></td>
                </tr>
              ))}</tbody>
              <tfoot><tr><td>Total</td><td /><td className="num">{money(t.revenue)}</td><td className="num hide-sm">{money(t.cost)}</td><td className="num">{money(t.revenue - t.cost)}</td><td className="num">{t.revenue ? pct((t.revenue - t.cost) / t.revenue) : "—"}</td></tr></tfoot>
            </table></div>
          )}
        </div>
        <p className="muted small">El costo es el costo promedio que tenía cada producto el día de la venta. Si un producto se cargó sin costo, su margen sale como 100%: corrige el costo en la ficha del producto.</p>
      </>
    );
  }

  if (tab === "clientes") {
    const n = ["3", "6", "12"].includes(one(sp.m) ?? "") ? Number(one(sp.m)) : 6;
    const months = lastMonths(n);
    const rows = await customerMonthly(months);
    const colTotal = (ym: string) => rows.reduce((s, r) => s + (r.months[ym] ?? 0), 0);
    const grand = rows.reduce((s, r) => s + r.total, 0);
    return (
      <>
        {nav}
        <div className="chips">{["3", "6", "12"].map((k) => <Link key={k} className={"chip" + (Number(k) === n ? " on" : "")} href={`/reports?tab=clientes&m=${k}`}>{k} meses</Link>)}</div>
        <div className="card flush">
          {rows.length === 0 ? <Empty title="Sin ventas en estos meses" /> : (
            <div className="table-wrap"><table className="months">
              <thead><tr><th>Cliente</th>{months.map((m) => <th key={m} className="num">{monthLabel(m)}</th>)}<th className="num">Total</th><th className="num hide-sm">Margen</th><th className="num hide-sm">% ventas</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.id ?? "none"}>
                  <td>{r.id ? <Link className="row" href={`/customers/${r.id}`}>{r.name}</Link> : <i>{r.name}</i>}<div className="muted small">{[r.city, r.orders ? `${r.orders} ${r.orders === 1 ? "despacho" : "despachos"}` : ""].filter(Boolean).join(" · ")}</div></td>
                  {months.map((m) => <td key={m} className="num">{r.months[m] ? money(r.months[m]) : <span className="muted">—</span>}</td>)}
                  <td className="num"><b>{money(r.total)}</b></td>
                  <td className="num hide-sm">{money(r.margin)}<div className="muted small">{r.total ? pct(r.margin / r.total) : ""}</div></td>
                  <td className="num hide-sm">{grand ? pct(r.total / grand) : "—"}</td>
                </tr>
              ))}</tbody>
              <tfoot><tr><td>Total</td>{months.map((m) => <td key={m} className="num">{money(colTotal(m))}</td>)}<td className="num">{money(grand)}</td><td className="hide-sm" /><td className="hide-sm" /></tr></tfoot>
            </table></div>
          )}
        </div>
        <p className="muted small">Ventas despachadas en cada mes (sin IVA si los precios se manejan sin IVA). Un despacho anulado no cuenta.</p>
      </>
    );
  }

  const months = lastMonths(12);
  const [sum, margins, slow, stock, trend, sellers] = await Promise.all([salesSummary(from, to), productMargins(from, to), slowMovers(60), listStock(), monthlyTrend(months), salesBySeller(from, to)]);
  const goals = await getGoals();
  const thisMonth = from === todayISO().slice(0, 8) + "01" && to === todayISO();
  const revenue = margins.reduce((s, r) => s + r.revenue, 0), margin = margins.reduce((s, r) => s + r.margin, 0);
  const salesUnits = margins.reduce((s, r) => s + r.units, 0);
  const top = margins.slice(0, 10);
  const val = valuation(stock);
  const totals = val.reduce((a, v) => ({ units: a.units + v.units, cost: a.cost + v.cost, retail: a.retail + v.retail }), { units: 0, cost: 0, retail: 0 });
  const maxRev = Math.max(1, ...top.map((t) => t.revenue));
  const maxMonth = Math.max(1, ...trend.map((t) => t.revenue));
  const slowValue = slow.reduce((s, p) => s + p.qty * p.costCents, 0);

  return (
    <>
      {nav}

      <div className="stats">
        <div className="stat"><span>Ventas</span><b>{money(revenue)}</b><small>{fmtQty(salesUnits)} unidades</small></div>
        <div className="stat good"><span>Margen bruto</span><b>{money(margin)}</b><small>{revenue > 0 ? `${Math.round((margin / revenue) * 100)}% de las ventas` : "Sin ventas"}</small></div>
        <div className="stat"><span>Compras</span><b>{money(sum.purchaseSpend)}</b><small>{fmtQty(sum.purchaseUnits)} unidades</small></div>
        <div className={"stat" + (sum.lossUnits ? " bad" : "")}><span>Pérdidas y daños</span><b>{money(sum.lossValue)}</b><small>{fmtQty(sum.lossUnits)} unidades en ajustes negativos</small></div>
      </div>

      <div className="card">
        <div className="card-head" style={{ padding: 0, marginBottom: 10 }}><h2>Ventas por mes</h2><span className="muted small"><i className="legend rev" /> Ventas <i className="legend mar" /> Margen</span></div>
        <div className="mchart">
          {trend.map((t) => (
            <div key={t.ym} className="mcol" title={`${monthLabel(t.ym)}: ventas ${money(t.revenue)} · margen ${money(t.margin)}`}>
              <div className="mbars"><i className="rev" style={{ height: `${(t.revenue / maxMonth) * 100}%` }} /><i className="mar" style={{ height: `${(Math.max(0, t.margin) / maxMonth) * 100}%` }} /></div>
              <span>{monthLabel(t.ym)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card flush">
          <div className="card-head"><h2>Más vendidos</h2><Link className="small" href={"/reports?" + new URLSearchParams({ tab: "productos", from, to }).toString()}>Margen por producto</Link></div>
          {top.length === 0 ? <Empty title="Sin ventas en este periodo" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Unid.</th><th>Ventas</th></tr></thead>
              <tbody>{top.map((t) => (
                <tr key={t.id}><td><Link className="row" href={`/products/${t.id}`}>{t.name}</Link></td><td className="num">{fmtQty(t.units)}</td>
                  <td style={{ minWidth: 150 }}><div className="small">{money(t.revenue)}</div><div className="bar"><i style={{ width: `${(t.revenue / maxRev) * 100}%` }} /></div></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Sin rotación · 60 días</h2><span className="muted small">{slow.length} productos · {money(slowValue)} inmovilizados</span></div>
          {slow.length === 0 ? <Empty title="Todo lo que tienes en stock se ha vendido">Buen ritmo de rotación.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Stock</th><th className="num">Valor</th></tr></thead>
              <tbody>{slow.sort((a, b) => b.qty * b.costCents - a.qty * a.costCents).slice(0, 10).map((p) => <tr key={p.id}><td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link></td><td className="num">{p.qty}</td><td className="num">{money(p.qty * p.costCents)}</td></tr>)}</tbody>
            </table></div>
          )}
        </div>
      </div>

      {sellers.length > 0 && (
        <div className="card flush" style={{ marginBottom: 16 }}>
          <div className="card-head"><h2>Ventas por vendedor</h2><span className="muted small">Despachado en el periodo, según quién creó el pedido</span></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Persona</th><th className="num">Despachos</th><th className="num">Clientes</th><th className="num">Vendido</th><th className="num hide-sm">Meta mensual</th></tr></thead>
            <tbody>{sellers.map((r) => <tr key={r.user_id ?? 0}><td>{r.name}{r.role && <div className="muted small">{ROLE_LABEL[r.role as keyof typeof ROLE_LABEL] ?? r.role}</div>}</td><td className="num">{r.orders}</td><td className="num">{r.customers}</td><td className="num">{money(r.total)}</td><td className="num hide-sm">{(() => { const g = r.user_id ? goals.byUser.get(r.user_id) : undefined; return g ? <>{money(g)}{thisMonth && <div className="muted small">{Math.round((r.total / g) * 100)} % cumplido</div>}</> : <span className="muted">—</span>; })()}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}

      <div className="card flush">
        <div className="card-head"><h2>Valoración del inventario por categoría</h2><span className="muted small">Hoy</span></div>
        {val.length === 0 ? <Empty title="Sin inventario" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Categoría</th><th className="num">Productos</th><th className="num">Unidades</th><th className="num">Valor a costo</th><th className="num">Valor de venta</th></tr></thead>
            <tbody>{val.map((v) => <tr key={v.category}><td>{v.category}</td><td className="num">{v.products}</td><td className="num">{fmtQty(v.units)}</td><td className="num">{money(v.cost)}</td><td className="num">{money(v.retail)}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="num">{val.reduce((s, v) => s + v.products, 0)}</td><td className="num">{fmtQty(totals.units)}</td><td className="num">{money(totals.cost)}</td><td className="num">{money(totals.retail)}</td></tr></tfoot>
          </table></div>
        )}
      </div>
    </>
  );
}
