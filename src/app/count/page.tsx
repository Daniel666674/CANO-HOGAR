import { requireUser } from "@/lib/session";
import { allowsDecimals, unitShort } from "@/lib/units";
import { fmtQty } from "@/lib/format";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { InventoryError, applyCount, listLocations, listStock } from "@/lib/inventory";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { ScanToRow } from "@/components/ScanToRow";

export const dynamic = "force-dynamic";

async function submitCount(formData: FormData) {
  "use server";
  const me = await requireUser();
  const locationId = Number(formData.get("locationId"));
  const counts = [...formData.entries()]
    .filter(([k, v]) => k.startsWith("c_") && String(v).trim() !== "")
    .map(([k, v]) => ({ productId: Number(k.slice(2)), counted: Number(String(v).replace(",", ".")) }));
  const back = `/count?loc=${locationId}`;
  if (counts.some((c) => !Number.isFinite(c.counted) || c.counted < 0)) redirect(msg(back, "error", "Las cantidades contadas deben ser números, 0 o más."));
  const byId = new Map((await listStock(locationId)).map((p) => [p.id, p]));
  const whole = counts.find((c) => !Number.isInteger(c.counted) && !allowsDecimals(byId.get(c.productId)?.unit ?? "und"));
  if (whole) redirect(msg(back, "error", `«${byId.get(whole.productId)?.name}» se cuenta en números enteros.`));
  let r: Awaited<ReturnType<typeof applyCount>>;
  try { r = await applyCount(locationId, counts, me.id); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", r.adjusted === 0 ? "Conteo guardado: no hubo diferencias." : `Conteo aplicado: ${r.adjusted} productos ajustados (diferencia total ${fmtQty(r.units)}).`));
}

export default async function CountPage({ searchParams }: { searchParams: SP }) {
  await requireUser();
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
        {locations.length > 1 && <label>Bodega<select name="loc" defaultValue={locationId}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
        <label>Categoría<select name="cat" defaultValue={cat ?? ""}><option value="">Todas</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
        <button className="ghost">Filtrar</button>
      </form>
      <div className="card flush">
        {shown.length === 0 ? <Empty title="No hay productos para contar" /> : (
          <form action={submitCount}>
            <input type="hidden" name="locationId" value={locationId} />
            <div style={{ padding: "12px 16px 0" }}>
              <ScanToRow hint="Escanea cada rollo o paquete: suma 1 a su conteo" rows={shown.map((p) => ({ codes: [p.barcode ?? "", p.sku], input: `c_${p.id}`, label: p.name, whole: !allowsDecimals(p.unit) }))} />
            </div>
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th>Categoría</th><th className="num">En sistema</th><th className="num" style={{ width: 150 }}>Contado</th></tr></thead>
              <tbody>{shown.map((p) => (
                <tr key={p.id}>
                  <td><b>{p.name}</b><div className="muted small">{p.sku}</div></td><td>{p.category ?? "—"}</td>
                  <td className="num">{fmtQty(p.qty)} {unitShort(p.unit)}</td>
                  <td className="num"><input name={`c_${p.id}`} type="number" min="0" step={allowsDecimals(p.unit) ? "any" : "1"} inputMode="decimal" placeholder="—" style={{ maxWidth: 110, textAlign: "right" }} aria-label={`Contado de ${p.name}`} /></td>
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
