import { nextInternalBarcode } from "@/lib/internal-barcode";
import { unitShort } from "@/lib/units";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { getProduct, listLocations, listSuppliers, movementsPage, stockByLocation, stockStatus } from "@/lib/inventory";
import { productSchema, toRow } from "@/lib/product-form";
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
  const [locs, allLocs, suppliers, hist] = await Promise.all([stockByLocation(id), listLocations(), listSuppliers(), movementsPage({ productId: id, pageSize: 30 })]);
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
        {fin && <div className="stat"><span>Valor a costo</span><b>{money(p.qty * p.costCents)}</b><small>Costo unitario {money(p.costCents)}</small></div>}
        {fin && <div className="stat"><span>Precio de venta</span><b>{money(p.priceCents)}</b><small>{margin == null ? "Sin precio" : `Margen ${Math.round(margin * 100)}% · ${money(p.priceCents - p.costCents)} por ${unitShort(p.unit)}`}</small></div>}
        <div className="stat"><span>Proveedor</span><b style={{ fontSize: 18 }}>{p.supplierName ?? "—"}</b><small><Link href="/suppliers">Ver proveedores</Link></small></div>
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
