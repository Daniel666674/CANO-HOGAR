import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { customers, priceLists } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { InventoryError } from "@/lib/errors";
import { parseAmount } from "@/lib/csv";
import { money } from "@/lib/format";
import { deleteList, listProductsForPricing, priceRule, saveList, setFixedPrices } from "@/lib/price-lists";
import { pctText, unitPrice } from "@/lib/price-rule";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function updateList(formData: FormData) {
  "use server";
  await requireAdmin();
  const id = Number(formData.get("id"));
  const v = Math.abs(Number(String(formData.get("pct") ?? "0").replace(",", ".")));
  try {
    await saveList({ id, name: String(formData.get("name") ?? ""), adjustPct: formData.get("kind") === "up" ? v : -v, notes: String(formData.get("notes") ?? ""), active: formData.get("active") === "on" });
  } catch (e) { if (e instanceof InventoryError) redirect(msg(`/price-lists/${id}`, "error", e.message)); throw e; }
  redirect(msg(`/price-lists/${id}`, "ok", "Lista guardada."));
}

async function saveFixed(formData: FormData) {
  "use server";
  await requireAdmin();
  const id = Number(formData.get("id"));
  const back = String(formData.get("back") ?? "");
  const rows: { productId: number; priceCents: number | null }[] = [];
  for (const [k, v] of formData.entries()) {
    if (!k.startsWith("fx_")) continue;
    const pid = Number(k.slice(3));
    const raw = String(v).trim();
    const was = String(formData.get("was_" + pid) ?? "");
    if (raw === was) continue; // unchanged
    if (!raw) { rows.push({ productId: pid, priceCents: null }); continue; }
    const n = parseAmount(raw);
    if (!Number.isFinite(n) || n < 0) redirect(msg(`/price-lists/${id}${back}`, "error", "Revisa los precios: hay uno que no es un número."));
    rows.push({ productId: pid, priceCents: Math.round(n * 100) });
  }
  let n = 0;
  try { n = await setFixedPrices(id, rows); } catch (e) { if (e instanceof InventoryError) redirect(msg(`/price-lists/${id}${back}`, "error", e.message)); throw e; }
  redirect(msg(`/price-lists/${id}${back}`, "ok", n ? `${n} precio${n === 1 ? "" : "s"} especial${n === 1 ? "" : "es"} actualizado${n === 1 ? "" : "s"}.` : "No había cambios."));
}

async function removeList(formData: FormData) {
  "use server";
  await requireAdmin();
  if (formData.get("confirm") !== "on") redirect(msg(`/price-lists/${formData.get("id")}`, "error", "Marca la casilla para confirmar."));
  await deleteList(Number(formData.get("id")));
  redirect(msg("/price-lists", "ok", "Lista eliminada. Sus clientes vuelven al precio de lista."));
}

