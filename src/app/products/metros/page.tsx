import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, requireWarehouse, isWarehouse } from "@/lib/session";
import { rollProducts, saveRollMeters, type RollChange } from "@/lib/roll-meters";
import { fmtQty } from "@/lib/format";
import { metersText, rollMeters, unitShort } from "@/lib/units";
import { one, msg, type SP } from "@/lib/params";
import { parseAmount } from "@/lib/csv";
import { InventoryError } from "@/lib/inventory";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const num = (v: FormDataEntryValue | null) => {
  const t = String(v ?? "").trim().replace(/\s*(m|mts?|metros?)$/i, "");
  return t ? parseAmount(t) : null; // "1.000" = mil, "72,5" = setenta y dos y medio
};

async function save(formData: FormData) {
  "use server";
  const me = await requireWarehouse();
  const ids = formData.getAll("id").map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 2000);
  const changes: RollChange[] = [];
  for (const id of ids) {
    const m = num(formData.get(`m_${id}`));
    if (Number.isNaN(m) || (m != null && (m <= 0 || m > 100000))) redirect(msg("/products/metros", "error", "Revisa los metros: deben ser un número mayor que 0"));
    const mode = formData.get(`mode_${id}`) === "promedio" ? "promedio" : "fijo";
    const t = mode === "promedio" ? num(formData.get(`t_${id}`)) : null;
    if (Number.isNaN(t) || (t != null && t <= 0)) redirect(msg("/products/metros", "error", "Revisa los metros totales: deben ser un número mayor que 0"));
    changes.push({ id, mode, metersPerRoll: m, totalMeters: t, toRoll: formData.get(`r_${id}`) === "1" });
  }
  let n = 0;
  try { n = await saveRollMeters(changes, me.id); }
  catch (e) { if (e instanceof InventoryError) redirect(msg("/products/metros", "error", e.message)); throw e; }
  redirect(msg("/products/metros", "ok", n ? `Listo: ${n === 1 ? "1 producto actualizado" : `${n} productos actualizados`}` : "No había cambios"));
}

export default async function RollMetersPage({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  if (!isWarehouse(me)) redirect("/products");
  const sp = await searchParams;
  const rows = await rollProducts();
  const rolls = rows.filter((r) => !r.looksLikeRoll);
  const rollCount = rolls.reduce((s, r) => s + r.qty, 0);
  const meters = rolls.reduce((s, r) => s + (rollMeters(r.qty, r.unit, r.metersPerRoll) ?? 0), 0);
  const missing = rolls.filter((r) => !r.metersPerRoll).length;
  const approx = rolls.some((r) => r.metersAvg && r.metersPerRoll);

  return (
    <>
      <PageHead title="Metros por rollo" sub="Elige cómo se mide cada tela. «Fija»: todos los rollos miden igual, escribe los metros de un rollo. «Promedio»: los rollos varían, escribe los metros totales que hay hoy y la app saca el promedio; cada entrada con sus metros lo actualiza sola.">
        <Link className="btn ghost" href="/products">← Productos</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="stats">
        <div className="stat"><span>Rollos en bodega</span><b>{fmtQty(rollCount)}</b><small>{rolls.length === 1 ? "1 producto en rollos" : `${rolls.length} productos en rollos`}</small></div>
        <div className={"stat" + (missing ? " warn" : "")}><span>Metros en bodega</span><b>{approx ? "≈ " : ""}{fmtQty(Math.round(meters))} m</b><small>{missing ? `Faltan ${missing === 1 ? "1 producto" : `${missing} productos`} por completar` : "Todos completos"}</small></div>
      </div>

      {rows.length === 0 ? <Empty title="No hay productos en rollos">Cambia la unidad de un producto a «Rollo» para verlo aquí.</Empty> : (
        <form action={save} className="card flush">
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Stock</th><th>Medida</th><th className="num">Metros por rollo</th><th className="num">Metros totales hoy<div className="muted small" style={{ fontWeight: 400 }}>solo «Promedio»</div></th><th className="num">Metros en bodega</th></tr></thead>
            <tbody>{rows.map((r) => {
              const value = r.metersPerRoll ?? r.suggested ?? "";
              return (
                <tr key={r.id}>
                  <td>
                    <input type="hidden" name="id" value={r.id} />
                    <Link className="row" href={`/products/${r.id}`}>{r.name}</Link>
                    <div className="muted small">{r.sku}{r.category ? ` · ${r.category}` : ""}</div>
                    {r.looksLikeRoll && <label className="small" style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}><input type="checkbox" name={`r_${r.id}`} value="1" /> Está en «{unitShort(r.unit)}»: cambiar la unidad a Rollo (la cantidad no cambia)</label>}
                    {!r.metersPerRoll && r.suggested ? <div className="small" style={{ color: "var(--warn, #b26b00)" }}>Sugerido por el nombre: {fmtQty(r.suggested)} m. Revísalo y guarda.</div> : null}
                  </td>
                  <td className="num">{fmtQty(r.qty)} {unitShort(r.unit)}</td>
                  <td><select name={`mode_${r.id}`} defaultValue={r.metersAvg ? "promedio" : "fijo"} aria-label={`Medida de ${r.name}`}>
                    <option value="fijo">Fija</option><option value="promedio">Promedio</option>
                  </select></td>
                  <td className="num"><input name={`m_${r.id}`} defaultValue={value} inputMode="decimal" placeholder="Ej. 100" style={{ width: 100, textAlign: "right" }} aria-label={`Metros por rollo de ${r.name}`} />
                    {r.metersAvg && r.metersPerRoll ? <div className="muted small">promedio</div> : null}</td>
                  <td className="num"><input name={`t_${r.id}`} inputMode="decimal" placeholder={r.metersAvg ? "Ej. 61.000" : "—"} style={{ width: 110, textAlign: "right" }} aria-label={`Metros totales hoy de ${r.name}`} /></td>
                  <td className="num">{r.looksLikeRoll ? <span className="muted">—</span> : metersText(r.qty, r.unit, r.metersPerRoll, r.metersAvg) || <span className="muted">Sin metros</span>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <div style={{ padding: 16, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <button>Guardar metros</button>
            <span className="muted small">Si dejas los metros por rollo vacíos, ese producto queda sin metros. En «Promedio», los metros totales mandan: el promedio queda en total ÷ rollos en bodega. Las cantidades en rollos no cambian.</span>
          </div>
        </form>
      )}
    </>
  );
}
