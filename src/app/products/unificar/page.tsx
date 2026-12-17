import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { history, productsByCodes, separate, suggestions, undoable, undoMerge, unifyAsNew } from "@/lib/merge-products";
import { listLocations } from "@/lib/inventory";
import { InventoryError } from "@/lib/errors";
import { getAllSettings, saveSettings } from "@/lib/settings";
import { parseAmount } from "@/lib/csv";
import { dateTime, fmtQty, money } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const back = (f: FormData) => {
  const q = new URLSearchParams();
  if (f.get("all") === "1") q.set("all", "1");
  if (f.get("q")) q.set("q", String(f.get("q")));
  return `/products/unificar${q.size ? `?${q}` : ""}`;
};
const go = (path: string, kind: "ok" | "error", text: string) => redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(text)}`);
const pesos = (v: FormDataEntryValue | null) => { const n = parseAmount(String(v ?? "")); return Number.isFinite(n) && n >= 0 && String(v ?? "").trim() ? Math.round(n * 100) : null; };

/** Unifies every checked group (each one on its own: one that fails does not stop the others). */
async function unifyGroups(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const n = Math.min(200, Number(formData.get("n")) || 0);
  const done: string[] = [], bad: string[] = [];
  for (let i = 0; i < n; i++) {
    if (formData.get(`g${i}_on`) !== "1") continue;
    const name = String(formData.get(`g${i}_name`) ?? "");
    const ids = formData.getAll(`g${i}_m`).map(Number).filter(Boolean);
    const extra = String(formData.get(`g${i}_extra`) ?? "");
    if (extra.trim()) {
      const r = await productsByCodes(extra);
      ids.push(...r.found);
      if (r.unknown.length) { bad.push(`${name}: no encontré ${r.unknown.join(", ")}`); continue; }
    }
    try {
      const r = await unifyAsNew({ ids, name, sku: String(formData.get(`g${i}_sku`) ?? ""), priceCents: pesos(formData.get(`g${i}_price`)), userId: me.id });
      done.push(`${r.name} (${r.sku}, ${r.merged} productos, ${fmtQty(r.qty)} en stock)`);
    } catch (e) {
      if (e instanceof InventoryError) bad.push(`${name}: ${e.message}`); else throw e;
    }
  }
  if (!done.length && !bad.length) go(back(formData), "error", "Marca al menos un grupo para unificar.");
  const parts = [done.length ? `Unificados: ${done.join(" · ")}. Los códigos viejos siguen funcionando.` : "", bad.length ? `No se pudo: ${bad.join(" · ")}` : ""].filter(Boolean).join(" ");
  go(back(formData), done.length ? "ok" : "error", parts);
}

/** A group typed by hand: SKUs, barcodes or exact names. */
async function unifyManual(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const r = await productsByCodes(String(formData.get("codes") ?? ""));
  if (r.unknown.length) go(back(formData), "error", `No encontré (o están inactivos): ${r.unknown.join(", ")}`);
  try {
    const u = await unifyAsNew({ ids: r.found, name: String(formData.get("name") ?? ""), sku: String(formData.get("sku") ?? ""), priceCents: pesos(formData.get("price")), userId: me.id });
    go(back(formData), "ok", `Unificado: ${u.name} (${u.sku}) reúne ${u.merged} productos, ${fmtQty(u.qty)} en stock. Los códigos viejos siguen funcionando.`);
  } catch (e) {
    if (e instanceof InventoryError) go(back(formData), "error", e.message);
    throw e;
  }
}

/** Undoes a recorded unification exactly. */
async function undo(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  try {
    const r = await undoMerge(Number(formData.get("merge")), me.id);
    go(back(formData), "ok", `Listo: se deshizo la unificación. ${r.restored} productos volvieron con su SKU, código de barras, stock e historial.`);
  } catch (e) { if (e instanceof InventoryError) go(back(formData), "error", e.message); throw e; }
}

/** Separates the old products of a unification made before the record existed, with the stock each one has. */
async function split(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const ids = formData.getAll("p").map(Number).filter(Boolean);
  const parts = ids.map((id) => ({ productId: id, qty: parseAmount(String(formData.get(`q${id}`) ?? "0")) || 0 }));
  if (parts.some((p) => p.qty < 0)) go(back(formData), "error", "Las cantidades no pueden ser negativas.");
  try {
    const r = await separate({ targetId: Number(formData.get("target")), parts, locationId: Number(formData.get("loc")), userId: me.id });
    go(back(formData), "ok", `Listo: ${r.restored} productos volvieron a estar separados, con ${fmtQty(r.moved)} en stock entre todos.`);
  } catch (e) { if (e instanceof InventoryError) go(back(formData), "error", e.message); throw e; }
}

async function saveIgnore(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  await saveSettings({ merge_ignore_words: String(formData.get("words") ?? "").slice(0, 500) }, me.id);
  go(back(formData), "ok", "Listo: los grupos se recalcularon con esas palabras.");
}

export default async function UnifyPage({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const all = one(sp.all) === "1";
  const q = (one(sp.q) ?? "").slice(0, 60);
  const s = await getAllSettings();
  const [groups, past, locs] = await Promise.all([suggestions({ fabrics: !all, ignore: s.merge_ignore_words, q }), history(20), listLocations()]);
  const exact = await undoable(past.map((h) => h.id));
  const hidden = (
    <>
      <input type="hidden" name="all" value={all ? "1" : "0"} />
      <input type="hidden" name="q" value={q} />
    </>
  );
  return (
    <>
      <PageHead title="Unificar productos" sub="Junta en un solo producto lo que hoy está repetido por color, medida o acabado. Ej.: «Tela embosada 1cm», «Tela embosada 2cm» y «Tela embosada estampada» → «Tela embosada».">
        <Link className="btn ghost" href={all ? "/products/unificar" : "/products/unificar?all=1"}>{all ? "Ver solo telas" : "Ver todos los productos"}</Link>
        <Link className="btn ghost" href="/products">← Productos</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="card">
        <h2>Cómo funciona</h2>
        <ul className="small muted">
          <li>Cada grupo se convierte en un <b>producto nuevo con referencia (SKU) nueva</b>. Ninguna referencia vieja queda como principal.</li>
          <li>Las existencias se suman por bodega, el costo queda como <b>promedio ponderado</b> y todo el historial pasa al producto nuevo: movimientos, pedidos, cotizaciones, contenedores, órdenes de compra, devoluciones, precios por lista, fotos y ubicaciones.</li>
          <li>Los productos viejos quedan inactivos. <b>Sus códigos de barras y SKU siguen funcionando</b>: al escanearlos la app abre el producto unificado.</li>
          <li>No se puede deshacer. Revisa cada grupo: quita los que no van, corrige el nombre, la referencia y el precio.</li>
        </ul>
        <form action={saveIgnore} className="fields" style={{ gridTemplateColumns: "1fr auto", alignItems: "end" }}>
          {hidden}
          <label>Palabras que no cuentan al agrupar (además de colores, medidas y acabados)
            <input name="words" defaultValue={String(s.merge_ignore_words ?? "")} placeholder="premium, nueva, importada" maxLength={500} />
          </label>
          <div><button className="ghost">Guardar y reagrupar</button></div>
        </form>
        <form className="fields" style={{ gridTemplateColumns: "1fr auto", alignItems: "end" }}>
          {all && <input type="hidden" name="all" value="1" />}
          <label>Buscar grupo<input name="q" defaultValue={q} placeholder="embosada, polar, peluche…" /></label>
          <div><button className="ghost">Buscar</button></div>
        </form>
      </div>

      {groups.length === 0 ? (
        <Empty title={q ? `No hay grupos con «${q}».` : all ? "No encontramos productos repetidos." : "No hay telas repetidas."}>{!all && " Prueba «Ver todos los productos» o arma un grupo a mano abajo."}</Empty>
      ) : (
        <form action={unifyGroups}>
          {hidden}
          <input type="hidden" name="n" value={groups.length} />
          <p className="muted small">{groups.length} grupo{groups.length === 1 ? "" : "s"} encontrados. Marca los que quieres unificar y confirma al final.</p>
          {groups.map((g, i) => (
            <div className="card" key={g.key}>
              <h2 style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="checkbox" name={`g${i}_on`} value="1" defaultChecked={!g.warn} aria-label={`Unificar ${g.name}`} />
                {g.name} <span className="muted small">· {g.members.filter((m) => m.ok).length} productos · {fmtQty(g.qty)} {unitShort(g.unit)} · costo promedio {money(g.costCents)}</span>
              </h2>
              {g.warn && <div className="flash error">{g.warn} Por eso este grupo viene sin marcar.</div>}
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Unir</th><th>Producto</th><th>SKU</th><th className="num">Stock</th><th className="num">Costo</th><th className="num">Precio</th></tr></thead>
                  <tbody>{g.members.map((m) => (
                    <tr key={m.id} className={m.ok ? "" : "muted"}>
                      <td><input type="checkbox" name={`g${i}_m`} value={m.id} defaultChecked={m.ok} disabled={!m.ok} aria-label={`Unir ${m.name}`} /></td>
                      <td><Link href={`/products/${m.id}`}>{m.name}</Link>{!m.ok && <div className="small">No se puede: {m.why}</div>}</td>
                      <td>{m.sku}{m.barcode && m.barcode !== m.sku ? <div className="small muted">{m.barcode}</div> : null}</td>
                      <td className="num">{fmtQty(m.qty)} {unitShort(m.unit)}</td>
                      <td className="num">{money(m.costCents)}</td>
                      <td className="num">{money(m.priceCents)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <div className="fields">
                <label>Nombre del producto unificado<input name={`g${i}_name`} defaultValue={g.name} required minLength={3} maxLength={120} /></label>
                <label>Referencia (SKU) nueva<input name={`g${i}_sku`} defaultValue={g.sku} maxLength={40} /></label>
                <label>Precio de venta (pesos)<input name={`g${i}_price`} defaultValue={String(Math.round(g.priceCents / 100))} inputMode="decimal" /></label>
                <label>Agregar otros (SKU separados por coma)<input name={`g${i}_extra`} placeholder="TE-3CM, TE-ROJA" /></label>
              </div>
            </div>
          ))}
          <div className="card" style={{ position: "sticky", bottom: 0 }}>
            <button>Unificar los grupos marcados</button>
            <span className="muted small"> Cada grupo se hace por separado: si uno tiene un problema, los demás igual quedan.</span>
          </div>
        </form>
      )}

      <div className="card">
        <h2>Armar un grupo a mano</h2>
        <p className="muted small">Para productos que la app no agrupó sola. Escribe sus referencias (SKU), códigos de barras o nombres exactos, separados por coma.</p>
        <form action={unifyManual} className="fields">
          {hidden}
          <label style={{ gridColumn: "1 / -1" }}>Productos<textarea name="codes" required placeholder="TE-1CM, TE-2CM, TE-EST" /></label>
          <label>Nombre del producto unificado<input name="name" required minLength={3} maxLength={120} placeholder="Tela embosada" /></label>
          <label>Referencia (SKU) nueva<input name="sku" maxLength={40} placeholder="Vacío = se genera del nombre" /></label>
          <label>Precio de venta (pesos)<input name="price" inputMode="decimal" placeholder="Vacío = el del que tiene más stock" /></label>
          <div><button>Unificar</button></div>
        </form>
      </div>

      {past.length > 0 && (
        <div className="card">
          <h2>Ya unificados</h2>
          <p className="muted small">Si una unificación quedó mal, aquí se devuelve. «Deshacer» la revierte exacta (stock, historial, pedidos, precios). Las hechas antes de que existiera el registro se «Separan»: cada producto vuelve con su SKU y código de barras, y le pasas el stock que tiene hoy.</p>
          {past.map((h) => {
            const mid = exact.get(h.id);
            const last = h.old.reduce<number>((t, o) => Math.max(t, o.at ? new Date(o.at).getTime() : 0), 0);
            return (
              <div key={h.id} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
                <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
                  <b><Link href={`/products/${h.id}`}>{h.name}</Link></b><span className="small muted">{h.sku} · {h.at ? dateTime(h.at) : ""}</span>
                  {mid && (
                    <form action={undo} style={{ marginLeft: "auto" }}>
                      {hidden}<input type="hidden" name="merge" value={mid} />
                      <button className="ghost sm">Deshacer esta unificación</button>
                    </form>
                  )}
                </div>
                <div className="small">Reúne: {h.old.map((o) => `${o.name} (${o.sku})`).join(" · ")}</div>
                {!mid && (
                  <details className="edit">
                    <summary className="small">Separar</summary>
                    <form action={split} className="fields">
                      {hidden}<input type="hidden" name="target" value={h.id} />
                      <div style={{ gridColumn: "1 / -1" }} className="table-wrap"><table>
                        <thead><tr><th>Separar</th><th>Producto</th><th className="num">Stock que tiene hoy</th></tr></thead>
                        <tbody>{h.old.map((o) => (
                          <tr key={o.id}>
                            <td><input type="checkbox" name="p" value={o.id} defaultChecked={!!o.at && Math.abs(new Date(o.at).getTime() - last) < 120_000} aria-label={`Separar ${o.name}`} /></td>
                            <td>{o.name}<div className="small muted">{o.sku}{o.at ? ` · unificado ${dateTime(o.at)}` : ""}</div></td>
                            <td className="num"><input name={`q${o.id}`} inputMode="decimal" defaultValue="0" style={{ maxWidth: 110 }} /></td>
                          </tr>
                        ))}</tbody>
                      </table></div>
                      <label>Bodega donde está ese stock<select name="loc">{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
                      <p className="muted small" style={{ gridColumn: "1 / -1" }}>Vienen marcados los de la última unificación. El stock que escribas sale de «{h.name}» y entra a cada producto. El historial anterior queda en «{h.name}».</p>
                      <div><button>Separar los marcados</button></div>
                    </form>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
