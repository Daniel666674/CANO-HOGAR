import { currentUser, requireUser, requireWarehouse, seesFinance } from "@/lib/session";
import Link from "next/link";
import { eq, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { products } from "@/db/schema";
import { listStock, valuation } from "@/lib/inventory";
import { int, money, fmtQty } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function renameCategory(formData: FormData) {
  "use server";
  const me = await requireWarehouse();
  const from = String(formData.get("from") ?? ""), to = String(formData.get("to") ?? "").trim();
  if (!to) redirect(msg("/categories", "error", "Escribe el nuevo nombre"));
  // Renaming onto an existing name merges both categories.
  const where = from === "" ? isNull(products.category) : eq(products.category, from);
  await db.update(products).set({ category: to }).where(where);
  redirect(msg("/categories", "ok", `Categoría «${from || "Sin categoría"}» ahora es «${to}»`));
}

export default async function Categories({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const fin = seesFinance(await currentUser());
  const val = valuation(await listStock());
  const max = Math.max(1, ...val.map((v) => v.cost));
  return (
    <>
      <PageHead title="Categorías" sub="Se crean al escribirlas en un producto. Aquí puedes ver cuánto hay en cada una, renombrarla o fusionarla con otra." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {val.length === 0 ? <div className="card"><Empty title="Aún no hay categorías" /></div> : (
        <div className="card flush"><div className="table-wrap"><table>
          <thead><tr><th>Categoría</th><th className="num">Productos</th><th className="num">Cantidad</th>{fin && <><th>Valor a costo</th><th className="num hide-sm">Valor de venta</th></>}<th /></tr></thead>
          <tbody>{val.map((v) => (
            <tr key={v.category}>
              <td><Link className="row" href={`/products?cat=${encodeURIComponent(v.category)}`}>{v.category}</Link></td>
              <td className="num">{v.products}</td><td className="num">{fmtQty(v.units)}</td>
              {fin && <><td style={{ minWidth: 170 }}><div className="small">{money(v.cost)}</div><div className="bar"><i style={{ width: `${(v.cost / max) * 100}%` }} /></div></td>
              <td className="num hide-sm">{money(v.retail)}</td></>}
              <td>
                <details className="edit" style={{ padding: "0 10px" }}><summary style={{ padding: "5px 0", fontSize: 13 }}>Renombrar</summary>
                  <form action={renameCategory} style={{ display: "flex", gap: 6, paddingBottom: 8 }}>
                    <input type="hidden" name="from" value={v.category === "Sin categoría" ? "" : v.category} />
                    <input name="to" placeholder="Nuevo nombre" required style={{ minWidth: 150 }} /><button className="sm">Guardar</button>
                  </form>
                </details>
              </td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}
    </>
  );
}
