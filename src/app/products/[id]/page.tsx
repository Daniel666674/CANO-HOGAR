import { nextInternalBarcode } from "@/lib/internal-barcode";
import { addPack, assertCodeFree, packLabel, packsOf, PACK_NAMES, setPackActive } from "@/lib/codes";
import { allowsDecimals } from "@/lib/units";
import { labelsFor, labelsHref } from "@/lib/labels";
import { barcodeSvg } from "@/lib/barcode";
import { InventoryError } from "@/lib/inventory";
import { unitShort } from "@/lib/units";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { getProduct, listLocations, listSuppliers, movementsPage, stockByLocation, stockStatus } from "@/lib/inventory";
import { productSchema, toRow } from "@/lib/product-form";
import { availability } from "@/lib/availability";
import { replenishment } from "@/lib/replenish";
import { shortDay } from "@/lib/format";
import { dateTime, int, money, fmtQty } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead, Qty, StockPill, TypePill } from "@/components/ui";
import { MovementForm } from "@/components/MovementForm";
import { ProductFields } from "@/components/ProductFields";

export const dynamic = "force-dynamic";

async function updateProduct(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id")), back = `/products/${id}`;
  const parsed = productSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(msg(back, "error", parsed.error.issues[0]?.message ?? "Revisa los datos"));
  let failed = false;
  const row = toRow(parsed.data, seesFinance(me));
  if (row.barcode) {
    // Only a changed code is checked: labels already printed with an older code keep working.
    const [cur] = await db.select({ barcode: products.barcode }).from(products).where(eq(products.id, id));
    if (cur?.barcode !== row.barcode) {
      try { await assertCodeFree(row.barcode, { productId: id }); }
      catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
    }
  }
  try {
    // Blank barcode box: keep the current code (labels may already be printed); a product without one gets an internal code.
    if (!row.barcode) {
      const [cur] = await db.select({ barcode: products.barcode }).from(products).where(eq(products.id, id));
      row.barcode = cur?.barcode ?? await nextInternalBarcode();
    }
    await db.update(products).set(row).where(eq(products.id, id));
  } catch { failed = true; }
  if (failed) redirect(msg(back, "error", "Ese SKU o código de barras ya lo usa otro producto"));
  redirect(msg(back, "ok", "Cambios guardados"));
}

