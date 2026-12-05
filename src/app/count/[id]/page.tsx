import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { currentUser, requireAdmin, requireWarehouse, seesFinance } from "@/lib/session";
import { InventoryError, listStock } from "@/lib/inventory";
import { COUNT_STATUS_LABEL, accuracyOf, approveCount, cancelCount, countLabel, countPlan, countedLines, getCount, needsRecount, reopenCount } from "@/lib/counts";
import { getSettings } from "@/lib/control";
import { allowsDecimals, unitShort } from "@/lib/units";
import { dateTime, fmtQty, money } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { CountSheet } from "@/components/CountSheet";
import { activePacks, packLabel } from "@/lib/codes";

export const dynamic = "force-dynamic";

const note = (f: FormData) => String(f.get("note") ?? "").trim().slice(0, 300) || null;

async function act(id: number, ok: string, fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { if (e instanceof InventoryError) redirect(msg(`/count/${id}`, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(`/count/${id}`, "ok", ok));
}

async function approveAction(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  let r: { adjusted: number; units: number };
  const { recount_pct } = await getSettings();
  try { r = await approveCount(id, me.id, { recountPct: recount_pct, recounted: formData.get("recounted") === "1" }); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(`/count/${id}`, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(`/count/${id}`, "ok", r.adjusted === 0 ? "Conteo aprobado: no había diferencias." : `Conteo aprobado: ${r.adjusted} productos ajustados.`));
}

async function reopen(formData: FormData) {
  "use server";
  await requireAdmin();
  const id = Number(formData.get("id"));
  await act(id, "Conteo devuelto para recontar.", () => reopenCount(id, note(formData)));
}

async function discard(formData: FormData) {
  "use server";
  const me = await requireWarehouse();
  const id = Number(formData.get("id"));
  const c = await getCount(id);
  // Whoever started it can discard it while counting; once sent, only an administrator.
  if (!c || (me.role !== "admin" && (c.status !== "open" || c.createdBy !== me.id))) redirect(msg(`/count/${id}`, "error", "Solo un administrador puede descartar este conteo."));
  await act(id, "Conteo descartado. No se ajustó nada.", () => cancelCount(id, me.id, note(formData)));
}

export default async function CountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireWarehouse();
  const me = (await currentUser())!;
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const id = Number(raw);
  if (!Number.isInteger(id)) notFound();
  const c = await getCount(id);
  if (!c) notFound();
  const admin = me.role === "admin", fin = seesFinance(me);
  const sub = [c.location.name, c.category ? `Solo ${c.category}` : "Toda la bodega", c.note, `Empezó ${dateTime(c.createdAt)}${c.createdByName ? ` · ${c.createdByName}` : ""}`].filter(Boolean).join(" · ");
  const canDiscard = c.status === "open" ? admin || c.createdBy === me.id : c.status === "submitted" && admin;

  const head = (
    <PageHead title={`${countLabel(c.id)} · ${COUNT_STATUS_LABEL[c.status]}`} sub={sub}>
      <Link className="btn ghost" href="/count">← Conteos</Link>
    </PageHead>
  );
  const discardBox = canDiscard && (
    <div className="card">
      <details className="edit">
        <summary>Descartar conteo</summary>
        <p className="muted small">No se ajusta nada y el conteo queda en el historial como descartado.</p>
        <form action={discard} className="fields">
          <input type="hidden" name="id" value={c.id} />
          <label>Motivo<input name="note" placeholder="Opcional" /></label>
          <button className="danger">Descartar</button>
        </form>
      </details>
    </div>
  );

  if (c.status === "open") {
    const [stock, lines, packs] = await Promise.all([listStock(c.locationId), countedLines(c.id), activePacks()]);
    const counted = new Map(lines.map((l) => [l.productId, l.counted]));
    const items = stock.filter((p) => (p.active || counted.has(p.id)) && (!c.category || (p.category ?? "Sin categoría") === c.category)).map((p) => ({
      id: p.id, name: p.name, sku: p.sku, barcode: p.barcode, category: p.category ?? "Sin categoría", unit: unitShort(p.unit),
      whole: !allowsDecimals(p.unit), counted: counted.get(p.id) ?? null,
      packs: packs.filter((k) => k.productId === p.id).map((k) => ({ code: k.barcode, qty: k.qty, label: packLabel(k, p.unit) })),
    }));
    return (
      <>
        {head}
        <Flash ok={one(sp.ok)} error={one(sp.error)} />
        {c.reviewNote && <p className="flash error">Devuelto para recontar: {c.reviewNote}</p>}
        <div className="card flush">
          {items.length === 0 ? <Empty title="No hay productos activos para contar" /> : <CountSheet countId={c.id} items={items} />}
        </div>
        {discardBox}
      </>
    );
  }

  const [rows, settings] = await Promise.all([countPlan(c.id, c.locationId), getSettings()]);
  const big = new Set(rows.filter((r) => needsRecount(r, settings.recount_pct)).map((r) => r.id));
  const acc = c.status === "approved" && c.accuracy != null ? c.accuracy : accuracyOf(rows);
  const lines = c.status === "approved" ? new Map((await countedLines(c.id)).map((l) => [l.productId, l.applied])) : null;
  const showAll = one(sp.all) === "1";
  const diffs = rows.filter((r) => r.diff !== 0);
  const shown = showAll ? rows : diffs;
  const missing = rows.filter((r) => r.diff < 0), extra = rows.filter((r) => r.diff > 0);
  const value = (list: typeof rows) => list.reduce((s, r) => s + r.diff * r.costCents, 0);

  return (
    <>
      {head}
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      {c.status === "submitted" && !admin && (
        <p className="flash ok">Enviado a revisión {c.submittedAt ? dateTime(c.submittedAt) : ""}{c.submittedByName ? ` por ${c.submittedByName}` : ""}. Un administrador revisará las diferencias y lo aprobará.</p>
      )}
      {c.status === "approved" && <p className="flash ok">Aprobado {c.reviewedAt ? dateTime(c.reviewedAt) : ""}{c.reviewedByName ? ` por ${c.reviewedByName}` : ""}: {c.adjusted ?? 0} productos ajustados.</p>}
      {c.status === "cancelled" && <p className="flash error">Descartado {c.reviewedAt ? dateTime(c.reviewedAt) : ""}{c.reviewedByName ? ` por ${c.reviewedByName}` : ""}{c.reviewNote ? ` — ${c.reviewNote}` : ""}. No se ajustó nada.</p>}

      {(admin || c.status === "approved") && (
        <div className="stats">
          <div className="stat"><span>Contados</span><b>{rows.length}</b><small>productos</small></div>
          <div className={"stat" + (acc == null ? "" : acc >= 97 ? " good" : acc >= 90 ? " warn" : " bad")}><span>Exactitud</span><b>{acc == null ? "—" : `${Math.round(acc)}%`}</b><small>{rows.length - diffs.length} coinciden sin diferencia</small></div>
          <div className={"stat" + (missing.length ? " bad" : "")}><span>Faltan</span><b>{missing.length}</b><small>{fin ? money(-value(missing)) + " a costo" : "productos con menos"}</small></div>
          <div className={"stat" + (extra.length ? " warn" : "")}><span>Sobran</span><b>{extra.length}</b><small>{fin ? money(value(extra)) + " a costo" : "productos con más"}</small></div>
        </div>
      )}

      <div className="card flush">
        <div className="card-head">
          <h2>{admin || c.status === "approved" ? (showAll ? "Todo lo contado" : "Diferencias") : "Lo que contaste"}</h2>
          {(admin || c.status === "approved") && <Link className="small" href={showAll ? `/count/${c.id}` : `/count/${c.id}?all=1`}>{showAll ? "Ver solo diferencias" : "Ver todo lo contado"}</Link>}
        </div>
        {!admin && c.status !== "approved" ? (
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Contado</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.id}><td><b>{r.name}</b><div className="muted small">{r.sku}</div></td><td className="num">{fmtQty(r.counted)} {unitShort(r.unit)}</td></tr>)}</tbody>
          </table></div>
        ) : shown.length === 0 ? <Empty title="Todo coincide">Lo contado es igual a lo que dice el sistema.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Sistema</th><th className="num">Contado</th><th className="num">Diferencia</th>{fin && <th className="num hide-sm">Valor</th>}{lines && <th className="num">Ajuste hecho</th>}</tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id}>
                <td><Link className="row" href={`/products/${r.productId}`}>{r.name}</Link><div className="muted small">{r.sku} · {r.category ?? "Sin categoría"}</div></td>
                <td className="num">{fmtQty(r.system)}</td>
                <td className="num">{fmtQty(r.counted)} {unitShort(r.unit)}</td>
                <td className="num">{r.diff === 0 ? "—" : <span className={"pill " + (r.diff < 0 ? "out" : "low")}>{r.diff > 0 ? "+" : ""}{fmtQty(r.diff)}</span>}{c.status === "submitted" && big.has(r.id) && <span className="tag warn">Recontar</span>}</td>
                {fin && <td className="num hide-sm">{r.diff === 0 ? "—" : money(r.diff * r.costCents)}</td>}
                {lines && <td className="num">{lines.get(r.productId) == null ? "—" : `${Number(lines.get(r.productId)) > 0 ? "+" : ""}${fmtQty(Number(lines.get(r.productId)))}`}</td>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {(admin || c.status === "approved") && <p className="muted small" style={{ padding: "0 16px 14px" }}>«Sistema» es lo que había en {c.location.name} cuando se contó cada producto. Lo que se vendió o recibió después se respeta al aprobar.</p>}
      </div>

      {c.status === "submitted" && admin && (
        <div className="grid2">
          <div className="card">
            <h2>Aprobar</h2>
            <p className="muted small">{diffs.length === 0 ? "No hay diferencias: se cierra el conteo sin ajustes." : `Se ajustan ${diffs.length} productos en ${c.location.name}. Queda registrado como «Ajuste» con la referencia ${countLabel(c.id)}.`}</p>
            {big.size > 0 && <p className="flash error" style={{ marginTop: 0 }}>{big.size === 1 ? "Un producto tiene" : `${big.size} productos tienen`} una diferencia mayor al {settings.recount_pct}% (marcados «Recontar»). Lo normal es devolverlo para recontar antes de aprobar.</p>}
            <form action={approveAction} className="fields">
              <input type="hidden" name="id" value={c.id} />
              {big.size > 0 && <label className="check"><input type="checkbox" name="recounted" value="1" required /> Ya se recontaron y las cantidades están bien</label>}
              <button>Aprobar y ajustar</button>
            </form>
          </div>
          <div className="card">
            <h2>Devolver para recontar</h2>
            <p className="muted small">Si algo se ve raro (por ejemplo, una diferencia muy grande), devuélvelo: lo contado se conserva y se puede corregir.</p>
            <form action={reopen} className="fields">
              <input type="hidden" name="id" value={c.id} />
              <label>Qué revisar<input name="note" placeholder="Ej. Volver a contar las toallas blancas" /></label>
              <button className="ghost">Devolver</button>
            </form>
          </div>
        </div>
      )}
      {discardBox}
    </>
  );
}