export default async function PriceListPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireAdmin();
  const id = Number((await params).id);
  const sp = await searchParams;
  const [l] = Number.isInteger(id) ? await db.select().from(priceLists).where(eq(priceLists.id, id)) : [];
  if (!l) notFound();
  const q = (one(sp.q) ?? "").trim().toLowerCase();
  const only = one(sp.solo) === "1";
  const [rule, prods, custs] = await Promise.all([
    priceRule(l.id).then((r) => r ?? { id: l.id, name: l.name, adjustPct: l.adjustPct, items: {} }),
    listProductsForPricing(),
    db.select({ id: customers.id, name: customers.name, city: customers.city }).from(customers).where(and(eq(customers.priceListId, l.id), eq(customers.active, true))).orderBy(asc(customers.name)),
  ]);
  // Inactive lists still show their own fixed prices.
  const items = rule.items;
  const shown = prods.filter((p) => (!only || items[p.id] != null) && (!q || `${p.name} ${p.sku} ${p.category ?? ""}`.toLowerCase().includes(q))).slice(0, 200);
  const back = `?${new URLSearchParams({ ...(q ? { q } : {}), ...(only ? { solo: "1" } : {}) }).toString()}`;
  const below = prods.filter((p) => p.costCents > 0 && unitPrice({ adjustPct: l.adjustPct, items }, p) < p.costCents).length;

  return (
    <>
      <PageHead title={`Lista ${l.name}`} sub={`${pctText(l.adjustPct)} · ${Object.keys(items).length} precios especiales · ${custs.length} cliente${custs.length === 1 ? "" : "s"}`}>
        <Link className="btn ghost" href="/price-lists">← Listas</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {below > 0 && <div className="flash error">Con esta lista, {below} producto{below === 1 ? " queda" : "s quedan"} por debajo del costo. Revísalos abajo (en rojo).</div>}
      <div className="grid2">
        <div className="card">
          <h2>Datos de la lista</h2>
          <form action={updateList} className="fields">
            <input type="hidden" name="id" value={l.id} />
            <label>Nombre<input name="name" required defaultValue={l.name} maxLength={60} /></label>
            <label>Tipo<select name="kind" defaultValue={l.adjustPct > 0 ? "up" : "down"}><option value="down">Descuento</option><option value="up">Recargo</option></select></label>
            <label>Porcentaje<input name="pct" inputMode="decimal" defaultValue={Math.abs(l.adjustPct)} /></label>
            <label>Notas<input name="notes" defaultValue={l.notes ?? ""} /></label>
            <label className="check"><input type="checkbox" name="active" defaultChecked={l.active} /> Activa (si la desactivas, sus clientes compran a precio de lista)</label>
            <button>Guardar</button>
          </form>
        </div>
        <div className="card">
          <h2>Clientes con esta lista</h2>
          {custs.length === 0 ? <p className="muted small">Ninguno todavía. Asígnala en la ficha del cliente → Editar → Lista de precios.</p> : (
            <ul className="plain">{custs.map((c) => <li key={c.id}><Link href={`/customers/${c.id}`}>{c.name}</Link>{c.city ? <span className="muted small"> · {c.city}</span> : null}</li>)}</ul>
          )}
          <details className="danger-zone">
            <summary className="small">Eliminar lista</summary>
            <form action={removeList} className="fields">
              <input type="hidden" name="id" value={l.id} />
              <label className="check"><input type="checkbox" name="confirm" /> Sí, eliminarla (sus clientes vuelven al precio de lista)</label>
              <button className="danger">Eliminar</button>
            </form>
          </details>
        </div>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Precios por producto</h2><span className="muted small">Deja vacío para usar el porcentaje de la lista</span></div>
        <form className="filters pad" action={`/price-lists/${l.id}`}>
          <label className="grow">Buscar<input type="search" name="q" defaultValue={q} placeholder="Producto, SKU o categoría" /></label>
          <label className="check"><input type="checkbox" name="solo" value="1" defaultChecked={only} /> Solo con precio especial</label>
          <button>Filtrar</button>
        </form>
        <form action={saveFixed}>
          <input type="hidden" name="id" value={l.id} />
          <input type="hidden" name="back" value={back === "?" ? "" : back} />
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Precio de lista</th><th className="num hide-sm">Costo</th><th className="num">Precio en esta lista</th><th className="num hide-sm">Margen</th><th>Precio especial</th></tr></thead>
            <tbody>{shown.map((p) => {
              const fixed = items[p.id];
              const price = unitPrice({ adjustPct: l.adjustPct, items }, p);
              const margin = price > 0 && p.costCents > 0 ? Math.round(((price - p.costCents) / price) * 100) : null;
              const loss = p.costCents > 0 && price < p.costCents;
              return (
                <tr key={p.id} className={loss ? "row-bad" : undefined}>
                  <td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}{p.category ? ` · ${p.category}` : ""}</div></td>
                  <td className="num">{money(p.priceCents)}</td>
                  <td className="num hide-sm muted">{p.costCents ? money(p.costCents) : "—"}</td>
                  <td className="num"><b className={loss ? "qty-out" : undefined}>{money(price)}</b>{fixed != null && <div className="muted small">especial</div>}</td>
                  <td className={"num hide-sm" + (margin != null && margin < 15 ? " qty-out" : "")}>{margin == null ? "—" : `${margin}%`}</td>
                  <td>
                    <input type="hidden" name={"was_" + p.id} value={fixed != null ? String(fixed / 100) : ""} />
                    <input name={"fx_" + p.id} inputMode="decimal" defaultValue={fixed != null ? String(fixed / 100) : ""} placeholder={String(price / 100)} aria-label={`Precio especial de ${p.name}`} style={{ maxWidth: 130 }} />
                  </td>
                </tr>
              );
            })}</tbody>
          </table></div>
          {shown.length === 200 && <p className="small muted pad">Se muestran los primeros 200 productos: busca para encontrar otros.</p>}
          <div className="pad"><button>Guardar precios especiales</button></div>
        </form>
      </div>
    </>
  );
}