async function addPackAction(formData: FormData) {
  "use server";
  await requireUser();
  const id = Number(formData.get("id")), back = `/products/${id}`;
  const qty = Number(String(formData.get("qty") ?? "").replace(",", "."));
  let row;
  try { row = await addPack({ productId: id, name: String(formData.get("name") ?? ""), qty, barcode: String(formData.get("barcode") ?? "") }); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", `Empaque creado con el código ${row.barcode}. Imprime su etiqueta y pégala en la caja.`));
}

async function togglePackAction(formData: FormData) {
  "use server";
  await requireUser();
  const id = Number(formData.get("id")), packId = Number(formData.get("pack")), on = formData.get("on") === "1";
  await setPackActive(packId, on);
  redirect(msg(`/products/${id}`, "ok", on ? "Empaque activado" : "Empaque desactivado: su código ya no suma al escanear"));
}

async function toggleActive(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id")), activate = formData.get("activate") === "1";
  await db.update(products).set({ active: activate }).where(eq(products.id, id));
  redirect(msg(`/products/${id}`, "ok", activate ? "Producto activado" : "Producto desactivado: ya no aparece en listas ni permite movimientos"));
}

export default async function ProductPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
  const [{ id: rawId }, sp] = await Promise.all([params, searchParams]);
  const id = Number(rawId);
  if (!Number.isInteger(id)) notFound();
  const p = await getProduct(id);
  if (!p) notFound();
  const fin = seesFinance(await currentUser());
  const [locs, allLocs, suppliers, hist, packs, av] = await Promise.all([stockByLocation(id), listLocations(), listSuppliers(), movementsPage({ productId: id, pageSize: 30 }), packsOf(id), availability()]);
  const a = av(p);
  const r = (await replenishment()).find((x) => x.id === id);
  const me = await currentUser();
  const whole = !allowsDecimals(p.unit);
  const unitCode = p.barcode ?? p.sku;
  const activeP = packs.filter((k) => k.active);
  // "One label per unit in stock", plus one label per full pack in stock for each active pack.
  const printAll = labelsHref([{ kind: "p", id, n: Math.max(1, labelsFor(p.qty, whole)) }, ...activeP.map((k) => ({ kind: "k" as const, id: k.id, n: Math.max(1, Math.floor(p.qty / k.qty)) }))]);
  const status = stockStatus(p);
  const margin = p.priceCents > 0 ? (p.priceCents - p.costCents) / p.priceCents : null;
  const back = `/products/${id}`;

  return (
    <>
      <PageHead title={p.name} sub={`${p.sku}${p.barcode ? ` · ${p.barcode}` : ""}${p.category ? ` · ${p.category}` : ""}`}>
        {!p.active && <span className="pill">Inactivo</span>}
        <Link className="btn ghost" href="/products">← Productos</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="stats">
        <div className={"stat" + (status === "ok" ? "" : status === "low" ? " warn" : " bad")}><span>Stock total</span><b>{fmtQty(p.qty)} {unitShort(p.unit)}</b><small>Mínimo {fmtQty(p.reorderPoint)} · <StockPill status={status} /></small></div>
        <div className={"stat" + (a.available < 0 ? " bad" : "")}><span>Disponible para vender</span><b>{fmtQty(a.available)} {unitShort(p.unit)}</b><small>{a.reserved ? `${fmtQty(a.reserved)} apartados en pedidos` : "Nada apartado"}{a.transit ? ` · +${fmtQty(a.transit)} en camino` : ""}</small></div>
        {fin && <div className="stat"><span>Valor a costo</span><b>{money(p.qty * p.costCents)}</b><small>Costo unitario {money(p.costCents)}</small></div>}
        {fin && <div className="stat"><span>Precio de venta</span><b>{money(p.priceCents)}</b><small>{margin == null ? "Sin precio" : `Margen ${Math.round(margin * 100)}% · ${money(p.priceCents - p.costCents)} por ${unitShort(p.unit)}`}</small></div>}
        {r && r.state !== "idle" && (
          <div className={"stat" + (r.state === "urgent" ? " bad" : r.state === "order" ? " warn" : "")} title="Promedio de venta de los últimos 90 días y tiempo de entrega del proveedor">
            <span>Reposición</span>
            <b style={{ fontSize: 18 }}>{r.daysLeft == null ? "Sin ventas" : r.daysLeft === 0 ? "Agotado" : `Se agota ${shortDay(r.stockoutOn!)}`}</b>
            <small>{r.daily ? `Vende ${fmtQty(r.daily)}/día · ` : ""}pedir al llegar a {fmtQty(r.reorderLevel)}{r.suggest ? <> · <b>pedir {fmtQty(r.suggest)}</b></> : ""}
              {r.suggest > 0 && me?.role === "admin" && r.national && p.supplierId ? <> · <Link href={`/purchase-orders/new?product=${id}`}>Crear orden</Link></> : null}</small>
          </div>
        )}
        <div className="stat"><span>Proveedor</span><b style={{ fontSize: 18 }}>{p.supplierName ?? "—"}</b><small>{p.supplierId ? <Link href={`/suppliers/${p.supplierId}`}>Ver proveedor</Link> : <Link href="/suppliers">Ver proveedores</Link>}</small></div>
      </div>

      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card flush">
          <div className="card-head"><h2>Stock por bodega</h2></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Bodega</th><th className="num">Cantidad ({unitShort(p.unit)})</th></tr></thead>
            <tbody>{locs.filter((l) => l.active || l.qty !== 0).map((l) => <tr key={l.id}><td>{l.name}</td><td className="num">{fmtQty(l.qty)}</td></tr>)}</tbody>
          </table></div>
        </div>
        <div className="card">
          <h2>Movimiento rápido</h2>
          {p.active ? <MovementForm locations={allLocs} back={back} productId={id} defaultKind="purchase" finance={fin} /> : <p className="muted">Activa el producto para registrar movimientos.</p>}
        </div>
      </div>

      <div className="card" id="empaques" style={{ marginBottom: 16 }}>
        <div className="card-head" style={{ padding: 0, border: 0, marginBottom: 10 }}>
          <h2>Códigos y empaques</h2>
          <Link className="btn sm" href={printAll}>Imprimir etiquetas</Link>
        </div>
        <div className="codes">
          <div className="code-card">
            <div className="code-bars" dangerouslySetInnerHTML={{ __html: barcodeSvg(unitCode) }} />
            <div><b>1 {unitShort(p.unit)}</b><div className="muted small">{p.barcode ? "Código de la unidad" : "Sin código de barras: se usa el SKU"}</div>
              <Link className="small" href={labelsHref([{ kind: "p", id, n: Math.max(1, labelsFor(p.qty, whole)) }])}>Etiquetas ({Math.max(1, labelsFor(p.qty, whole))})</Link></div>
          </div>
          {packs.map((k) => (
            <div className={"code-card" + (k.active ? "" : " off")} key={k.id}>
              <div className="code-bars" dangerouslySetInnerHTML={{ __html: barcodeSvg(k.barcode) }} />
              <div>
                <b>{packLabel(k, p.unit)}</b>
                <div className="muted small">{k.active ? `Al escanearlo suma ${fmtQty(k.qty)} ${unitShort(p.unit)}` : "Desactivado"}</div>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  {k.active && <Link className="small" href={labelsHref([{ kind: "k", id: k.id, n: Math.max(1, Math.floor(p.qty / k.qty)) }])}>Etiquetas</Link>}
                  <form action={togglePackAction}>
                    <input type="hidden" name="id" value={id} /><input type="hidden" name="pack" value={k.id} /><input type="hidden" name="on" value={k.active ? "0" : "1"} />
                    <button className="link small">{k.active ? "Desactivar" : "Activar"}</button>
                  </form>
                </div>
              </div>
            </div>
          ))}
        </div>
        {p.active && (
          <details className="edit">
            <summary>Agregar empaque (caja, bulto, rollo…)</summary>
            <p className="muted small" style={{ margin: "6px 0 10px" }}>
              Cada empaque tiene su propio código. Escanearlo en pedidos, conteos o al recibir un contenedor suma el empaque completo, no 1.
            </p>
            <form action={addPackAction} className="filters">
              <input type="hidden" name="id" value={id} />
              <label>Empaque<input name="name" list="pack-names" required placeholder="Caja" maxLength={40} /></label>
              <datalist id="pack-names">{PACK_NAMES.map((n) => <option key={n} value={n} />)}</datalist>
              <label>Trae ({unitShort(p.unit)})<input name="qty" type="number" required min={whole ? 2 : 0.001} step={whole ? 1 : "any"} inputMode="decimal" placeholder={whole ? "24" : "100"} /></label>
              <label>Código de fábrica (opcional)<input name="barcode" inputMode="numeric" placeholder="Vacío = el sistema crea uno" autoComplete="off" /></label>
              <button>Agregar</button>
            </form>
          </details>
        )}
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Historial (kardex)</h2><Link className="small" href={`/movements?product=${id}`}>Ver todo</Link></div>
        {hist.rows.length === 0 ? <Empty title="Sin movimientos">Registra una compra para cargar el stock inicial.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Tipo</th><th className="num">Cant.</th><th>Bodega</th><th className="hide-sm">Registró</th><th>Referencia</th><th>Nota</th></tr></thead>
            <tbody>{hist.rows.map((m) => (
              <tr key={m.id}><td>{dateTime(m.createdAt)}</td><td><TypePill type={m.type} /></td><td className="num"><Qty n={m.qtyChange} /></td><td>{m.location}</td><td className="hide-sm">{m.userName ?? "—"}</td><td>{m.reference ?? ""}</td><td className="wrap">{m.note ?? ""}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card">
        <details className="edit">
          <summary>Editar producto</summary>
          <form action={updateProduct} className="fields" style={{ marginTop: 6 }}>
            <input type="hidden" name="id" value={id} />
            <ProductFields p={p} suppliers={suppliers} finance={fin} />
            <button>Guardar cambios</button>
          </form>
        </details>
        <form action={toggleActive} style={{ marginTop: 14 }}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="activate" value={p.active ? "0" : "1"} />
          <button className={p.active ? "danger sm" : "sm"}>{p.active ? "Desactivar producto" : "Activar producto"}</button>
          <span className="muted small" style={{ marginLeft: 10 }}>Nunca se borra: el historial se conserva.</span>
        </form>
      </div>
    </>
  );
}
