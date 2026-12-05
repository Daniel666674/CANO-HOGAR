import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { currentUser, requireAdmin, requireUser, seesFinance } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import { REASON_LABEL, cannotReverse, getMovement, movementLabel, reverseMovement } from "@/lib/control";
import { dateTime, fmtQty, money } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead, Qty, TypePill } from "@/components/ui";

export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<string, string> = {
  manual: "Registrado a mano (formulario o escáner)", order: "Pedido / remisión", import: "Recepción de contenedor",
  count: "Conteo físico aprobado", reversal: "Anulación de otro movimiento", po: "Recepción de orden de compra",
};

async function reverse(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  const back = `/movements/${id}`;
  let n = 0;
  try { n = await reverseMovement(id, me.id, String(formData.get("why") ?? "")); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", n > 1 ? "Traslado anulado: la mercancía volvió a la bodega de origen." : "Movimiento anulado: el stock quedó como antes."));
}

export default async function MovementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
  const me = (await currentUser())!;
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const id = Number(raw);
  if (!Number.isInteger(id)) notFound();
  const m = await getMovement(id);
  if (!m) notFound();
  const fin = seesFinance(me), admin = me.role === "admin";
  const blocked = cannotReverse(m);
  const unit = m.type === "sale" ? m.unitPriceCents : m.unitCostCents;

  return (
    <>
      <PageHead title={`${movementLabel(m.id)} · ${m.product}`} sub={`${dateTime(m.createdAt)} · ${m.location}${m.userName ? ` · ${m.userName}` : ""}`}>
        <Link className="btn ghost" href="/movements">← Movimientos</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="card">
        <dl className="kv">
          <dt>Tipo</dt><dd><TypePill type={m.type} />{m.reason && m.reason !== "anulacion" && <span className="tag">{REASON_LABEL[m.reason] ?? m.reason}</span>}</dd>
          <dt>Cantidad</dt><dd><Qty n={m.qtyChange} /> {unitShort(m.unit)}</dd>
          <dt>Producto</dt><dd><Link href={`/products/${m.productId}`}>{m.product}</Link> <span className="muted">{m.sku}</span></dd>
          {fin && unit != null && <><dt>{m.type === "sale" ? "Precio unitario" : "Costo unitario"}</dt><dd>{money(unit)} · total {money(Math.abs(m.qtyChange) * unit)}</dd></>}
          <dt>Origen</dt><dd>{SOURCE_LABEL[m.source] ?? m.source}</dd>
          {m.reference && <><dt>Referencia</dt><dd>{m.reference}</dd></>}
          {m.note && <><dt>Nota</dt><dd className="wrap">{m.note}</dd></>}
          {m.reversesId && <><dt>Anula a</dt><dd><Link href={`/movements/${m.reversesId}`}>{movementLabel(m.reversesId)}</Link></dd></>}
          {m.reversedBy && <><dt>Anulado por</dt><dd><Link href={`/movements/${m.reversedBy}`}>{movementLabel(m.reversedBy)}</Link></dd></>}
        </dl>
      </div>

      {admin && (
        <div className="card">
          <h2>Anular movimiento</h2>
          {blocked ? <p className="muted">{blocked}</p> : (
            <>
              <p className="muted small">
                Para errores de digitación (cantidad, producto o bodega equivocados). Se registra el movimiento contrario
                ({m.qtyChange > 0 ? "−" : "+"}{fmtQty(Math.abs(m.qtyChange))} {unitShort(m.unit)}{m.transferGroup ? ", en las dos bodegas del traslado" : ""}) y los dos quedan en el historial.
                Luego registra el movimiento correcto.
              </p>
              <form action={reverse} className="fields">
                <input type="hidden" name="id" value={m.id} />
                <label className="grow">Motivo<input name="why" required minLength={3} maxLength={200} placeholder="Ej. Se digitó 100 en vez de 10" /></label>
                <button className="danger">Anular</button>
              </form>
            </>
          )}
        </div>
      )}
    </>
  );
}
