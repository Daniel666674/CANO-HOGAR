import Link from "next/link";
import { requireUser, currentUser, seesFinance } from "@/lib/session";
import { PO_STATUS_LABEL, listPurchaseOrders, poLabel } from "@/lib/purchase-orders";
import { dateTime, money, shortDay, todayISO } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const TONE = { open: "low", partial: "adj", closed: "in", cancelled: "" } as const;

export default async function PurchaseOrders({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const me = await currentUser();
  const fin = seesFinance(me), admin = me?.role === "admin";
  const rows = await listPurchaseOrders();
  const active = rows.filter((r) => r.status === "open" || r.status === "partial");
  const today = todayISO();
  const late = active.filter((r) => r.expectedOn && r.expectedOn < today);

  return (
    <>
      <PageHead title="Órdenes de compra" sub="Pedidos a proveedores nacionales. Se reciben en una o varias entregas; lo que falta cuenta como «en camino».">
        {admin && <Link className="btn" href="/purchase-orders/new">Nueva orden</Link>}
        <Link className="btn ghost" href="/reorder">Por reponer</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="stats">
        <div className="stat"><span>Abiertas</span><b>{active.length}</b><small>esperando mercancía</small></div>
        <div className={"stat" + (late.length ? " bad" : " good")}><span>Atrasadas</span><b>{late.length}</b><small>pasó la fecha de entrega</small></div>
        {fin && <div className="stat"><span>Valor por recibir</span><b>{money(active.reduce((s, r) => s + r.totalCents * (1 - r.progress), 0))}</b><small>a costo pactado</small></div>}
      </div>
      <div className="card flush">
        {rows.length === 0 ? <Empty title="Aún no hay órdenes de compra">{admin ? <>Créala aquí o desde <Link href="/reorder">Por reponer</Link>.</> : "Un administrador las crea."}</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Orden</th><th>Proveedor</th><th>Estado</th><th className="num">Recibido</th><th>Entrega</th>{fin && <th className="num hide-sm">Total</th>}<th className="hide-sm">Creada</th></tr></thead>
            <tbody>{rows.map((r) => {
              const isLate = (r.status === "open" || r.status === "partial") && r.expectedOn && r.expectedOn < today;
              return (
                <tr key={r.id}>
                  <td><Link className="row" href={`/purchase-orders/${r.id}`}>{poLabel(r.id)}</Link><div className="muted small">{r.lines} productos{r.supplierRef ? ` · ${r.supplierRef}` : ""}</div></td>
                  <td className="prod">{r.supplier}<div className="muted small">{r.location}</div></td>
                  <td><span className={"pill " + TONE[r.status]}>{PO_STATUS_LABEL[r.status]}</span></td>
                  <td className="num">{Math.round(r.progress * 100)}%</td>
                  <td>{r.expectedOn ? <span className={isLate ? "qty-out" : undefined}>{shortDay(r.expectedOn)}{isLate ? " · atrasada" : ""}</span> : "—"}</td>
                  {fin && <td className="num hide-sm">{money(r.totalCents)}</td>}
                  <td className="hide-sm">{dateTime(r.createdAt)}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
