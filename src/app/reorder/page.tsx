import { unitShort } from "@/lib/units";
import Link from "next/link";
import { listStock, stockStatus, suggestOrder as suggest } from "@/lib/inventory";
import { int, money, fmtQty } from "@/lib/format";
import { PageHead, Empty } from "@/components/ui";
import { currentUser, seesFinance, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Reorder() {
  await requireUser();
  const fin = seesFinance(await currentUser());
  const low = (await listStock()).filter((p) => p.active && stockStatus(p) !== "ok");
  const groups = new Map<string, typeof low>();
  for (const p of low) groups.set(p.supplierName ?? "Sin proveedor", [...(groups.get(p.supplierName ?? "Sin proveedor") ?? []), p]);
  const total = low.reduce((s, p) => s + suggest(p) * p.costCents, 0);

  return (
    <>
      <PageHead title="Por reponer" sub="Productos en o por debajo de su mínimo, agrupados por proveedor, con la cantidad sugerida a pedir.">
        {fin && <a className="btn ghost" href="/api/export/reorder">Exportar</a>}
      </PageHead>
      <div className="stats">
        <div className="stat"><span>Productos por reponer</span><b>{low.length}</b></div>
        {fin && <div className="stat"><span>Inversión estimada</span><b>{money(total)}</b><small>a costo actual</small></div>}
        <div className="stat"><span>Proveedores</span><b>{[...groups.keys()].filter((k) => k !== "Sin proveedor").length}</b></div>
      </div>
      {low.length === 0 && <div className="card"><Empty title="Nada por reponer">Todos los productos están sobre su mínimo.</Empty></div>}
      {[...groups.entries()].map(([name, items]) => {
        const text = `Pedido para ${name}:\n` + items.map((p) => `- ${fmtQty(suggest(p))} ${unitShort(p.unit)} · ${p.name} (${p.sku})`).join("\n");
        return (
          <div className="card flush" key={name}>
            <div className="card-head"><h2>{name}</h2><span className="muted small">{items.length} productos{fin && <> · {money(items.reduce((s, p) => s + suggest(p) * p.costCents, 0))}</>}</span></div>
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Stock</th><th className="num">Mínimo</th><th className="num">Pedir</th>{fin && <><th className="num hide-sm">Costo</th><th className="num hide-sm">Subtotal</th></>}</tr></thead>
              <tbody>{items.map((p) => (
                <tr key={p.id}><td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}</div></td>
                  <td className="num">{fmtQty(p.qty)}</td><td className="num">{fmtQty(p.reorderPoint)}</td><td className="num"><b>{fmtQty(suggest(p))}</b></td>
                  {fin && <><td className="num hide-sm">{money(p.costCents)}</td><td className="num hide-sm">{money(suggest(p) * p.costCents)}</td></>}</tr>
              ))}</tbody>
            </table></div>
            <div style={{ padding: "12px 18px", borderTop: "1px solid var(--line)" }}>
              <label>Texto del pedido (cópialo y pégalo en WhatsApp o correo)<textarea readOnly defaultValue={text} style={{ minHeight: 70 }} /></label>
            </div>
          </div>
        );
      })}
    </>
  );
}
