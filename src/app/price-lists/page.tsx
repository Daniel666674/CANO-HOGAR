import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { InventoryError } from "@/lib/errors";
import { listPriceLists, saveList } from "@/lib/price-lists";
import { pctText } from "@/lib/price-rule";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function createList(formData: FormData) {
  "use server";
  await requireAdmin();
  let id = 0;
  try {
    id = await saveList({ name: String(formData.get("name") ?? ""), adjustPct: -Math.abs(Number(String(formData.get("discount") ?? "0").replace(",", "."))) * (formData.get("kind") === "up" ? -1 : 1), notes: String(formData.get("notes") ?? "") });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/price-lists", "error", e.message)); throw e; }
  redirect(msg(`/price-lists/${id}`, "ok", "Lista creada. Ahora asígnala a los clientes (en la ficha de cada cliente) y, si quieres, pon precios especiales a algunos productos."));
}

export default async function PriceLists({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const lists = await listPriceLists();
  return (
    <>
      <PageHead title="Listas de precios" sub="Cada cliente compra a su precio: «Distribuidor» con un % menos, «Mayorista» con otro, y precios especiales por producto. Los pedidos, la tienda en línea y Sofía usan automáticamente el precio de cada cliente.">
        <Link className="btn ghost" href="/pricing">Precios y márgenes</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="grid2">
        <div className="card flush">
          <div className="card-head"><h2>Listas</h2></div>
          {lists.length === 0 ? <Empty title="Aún no hay listas">Todos los clientes compran al precio de lista del producto.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Lista</th><th>Ajuste</th><th className="num">Clientes</th><th className="num">Precios especiales</th></tr></thead>
              <tbody>{lists.map((l) => (
                <tr key={l.id}>
                  <td><Link className="row" href={`/price-lists/${l.id}`}>{l.name}</Link>{!l.active && <span className="pill">inactiva</span>}{l.notes && <div className="muted small">{l.notes}</div>}</td>
                  <td>{pctText(l.adjustPct)}</td>
                  <td className="num">{l.customers}</td>
                  <td className="num">{l.fixed}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
        <div className="card">
          <h2>Nueva lista</h2>
          <form action={createList} className="fields">
            <label>Nombre<input name="name" required maxLength={60} placeholder="Distribuidor" /></label>
            <label>Tipo<select name="kind" defaultValue="down"><option value="down">Descuento sobre el precio de lista</option><option value="up">Recargo sobre el precio de lista</option></select></label>
            <label>Porcentaje<input name="discount" inputMode="decimal" required defaultValue="10" placeholder="10" /></label>
            <label>Notas<input name="notes" placeholder="Para clientes que compran más de $5 millones al mes" /></label>
            <button>Crear lista</button>
          </form>
          <p className="small muted">Los precios se redondean a los 100 pesos más cercanos. Un precio especial de un producto manda sobre el porcentaje.</p>
        </div>
      </div>
    </>
  );
}
