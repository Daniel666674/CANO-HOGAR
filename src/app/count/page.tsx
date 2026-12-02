import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { applyCount, listLocations, listStock } from "@/lib/inventory";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function submitCount(formData: FormData) {
  "use server";
  const locationId = Number(formData.get("locationId"));
  const counts = [...formData.entries()]
    .filter(([k, v]) => k.startsWith("c_") && String(v).trim() !== "")
    .map(([k, v]) => ({ productId: Number(k.slice(2)), counted: Number(v) }));
  const bad = counts.some((c) => !Number.isInteger(c.counted) || c.counted < 0);
  if (bad) redirect(msg(`/count?loc=${locationId}`, "error", "Las cantidades contadas deben ser números enteros, 0 o más."));
  const r = await applyCount(locationId, counts);
  revalidatePath("/", "layout");
  redirect(msg(`/count?loc=${locationId}`, "ok", r.adjusted === 0 ? "Conteo guardado: no hubo diferencias." : `Conteo aplicado: ${r.adjusted} productos ajustados (${r.units} unidades de diferencia).`));
}

export default async function CountPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const locations = await listLocations();
  const locationId = numParam(sp.loc) ?? locations[0]?.id;
  const rows = (await listStock(locationId)).filter((p) => p.active);
  const cat = one(sp.cat);
  const cats = [...new Set(rows.map((p) => p.category ?? "Sin categoría"))].sort();
  const shown = cat ? rows.filter((p) => (p.category ?? "Sin categoría") === cat) : rows;

  return (
    <>
      <PageHead title="Conteo físico" sub="Cuenta lo que hay en la estantería. Solo se ajustan los productos cuya cantidad escribas y difiera del sistema." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <form className="filters" action="/count">
        {locations.length > 1 && <label>Sede<select name="loc" defaultValue={locationId}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
        <label>Categoría<select name="cat" defaultValue={cat ?? ""}><option value="">Todas</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
        <button className="ghost">Filtrar</button>
      </form>
      <div className="card flush">
        {shown.length === 0 ? <Empty title="No hay productos para contar" /> : (
          <form action={submitCount}>
            <input type="hidden" name="locationId" value={locationId} />
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th>Categoría</th><th className="num">En sistema</th><th className="num" style={{ width: 150 }}>Contado</th></tr></thead>
              <tbody>{shown.map((p) => (
                <tr key={p.id}>
                  <td><b>{p.name}</b><div className="muted small">{p.sku}</div></td><td>{p.category ?? "—"}</td>
                  <td className="num">{p.qty}</td>
                  <td className="num"><input name={`c_${p.id}`} type="number" min="0" step="1" inputMode="numeric" placeholder="—" style={{ maxWidth: 110, textAlign: "right" }} aria-label={`Contado de ${p.name}`} /></td>
                </tr>
              ))}</tbody>
            </table></div>
            <div className="pager"><span className="muted small">Deja en blanco lo que no contaste.</span><button>Aplicar conteo</button></div>
          </form>
        )}
      </div>
    </>
  );
}
