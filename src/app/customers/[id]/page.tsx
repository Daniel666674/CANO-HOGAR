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
import { OrderStatusPill, shortDate } from "@/components/sales-ui";
import { ShareDoc } from "@/components/ShareDoc";
import { taxIdProblem } from "@/lib/tax-id";
import { ago, reminderFor, remindersOf } from "@/lib/reminders";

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

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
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

      <div className="card">
        <details className="edit">
          <summary>Editar cliente</summary>
          <form action={updateCustomer} className="fields" style={{ marginTop: 6 }}>
            <input type="hidden" name="id" value={id} />
            <CustomerFields c={c} finance={fin} />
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
