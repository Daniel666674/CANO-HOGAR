import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { customers } from "@/db/schema";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { customerRow, customerSchema } from "@/lib/customer-form";
import { customerSummaries, listOrders, listPayments, openReceivables, orderLabel, remisionLabel, PAYMENT_METHOD_LABEL } from "@/lib/sales";
import { dateTime, money } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { CustomerFields } from "@/components/CustomerFields";
import { customerFormOptions } from "@/lib/price-lists";
import { OrderStatusPill, shortDate } from "@/components/sales-ui";
import { ShareDoc } from "@/components/ShareDoc";
import { CopyLink } from "@/components/CopyLink";
import { disableStoreLink, renewStoreLink, storeLink } from "@/lib/portal";
import { waLink, waPhone } from "@/lib/whatsapp";
import { priceLists, users } from "@/db/schema";
import { taxIdProblem } from "@/lib/tax-id";
import { ago, reminderFor, remindersOf } from "@/lib/reminders";
import { ACTIVITY_KINDS, activitiesFor, completeFollowUp, logActivity } from "@/lib/crm";
import { addDays, listQuotes, QUOTE_LABEL, QUOTE_TONE, quoteLabel } from "@/lib/quotes";
import { shortDay, todayISO } from "@/lib/format";
import { InventoryError } from "@/lib/errors";

export const dynamic = "force-dynamic";

async function updateCustomer(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id"));
  const back = `/customers/${id}`;
  const p = customerSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) redirect(msg(back, "error", p.error.issues[0].message));
  const dup = await taxIdProblem("customer", p.data.nit, formData, id);
  if (dup) redirect(msg(back, "error", dup));
  await db.update(customers).set(customerRow(p.data, seesFinance(me))).where(eq(customers.id, id));
  redirect(msg(back, "ok", "Cliente actualizado."));
}

async function toggleCustomer(formData: FormData) {
  "use server";
  await requireUser();
  const id = Number(formData.get("id"));
  await db.update(customers).set({ active: formData.get("activate") === "1" }).where(eq(customers.id, id));
  redirect(`/customers/${id}`);
}

async function storeAction(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id"));
  if (me.role === "bodega") redirect(msg(`/customers/${id}`, "error", "La tienda en línea la manejan ventas y administración."));
  const what = String(formData.get("what"));
  if (what === "renew") await renewStoreLink(id);
  else if (what === "off") await disableStoreLink(id);
  else await storeLink(id);
  redirect(msg(`/customers/${id}`, "ok", what === "off" ? "Tienda desactivada para este cliente: su enlace ya no abre." : what === "renew" ? "Enlace nuevo creado: el anterior dejó de funcionar." : "Enlace de la tienda creado. Envíaselo por WhatsApp.") + "#tienda");
}

async function logContact(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("customerId"));
  const back = `/customers/${id}#seguimiento`;
  if (me.role === "bodega") redirect(back);
  try {
    await logActivity({ customerId: id, userId: me.id, kind: String(formData.get("kind") ?? "nota"), note: String(formData.get("note") ?? ""),
      nextStep: String(formData.get("nextStep") ?? ""), dueOn: String(formData.get("dueOn") ?? "") || null, closeOpen: formData.get("closeOpen") === "1" });
  } catch (e) { if (e instanceof InventoryError) redirect(msg(`/customers/${id}`, "error", e.message)); throw e; }
  redirect(msg(`/customers/${id}`, "ok", "Contacto registrado."));
}

