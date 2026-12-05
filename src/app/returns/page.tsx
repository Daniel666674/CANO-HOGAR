import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { customerReturns, orders } from "@/db/schema";
import { myLocations, requireWarehouse, seesFinance } from "@/lib/session";
import { InventoryError, defaultLocationId, findByCode, listLocations, listStock } from "@/lib/inventory";
import { listCustomers, remisionLabel } from "@/lib/sales";
import { decideReturn, listReturns, registerReturn, returnLabel } from "@/lib/warehouse";
import { assertLocation } from "@/lib/scope";
import { dateTime, fmtQty, money } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const back = "/returns";
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim().slice(0, 200) || null;
const num = (f: FormData, k: string) => { const n = Number(String(f.get(k) ?? "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };

async function create(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  let id = 0;
  try {
    const code = str(f, "code");
    const productId = code ? await findByCode(code) : Number(f.get("productId"));
    if (!productId) throw new InventoryError(code ? `No se encontró ningún producto con el código «${code}».` : "Elige el producto.");
    const locationId = Number(f.get("locationId"));
    assertLocation(me, locationId);
    // The remisión can be typed as "REM-00012" or "12".
    const rem = str(f, "remision");
    let orderId: number | null = null;
    if (rem) {
      const n = Number(rem.replace(/\D/g, ""));
      const [o] = n ? await db.select({ id: orders.id }).from(orders).where(and(eq(orders.remisionNumber, n), eq(orders.status, "dispatched"))) : [];
      if (!o) throw new InventoryError(`No hay una remisión despachada ${rem}.`);
      orderId = o.id;
    }
    id = await registerReturn({
      productId, locationId, qty: num(f, "qty"), customerId: Number(f.get("customerId")) || null, orderId,
      reference: str(f, "reference"), note: str(f, "note"), userId: me.id,
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", `${returnLabel(id)} registrada. Queda en revisión: no entra al inventario hasta que la revisen.`));
}

async function decide(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  const id = Number(f.get("id"));
  try {
    const [r] = await db.select({ locationId: customerReturns.locationId }).from(customerReturns).where(eq(customerReturns.id, id));
    assertLocation(me, r?.locationId);
    await decideReturn(id, num(f, "good"), num(f, "damaged"), me.id, str(f, "note"));
  } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", `${returnLabel(id)} revisada: lo bueno volvió al inventario y lo dañado quedó como merma.`));
}

export default async function Returns({ searchParams }: { searchParams: SP }) {
  const me = await requireWarehouse();
  const sp = await searchParams;
  const fin = seesFinance(me);
  const [pending, done, stock, allLocs, custs, defLoc] = await Promise.all([
    listReturns({ status: "pending", locationId: me.locationId }), listReturns({ status: "done", limit: 60, locationId: me.locationId }),
    listStock(), listLocations(), listCustomers(), defaultLocationId(),
  ]);
  const locs = myLocations(me, allLocs);
  const damagedValue = done.reduce((s, r) => s + (r.damagedQty ?? 0) * r.costCents, 0);

  return (
    <>
      <PageHead title="Devoluciones" sub="Lo que un cliente devuelve queda en revisión, aparte del inventario. Al revisarlo, lo bueno vuelve a la bodega y lo dañado queda como merma." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="stats">
        <div className={"stat" + (pending.length ? " warn" : "")}><span>En revisión</span><b>{pending.length}</b><small>{pending.length ? "no están en el inventario todavía" : "nada pendiente"}</small></div>
        <div className="stat"><span>Revisadas</span><b>{done.length}</b><small>últimas 60</small></div>
        {fin && <div className="stat"><span>Dañado (a costo)</span><b>{money(damagedValue)}</b><small>en las revisadas</small></div>}
      </div>

      <div className="card">
        <h2>Recibir una devolución</h2>
        <form action={create} className="fields">
          <label>Producto<select name="productId" defaultValue=""><option value="">— Elegir —</option>{stock.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></label>
          <label>o escanea el código<input name="code" placeholder="Código de barras o SKU" autoComplete="off" /></label>
          <label>Cantidad<input name="qty" type="number" min="0.001" step="any" required inputMode="decimal" /></label>
          {locs.length > 1 ? <label>Bodega<select name="locationId" defaultValue={me.locationId ?? defLoc}>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label> : <input type="hidden" name="locationId" value={locs[0]?.id ?? defLoc} />}
          <label>Cliente<select name="customerId" defaultValue=""><option value="">— Opcional —</option>{custs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>Remisión<input name="remision" placeholder="Ej. REM-00012 (opcional)" /></label>
          <label className="wide">Motivo o nota<input name="note" placeholder="Ej. llegó mojado, talla equivocada" /></label>
          <button>Registrar devolución</button>
        </form>
        <p className="muted small" style={{ marginBottom: 0 }}>Con la remisión, el sistema no deja devolver más de lo que salió y lo bueno vuelve al costo con que salió.</p>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>En revisión</h2><span className="muted small">Revisa la mercancía y separa lo bueno de lo dañado</span></div>
        {pending.length === 0 ? <Empty title="Nada en revisión" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Devolución</th><th>Producto</th><th className="num">Cantidad</th><th className="hide-sm">Cliente</th><th>Revisión</th></tr></thead>
            <tbody>{pending.map((r) => (
              <tr key={r.id}>
                <td><b>{returnLabel(r.id)}</b><div className="muted small">{dateTime(r.createdAt)}{r.createdBy ? ` · ${r.createdBy}` : ""}</div></td>
                <td className="prod"><Link className="row" href={`/products/${r.productId}`}>{r.product}</Link><div className="muted small">{r.sku} · {r.location}</div>{r.note && <div className="small">{r.note}</div>}</td>
                <td className="num">{fmtQty(r.qty)} {unitShort(r.unit)}</td>
                <td className="hide-sm">{r.customer ?? "—"}{r.remision ? <div className="muted small">{remisionLabel(r.remision)}</div> : null}</td>
                <td>
                  <form action={decide} className="inline" style={{ flexWrap: "wrap", gap: 6 }}>
                    <input type="hidden" name="id" value={r.id} />
                    <label className="small">Bueno<input name="good" type="number" min="0" step="any" defaultValue={r.qty} style={{ width: 80 }} /></label>
                    <label className="small">Dañado<input name="damaged" type="number" min="0" step="any" defaultValue={0} style={{ width: 80 }} /></label>
                    <input name="note" placeholder="Nota" style={{ width: 120 }} aria-label="Nota de la revisión" />
                    <button className="sm">Guardar revisión</button>
                  </form>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Revisadas</h2></div>
        {done.length === 0 ? <Empty title="Todavía no hay devoluciones revisadas" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Devolución</th><th>Producto</th><th className="num">Bueno</th><th className="num">Dañado</th>{fin && <th className="num hide-sm">Merma</th>}<th className="hide-sm">Cliente</th><th className="hide-sm">Revisó</th></tr></thead>
            <tbody>{done.map((r) => (
              <tr key={r.id}>
                <td>{returnLabel(r.id)}<div className="muted small">{r.decidedAt ? dateTime(r.decidedAt) : ""}</div></td>
                <td className="prod"><Link className="row" href={`/products/${r.productId}`}>{r.product}</Link><div className="muted small">{r.sku}</div></td>
                <td className="num">{fmtQty(r.goodQty ?? 0)}</td>
                <td className="num">{r.damagedQty ? <span className="pill out">{fmtQty(r.damagedQty)}</span> : "—"}</td>
                {fin && <td className="num hide-sm">{r.damagedQty ? money(r.damagedQty * r.costCents) : "—"}</td>}
                <td className="hide-sm">{r.customer ?? "—"}{r.remision ? <div className="muted small">{remisionLabel(r.remision)}</div> : null}</td>
                <td className="hide-sm small">{r.decidedBy ?? "—"}{r.decisionNote ? <div className="muted">{r.decisionNote}</div> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
