import { requireUser, requireAdmin, seesFinance } from "@/lib/session";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { products } from "@/db/schema";
import { listStock } from "@/lib/inventory";
import { money } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function bulkPrice(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const cat = String(formData.get("cat") ?? ""), pct = Number(formData.get("pct"));
  if (formData.get("confirm") !== "on") redirect(msg("/pricing", "error", "Marca la casilla para confirmar el cambio de precios."));
  if (!Number.isFinite(pct) || pct === 0 || pct < -50 || pct > 200) redirect(msg("/pricing", "error", "Escribe un porcentaje entre −50 y 200 (distinto de 0)."));
  const rows = (await listStock()).filter((p) => p.active && (cat === "__all" || (cat === "" ? !p.category : p.category === cat)));
  // New price = old price + pct, rounded to the nearest 100 pesos.
  for (const p of rows) {
    const next = Math.round((p.priceCents * (1 + pct / 100)) / 10000) * 10000;
    await db.update(products).set({ priceCents: Math.max(next, 0) }).where(eq(products.id, p.id));
  }
  redirect(msg("/pricing", "ok", `Precios actualizados en ${rows.length} productos (${pct > 0 ? "+" : ""}${pct}%).`));
}

export default async function Pricing({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const all = (await listStock()).filter((p) => p.active);
  const cats = [...new Set(all.map((p) => p.category).filter(Boolean))].sort() as string[];
  const withM = all.map((p) => ({ ...p, margin: p.priceCents > 0 ? (p.priceCents - p.costCents) / p.priceCents : null })).sort((a, b) => (a.margin ?? -1) - (b.margin ?? -1));
  const low = withM.filter((p) => p.margin == null || p.margin < 0.25).length;
  const avg = withM.filter((p) => p.margin != null);
  const avgMargin = avg.length ? avg.reduce((s, p) => s + (p.margin ?? 0), 0) / avg.length : 0;

  return (
    <>
      <PageHead title="Precios y márgenes" sub="Revisa qué tanto ganas por producto y ajusta precios por categoría." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="stats">
        <div className="stat"><span>Margen promedio</span><b>{Math.round(avgMargin * 100)}%</b></div>
        <div className={"stat" + (low ? " warn" : " good")}><span>Margen menor a 25%</span><b>{low}</b><small>productos a revisar</small></div>
      </div>
      <div className="card">
        <h2>Ajuste masivo de precios</h2>
        <form action={bulkPrice} className="fields">
          <label>Categoría<select name="cat"><option value="__all">Todos los productos</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label>Cambio (%)<input name="pct" type="number" step="0.1" min="-50" max="200" placeholder="Ej. 8 para subir 8%" required /></label>
          <label style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><input type="checkbox" name="confirm" style={{ width: 18, minHeight: 18 }} />Confirmo cambiar los precios</label>
          <button>Aplicar</button>
        </form>
        <p className="muted small" style={{ marginBottom: 0 }}>Los precios nuevos se redondean a los 100 pesos más cercanos. Las ventas ya registradas conservan el precio con el que se hicieron.</p>
      </div>
      <div className="card flush">
        {withM.length === 0 ? <Empty title="Sin productos" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Costo</th><th className="num">Precio</th><th className="num">Ganancia</th><th className="num">Margen</th></tr></thead>
            <tbody>{withM.map((p) => (
              <tr key={p.id}><td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.category ?? "Sin categoría"}</div></td>
                <td className="num">{money(p.costCents)}</td><td className="num">{money(p.priceCents)}</td><td className="num">{money(p.priceCents - p.costCents)}</td>
                <td className="num">{p.margin == null ? <span className="pill low">Sin precio</span> : <span className={"pill " + (p.margin < 0.25 ? "low" : "ok")}>{Math.round(p.margin * 100)}%</span>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
