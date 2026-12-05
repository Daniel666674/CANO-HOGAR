import Link from "next/link";
import { listLocations, listStock, movementsPage, opsSummary, type MovementType } from "@/lib/inventory";
import { dateTime, daysAgoISO, int, money, todayISO, fmtQty } from "@/lib/format";
import { numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, MoveTags, PageHead, Pager, Qty, TypePill } from "@/components/ui";
import { MovementForm } from "@/components/MovementForm";
import { myLocations, seesFinance, requireWarehouse } from "@/lib/session";

/** One reusable page for each kind of operation (ventas, compras, devoluciones, traslados, ajustes). */
export async function OpPage(props: {
  title: string; sub: string; path: string; types: MovementType[]; kinds: string[]; defaultKind: string;
  valueLabel: string; formTitle: string; searchParams: SP; blockForm?: React.ReactNode;
  /** Extra sections under the form (e.g. approvals and the shrinkage report on Ajustes). */
  extra?: (range: { from: string; to: string; fin: boolean }) => React.ReactNode;
}) {
  const me = await requireWarehouse();
  const sp = await props.searchParams;
  const fin = seesFinance(me);
  const from = one(sp.from) ?? daysAgoISO(29), to = one(sp.to) ?? todayISO(), q = one(sp.q), page = numParam(sp.page) ?? 1;
  const [products, locations, sum, data] = await Promise.all([
    listStock(), listLocations(), opsSummary(props.types, from, to),
    movementsPage({ types: props.types, from, to, q, page, pageSize: 20 }),
  ]);
  const qs = (p: number) => { const u = new URLSearchParams({ from, to }); if (q) u.set("q", q); if (p > 1) u.set("page", String(p)); return u.toString(); };

  return (
    <>
      <PageHead title={props.title} sub={props.sub}>
        {fin && <a className="btn ghost" href={`/api/export/movements?${new URLSearchParams({ from, to, types: props.types.join(",") })}`}>Exportar</a>}
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="stats">
        <div className="stat"><span>Registros</span><b>{int(sum.n)}</b><small>{from} → {to}</small></div>
        <div className="stat"><span>Cantidad</span><b>{fmtQty(sum.units)}</b><small>suma de todas las unidades</small></div>
        {fin && <div className="stat"><span>{props.valueLabel}</span><b>{money(sum.value)}</b></div>}
      </div>
      <div className="card no-print">
        <h2>{props.formTitle}</h2>
        {props.blockForm ?? <MovementForm products={products} locations={myLocations(me, locations)} toLocations={locations} back={props.path} kinds={props.kinds} defaultKind={props.defaultKind} finance={fin} />}
      </div>
      {props.extra?.({ from, to, fin })}
      <form className="filters no-print" action={props.path}>
        <label className="grow">Buscar<input type="search" name="q" defaultValue={q} placeholder="Producto, SKU o referencia" /></label>
        <label>Desde<input type="date" name="from" defaultValue={from} /></label><label>Hasta<input type="date" name="to" defaultValue={to} /></label>
        <button>Filtrar</button><Link className="btn ghost" href={props.path}>Limpiar</Link>
      </form>
      <div className="card flush">
        {data.rows.length === 0 ? <Empty title="Sin registros en este periodo" /> : (
          <>
            <div className="table-wrap"><table>
              <thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th className="num">Cant.</th>{fin && <th className="num hide-sm">Valor</th>}<th className="hide-sm">Bodega</th><th className="hide-sm">Registró</th><th className="hide-sm">Referencia</th><th className="hide-sm">Nota</th></tr></thead>
              <tbody>{data.rows.map((m) => {
                const unit = m.type === "sale" ? m.unitPriceCents : m.unitCostCents;
                return (
                  <tr key={m.id}>
                    <td><Link className="muted" href={`/movements/${m.id}`}>{dateTime(m.createdAt)}</Link></td>
                    <td className="prod"><Link className="row" href={`/products/${m.productId}`}>{m.product}</Link><div className="muted small">{m.sku}</div></td>
                    <td><TypePill type={m.type} /><MoveTags m={m} /></td><td className="num"><Qty n={m.qtyChange} /></td>
                    {fin && <td className="num hide-sm">{unit == null ? "—" : money(Math.abs(m.qtyChange) * unit)}</td>}
                    <td className="hide-sm">{m.location}</td><td className="hide-sm">{m.userName ?? "—"}</td><td className="hide-sm clip" title={m.reference ?? ""}>{m.reference ?? ""}</td><td className="hide-sm clip" title={m.note ?? ""}>{m.note ?? ""}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
            <Pager page={data.page} pages={data.pages} total={data.total} href={(p) => `${props.path}?${qs(p)}`} />
          </>
        )}
      </div>
    </>
  );
}
