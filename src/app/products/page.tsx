import Link from "next/link";
import { listStock, stockStatus } from "@/lib/inventory";
import { int, money } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead, StockPill } from "@/components/ui";

export const dynamic = "force-dynamic";

const FILTERS = [["all", "Activos"], ["low", "Por reponer"], ["out", "Agotados"], ["inactive", "Inactivos"]] as const;
const SORTS: Record<string, string> = { name: "Nombre", stock: "Stock (menor)", value: "Valor", margin: "Margen" };

export default async function Products({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const q = one(sp.q)?.trim().toLowerCase() ?? "", cat = one(sp.cat) ?? "", f = one(sp.f) ?? "all", sort = one(sp.sort) ?? "name";
  const all = await listStock();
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

  return (
    <>
      <PageHead title="Productos" sub={`${int(rows.length)} de ${int(all.length)} productos`}>
        <Link className="btn" href="/products/new">Nuevo producto</Link>
        <Link className="btn ghost" href="/products/import">Importar CSV</Link>
        <a className="btn ghost" href="/api/export/products">Exportar</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="chips">
        {FILTERS.map(([k, label]) => <Link key={k} className={"chip" + (f === k ? " on" : "")} href={href({ f: k })}>{label}</Link>)}
      </div>
      <form className="filters" action="/products">
        <input type="hidden" name="f" value={f} />
        <label className="grow">Buscar<input name="q" defaultValue={one(sp.q)} placeholder="Nombre, SKU, código de barras o proveedor" type="search" /></label>
        <label>Categoría<select name="cat" defaultValue={cat}><option value="">Todas</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Ordenar<select name="sort" defaultValue={sort}>{Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <button>Filtrar</button>
      </form>

      <div className="card flush">
        {rows.length === 0 ? (
          <Empty title={all.length === 0 ? "Aún no tienes productos" : "Sin resultados"}>
            {all.length === 0 ? <>Crea el primero o <Link href="/products/import">impórtalos desde un CSV</Link>.</> : "Prueba con otros filtros."}
          </Empty>
        ) : (
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="hide-sm">Categoría</th><th className="num">Stock</th><th>Estado</th><th className="num hide-sm">Costo</th><th className="num hide-sm">Precio</th><th className="num hide-sm">Margen</th><th className="num hide-sm">Valor</th></tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}{p.barcode ? ` · ${p.barcode}` : ""}</div></td>
                <td className="hide-sm">{p.category ?? "—"}</td>
                <td className="num">{int(p.qty)} {p.unit}</td><td><StockPill status={stockStatus(p)} /></td>
                <td className="num hide-sm">{money(p.costCents)}</td><td className="num hide-sm">{money(p.priceCents)}</td>
                <td className="num hide-sm">{margin(p) < 0 ? "—" : Math.round(margin(p) * 100) + "%"}</td>
                <td className="num hide-sm">{money(p.qty * p.costCents)}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr><td colSpan={4}>Valor a costo de esta lista</td><td className="num hide-sm" /><td className="num hide-sm" /><td className="num hide-sm" /><td className="num">{money(totalCost)}</td></tr></tfoot>
          </table></div>
        )}
      </div>
    </>
  );
}