async function closeFollowUp(formData: FormData) {
  "use server";
  await requireUser();
  await completeFollowUp(Number(formData.get("id")));
  redirect(msg(`/customers/${Number(formData.get("customerId"))}`, "ok", "Seguimiento cerrado."));
}

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const me = await requireUser();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const id = Number(raw);
  if (!Number.isInteger(id)) notFound();
  const [c] = await db.select().from(customers).where(eq(customers.id, id));
  if (!c) notFound();
  const fin = seesFinance(await currentUser());
  const [orderRows, open, pays, sums] = await Promise.all([
    listOrders({ customerId: id, limit: 50 }), fin ? openReceivables(id) : Promise.resolve([]),
    fin ? listPayments({ customerId: id, limit: 30 }) : Promise.resolve([]), customerSummaries(),
  ]);
  const s = sums.get(id);
  const [rem, sent] = fin ? await Promise.all([reminderFor(id), remindersOf(id)]) : [null, []];
  const overLimit = fin && c.creditLimitCents != null && (s?.open ?? 0) > c.creditLimitCents;

  return (
    <>
      <PageHead title={c.name} sub={[c.nit && `NIT ${c.nit}`, c.city, c.creditDays === 0 ? "Contado" : `Crédito ${c.creditDays} días`].filter(Boolean).join(" · ")}>
        {!c.active && <span className="pill">Inactivo</span>}
        {c.active && <Link className="btn" href={`/orders/new?customer=${id}`}>Nuevo pedido</Link>}
        {fin && <Link className="btn ghost" href={`/payments?customer=${id}#registrar`}>Registrar pago</Link>}
        <Link className="btn ghost" href="/customers">← Clientes</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      {fin && (
        <div className="stats">
          <div className="stat"><span>Por cobrar</span><b>{money(s?.open ?? 0)}</b><small>{open.length} remisiones abiertas</small></div>
          <div className={"stat" + (s?.overdue ? " bad" : " good")}><span>Vencido</span><b>{money(s?.overdue ?? 0)}</b><small>{s?.max_days ? `El más antiguo: ${s.max_days} días` : "Nada vencido"}</small></div>
          <div className="stat"><span>Saldo a favor</span><b>{money(s?.credit ?? 0)}</b><small>Se aplica solo al próximo despacho</small></div>
          <div className={"stat" + (overLimit ? " warn" : "")}><span>Cupo</span><b>{c.creditLimitCents != null ? money(c.creditLimitCents) : "Sin límite"}</b><small>{overLimit ? "Cupo excedido" : c.creditLimitCents != null ? `Disponible ${money(c.creditLimitCents - (s?.open ?? 0))}` : " "}</small></div>
        </div>
      )}

      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Datos de contacto</h2>
          <dl className="kv">
            <dt>Contacto</dt><dd>{c.contact ?? "—"}</dd>
            <dt>Teléfono</dt><dd>{c.phone ?? "—"}</dd>
            <dt>Correo</dt><dd>{c.email ?? "—"}</dd>
            <dt>Entrega</dt><dd>{[c.address, c.city].filter(Boolean).join(", ") || "—"}</dd>
            {c.notes && <><dt>Notas</dt><dd>{c.notes}</dd></>}
          </dl>
        </div>
        {fin && (
          <div className="card flush">
            <div className="card-head"><h2>Remisiones por cobrar</h2></div>
            {open.length === 0 ? <Empty title="Al día">No debe nada.</Empty> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Remisión</th><th>Vence</th><th className="num">Saldo</th></tr></thead>
                <tbody>{open.map((r) => (
                  <tr key={r.id}>
                    <td><Link className="row" href={`/orders/${r.id}`}>{remisionLabel(r.remision_number)}</Link>{r.invoice_number && <div className="muted small">FE {r.invoice_number}</div>}</td>
                    <td>{shortDate(r.due_date)}{r.days_overdue > 0 && <div><span className="pill out">{r.days_overdue} días vencida</span></div>}</td>
                    <td className="num">{money(r.balance)}{r.paid > 0 && <div className="muted small">de {money(r.total)}</div>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </div>
        )}
      </div>

      {fin && rem && (
        <div className="card">
          <h2>Estado de cuenta y recordatorio de pago</h2>
          <p className="muted small">{rem.total > 0 ? `WhatsApp abre el chat con el saldo de ${money(rem.total)}${rem.overdue ? ` (${money(rem.overdue)} vencido)` : ""}, el detalle por remisión y el enlace al estado de cuenta en PDF.` : "Está al día: puedes enviarle su estado de cuenta igual."}</p>
          <ShareDoc variants={[{ label: "Estado de cuenta", url: rem.url, message: rem.message }]} phone={rem.phone} fileName={`Estado de cuenta ${c.name}.pdf`} waHref={`/customers/${id}/remind`} />
          {sent.length > 0 && <p className="muted small" style={{ marginTop: 8 }}>Recordatorios enviados: {sent.map((r) => `${ago(r.sentAt)} (${money(r.amountCents)})`).join(" · ")}</p>}
        </div>
      )}

      <div className="card flush">
        <div className="card-head"><h2>Pedidos</h2><Link className="small" href={`/orders?q=${encodeURIComponent(c.name)}`}>Ver en Pedidos</Link></div>
        {orderRows.length === 0 ? <Empty title="Sin pedidos todavía" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Pedido</th><th>Estado</th><th className="hide-sm">Fecha</th><th>Remisión</th>{fin && <th className="num">Total</th>}</tr></thead>
            <tbody>{orderRows.map((o) => (
              <tr key={o.id}>
                <td><Link className="row" href={`/orders/${o.id}`}>{orderLabel(o.id)}</Link>{o.customerRef && <div className="muted small">OC {o.customerRef}</div>}</td>
                <td><OrderStatusPill status={o.status} /></td>
                <td className="hide-sm">{dateTime(o.createdAt)}</td>
                <td>{remisionLabel(o.remisionNumber)}</td>
                {fin && <td className="num">{money(o.totalCents)}</td>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      {fin && (
        <div className="card flush">
          <div className="card-head"><h2>Pagos recibidos</h2></div>
          {pays.length === 0 ? <Empty title="Sin pagos registrados" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Fecha</th><th className="num">Valor</th><th>Medio</th><th className="hide-sm">Cuenta</th><th className="hide-sm">Aplicado a</th></tr></thead>
              <tbody>{pays.map((p) => (
                <tr key={p.id} style={p.voidedAt ? { opacity: .5, textDecoration: "line-through" } : undefined}>
                  <td>{shortDate(p.receivedOn)}</td><td className="num">{money(p.amountCents)}</td>
                  <td>{PAYMENT_METHOD_LABEL[p.method]}{p.reference && <div className="muted small">{p.reference}</div>}</td>
                  <td className="hide-sm">{p.account ?? "—"}</td>
                  <td className="hide-sm wrap small">{p.voidedAt ? "Anulado" : p.applyTo ?? "Saldo a favor"}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}

      {me.role !== "bodega" && <SalesCard id={c.id} />}
      {me.role !== "bodega" && <StoreCard c={c} />}

      <div className="card">
        <details className="edit">
          <summary>Editar cliente</summary>
          <form action={updateCustomer} className="fields" style={{ marginTop: 6 }}>
            <input type="hidden" name="id" value={id} />
            <CustomerFields c={c} finance={fin} {...(fin ? await customerFormOptions() : {})} />
            <button>Guardar cambios</button>
          </form>
        </details>
        <form action={toggleCustomer} style={{ marginTop: 14 }}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="activate" value={c.active ? "0" : "1"} />
          <button className={c.active ? "danger sm" : "sm"}>{c.active ? "Desactivar cliente" : "Reactivar cliente"}</button>
        </form>
      </div>
    </>
  );
}

async function StoreCard({ c }: { c: typeof customers.$inferSelect }) {
  const id = c.id;
        const url = c.portalVersion != null ? await storeLink(id) : null;
        const [list] = c.priceListId ? await db.select({ name: priceLists.name }).from(priceLists).where(eq(priceLists.id, c.priceListId)) : [];
        const [seller] = c.sellerId ? await db.select({ name: users.name }).from(users).where(eq(users.id, c.sellerId)) : [];
        const text = `Hola${c.contact ? ` ${c.contact.split(" ")[0]}` : ""}, le saludamos de Cano Hogar. Esta es su tienda en línea, con sus precios: puede ver qué hay disponible, hacer pedidos a cualquier hora y consultar su cuenta.\n${url}`;
        return (
          <div className="card" id="tienda">
            <div className="card-head-inline"><h2>Tienda en línea</h2><span className="muted small">{[list ? `Lista ${list.name}` : "Precio de lista", seller ? `Vendedor: ${seller.name}` : null].filter(Boolean).join(" · ")}</span></div>
            {url ? (
              <>
                <p className="small muted">El cliente abre este enlace (sin contraseña) y ve el catálogo con sus precios, hace pedidos y consulta su cuenta. {c.portalLastSeenAt ? `Última visita: ${dateTime(c.portalLastSeenAt)}.` : "Aún no lo ha abierto."}</p>
                <CopyLink url={url} />
                <div className="row-actions">
                  <a className="btn sm" href={waLink(waPhone(c.phone), text)} target="_blank" rel="noreferrer">Enviar por WhatsApp</a>
                  <a className="btn sm ghost" href={url} target="_blank" rel="noreferrer">Ver como el cliente</a>
                  <form action={storeAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="what" value="renew" /><button className="btn sm ghost">Cambiar enlace</button></form>
                  <form action={storeAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="what" value="off" /><button className="btn sm danger">Desactivar</button></form>
                </div>
              </>
            ) : (
              <form action={storeAction} className="row-actions">
                <p className="small muted">Dale a este cliente su propia tienda: ve el catálogo con sus precios y lo que hay disponible, pide a cualquier hora y consulta su cuenta. Los pedidos llegan a «Pedidos de la tienda» para aprobarlos.</p>
                <input type="hidden" name="id" value={id} /><input type="hidden" name="what" value="make" />
                <button className="btn sm">Crear enlace de la tienda</button>
              </form>
            )}
          </div>
        );
}

/** Quotes and the follow-up history with this customer (salespeople and administrators). */
async function SalesCard({ id }: { id: number }) {
  const [quotes, acts] = await Promise.all([listQuotes({ customerId: id, limit: 10 }), activitiesFor(id)]);
  const today = todayISO();
  return (
    <>
      <div className="card flush">
        <div className="card-head"><h2>Cotizaciones</h2><Link className="btn ghost small" href={`/quotes/new?customer=${id}`}>+ Cotizar</Link></div>
        {quotes.length === 0 ? <div className="pad muted small">Aún no hay cotizaciones para este cliente.</div> : (
          <div className="table-wrap"><table>
            <tbody>{quotes.map((q) => (
              <tr key={q.id}>
                <td><Link className="row" href={`/quotes/${q.id}`}><b>{quoteLabel(q.id)}</b></Link><div className="muted small">{dateTime(q.createdAt)} · vence {shortDay(q.validUntil)}</div></td>
                <td><span className={"pill " + QUOTE_TONE[q.view]}>{QUOTE_LABEL[q.view]}</span>{q.viewedAt && q.view === "abierta" ? <div className="muted small">👁 vista</div> : null}</td>
                <td className="num">{money(q.totalCents)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <div className="card" id="seguimiento">
        <h2>Seguimiento</h2>
        <form action={logContact} className="fields">
          <input type="hidden" name="customerId" value={id} />
          <label>Tipo<select name="kind">{Object.entries(ACTIVITY_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="grow">Qué pasó<input name="note" required maxLength={1000} placeholder="Ej. Llamé, quiere precio por 50 cobijas king" /></label>
          <label className="grow">Próximo paso (opcional)<input name="nextStep" maxLength={200} placeholder="Ej. Enviar cotización" /></label>
          <label>Para el<input type="date" name="dueOn" min={today} defaultValue={addDays(today, 3)} /></label>
          <label className="check"><input type="checkbox" name="closeOpen" value="1" defaultChecked /> Cerrar lo pendiente</label>
          <button>Registrar</button>
        </form>
        {acts.length > 0 && (
          <ul className="crm-timeline" style={{ marginTop: 14 }}>{acts.map((a) => (
            <li key={a.id}>
              <div><b>{ACTIVITY_KINDS[a.kind as keyof typeof ACTIVITY_KINDS] ?? a.kind}</b> · {a.note}</div>
              <div className="muted small">{dateTime(a.createdAt)}{a.user ? ` · ${a.user}` : ""}
                {a.dueOn && (a.doneAt ? <> · ✓ {a.nextStep}</> : <> · <span className={a.dueOn < today ? "out" : ""}>Próximo: {a.nextStep} ({shortDay(a.dueOn)})</span></>)}
              </div>
              {a.dueOn && !a.doneAt && (
                <form action={closeFollowUp} style={{ marginTop: 6 }}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="customerId" value={id} /><button className="ghost small">✓ Hecho</button></form>
              )}
            </li>
          ))}</ul>
        )}
      </div>
    </>
  );
}
