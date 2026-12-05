import Link from "next/link";
import { Fragment } from "react";
import { requireWarehouse } from "@/lib/session";
import { listOrders, orderLabel } from "@/lib/sales";
import { byBin, loadOf, loadText, pickingList } from "@/lib/warehouse";
import { dateTime, fmtQty } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { type SP } from "@/lib/params";
import { Empty, PageHead } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";

export const dynamic = "force-dynamic";

const ids = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []).flatMap((x) => x.split(",")).map(Number).filter((n) => Number.isInteger(n) && n > 0);

export default async function Picking({ searchParams }: { searchParams: SP }) {
  const me = await requireWarehouse();
  const sp = await searchParams;
  const chosen = ids(sp.o);

  if (chosen.length === 0) {
    const pending = await listOrders({ status: "confirmed", locationId: me.locationId });
    return (
      <>
        <PageHead title="Alistamiento" sub="Elige los pedidos a alistar: sale una sola lista ordenada por ubicación para recorrer la bodega una vez." />
        <form className="card flush" action="/picking">
          {pending.length === 0 ? <Empty title="No hay pedidos por despachar" /> : (
            <>
              <div className="table-wrap"><table>
                <thead><tr><th style={{ width: 34 }} /><th>Pedido</th><th>Cliente</th><th className="hide-sm">Bodega</th><th className="num">Líneas</th><th className="hide-sm">Creado</th></tr></thead>
                <tbody>{pending.map((o) => (
                  <tr key={o.id}>
                    <td><input type="checkbox" name="o" value={o.id} defaultChecked aria-label={`Alistar ${orderLabel(o.id)}`} /></td>
                    <td>{orderLabel(o.id)}</td><td>{o.customer}{o.city ? <div className="muted small">{o.city}</div> : null}</td>
                    <td className="hide-sm">{o.location}</td><td className="num">{o.lines}</td><td className="hide-sm small">{dateTime(o.createdAt)}</td>
                  </tr>
                ))}</tbody>
              </table></div>
              <div style={{ padding: "12px 16px" }}><button>Generar lista</button></div>
            </>
          )}
        </form>
      </>
    );
  }

  const { orders, rows } = await pickingList(chosen);
  const live = orders.filter((o) => o.status === "confirmed");
  const gone = orders.filter((o) => o.status !== "confirmed");
  const many = live.length > 1;
  const load = loadOf(rows);
  const locs = [...new Set(rows.map((r) => r.location))];

  return (
    <div className="pick-sheet">
      <PageHead title={`Alistamiento · ${live.length} ${live.length === 1 ? "pedido" : "pedidos"}`} sub={`${rows.length} productos${loadText(load) ? ` · ${loadText(load)}` : ""} · impreso ${dateTime(new Date())}`}>
        <PrintButton />
        <Link className="btn ghost no-print" href="/picking">Cambiar pedidos</Link>
      </PageHead>
      {gone.length > 0 && <p className="flash error no-print">Ya no están por despachar: {gone.map((o) => orderLabel(o.id)).join(", ")}.</p>}
      <div className="card">
        <dl className="kv">{live.map((o) => (
          <Fragment key={o.id}><dt><Link href={`/orders/${o.id}`}>{orderLabel(o.id)}</Link></dt><dd>{o.customer}{o.city ? ` · ${o.city}` : ""}{o.notes ? <span className="muted"> · {o.notes}</span> : null}</dd></Fragment>
        ))}</dl>
      </div>
      {locs.map((loc) => {
        const list = rows.filter((r) => r.location === loc).sort((a, b) => byBin(a.bin, b.bin) || a.name.localeCompare(b.name));
        return (
          <div className="card flush" key={loc}>
            <div className="card-head"><h2>{loc}</h2><span className="muted small">{list.filter((r) => !r.bin).length ? `${list.filter((r) => !r.bin).length} sin ubicación (al final)` : "Ordenado por ubicación"}</span></div>
            <div className="table-wrap"><table>
              <thead><tr><th style={{ width: 30 }} /><th>Ubicación</th><th>Producto</th><th className="num">Cantidad</th><th className="hide-sm">Empaques</th>{many && <th className="hide-sm">Por pedido</th>}</tr></thead>
              <tbody>{list.map((r) => (
                <tr key={`${r.productId}:${r.locationId}`}>
                  <td><span className="box" aria-hidden /></td>
                  <td>{r.bin ? <span className="tag bin">{r.bin}</span> : <span className="muted">—</span>}</td>
                  <td className="prod"><b>{r.name}</b><div className="muted small">{r.sku}{r.barcode ? ` · ${r.barcode}` : ""}</div></td>
                  <td className="num"><b>{fmtQty(r.qty)}</b> {unitShort(r.unit)}</td>
                  <td className="hide-sm small">{r.packs ?? "—"}</td>
                  {many && <td className="hide-sm small">{r.perOrder.map((p) => `${orderLabel(p.orderId)}: ${fmtQty(p.qty)}`).join(" · ")}</td>}
                </tr>
              ))}</tbody>
            </table></div>
          </div>
        );
      })}
      <p className="muted small no-print">Al cargar, abre cada pedido y verifica con el escáner en «Despachar»: si falta algo, despacha lo que hay y el resto queda como saldo.</p>
    </div>
  );
}
