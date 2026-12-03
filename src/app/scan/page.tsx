import { unitShort } from "@/lib/units";
import Link from "next/link";
import { addMovement } from "@/lib/movement-action";
import { defaultLocationId, findByCode, getProduct, listLocations, stockByLocation, stockStatus } from "@/lib/inventory";
import { int, money, fmtQty } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Flash, PageHead, StockPill } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function Scan({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const code = one(sp.code)?.trim();
  const id = code ? await findByCode(code) : null;
  const p = id ? await getProduct(id) : null;
  const [locs, per, locId] = await Promise.all([listLocations(), p ? stockByLocation(p.id) : Promise.resolve([]), defaultLocationId()]);
  const back = `/scan`;

  return (
    <>
      <PageHead title="Escáner" sub="Escanea (o escribe) un código y registra la operación con un toque. Ideal para el lector de códigos de barras." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <form action="/scan" className="card" style={{ display: "flex", gap: 10 }}>
        <input name="code" defaultValue={code} placeholder="Escanea el código o escribe el SKU y pulsa Enter" autoFocus autoComplete="off" style={{ fontSize: 18, minHeight: 52 }} aria-label="Código" />
        <button style={{ minHeight: 52 }}>Buscar</button>
      </form>

      {code && !p && <div className="card"><b>No se encontró «{code}».</b> <span className="muted">Revisa el código o <Link href="/products/new">crea el producto</Link>.</span></div>}

      {p && (
        <div className="card">
          <div className="page-head" style={{ marginBottom: 10 }}>
            <div><h1>{p.name}</h1><p>{p.sku}{p.barcode ? ` · ${p.barcode}` : ""}{p.category ? ` · ${p.category}` : ""}</p></div>
            <Link className="btn ghost sm" href={`/products/${p.id}`}>Ver ficha</Link>
          </div>
          <div className="stats" style={{ marginBottom: 14 }}>
            <div className={"stat" + (stockStatus(p) === "ok" ? "" : stockStatus(p) === "low" ? " warn" : " bad")}><span>En stock</span><b>{fmtQty(p.qty)} {unitShort(p.unit)}</b><small><StockPill status={stockStatus(p)} /></small></div>
            <div className="stat"><span>Precio</span><b>{money(p.priceCents)}</b></div>
            {locs.length > 1 && per.map((l) => <div className="stat" key={l.id}><span>{l.name}</span><b>{l.qty}</b></div>)}
          </div>
          {p.active ? (
            <form action={addMovement} className="fields">
              <input type="hidden" name="back" value={`${back}?code=${encodeURIComponent(code!)}`} />
              <input type="hidden" name="productId" value={p.id} />
              {locs.length > 1 ? <label>Bodega<select name="locationId">{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label> : <input type="hidden" name="locationId" value={locId} />}
              <label>Cantidad<input name="quantity" type="number" min="0.001" step="any" defaultValue={1} required inputMode="decimal" style={{ fontSize: 20 }} /></label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button name="kind" value="sale" style={{ minHeight: 48 }}>Vender</button>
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
