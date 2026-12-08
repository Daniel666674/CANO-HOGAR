import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { myLocations, requireUser, seesFinance, seesPrices } from "@/lib/session";
import { defaultLocationId, listLocations } from "@/lib/inventory";
import { InventoryError } from "@/lib/errors";
import { convertQuote, copyQuote, getQuote, loseQuote, LOST_REASONS, QUOTE_LABEL, QUOTE_TONE, quoteLabel, quoteUrl } from "@/lib/quotes";
import { orderLabel, remisionLabel } from "@/lib/sales";
import { dateTime, fmtQty, money, shortDay } from "@/lib/format";
import { docUrl, greeting, waLink, waPhone } from "@/lib/whatsapp";
import { getAllSettings } from "@/lib/settings";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { CopyLink } from "@/components/CopyLink";

export const dynamic = "force-dynamic";

async function convert(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id"));
  let orderId = 0;
  try { orderId = await convertQuote(id, me, Number(formData.get("locationId")), formData.get("overrideCredit") === "1"); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(`/quotes/${id}`, "error", e.message)); throw e; }
  redirect(msg(`/orders/${orderId}`, "ok", `¡Cotización ganada! Quedó como ${orderLabel(orderId)} con los precios cotizados y la mercancía apartada.`));
}

async function lose(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id"));
  const reason = [String(formData.get("reason") ?? ""), String(formData.get("detail") ?? "").trim()].filter(Boolean).join(": ");
  try { await loseQuote(id, me.id, reason); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(`/quotes/${id}`, "error", e.message)); throw e; }
  redirect(msg(`/quotes/${id}`, "ok", "Marcada como perdida. El motivo queda en el resumen de Cotizaciones."));
}

async function copy(formData: FormData) {
  "use server";
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const id = Number(formData.get("id"));
  let n = 0;
  try { n = await copyQuote(id, me, (await getAllSettings()).quote_valid_days); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(`/quotes/${id}`, "error", e.message)); throw e; }
  redirect(msg(`/quotes/${n}`, "ok", `${quoteLabel(n)} creada con los precios de hoy. Revísala y envíala.`));
}

