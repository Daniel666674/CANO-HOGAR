import Link from "next/link";
import { unitShort } from "@/lib/units";
import { replenishment, supplierMetrics, type ReplenishRow } from "@/lib/replenish";
import { SETTINGS, getSettings } from "@/lib/control";
import { listLocations } from "@/lib/inventory";
import { fmtQty, money, shortDay, todayISO } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { saveSettings } from "../adjustments/actions";
import { orderFromSuggestion } from "./actions";

export const dynamic = "force-dynamic";

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const LEAD_SRC = { proveedor: "fijado en el proveedor", historial: "promedio real de sus entregas", estimado: "estimado; fíjalo en el proveedor" };

export default async function Reorder({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const me = await currentUser();
  const fin = seesFinance(me), admin = me?.role === "admin";
  const all = one(sp.f) === "all";
  const [rows, settings, locs, metrics] = await Promise.all([replenishment(), getSettings(), listLocations(), supplierMetrics()]);
  const shown = rows.filter((p) => (all ? p.state !== "idle" : p.suggest > 0))
    .sort((a, b) => (a.state === "urgent" ? 0 : 1) - (b.state === "urgent" ? 0 : 1) || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
  const groups = new Map<string, { id: number | null; national: boolean; items: ReplenishRow[] }>();
  for (const p of shown) {
    const k = p.supplierName ?? "Sin proveedor";
    const g = groups.get(k) ?? { id: p.supplierId, national: p.national, items: [] };
    g.items.push(p); groups.set(k, g);
  }
  const toOrder = rows.filter((p) => p.suggest > 0);
  const urgent = toOrder.filter((p) => p.state === "urgent");
  const total = toOrder.reduce((s, p) => s + p.suggest * p.costCents, 0);
  const today = todayISO();

  return (
    <>
      <PageHead title="Por reponer" sub="Cuánto pedir según lo que se vende de verdad, lo que tarda cada proveedor y lo que ya viene en camino.">
        {fin && <a className="btn ghost" href="/api/export/reorder">Exportar</a>}
        <Link className="btn ghost" href="/purchase-orders">Órdenes de compra</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="stats">
        <div className={"stat" + (urgent.length ? " bad" : " good")}><span>Urgentes</span><b>{urgent.length}</b><small>se agotan antes de que llegue un pedido nuevo</small></div>
        <div className={"stat" + (toOrder.length ? " warn" : " good")}><span>Por pedir</span><b>{toOrder.length}</b><small>en o bajo su punto de pedido</small></div>
        {fin && <div className="stat"><span>Inversión sugerida</span><b>{money(total)}</b><small>a costo actual</small></div>}
        <div className="stat"><span>Proveedores</span><b>{new Set(toOrder.map((p) => p.supplierId).filter(Boolean)).size}</b></div>
      </div>
      <div className="chips">
        <Link className={"chip" + (!all ? " on" : "")} href="/reorder">Por pedir</Link>
        <Link className={"chip" + (all ? " on" : "")} href="/reorder?f=all">Todos los que se venden</Link>
      </div>

      {groups.size === 0 && <div className="card"><Empty title="Nada por pedir">Con lo que hay y lo que viene en camino alcanza hasta el próximo pedido.</Empty></div>}

      {[...groups.entries()].map(([name, g]) => {
        const items = g.items;
        const m = g.id ? metrics.get(g.id) : undefined;
        const lead = items[0]?.leadDays ?? 0;
        const text = `Pedido para ${name}:\n` + items.filter((p) => p.suggest > 0).map((p) => `- ${fmtQty(p.suggest)} ${unitShort(p.unit)} · ${p.name} (${p.sku})`).join("\n");
        const table = (
          <div className="table-wrap"><table>
            <thead><tr>
              <th>Producto</th><th className="num">Disponible</th><th className="num hide-sm">En camino</th><th className="num hide-sm" title="Promedio de los últimos 90 días">Venta/día</th>
              <th>Se agota</th><th className="num hide-sm" title="Con esto o menos (contando lo que viene) hay que pedir">Punto de pedido</th><th className="num">Pedir</th>
              {fin && <th className="num hide-sm">Subtotal</th>}
            </tr></thead>
            <tbody>{items.map((p) => (
              <tr key={p.id}>
                <td className="prod"><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}{p.packQty ? ` · ${p.packName} ×${fmtQty(p.packQty)}` : ""}</div></td>
                <td className="num">{fmtQty(p.available)} {unitShort(p.unit)}</td>
                <td className="num hide-sm">{p.transit ? <span className="qty-in">+{fmtQty(p.transit)}</span> : <span className="muted">—</span>}</td>
                <td className="num hide-sm">{p.daily ? fmtQty(p.daily) : <span className="muted">—</span>}</td>
                <td>{p.daysLeft == null ? <span className="muted">sin ventas</span> : <span className={"pill " + (p.state === "urgent" ? "out" : p.daysLeft <= p.leadDays + 15 ? "low" : "in")}>{p.daysLeft === 0 ? "Agotado" : `${shortDay(p.stockoutOn!)} · ${p.daysLeft} d`}</span>}</td>
                <td className="num hide-sm">{fmtQty(p.reorderLevel)}</td>
                <td className="num">{admin && g.id
                  ? <input name={`q_${p.id}`} type="number" min="0" step="any" defaultValue={p.suggest || ""} style={{ width: 96, textAlign: "right" }} aria-label={`Pedir de ${p.name}`} />
                  : <b>{p.suggest ? fmtQty(p.suggest) : "—"}</b>}</td>
                {fin && <td className="num hide-sm">{p.suggest ? money(p.suggest * p.costCents) : "—"}</td>}
              </tr>
            ))}</tbody>
          </table></div>
        );
        return (
          <div className="card flush" key={name}>
            <div className="card-head">
              <h2>{g.id ? <Link href={`/suppliers/${g.id}`}>{name}</Link> : name}</h2>
              <span className="muted small">
                Entrega en {lead} días ({LEAD_SRC[items[0].leadSource]}){m?.fillRate != null ? ` · cumple ${Math.round(m.fillRate)}%` : ""}
                {fin && <> · {money(items.reduce((s, p) => s + p.suggest * p.costCents, 0))}</>}
              </span>
            </div>
            {admin && g.id ? (
              <form action={orderFromSuggestion}>
                <input type="hidden" name="supplierId" value={g.id} />
                {table}
                <div className="fields" style={{ padding: "12px 18px", borderTop: "1px solid var(--line)", alignItems: "end" }}>
                  {locs.length > 1 && <label>Entregar en<select name="locationId">{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
                  {locs.length <= 1 && <input type="hidden" name="locationId" value={locs[0]?.id} />}
                  {g.national ? <>
                    <label>Entrega esperada<input type="date" name="expectedOn" defaultValue={addDays(today, lead)} /></label>
                    <button name="kind" value="po">Crear orden de compra</button>
                  </> : <>
                    <label>Contenedor o proforma<input name="container" placeholder="Ej. MSKU 123456-7 o PI-2026-15" /></label>
                    <button name="kind" value="container">Crear contenedor</button>
                  </>}
                </div>
              </form>
            ) : table}
            {!g.id && <p className="muted small" style={{ padding: "0 18px 12px" }}>Asigna un proveedor a estos productos para poder crear la orden desde aquí.</p>}
            <details className="edit" style={{ padding: "0 18px 14px" }}>
              <summary>Texto para WhatsApp o correo</summary>
              <textarea readOnly defaultValue={text} style={{ minHeight: 70, width: "100%" }} aria-label="Texto del pedido" />
            </details>
          </div>
        );
      })}

      <div className="card">
        <details className="edit">
          <summary>Cómo se calcula</summary>
          <p className="muted small">
            <b>Venta/día</b>: lo vendido en los últimos 90 días (o desde que existe el producto). <b>Punto de pedido</b>: venta/día × (días de entrega del proveedor + {settings.safety_days} días de seguridad), nunca menos que el mínimo del producto.
            Cuando lo disponible más lo que viene en camino llega a ese punto, se sugiere pedir lo necesario para cubrir {settings.cover_days} días más, redondeado a empaques completos (bultos, cajas).
            <b> Urgente</b>: se agota antes de lo que tarda en llegar un pedido nuevo.
          </p>
          {admin && (
            <form action={saveSettings} className="fields">
              <input type="hidden" name="back" value="/reorder" />
              <label>{SETTINGS.safety_days.label}<input name="safety_days" inputMode="numeric" defaultValue={settings.safety_days} /></label>
              <label>{SETTINGS.cover_days.label}<input name="cover_days" inputMode="numeric" defaultValue={settings.cover_days} /></label>
              <button>Guardar</button>
            </form>
          )}
        </details>
      </div>
    </>
  );
}
