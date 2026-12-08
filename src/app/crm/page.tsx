import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, seesFinance, seesPrices } from "@/lib/session";
import { ACTIVITY_KINDS, completeFollowUp, followUps, logActivity, portfolio } from "@/lib/crm";
import { InventoryError } from "@/lib/errors";
import { db } from "@/db";
import { users } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { money, shortDay, todayISO } from "@/lib/format";
import { addDays } from "@/lib/quotes";
import { greeting, waLink, waPhone } from "@/lib/whatsapp";
import { getAllSettings } from "@/lib/settings";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function done(formData: FormData) {
  "use server";
  await requireUser();
  await completeFollowUp(Number(formData.get("id")));
  redirect(msg(String(formData.get("back") || "/crm"), "ok", "Listo, seguimiento cerrado."));
}

async function log(formData: FormData) {
  "use server";
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const back = String(formData.get("back") || "/crm");
  try {
    await logActivity({
      customerId: Number(formData.get("customerId")), userId: me.id, kind: String(formData.get("kind") ?? "nota"), note: String(formData.get("note") ?? ""),
      nextStep: String(formData.get("nextStep") ?? ""), dueOn: String(formData.get("dueOn") ?? "") || null, closeOpen: formData.get("closeOpen") === "1",
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", "Contacto registrado."));
}

const ago = (d: number | null) => (d == null ? "Nunca ha comprado" : d === 0 ? "Hoy" : d === 1 ? "Ayer" : `Hace ${d} días`);

export default async function Crm({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const sp = await searchParams;
  const admin = seesFinance(me);
  const all = one(sp.de) === "todos";
  // Salespeople see their own customers; administrators pick a salesperson or everyone.
  const sellerId = admin ? numParam(sp.v) : all ? undefined : me.id;
  const [rows, tasks, sellers, s] = await Promise.all([
    portfolio(sellerId), followUps(admin ? sellerId : me.id),
    admin ? db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.role, "vendedor"), eq(users.active, true))).orderBy(users.name) : Promise.resolve([]),
    getAllSettings(),
  ]);
  const today = todayISO();
  const dormant = rows.filter((r) => r.dormant && r.orders > 0).sort((a, b) => b.sales365 - a.sales365).slice(0, 20);
  const back = `/crm${admin && sellerId ? `?v=${sellerId}` : all ? "?de=todos" : ""}`;
  const wake = (r: (typeof rows)[number]) => `${greeting(r, s.company_name)} Hace un tiempo no le vemos por aquí y queríamos saber cómo va todo. ¿Le comparto lo nuevo que llegó o le preparo una cotización?`;
  return (
    <>
      <PageHead title="Seguimiento de clientes" sub="A quién llamar hoy, quién dejó de comprar y cada contacto con el cliente." >
        <Link className="btn ghost" href="/quotes/new">+ Cotización</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {admin ? (
        <div className="chips">
          <Link className={"chip" + (!sellerId ? " on" : "")} href="/crm">Todos</Link>
          {sellers.map((u) => <Link key={u.id} className={"chip" + (sellerId === u.id ? " on" : "")} href={`/crm?v=${u.id}`}>{u.name}</Link>)}
        </div>
      ) : (
        <div className="chips">
          <Link className={"chip" + (!all ? " on" : "")} href="/crm">Mis clientes</Link>
          <Link className={"chip" + (all ? " on" : "")} href="/crm?de=todos">Todos los clientes</Link>
        </div>
      )}
      <div className="stats">
        <div className="stat"><span>Clientes</span><b>{rows.length}</b><small>{rows.filter((r) => r.daysSince != null && r.daysSince <= 90).length} compraron en 90 días</small></div>
        <div className="stat"><span>Para hoy</span><b>{tasks.length}</b><small>{tasks.filter((t) => t.dueOn! < today).length} atrasados</small></div>
        <div className="stat"><span>Dejaron de comprar</span><b>{rows.filter((r) => r.dormant && r.orders > 0).length}</b><small>más tiempo del que suelen tardar</small></div>
        <div className="stat"><span>Ventas 90 días</span><b>{money(rows.reduce((t, r) => t + r.sales90, 0))}</b><small>de estos clientes</small></div>
      </div>

      {!admin && !all && rows.length === 0 && (
        <div className="flash">Aún no tienes clientes asignados. Un administrador los asigna en la ficha de cada cliente («Vendedor a cargo»). Mientras tanto, mira <Link href="/crm?de=todos">todos los clientes</Link>.</div>
      )}

      <div className="card flush">
        <div className="card-head"><h2>Para hoy</h2><span className="muted small">Próximos pasos con fecha de hoy o atrasados</span></div>
        {tasks.length === 0 ? <div className="pad"><Empty title="Nada pendiente para hoy">Cuando registres un contacto, ponle un próximo paso y una fecha: aparece aquí ese día.</Empty></div> : (
          <ul className="crm-tasks">{tasks.map((t) => (
            <li key={t.id} className={t.dueOn! < today ? "late" : ""}>
              <div className="grow">
                <b><Link href={`/customers/${t.customerId}#seguimiento`}>{t.customer}</Link></b> · {t.nextStep}
                <div className="muted small">{t.dueOn! < today ? `Atrasado desde ${shortDay(t.dueOn!)}` : "Hoy"} · {t.note}{admin && t.user ? ` · ${t.user}` : ""}</div>
              </div>
              <a className="btn ghost small" href={waLink(waPhone(t.phone), greeting({ name: t.customer, contact: t.contact }, s.company_name))} target="_blank" rel="noreferrer">WhatsApp</a>
              <form action={done}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="back" value={back} /><button className="ghost small">✓ Hecho</button></form>
            </li>
          ))}</ul>
        )}
      </div>

      {dormant.length > 0 && (
        <div className="card flush">
          <div className="card-head"><h2>Dejaron de comprar</h2><span className="muted small">Ordenados por lo que compran al año: empieza por arriba</span></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Cliente</th><th>Última compra</th><th className="num">Suele comprar cada</th><th className="num">Compras 12 meses</th><th /></tr></thead>
            <tbody>{dormant.map((r) => (
              <tr key={r.id}>
                <td><Link className="row" href={`/customers/${r.id}#seguimiento`}><b>{r.name}</b></Link><div className="muted small">{[r.city, admin ? r.seller : null].filter(Boolean).join(" · ")}</div></td>
                <td className="out small">{ago(r.daysSince)}</td>
                <td className="num small">{r.avgGap ? `${r.avgGap} días` : "—"}</td>
                <td className="num">{money(r.sales365)}</td>
                <td className="row-actions"><a className="btn ghost small" href={waLink(waPhone(r.phone), wake(r))} target="_blank" rel="noreferrer">Escribirle</a><Link className="btn ghost small" href={`/quotes/new?customer=${r.id}`}>Cotizar</Link></td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      <details className="card" id="registrar">
        <summary><b>Registrar un contacto</b></summary>
        <form action={log} className="fields" style={{ marginTop: 12 }}>
          <input type="hidden" name="back" value={back} />
          <label>Cliente<select name="customerId" required defaultValue="">{[<option key="" value="" disabled>Elige…</option>, ...rows.map((r) => <option key={r.id} value={r.id}>{r.name}{r.city ? ` · ${r.city}` : ""}</option>)]}</select></label>
          <label>Tipo<select name="kind">{Object.entries(ACTIVITY_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="grow">Qué pasó<input name="note" required maxLength={1000} placeholder="Ej. Le interesa la cobija king, espera precio por 50 unidades" /></label>
          <label className="grow">Próximo paso (opcional)<input name="nextStep" maxLength={200} placeholder="Ej. Enviar cotización" /></label>
          <label>Para el<input type="date" name="dueOn" min={today} defaultValue={addDays(today, 3)} /></label>
          <label className="check"><input type="checkbox" name="closeOpen" value="1" defaultChecked /> Cerrar lo pendiente con este cliente</label>
          <button>Guardar</button>
        </form>
      </details>

      <div className="card flush">
        <div className="card-head"><h2>Cartera de clientes</h2><span className="muted small">{rows.length} clientes</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Cliente</th><th>Última compra</th><th className="num">Ventas 90 días</th><th className="num">Ventas 12 meses</th>{admin && <th className="num">Vencido</th>}<th>Próximo paso</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td><Link className="row" href={`/customers/${r.id}#seguimiento`}><b>{r.name}</b></Link><div className="muted small">{[r.city, admin && !sellerId ? (r.seller ?? "sin vendedor") : null, r.openQuotes ? `${r.openQuotes} cotización${r.openQuotes > 1 ? "es" : ""} activa${r.openQuotes > 1 ? "s" : ""}` : null].filter(Boolean).join(" · ")}</div></td>
              <td className={"small" + (r.dormant && r.orders > 0 ? " out" : "")}>{ago(r.daysSince)}{r.avgGap ? <div className="muted">cada ~{r.avgGap} días</div> : null}</td>
              <td className="num">{money(r.sales90)}</td>
              <td className="num">{money(r.sales365)}</td>
              {admin && <td className={"num" + (r.overdue > 0 ? " out" : " muted")}>{r.overdue > 0 ? money(r.overdue) : "—"}</td>}
              <td className="small">{r.nextDue ? <span className={r.nextDue < today ? "out" : ""}>{shortDay(r.nextDue)}</span> : <span className="muted">—</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>
    </>
  );
}