export default async function QuotePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const q = await getQuote(Number(id));
  if (!q) notFound();
  const fin = seesFinance(me);
  const [locs, def, s, url, pdf] = await Promise.all([listLocations(), defaultLocationId(), getAllSettings(), quoteUrl(q.id), docUrl({ t: "cot", id: q.id, p: 1 })]);
  const places = myLocations(me, locs);
  const c = q.customer, label = quoteLabel(q.id);
  const text = `${greeting(c, s.company_name)} Le comparto la cotización ${label} por ${money(q.totalCents)}, válida hasta el ${shortDay(q.validUntil)}. Puede verla y aceptarla aquí: ${url}`;
  const open = q.status === "abierta" || q.status === "aceptada";
  const listTotal = q.lines.reduce((t, l) => t + Math.round(l.qty * Math.max(l.listPriceCents, l.unitPriceCents)), 0);
  const cost = q.lines.reduce((t, l) => t + Math.round(l.qty * l.costCents), 0);
  return (
    <>
      <PageHead title={label} sub={`${c.name}${c.city ? ` · ${c.city}` : ""}`}>
        <Link className="btn ghost" href="/quotes">← Cotizaciones</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="card">
        <div className="card-head-inline">
          <span className={"pill " + QUOTE_TONE[q.view]}>{QUOTE_LABEL[q.view]}</span>
          <span className="muted small">Creada {dateTime(q.createdAt)} · vence {shortDay(q.validUntil)}{q.seller ? ` · ${q.seller.name}` : ""}</span>
        </div>
        <p className="small" style={{ margin: "10px 0" }}>
          {q.acceptedAt ? <>✅ <b>El cliente la aceptó</b> el {dateTime(q.acceptedAt)}. Conviértela en pedido.</>
            : q.viewedAt ? <>👁 El cliente la abrió el {dateTime(q.viewedAt)}.</>
            : q.view === "abierta" ? <>El cliente aún no la ha abierto.</> : null}
          {q.order && <> Pedido <Link href={`/orders/${q.order.id}`}>{orderLabel(q.order.id)}</Link>{q.order.remisionNumber ? ` · ${remisionLabel(q.order.remisionNumber)}` : ""}.</>}
          {q.lostReason && <> Motivo: {q.lostReason}.</>}
        </p>
        <div className="row-actions">
          <a className="btn" href={waLink(waPhone(c.phone), text)} target="_blank" rel="noreferrer">Enviar por WhatsApp</a>
          <a className="btn ghost" href={pdf} target="_blank" rel="noreferrer">PDF</a>
          <a className="btn ghost" href={url} target="_blank" rel="noreferrer">Ver como el cliente</a>
        </div>
        <CopyLink url={url} />
      </div>

      <div className="card flush">
        <div className="table-wrap"><table>
          <thead><tr><th>Producto</th><th className="num">Cantidad</th><th className="num">Precio lista</th><th className="num">Precio cotizado</th><th className="num">Subtotal</th>{fin && <th className="num">Margen</th>}</tr></thead>
          <tbody>{q.lines.map((l) => {
            const disc = l.listPriceCents > l.unitPriceCents ? Math.round((1 - l.unitPriceCents / l.listPriceCents) * 100) : 0;
            const m = l.unitPriceCents > 0 ? (l.unitPriceCents - l.costCents) / l.unitPriceCents : null;
            return (
              <tr key={l.id}>
                <td><Link className="row" href={`/products/${l.productId}`}>{l.name}</Link><div className="muted small">{l.sku}{!l.active ? " · inactivo" : ""}</div></td>
                <td className="num">{fmtQty(l.qty)} {l.unit}</td>
                <td className="num muted">{money(l.listPriceCents)}</td>
                <td className="num">{money(l.unitPriceCents)}{disc > 0 && <div className="small muted">−{disc}%</div>}</td>
                <td className="num">{money(Math.round(l.qty * l.unitPriceCents))}</td>
                {fin && <td className={"num" + (m != null && m < 0 ? " out" : "")}>{m == null || !l.costCents ? "—" : `${Math.round(m * 100)} %`}</td>}
              </tr>
            );
          })}</tbody>
          <tfoot>
            <tr><td colSpan={4}><b>Total</b>{listTotal > q.totalCents && <span className="muted small"> · el cliente ahorra {money(listTotal - q.totalCents)}</span>}</td><td className="num"><b>{money(q.totalCents)}</b></td>{fin && <td className="num">{cost && q.totalCents ? `${Math.round((1 - cost / q.totalCents) * 100)} %` : "—"}</td>}</tr>
          </tfoot>
        </table></div>
        {q.notes && <div className="pad small">📝 {q.notes}</div>}
      </div>

      {open && (
        <div className="card">
          <h2>Convertir en pedido</h2>
          <p className="small muted">Se crea el pedido con los precios cotizados y se aparta la mercancía.{q.view === "vencida" && !fin ? " Esta cotización está vencida: solo un administrador puede convertirla." : ""}</p>
          <form action={convert} className="fields inline">
            <input type="hidden" name="id" value={q.id} />
            {places.length > 1 ? (
              <label>Despachar desde<select name="locationId" defaultValue={me.locationId ?? def}>{places.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
            ) : <input type="hidden" name="locationId" value={places[0]?.id ?? def} />}
            {fin && <label className="check"><input type="checkbox" name="overrideCredit" value="1" /> Autorizar aunque supere el cupo</label>}
            <button>Crear pedido</button>
          </form>
          <details style={{ marginTop: 12 }}>
            <summary className="small">Se perdió</summary>
            <form action={lose} className="fields inline">
              <input type="hidden" name="id" value={q.id} />
              <label>Motivo<select name="reason">{LOST_REASONS.map((r) => <option key={r}>{r}</option>)}</select></label>
              <label className="grow">Detalle (opcional)<input name="detail" maxLength={200} placeholder="Ej. otro proveedor le dio 5% menos" /></label>
              <button className="danger">Marcar perdida</button>
            </form>
          </details>
        </div>
      )}
      {(q.view === "vencida" || q.status === "perdida") && (
        <form action={copy} className="card">
          <input type="hidden" name="id" value={q.id} />
          <p className="small">¿El cliente sigue interesado? Haz una nueva con los mismos productos y los precios de hoy.</p>
          <button className="ghost">Hacer una nueva con precios de hoy</button>
        </form>
      )}
    </>
  );
}
