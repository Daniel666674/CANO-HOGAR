import { requireUser } from "@/lib/session";
import Link from "next/link";
import { stockMatrix, stockStatus } from "@/lib/inventory";
import { availability } from "@/lib/availability";
import { int, fmtQty } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, PageHead } from "@/components/ui";
import { metersText } from "@/lib/units";

export const dynamic = "force-dynamic";

export default async function StockPage({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const q = one(sp.q)?.toLowerCase() ?? "";
  const [{ products, locations, qty }, av] = await Promise.all([stockMatrix(), availability()]);
  const rows = products.filter((p) => p.active && (!q || `${p.name} ${p.sku}`.toLowerCase().includes(q)));
  return (
    <>
      <PageHead title="Existencias por bodega" sub="Cuánto hay de cada producto en cada bodega, cuánto está apartado por pedidos, cuánto queda disponible y cuánto viene en contenedores." />
      <form className="filters" action="/stock"><label className="grow">Buscar<input type="search" name="q" defaultValue={one(sp.q)} placeholder="Producto o SKU" /></label><button>Buscar</button></form>
      <div className="card flush">
        {rows.length === 0 ? <Empty title="Sin resultados" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th>{locations.map((l) => <th className="num" key={l.id}>{l.name}{l.active ? "" : " (inactiva)"}</th>)}<th className="num">Total</th><th className="num hide-sm">Apartado</th><th className="num">Disponible</th><th className="num hide-sm">En camino</th></tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}</div></td>
                {locations.map((l) => { const n = qty(p.id, l.id); return <td className="num" key={l.id} style={n === 0 ? { color: "var(--muted)" } : undefined}>{fmtQty(n)}</td>; })}
                <td className="num"><span className={"pill " + stockStatus(p)}>{fmtQty(p.qty)}</span>{p.unit === "rollo" && p.metersPerRoll ? <div className="muted small">{metersText(p.qty, p.unit, p.metersPerRoll, p.metersAvg)}</div> : null}</td>
                {(() => { const a = av(p); return <>
                  <td className="num hide-sm">{a.reserved ? fmtQty(a.reserved) : <span className="muted">—</span>}</td>
                  <td className="num"><b className={a.available < 0 ? "qty-out" : undefined}>{fmtQty(a.available)}</b>{p.unit === "rollo" && p.metersPerRoll ? <div className="muted small">{metersText(a.available, p.unit, p.metersPerRoll, p.metersAvg)}</div> : null}</td>
                  <td className="num hide-sm">{a.transit ? <span className="qty-in">+{fmtQty(a.transit)}</span> : <span className="muted">—</span>}</td>
                </>; })()}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
