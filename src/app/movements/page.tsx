import Link from "next/link";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { listLocations, listStock, movementsPage, type MovementType } from "@/lib/inventory";
import { movementType } from "@/db/schema";
import { MOVEMENT_LABEL, dateTime, money } from "@/lib/format";
import { numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, MoveTags, PageHead, Pager, Qty, TypePill } from "@/components/ui";
import { MovementForm } from "@/components/MovementForm";

export const dynamic = "force-dynamic";

export default async function Movements({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const fin = seesFinance(await currentUser());
  const type = movementType.enumValues.find((t) => t === one(sp.type)) as MovementType | undefined;
  const f = { type, productId: numParam(sp.product), locationId: numParam(sp.loc), from: one(sp.from), to: one(sp.to), q: one(sp.q), reason: one(sp.reason), page: numParam(sp.page) ?? 1 };
  const [products, locations, data] = await Promise.all([listStock(), listLocations(), movementsPage({ ...f, pageSize: 25 })]);
  const qs = (page: number) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ type: f.type, product: f.productId, loc: f.locationId, from: f.from, to: f.to, q: f.q, reason: f.reason, page: page > 1 ? page : undefined })) if (v) p.set(k, String(v));
    return p.toString();
  };

  return (
    <>
      <PageHead title="Movimientos" sub="Cada entrada, salida o ajuste queda registrado. El stock nunca se edita a mano: un error se anula desde el movimiento (toca la fecha).">
        <a className="btn ghost" href={`/api/export/movements?${qs(1)}`}>Exportar</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="card">
        <h2>Registrar movimiento</h2>
        <MovementForm finance={fin} products={products} locations={locations} back="/movements" />
      </div>

      <form className="filters" action="/movements">
        <label className="grow">Buscar<input type="search" name="q" defaultValue={f.q} placeholder="Producto, SKU o referencia" /></label>
        <label>Tipo<select name="type" defaultValue={f.type ?? ""}><option value="">Todos</option>{movementType.enumValues.map((t) => <option key={t} value={t}>{MOVEMENT_LABEL[t]}</option>)}</select></label>
        <label>Producto<select name="product" defaultValue={f.productId ?? ""}><option value="">Todos</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {locations.length > 1 && <label>Bodega<select name="loc" defaultValue={f.locationId ?? ""}><option value="">Todas</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
        {f.reason && <input type="hidden" name="reason" value={f.reason} />}
        <label>Desde<input type="date" name="from" defaultValue={f.from} /></label>
        <label>Hasta<input type="date" name="to" defaultValue={f.to} /></label>
        <button>Filtrar</button>
        <Link className="btn ghost" href="/movements">Limpiar</Link>
      </form>

      <div className="card flush">
        {data.rows.length === 0 ? <Empty title="Sin movimientos">No hay registros con estos filtros.</Empty> : (
          <>
            <div className="table-wrap"><table>
              <thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th className="num">Cant.</th>{fin && <th className="num hide-sm">Unitario</th>}<th className="hide-sm">Bodega</th><th className="hide-sm">Registró</th><th className="hide-sm">Referencia</th><th className="hide-sm">Nota</th></tr></thead>
              <tbody>{data.rows.map((m) => (
                <tr key={m.id}>
                  <td><Link className="muted" href={`/movements/${m.id}`}>{dateTime(m.createdAt)}</Link></td>
                  <td className="prod"><Link className="row" href={`/products/${m.productId}`}>{m.product}</Link><div className="muted small">{m.sku}</div></td>
                  <td><TypePill type={m.type} /><MoveTags m={m} /></td><td className="num"><Qty n={m.qtyChange} /></td>
                  {fin && <td className="num hide-sm">{m.type === "sale" && m.unitPriceCents != null ? money(m.unitPriceCents) : m.unitCostCents != null ? money(m.unitCostCents) : "—"}</td>}
                  <td className="hide-sm">{m.location}</td><td className="hide-sm">{m.userName ?? "—"}</td><td className="hide-sm clip" title={m.reference ?? ""}>{m.reference ?? ""}</td><td className="hide-sm clip" title={m.note ?? ""}>{m.note ?? ""}</td>
                </tr>
              ))}</tbody>
            </table></div>
            <Pager page={data.page} pages={data.pages} total={data.total} href={(p) => `/movements?${qs(p)}`} />
          </>
        )}
      </div>
    </>
  );
}
