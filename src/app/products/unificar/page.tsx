import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { mergeProducts, suggestions } from "@/lib/merge-products";
import { InventoryError } from "@/lib/errors";
import { fmtQty, money } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function unify(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const back = `/products/unificar${formData.get("all") === "1" ? "?all=1" : ""}`;
  const targetId = Number(formData.get("target"));
  const sourceIds = formData.getAll("member").map(Number).filter((id) => id !== targetId);
  let r;
  try { r = await mergeProducts({ targetId, sourceIds, name: String(formData.get("name") ?? ""), userId: me.id }); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", `Listo: «${r.name}» ahora reúne ${r.merged + 1} productos (${fmtQty(r.qty)} en stock, costo ${money(r.costCents)}). Los códigos viejos siguen funcionando.`));
}

export default async function UnifyPage({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const all = one(sp.all) === "1";
  const groups = await suggestions({ fabrics: !all });
  return (
    <>
      <PageHead title="Unificar productos" sub="Une en un solo producto las telas creadas por color: el stock se suma y todo el historial pasa al que se queda.">
        <Link className="btn ghost" href={all ? "/products/unificar" : "/products/unificar?all=1"}>{all ? "Ver solo telas" : "Ver todos los productos"}</Link>
        <Link className="btn ghost" href="/products">← Productos</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="card">
        <p className="muted small">
          Para cada grupo: marca cuál producto <b>se queda</b> (conserva su código), deja marcados los que se unen y revisa el nombre general.
          Al unificar se suman las existencias, el costo queda como promedio ponderado, y pedidos, cotizaciones, contenedores, órdenes de compra,
          devoluciones, precios y ubicaciones pasan al producto que se queda. Los demás quedan inactivos; si alguien escanea su código o SKU viejo,
          la app abre el producto unificado. No se puede deshacer, así que revisa antes de confirmar.
        </p>
      </div>
      {groups.length === 0 && <Empty title={all ? "No encontramos productos que solo cambien por color." : "No hay telas repetidas por color."}>{!all && " Prueba «Ver todos los productos»."}</Empty>}
      {groups.map((g) => (
        <form action={unify} className="card" key={g.key}>
          <input type="hidden" name="all" value={all ? "1" : "0"} />
          <h2>{g.name} <span className="muted small">· {g.members.length} productos · {fmtQty(g.qty)} {unitShort(g.unit)}</span></h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Se queda</th><th>Unir</th><th>Producto</th><th>SKU</th><th className="num">Stock</th><th className="num">Costo</th><th className="num">Precio</th></tr></thead>
              <tbody>{g.members.map((m, i) => (
                <tr key={m.id}>
                  <td><input type="radio" name="target" value={m.id} defaultChecked={i === 0} required aria-label={`Se queda ${m.name}`} /></td>
                  <td><input type="checkbox" name="member" value={m.id} defaultChecked aria-label={`Unir ${m.name}`} /></td>
                  <td><Link href={`/products/${m.id}`}>{m.name}</Link></td>
                  <td>{m.sku}</td>
                  <td className="num">{fmtQty(m.qty)}</td>
                  <td className="num">{money(m.costCents)}</td>
                  <td className="num">{money(m.priceCents)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="fields" style={{ gridTemplateColumns: "1fr auto", alignItems: "end" }}>
            <label>Nombre general<input name="name" defaultValue={g.name} required maxLength={120} /></label>
            <div><button>Unificar</button></div>
          </div>
        </form>
      ))}
    </>
  );
}
