import { listStock } from "@/lib/inventory";
import { money } from "@/lib/format";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const items = (await listStock()).filter((p) => p.active);
  const value = items.reduce((s, p) => s + p.qty * p.costCents, 0);
  const alerts = items.filter((p) => p.qty <= p.reorderPoint);
  return (
    <>
      <h1>Resumen</h1>
      <div className="stats">
        <div className="card stat"><b>{items.length}</b><span>Productos activos</span></div>
        <div className="card stat"><b>{items.reduce((s, p) => s + p.qty, 0)}</b><span>Unidades en stock</span></div>
        <div className="card stat"><b>{money(value)}</b><span>Valor del inventario (costo)</span></div>
        <div className="card stat"><b className={alerts.length ? "low" : ""}>{alerts.length}</b><span>Por reponer</span></div>
      </div>
      <div className="card">
        <h2 style={{ marginTop: 0, fontSize: 17 }}>Productos por reponer</h2>
        {alerts.length === 0 ? <p>Todo en orden.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>SKU</th><th>Producto</th><th className="num">Stock</th><th className="num">Mínimo</th></tr></thead>
            <tbody>{alerts.map((p) => (
              <tr key={p.id}><td>{p.sku}</td><td>{p.name}</td>
                <td className={"num " + (p.qty <= 0 ? "out" : "low")}>{p.qty}</td><td className="num">{p.reorderPoint}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        <p><Link href="/movements">Registrar movimiento →</Link></p>
      </div>
    </>
  );
}
