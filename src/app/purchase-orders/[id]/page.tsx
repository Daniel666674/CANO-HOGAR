import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { PO_STATUS_LABEL, getPurchaseOrder, poLabel } from "@/lib/purchase-orders";
import { listStock } from "@/lib/inventory";
import { dateTime, fmtQty, money, shortDay, todayISO } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { round3 } from "@/lib/units";
import { waLink, waPhone } from "@/lib/whatsapp";
import { one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { cancelPo, closePo, receivePo, removePoLine, setPoLine } from "../actions";
import { getAllSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

const TONE = { open: "low", partial: "adj", closed: "in", cancelled: "" } as const;

export default async function PurchaseOrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const id = Number(raw);
  if (!Number.isInteger(id)) notFound();
  const po = await getPurchaseOrder(id);
  if (!po) notFound();
  const me = await currentUser();
  const fin = seesFinance(me), admin = me?.role === "admin";
  const active = po.status === "open" || po.status === "partial";
  const late = active && po.expectedOn && po.expectedOn < todayISO();
  const total = po.lines.reduce((s, l) => s + l.qtyOrdered * l.unitCostCents, 0);
  const prods = admin && po.status === "open" ? (await listStock()).filter((p) => p.active) : [];
  const text = `Hola, le escribimos de ${(await getAllSettings()).company_name}. Orden de compra ${poLabel(po.id)}${po.expectedOn ? ` (entrega ${shortDay(po.expectedOn)})` : ""}:\n`
    + po.lines.map((l) => `- ${fmtQty(l.qtyOrdered)} ${unitShort(l.unit)} · ${l.name} (${l.sku})`).join("\n") + "\nGracias.";
  const phone = waPhone(po.supplierPhone);

  return (
    <>
      <PageHead title={`${poLabel(po.id)} · ${po.supplier}`} sub={`Entregar en ${po.location} · creada ${dateTime(po.createdAt)}${po.createdByName ? ` por ${po.createdByName}` : ""}`}>
        <span className={"pill " + TONE[po.status]}>{PO_STATUS_LABEL[po.status]}</span>
        {active && <a className="btn ghost" href={waLink(phone, text)} target="_blank" rel="noreferrer">Enviar por WhatsApp</a>}
        <Link className="btn ghost" href="/purchase-orders">← Órdenes</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {late && <p className="flash error">Atrasada: el proveedor debía entregar el {shortDay(po.expectedOn!)}.</p>}
      {po.closeNote && <p className="flash ok">{po.status === "cancelled" ? "Anulada" : "Cerrada"}{po.closedAt ? ` ${dateTime(po.closedAt)}` : ""}: {po.closeNote}</p>}

      <div className="stats">
        <div className="stat"><span>Entrega esperada</span><b style={{ fontSize: 18 }}>{po.expectedOn ? shortDay(po.expectedOn) : "—"}</b><small>{po.supplierRef ? `Ref. ${po.supplierRef}` : "sin referencia del proveedor"}</small></div>
        <div className="stat"><span>Recibido</span><b>{Math.round((po.lines.reduce((s, l) => s + Math.min(l.qtyReceived, l.qtyOrdered), 0) / Math.max(1, po.lines.reduce((s, l) => s + l.qtyOrdered, 0))) * 100)}%</b><small>{po.firstReceivedAt ? `primera entrega ${dateTime(po.firstReceivedAt)}` : "nada todavía"}</small></div>
        {fin && <div className="stat"><span>Total</span><b>{money(total)}</b><small>a costo pactado</small></div>}
      </div>

      <form action={receivePo} className="card flush">
        <input type="hidden" name="id" value={po.id} />
        <div className="card-head"><h2>{active ? "Recibir mercancía" : "Productos"}</h2>{po.notes && <span className="muted small">{po.notes}</span>}</div>
        <div className="table-wrap"><table>
          <thead><tr><th>Producto</th><th className="num">Pedido</th><th className="num">Recibido</th><th className="num">Falta</th>{fin && <th className="num hide-sm">Costo</th>}{active && <th className="num">Llegó ahora</th>}</tr></thead>
          <tbody>{po.lines.map((l) => {
            const pending = Math.max(0, round3(l.qtyOrdered - l.qtyReceived));
            return (
              <tr key={l.id}>
                <td className="prod"><Link className="row" href={`/products/${l.productId}`}>{l.name}</Link><div className="muted small">{l.sku}</div></td>
                <td className="num">{fmtQty(l.qtyOrdered)} {unitShort(l.unit)}</td>
                <td className="num">{fmtQty(l.qtyReceived)}</td>
                <td className="num">{pending ? <b>{fmtQty(pending)}</b> : <span className="muted">—</span>}</td>
                {fin && <td className="num hide-sm">{money(l.unitCostCents)}{l.costFixed ? "" : <div className="muted small">costo actual</div>}</td>}
                {active && <td className="num">{pending > 0 ? <input name={`r_${l.id}`} type="number" min="0" max={pending} step="any" placeholder={fmtQty(pending)} style={{ width: 100, textAlign: "right" }} aria-label={`Llegó de ${l.name}`} /> : "✓"}</td>}
              </tr>
            );
          })}</tbody>
        </table></div>
        {active && (
          <div className="fields" style={{ padding: "12px 18px", borderTop: "1px solid var(--line)", alignItems: "end" }}>
            <label>Remisión o factura del proveedor<input name="deliveryRef" placeholder="Opcional" /></label>
            <button>Registrar entrada</button>
          </div>
        )}
      </form>

      {admin && po.status === "open" && (
        <div className="card">
          <details className="edit">
            <summary>Cambiar productos (antes de que llegue algo)</summary>
            <form action={setPoLine} className="fields" style={{ marginTop: 10 }}>
              <input type="hidden" name="id" value={po.id} />
              <label>Producto<select name="productId" required defaultValue=""><option value="">— Elegir —</option>{prods.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></label>
              <label>Cantidad<input name="qty" type="number" min="0.001" step="any" required /></label>
              <label>Costo unitario<input name="cost" inputMode="decimal" placeholder="Actual" /></label>
              <button>Agregar o cambiar</button>
            </form>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              {po.lines.map((l) => (
                <form key={l.id} action={removePoLine}><input type="hidden" name="id" value={po.id} /><input type="hidden" name="lineId" value={l.id} /><button className="ghost sm">Quitar {l.name}</button></form>
              ))}
            </div>
          </details>
        </div>
      )}

      {admin && active && (
        <div className="card">
          <details className="edit">
            <summary>{po.status === "open" ? "Anular orden" : "Cerrar con faltante"}</summary>
            <p className="muted small">{po.status === "open" ? "Si ya no se va a recibir. Deja de contar como en camino." : "Si el resto no va a llegar. Lo recibido se queda; lo que falta deja de contar como en camino."}</p>
            <form action={po.status === "open" ? cancelPo : closePo} className="fields">
              <input type="hidden" name="id" value={po.id} />
              <label className="grow">Motivo<input name="note" placeholder="Ej. El proveedor no tiene más" /></label>
              <button className="danger">{po.status === "open" ? "Anular" : "Cerrar"}</button>
            </form>
          </details>
        </div>
      )}
    </>
  );
}
