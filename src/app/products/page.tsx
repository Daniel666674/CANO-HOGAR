import { metersText, rollMeters, unitShort } from "@/lib/units";
import Link from "next/link";
import { listStock, stockStatus } from "@/lib/inventory";
import { availability } from "@/lib/availability";
import { int, money, fmtQty } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead, StockPill } from "@/components/ui";
import { isWarehouse, seesFinance, seesPrices, requireUser } from "@/lib/session";
import { mainPhotos } from "@/lib/photos";

export const dynamic = "force-dynamic";

const plural = (n: number) => (n === 1 ? "1 producto en rollos" : `${n} productos en rollos`);

const FILTERS = [["all", "Activos"], ["low", "Por reponer"], ["out", "Agotados"], ["inactive", "Inactivos"]] as const;
const SORTS: Record<string, string> = { name: "Nombre", stock: "Stock (menor)", value: "Valor", margin: "Margen" };

export default async function Products({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const sp = await searchParams;
  const fin = seesFinance(me), prices = seesPrices(me) && !fin;
  const sorts = fin ? SORTS : { name: SORTS.name, stock: SORTS.stock };
  const q = one(sp.q)?.trim().toLowerCase() ?? "", cat = one(sp.cat) ?? "", f = one(sp.f) ?? "all", sort = (fin || one(sp.sort) === "stock" ? one(sp.sort) : undefined) ?? "name";
  const [all, av, photos] = await Promise.all([listStock(), availability(), mainPhotos()]);
  const cats = [...new Set(all.map((p) => p.category).filter(Boolean))].sort() as string[];

  let rows = all.filter((p) => (f === "inactive" ? !p.active : p.active));
  if (f === "low") rows = rows.filter((p) => stockStatus(p) !== "ok");
  if (f === "out") rows = rows.filter((p) => p.qty <= 0);
  if (cat) rows = rows.filter((p) => p.category === cat);
  if (q) rows = rows.filter((p) => [p.name, p.sku, p.barcode ?? "", p.supplierName ?? ""].some((v) => v.toLowerCase().includes(q)));
  const margin = (p: (typeof rows)[number]) => (p.priceCents > 0 ? (p.priceCents - p.costCents) / p.priceCents : -1);
  rows = [...rows].sort((a, b) =>
    sort === "stock" ? a.qty - b.qty : sort === "value" ? b.qty * b.costCents - a.qty * a.costCents : sort === "margin" ? margin(b) - margin(a) : a.name.localeCompare(b.name));

  const href = (patch: Record<string, string>) => {
    const p = new URLSearchParams({ ...(q && { q }), ...(cat && { cat }), f, sort, ...patch });
    for (const [k, v] of [...p]) if (!v || (k === "f" && v === "all") || (k === "sort" && v === "name")) p.delete(k);
    return `/products?${p}`;
  };
  const totalCost = rows.reduce((s, p) => s + p.qty * p.costCents, 0);
  // Fabric in rolls: how many rolls and how many meters this list holds, and rolls still missing their meters.
  const rolls = rows.filter((p) => p.unit === "rollo");
  const rollCount = rolls.reduce((s, p) => s + p.qty, 0);
  const meters = rolls.reduce((s, p) => s + (rollMeters(p.qty, p.unit, p.metersPerRoll) ?? 0), 0);
  const noMeters = rolls.filter((p) => !p.metersPerRoll).length;
  const approxMeters = rolls.some((p) => p.metersAvg && p.metersPerRoll);

  return (
    <>
      <PageHead title="Productos" sub={`${int(rows.length)} de ${int(all.length)} productos`}>
        {isWarehouse(me) && <Link className="btn" href="/products/new">Nuevo producto</Link>}
        {fin && <Link className="btn ghost" href="/products/import">Importar CSV</Link>}
        {fin && <a className="btn ghost" href="/api/export/products">Exportar</a>}
        {me.role === "admin" && <Link className="btn ghost" href="/products/unificar">Unificar</Link>}
        {isWarehouse(me) && <Link className="btn ghost" href="/products/metros">Metros por rollo</Link>}
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {rolls.length > 0 && (
        <div className="stats">
          <div className="stat"><span>Rollos en esta lista</span><b>{fmtQty(rollCount)}</b><small>{plural(rolls.length)}</small></div>
          <div className={"stat" + (noMeters ? " warn" : "")}><span>Metros en esta lista</span><b>{approxMeters ? "≈ " : ""}{fmtQty(Math.round(meters))} m</b>
            <small>{noMeters ? <Link href="/products/metros">{noMeters === 1 ? "1 producto sin metros por rollo" : `${noMeters} productos sin metros por rollo`}</Link> : "Todos los rollos tienen sus metros"}</small></div>
        </div>
      )}

      <div className="chips">
        {FILTERS.map(([k, label]) => <Link key={k} className={"chip" + (f === k ? " on" : "")} href={href({ f: k })}>{label}</Link>)}
      </div>
      <form className="filters" action="/products">
        <input type="hidden" name="f" value={f} />
        <label className="grow">Buscar<input name="q" defaultValue={one(sp.q)} placeholder="Nombre, SKU, código de barras o proveedor" type="search" /></label>
        <label>Categoría<select name="cat" defaultValue={cat}><option value="">Todas</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Ordenar<select name="sort" defaultValue={sort}>{Object.entries(sorts).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <button>Filtrar</button>
      </form>

      <div className="card flush">
        {rows.length === 0 ? (
          <Empty title={all.length === 0 ? "Aún no tienes productos" : "Sin resultados"}>
            {all.length === 0 ? (fin ? <>Crea el primero o <Link href="/products/import">impórtalos desde un CSV</Link>.</> : "Crea el primero con «Nuevo producto».") : "Prueba con otros filtros."}
          </Empty>
        ) : (
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="hide-sm">Categoría</th><th className="num">Stock</th><th className="num hide-sm" title="Pedidos confirmados que aún no salen">Apartado</th><th className="num" title="Stock menos lo apartado">Disponible</th><th className="num hide-sm" title="Contenedores en tránsito o en puerto">En camino</th><th>Estado</th>{prices && <th className="num">Precio</th>}{fin && <><th className="num hide-sm">Costo</th><th className="num hide-sm">Precio</th><th className="num hide-sm">Margen</th><th className="num hide-sm">Valor</th></>}</tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td>{photos.has(p.id) && <img className="thumb" src={`/api/photos/${photos.get(p.id)}`} alt="" loading="lazy" />}<Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}{p.barcode ? ` · ${p.barcode}` : ""}</div></td>
                <td className="hide-sm">{p.category ?? "—"}</td>
                <td className="num">{fmtQty(p.qty)} {unitShort(p.unit)}{p.unit === "rollo" && p.metersPerRoll ? <div className="muted small">{metersText(p.qty, p.unit, p.metersPerRoll, p.metersAvg)}</div> : null}</td>
                {(() => { const a = av(p); return <>
                  <td className="num hide-sm">{a.reserved ? fmtQty(a.reserved) : <span className="muted">—</span>}</td>
                  <td className="num"><b className={a.available < 0 ? "qty-out" : undefined}>{fmtQty(a.available)}</b></td>
                  <td className="num hide-sm">{a.transit ? <span className="qty-in">+{fmtQty(a.transit)}</span> : <span className="muted">—</span>}</td>
                </>; })()}
                <td><StockPill status={stockStatus(p)} /></td>
                {prices && <td className="num">{money(p.priceCents)}</td>}
                {fin && <>
                  <td className="num hide-sm">{money(p.costCents)}</td><td className="num hide-sm">{money(p.priceCents)}</td>
                  <td className="num hide-sm">{margin(p) < 0 ? "—" : Math.round(margin(p) * 100) + "%"}</td>
                  <td className="num hide-sm">{money(p.qty * p.costCents)}</td>
                </>}
              </tr>
            ))}</tbody>
            {fin && <tfoot><tr><td colSpan={7}>Valor a costo de esta lista</td><td className="num hide-sm" /><td className="num hide-sm" /><td className="num hide-sm" /><td className="num">{money(totalCost)}</td></tr></tfoot>}
          </table></div>
        )}
      </div>
    </>
  );
}
