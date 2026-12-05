import { InventoryError } from "@/lib/inventory";
import { assertCodeFree, packLabel, resolveCode } from "@/lib/codes";
import { unitShort } from "@/lib/units";
import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { msg } from "@/lib/params";
import { addMovement } from "@/lib/movement-action";
import { defaultLocationId, getProduct, listLocations, listStock, stockByLocation, stockStatus } from "@/lib/inventory";
import { int, money, fmtQty } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Flash, PageHead, StockPill } from "@/components/ui";
import { CameraScan } from "@/components/CameraScan";
import { availability } from "@/lib/availability";

export const dynamic = "force-dynamic";

/** Links an unknown scanned code to an existing product, so the next scan finds it. */
async function assign(f: FormData) {
  "use server";
  await requireUser();
  const code = String(f.get("code") ?? "").trim();
  const id = Number(f.get("productId"));
  if (!code || !id) redirect(msg(`/scan?code=${encodeURIComponent(code)}`, "error", "Elige el producto."));
  const [p] = await db.select({ name: products.name, barcode: products.barcode }).from(products).where(eq(products.id, id));
  if (!p) redirect(msg("/scan", "error", "Ese producto no existe."));
  try { await assertCodeFree(code, { productId: id }); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(`/scan?code=${encodeURIComponent(code)}`, "error", e.message)); throw e; }
  try { await db.update(products).set({ barcode: code }).where(eq(products.id, id)); }
  catch (e) {
    if ((e as { code?: string }).code === "23505") redirect(msg(`/scan?code=${encodeURIComponent(code)}`, "error", "Ese código ya pertenece a otro producto."));
    throw e;
  }
  redirect(msg(`/scan?code=${encodeURIComponent(code)}`, "ok", `Código asignado a «${p.name}»${p.barcode ? ` (reemplaza ${p.barcode})` : ""}. Desde ahora el lector lo reconoce.`));
}

export default async function Scan({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const code = one(sp.code)?.trim();
  const hit = code ? await resolveCode(code) : null;
  const id = hit?.productId ?? null;
  const p = id ? await getProduct(id) : null;
  const [locs, per, locId, me, av] = await Promise.all([listLocations(), p ? stockByLocation(p.id) : Promise.resolve([]), defaultLocationId(), currentUser(), availability()]);
  const a = p ? av(p) : null;
  const all = code && !p ? (await listStock()).filter((x) => x.active) : [];
  const back = `/scan`;

  return (
    <>
      <PageHead title="Escáner" sub="Escanea con el lector o con la cámara del celular (o escribe el código) y registra la operación con un toque.">
        <CameraScan label="Escanear con la cámara" className="" hint="Apunta al código: se abre la ficha del producto." />
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <form action="/scan" className="card" style={{ display: "flex", gap: 10 }}>
        <input name="code" defaultValue={code} placeholder="Escanea el código o escribe el SKU y pulsa Enter" autoFocus autoComplete="off" style={{ fontSize: 18, minHeight: 52 }} aria-label="Código" />
        <button style={{ minHeight: 52 }}>Buscar</button>
      </form>

      {code && !p && (
        <div className="card">
          <b>No se encontró «{code}».</b> <span className="muted">Si es un producto que ya tienes, asígnale este código. Si es nuevo, <Link href="/products/new">créalo</Link>.</span>
          <form action={assign} className="fields" style={{ marginTop: 12 }}>
            <input type="hidden" name="code" value={code} />
            <label>Asignar «{code}» a<select name="productId" defaultValue="" required><option value="">— Elegir producto —</option>{all.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.sku}{x.barcode ? " (ya tiene código)" : ""}</option>)}</select></label>
            <button>Asignar código</button>
          </form>
        </div>
      )}

      {p && (
        <div className="card">
          <div className="page-head" style={{ marginBottom: 10 }}>
            <div><h1>{p.name}</h1><p>{p.sku}{p.barcode ? ` · ${p.barcode}` : ""}{p.category ? ` · ${p.category}` : ""}</p></div>
            <Link className="btn ghost sm" href={`/products/${p.id}`}>Ver ficha</Link>
          </div>
          {hit?.pack && <p className="flash ok" style={{ marginTop: 0 }}>Código de empaque: <b>{packLabel(hit.pack, p.unit)}</b>. La cantidad ya viene en {fmtQty(hit.qty)} {unitShort(p.unit)}.</p>}
          <div className="stats" style={{ marginBottom: 14 }}>
            <div className={"stat" + (stockStatus(p) === "ok" ? "" : stockStatus(p) === "low" ? " warn" : " bad")}><span>En stock</span><b>{fmtQty(p.qty)} {unitShort(p.unit)}</b><small><StockPill status={stockStatus(p)} /></small></div>
            {a && <div className={"stat" + (a.available < 0 ? " bad" : "")}><span>Disponible</span><b>{fmtQty(a.available)}</b><small>{a.reserved ? `${fmtQty(a.reserved)} apartados` : "nada apartado"}{a.transit ? ` · +${fmtQty(a.transit)} en camino` : ""}</small></div>}
            {seesFinance(me) && <div className="stat"><span>Precio</span><b>{money(p.priceCents)}</b></div>}
            {locs.length > 1 && per.map((l) => <div className="stat" key={l.id}><span>{l.name}</span><b>{fmtQty(l.qty)}</b></div>)}
          </div>
          {p.active ? (
            <form action={addMovement} className="fields">
              <input type="hidden" name="back" value={`${back}?code=${encodeURIComponent(code!)}`} />
              <input type="hidden" name="productId" value={p.id} />
              <input type="hidden" name="reason" value="dano" />
              {locs.length > 1 ? <label>Bodega<select name="locationId">{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label> : <input type="hidden" name="locationId" value={locId} />}
              <label>Cantidad<input name="quantity" type="number" min="0.001" step="any" defaultValue={hit?.qty ?? 1} required inputMode="decimal" style={{ fontSize: 20 }} /></label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Link className="btn" href={`/orders/new?add=${encodeURIComponent(code!)}`} style={{ minHeight: 48, display: "inline-flex", alignItems: "center" }}>Nuevo pedido</Link>
                <button name="kind" value="purchase" className="ghost" style={{ minHeight: 48 }}>Recibir (compra)</button>
                <button name="kind" value="return" className="ghost" style={{ minHeight: 48 }}>Devolución</button>
                <button name="kind" value="adjust_sub" className="danger" style={{ minHeight: 48 }}>Baja por daño</button>
              </div>
            </form>
          ) : <p className="muted">Producto inactivo: actívalo para registrar movimientos.</p>}
        </div>
      )}
    </>
  );
}
