import Link from "next/link";
import { listStock } from "@/lib/inventory";
import { money } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function Products() {
  const items = await listStock();
  return (
    <>
      <div className="toolbar"><h1>Productos</h1><Link className="btn" href="/products/new">Nuevo producto</Link></div>
      <div className="card table-wrap"><table>
        <thead><tr><th>SKU</th><th>Producto</th><th>Categoría</th><th className="num">Costo</th><th className="num">Precio</th><th className="num">Stock</th></tr></thead>
        <tbody>{items.map((p) => (
          <tr key={p.id}><td>{p.sku}</td><td>{p.name}{!p.active && <> <span className="badge">inactivo</span></>}</td><td>{p.category ?? "—"}</td>
            <td className="num">{money(p.costCents)}</td><td className="num">{money(p.priceCents)}</td>
            <td className={"num " + (p.qty <= 0 ? "out" : p.qty <= p.reorderPoint ? "low" : "")}>{p.qty} {p.unit}</td></tr>
        ))}</tbody>
      </table></div>
    </>
  );
}
