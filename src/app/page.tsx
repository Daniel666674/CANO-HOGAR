import Link from "next/link";
import { followUpsDue } from "@/lib/crm";
import { todayISO } from "@/lib/format";
import { acceptedWaiting, quoteStats } from "@/lib/quotes";
import { commissionReport } from "@/lib/commissions";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { unitShort } from "@/lib/units";
import { listStock, salesSummary } from "@/lib/inventory";
import { rollTotals } from "@/lib/roll-meters";
import { dateTime, int, money, shortDay, fmtQty } from "@/lib/format";
import { Empty, Flash, PageHead } from "@/components/ui";
import { currentUser, isWarehouse, requireAdmin, requireUser, seesFinance } from "@/lib/session";
import { msg, one, type SP } from "@/lib/params";
import { listOrders, orderLabel } from "@/lib/sales";
import { OrderStatusPill } from "@/components/sales-ui";
import { warehouseHealth } from "@/lib/control";
import { cycleSchedule } from "@/lib/counts";
import {
  arrivals, bestSellersAtRisk, cashFlow, change, customersToCall, dispatchPace, getGoals, monthPace, monthWindows, quietCustomers,
  sellerProducts, sellers, setGoal, todayTasks, topCustomers, topSold, type CallRow, type Pace, type QuietRow,
} from "@/lib/home";
import { greeting, waLink, waPhone } from "@/lib/whatsapp";
import { CashWeeks, Delta, GoalBar, TaskList, WeekBars } from "@/components/home-ui";
import { InventoryError } from "@/lib/inventory";
import { getAllSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** "25.000.000" or "25000000" pesos → cents; empty → null (no goal). */
const pesos = (v: FormDataEntryValue | null) => {
  const d = String(v ?? "").replace(/[^\d]/g, "");
  return d ? Number(d) * 100 : null;
};

async function saveGoals(f: FormData) {
  "use server";
  const me = await requireAdmin();
  try {
    await setGoal("company", pesos(f.get("goal_company")), me.id);
    for (const s of await sellers()) if (f.has(`goal_${s.id}`)) await setGoal(s.id, pesos(f.get(`goal_${s.id}`)), me.id);
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/", "error", e.message)); throw e; }
  revalidatePath("/");
  redirect(msg("/", "ok", "Metas guardadas."));
}

const longDay = () => new Intl.DateTimeFormat("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: "America/Bogota" }).format(new Date());
const monthName = (iso: string) => new Intl.DateTimeFormat("es-CO", { month: "long", timeZone: "UTC" }).format(new Date(iso + "T12:00:00Z"));
const span = (a: string, b: string) => `${+a.slice(8)}–${+b.slice(8)} de ${monthName(a)}`;

export default async function Dashboard({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const me = (await currentUser())!;
  if (me.role === "vendedor") return <SellerHome id={me.id} name={me.name} ok={one(sp.ok)} error={one(sp.error)} />;
  const fin = seesFinance(me);
  const w = monthWindows();
  const goals = fin ? await getGoals() : null;
  const [tasks, pace, cash, call, quiet, risk, topC, topP, pending, dpace, arriving, health, cycle, lossNow, lossPrev, stock, team, rolls] = await Promise.all([
    todayTasks({ finance: fin, warehouse: isWarehouse(me), locationId: me.locationId }),
    fin ? monthPace(goals!.company) : null, fin ? cashFlow() : null, fin ? customersToCall() : [], fin ? quietCustomers() : [],
    bestSellersAtRisk(), fin ? topCustomers(w.start, w.today) : [], fin ? topSold(w.start, w.today, 5) : [],
    listOrders({ status: "confirmed", locationId: me.locationId, limit: 50 }), dispatchPace(me.locationId), arrivals(),
    warehouseHealth(), cycleSchedule(), salesSummary(w.start, w.today), salesSummary(w.prevStart, w.prevEnd),
    fin ? listStock() : [], fin ? sellers() : [], rollTotals(),
  ]);
  const cycleLate = cycle.filter((r) => r.state === "late").length;
  const active = stock.filter((p) => p.active);
  const value = active.reduce((s, p) => s + p.qty * p.costCents, 0);

  return (
    <>
      <PageHead title={`Hola, ${me.name.split(" ")[0]}`} sub={longDay().replace(/^./, (c) => c.toUpperCase())}>
        <Link className="btn" href="/orders/new">Nuevo pedido</Link>
        <Link className="btn ghost" href="/scan">Escáner</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="card flush">
        <div className="card-head"><h2>Para hoy</h2><Link className="small" href="/alerts">Todas las alertas</Link></div>
        <TaskList tasks={tasks} />
      </div>

      {pace && goals && (
        <>
          <h2 className="home-section">¿Cómo va el mes?</h2>
          <MonthCard pace={pace} title={`Vendido del ${span(w.start, w.today)}`} />
          <GoalForm company={goals.company} team={team.map((s) => ({ ...s, goal: goals.byUser.get(s.id) ?? null }))} />
        </>
      )}

      {cash && (
        <>
          <h2 className="home-section">Caja de los próximos 30 días</h2>
          <div className="card">
            <div className="stats" style={{ marginBottom: 14 }}>
              <Link href="/receivables" className="stat link"><span>Debería entrar</span><b style={{ color: "var(--in)" }}>{money(cash.inflow)}</b><small>remisiones que vencen en 30 días</small></Link>
              <Link href="/payables" className="stat link"><span>Debe salir</span><b style={{ color: "var(--out)" }}>{money(cash.outflow)}</b><small>{cash.poValue ? `incluye ${money(cash.poValue)} de órdenes de compra (estimado)` : "pagos a proveedores e importaciones"}</small></Link>
              <div className={"stat " + (cash.inflow - cash.outflow >= 0 ? "good" : "bad")}><span>Neto</span><b>{cash.inflow - cash.outflow < 0 ? "−" : ""}{money(Math.abs(cash.inflow - cash.outflow))}</b><small>si todos pagan a tiempo</small></div>
            </div>
            <CashWeeks weeks={cash.weeks} />
            <p className="muted small" style={{ margin: "12px 0 0" }}>
              {cash.overdueIn > 0 && <>Además hay <b className="bad-text">{money(cash.overdueIn)}</b> vencido por cobrar (ver «Clientes por llamar»). </>}
              {cash.overdueOut > 0 && <>Y <b className="bad-text">{money(cash.overdueOut)}</b> vencido por pagar a proveedores. </>}
              {cash.undatedOut > 0 && <>Hay {money(cash.undatedOut)} por pagar sin fecha de vencimiento. </>}
              {cash.missingFx > 0 && <>{cash.missingFx} pagos en dólares sin TRM no se pudieron calcular. </>}
              {cash.laterIn > 0 && <>Después de 30 días vencen {money(cash.laterIn)} más.</>}
            </p>
          </div>
        </>
      )}

      {fin && (
        <>
          <h2 className="home-section">Dónde está la plata</h2>
          <div className="grid2">
            <CallCard rows={call} />
            <QuietCard rows={quiet} />
          </div>
        </>
      )}

      <div className="grid2" style={{ marginTop: 16 }}>
        <div className="card flush">
          <div className="card-head"><h2>Los que más se venden, en riesgo</h2><Link className="small" href="/reorder">Por reponer</Link></div>
          {risk.length === 0 ? <Empty title="Ningún producto que se venda está por agotarse" /> : (
            <ul className="rank">{risk.map((p) => (
              <li key={p.id}>
                <div>
                  <Link href={`/products/${p.id}`}><b>{p.name}</b></Link>
                  <span>
                    {p.available <= 0 ? "Agotado" : `Se agota en ${p.daysLeft} ${p.daysLeft === 1 ? "día" : "días"}`} · vende {fmtQty(p.daily)} {unitShort(p.unit)}/día
                    {p.transit ? ` · ${fmtQty(p.transit)} en camino` : ""} · el proveedor tarda {p.leadDays} días
                  </span>
                </div>
                {fin ? <b className="bad-text" title={`Unos ${p.missing} días sin producto`}>~{money(p.atRisk)}</b> : <span className="pill out" title="Si no se pide hoy">~{p.missing} días sin stock</span>}
              </li>
            ))}</ul>
          )}
          {fin && risk.length > 0 && <p className="muted small" style={{ padding: "0 16px 12px", margin: 0 }}>Venta que se perdería si se pide hoy: los días que faltaría producto (contando lo que ya viene en camino) × lo que vende al día, a precio de lista.</p>}
        </div>
        {fin ? (
          <div className="card flush">
            <div className="card-head"><h2>Lo mejor del mes</h2><Link className="small" href="/reports">Reportes</Link></div>
            {topC.length === 0 ? <Empty title="Todavía no hay ventas este mes" /> : (
              <>
                <h3 style={{ padding: "10px 16px 0", margin: 0 }} className="muted small">CLIENTES</h3>
                <ul className="rank">{topC.map((c, i) => <li key={c.id}><span className="muted">{i + 1}</span><div><Link href={`/customers/${c.id}`}>{c.name}</Link><span>{c.orders} {c.orders === 1 ? "despacho" : "despachos"}</span></div><b>{money(c.total)}</b></li>)}</ul>
                <h3 style={{ padding: "10px 16px 0", margin: 0 }} className="muted small">PRODUCTOS</h3>
                <ul className="rank">{topP.map((p, i) => <li key={p.id}><span className="muted">{i + 1}</span><div><Link href={`/products/${p.id}`}>{p.name}</Link><span>{fmtQty(p.units)} vendidos</span></div><b>{money(p.revenue)}</b></li>)}</ul>
              </>
            )}
          </div>
        ) : <ArrivalsCard rows={arriving} />}
      </div>

      <h2 className="home-section">Operación de hoy</h2>
      <div className="grid2">
        <div className="card flush">
          <div className="card-head">
            <h2>Por despachar</h2>
            <span className="muted small">Hoy salieron {dpace.today}{dpace.avg != null ? ` · promedio ${String(dpace.avg).replace(".", ",")} por día` : ""}</span>
          </div>
          {pending.length === 0 ? <Empty title="Nada por despachar" /> : (
            <>
              <ul className="rank">{pending.slice(0, 8).map((o) => (
                <li key={o.id}>
                  <div><Link href={`/orders/${o.id}`}><b>{orderLabel(o.id)}</b> · {o.customer}</Link><span>{o.lines} productos{o.city ? ` · ${o.city}` : ""} · {dateTime(o.createdAt)}{o.parentOrderId ? " · saldo" : ""}</span></div>
                  {fin && <b>{money(o.totalCents)}</b>}
                </li>
              ))}</ul>
              <div style={{ padding: "10px 16px 14px", display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Link className="btn sm" href={`/picking?o=${pending.map((o) => o.id).join(",")}`}>Alistar {pending.length === 1 ? "el pedido" : `los ${pending.length}`}</Link>
                {pending.length > 8 && <Link className="btn ghost sm" href="/orders?s=confirmed">Ver los {pending.length}</Link>}
              </div>
            </>
          )}
        </div>
        {fin ? <ArrivalsCard rows={arriving} /> : (
          <div className="card flush">
            <div className="card-head"><h2>Accesos rápidos</h2></div>
            <div className="quick" style={{ padding: 16 }}>
              <Link className="btn ghost" href="/purchases">Recibir mercancía</Link><Link className="btn ghost" href="/returns">Devoluciones</Link>
              <Link className="btn ghost" href="/count">Conteo</Link><Link className="btn ghost" href="/labels">Etiquetas</Link>
              <Link className="btn ghost" href="/close">Cierre del día</Link><Link className="btn ghost" href="/movements">Movimientos</Link>
            </div>
          </div>
        )}
      </div>

      <h2 className="home-section">Salud del inventario</h2>
      <div className="stats">
        {fin && <div className="stat"><span>Valor a costo</span><b>{money(value)}</b><small>{int(active.filter((p) => p.qty > 0).length)} productos con existencias</small></div>}
        {fin && <div className="stat" title="Cuántas veces al año se vende el inventario completo, al ritmo de los últimos 90 días"><span>Rotación</span><b>{health.turnover == null ? "—" : `${health.turnover.toFixed(1)}×`}</b><small>{health.daysOfStock == null ? "sin ventas en 90 días" : `alcanza para ${int(health.daysOfStock)} días`}</small></div>}
        {rolls.products > 0 && <Link href={isWarehouse(me) ? "/products/metros" : "/products"} className={"stat link" + (rolls.missing ? " warn" : "")}><span>Telas en rollos</span><b>{rolls.approx ? "≈ " : ""}{fmtQty(rolls.meters)} m</b><small>{fmtQty(rolls.rolls)} rollos{rolls.missing ? ` · ${rolls.missing === 1 ? "1 producto" : `${rolls.missing} productos`} sin metros por rollo` : ""}</small></Link>}
        <Link href="/count" className={"stat link" + (health.accuracy == null ? (cycleLate ? " warn" : "") : health.accuracy >= 97 ? " good" : health.accuracy >= 90 ? " warn" : " bad")}><span>Exactitud</span><b>{health.accuracy == null ? "—" : `${Math.round(health.accuracy)}%`}</b><small>{health.accuracy == null ? "sin conteos en 90 días" : `${health.accuracyCounts} conteos en 90 días`}{cycleLate ? ` · ${cycleLate} por contar` : ""}</small></Link>
        <Link href="/adjustments" className={"stat link" + (lossNow.lossUnits > 0 ? " warn" : " good")}><span>Merma del mes</span><b>{fin ? money(lossNow.lossValue) : fmtQty(lossNow.lossUnits)}</b>
          <Delta pct={change(fin ? lossNow.lossValue : lossNow.lossUnits, fin ? lossPrev.lossValue : lossPrev.lossUnits)} inverse /></Link>
        {fin && <Link href="/abc" className={"stat link" + (health.deadCount ? " warn" : " good")} title={`Productos con stock, sin ninguna venta en ${health.deadDays} días`}><span>Stock muerto</span><b>{money(health.deadValue)}</b><small>{health.deadCount} productos sin venta en 90 días</small></Link>}
      </div>
    </>
  );
}

function MonthCard({ pace, title, mine }: { pace: Pace; title: string; mine?: boolean }) {
  const w = pace.w;
  const expected = (w.day / w.days) * 100;
  return (
    <div className="card month">
      <div>
        <span className="muted small">{title}</span>
        <div className="big">{money(pace.cur)}</div>
        <Delta pct={change(pace.cur, pace.prev)} suffix={`vs. ${span(w.prevStart, w.prevEnd)} (${money(pace.prev)})`} />
        {pace.goal ? (
          <>
            <GoalBar pct={pace.goalPct!} expected={expected} />
            {pace.cur >= pace.goal
              ? <p style={{ margin: 0 }}><b style={{ color: "var(--in)" }}>Meta cumplida</b> · {Math.round(pace.goalPct!)} % de {money(pace.goal)}</p>
              : <p style={{ margin: 0 }}><b>{Math.round(pace.goalPct!)} %</b> de la meta de {money(pace.goal)}. Faltan {money(pace.goal - pace.cur)}: <b>{money(pace.perDay!)} por día</b> en los {w.left} días que quedan.</p>}
            <p className="muted small" style={{ margin: "4px 0 0" }}>A este ritmo el mes cierra en {money(pace.projection)}{pace.projection >= pace.goal ? ", por encima de la meta." : "."} La raya marca dónde debería ir hoy.</p>
          </>
        ) : <p className="muted small" style={{ margin: "8px 0 0" }}>A este ritmo el mes cierra en {money(pace.projection)}.{mine ? "" : " Ponle una meta mensual para ver el avance."}</p>}
        <div className="mini">
          {mine ? <div><span>Despachos</span><b>{pace.curOrders}</b></div> : <div><span>Margen</span><b>{pace.marginPct == null ? "—" : `${String(pace.marginPct.toFixed(1)).replace(".", ",")} %`}</b>
            {pace.marginPct != null && pace.prevMarginPct != null && <small className={"delta " + (pace.marginPct >= pace.prevMarginPct ? "up" : "down")}>{pace.marginPct >= pace.prevMarginPct ? "▲" : "▼"} {Math.abs(pace.marginPct - pace.prevMarginPct).toFixed(1).replace(".", ",")} pts</small>}</div>}
          {mine ? <div><span>Clientes</span><b>{pace.customers}</b></div> : <div><span>Cobrado</span><b>{money(pace.collected)}</b><Delta pct={change(pace.collected, pace.prevCollected)} suffix="" /></div>}
          {mine ? <div><span>Ticket promedio</span><b>{pace.curOrders ? money(pace.cur / pace.curOrders) : "—"}</b></div> : <div><span>Despachos</span><b>{pace.curOrders}</b><small className="muted">{pace.customers} clientes</small></div>}
        </div>
      </div>
      <div>
        <span className="muted small">Ventas por semana · últimas 12</span>
        <WeekBars data={pace.weeks} />
      </div>
    </div>
  );
}

function GoalForm({ company, team }: { company: number | null; team: { id: number; name: string; goal: number | null }[] }) {
  const v = (c: number | null) => (c ? new Intl.NumberFormat("es-CO").format(Math.round(c / 100)) : "");
  return (
    <details className="card" style={{ padding: "10px 16px" }}>
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>{company ? "Cambiar metas del mes" : "Poner metas del mes"}</summary>
      <form action={saveGoals} className="fields" style={{ marginTop: 12 }}>
        <label>Meta de la empresa (pesos al mes)<input name="goal_company" defaultValue={v(company)} inputMode="numeric" placeholder="Ej. 120.000.000" /></label>
        {team.map((s) => <label key={s.id}>Meta de {s.name}<input name={`goal_${s.id}`} defaultValue={v(s.goal)} inputMode="numeric" placeholder="Opcional" /></label>)}
        <button>Guardar metas</button>
      </form>
      <p className="muted small" style={{ margin: "8px 0 4px" }}>La meta se repite cada mes hasta que la cambies. Cuenta lo despachado (remisiones). Déjala vacía para quitarla.{team.length === 0 ? " Cuando crees usuarios vendedores, aquí podrás ponerles meta a cada uno." : ""}</p>
    </details>
  );
}

async function CallCard({ rows, mine }: { rows: CallRow[]; mine?: boolean }) {
  const from = (await getAllSettings()).company_name;
  return (
    <div className="card flush">
      <div className="card-head"><h2>{mine ? "Tus clientes con pagos vencidos" : "Clientes por llamar"}</h2>{!mine && <Link className="small" href="/receivables">Cartera</Link>}</div>
      {rows.length === 0 ? <Empty title="Nadie tiene pagos vencidos" /> : (
        <ul className="rank">{rows.map((c) => (
          <li key={c.id}>
            <div><Link href={`/customers/${c.id}`}>{c.name}</Link><span>{c.docs} {c.docs === 1 ? "remisión vencida" : "remisiones vencidas"} · la más vieja hace {c.days} días</span></div>
            <b className="bad-text">{money(c.total)}</b>
            <a className="btn ghost sm" target="_blank" rel="noreferrer" aria-label={`WhatsApp a ${c.name}`}
              href={waLink(waPhone(c.phone), `${greeting(c, from)} Le recordamos que tiene un saldo vencido de ${money(c.total)}. ¿Nos confirma la fecha de pago? Muchas gracias.`)}>WhatsApp</a>
          </li>
        ))}</ul>
      )}
    </div>
  );
}

async function QuietCard({ rows, mine }: { rows: QuietRow[]; mine?: boolean }) {
  const from = (await getAllSettings()).company_name;
  return (
    <div className="card flush">
      <div className="card-head"><h2>{mine ? "Tus clientes dormidos" : "Clientes dormidos"}</h2><span className="muted small">Compraban seguido y no han vuelto</span></div>
      {rows.length === 0 ? <Empty title="Ningún cliente frecuente se ha quedado quieto" /> : (
        <ul className="rank">{rows.map((c) => (
          <li key={c.id}>
            <div><Link href={`/customers/${c.id}`}>{c.name}</Link><span>Compra cada ~{c.gap} días · la última hace {c.since} días ({shortDay(c.last)}) · ticket {money(c.avg)}</span></div>
            <a className="btn ghost sm" target="_blank" rel="noreferrer" aria-label={`WhatsApp a ${c.name}`}
              href={waLink(waPhone(c.phone), `${greeting(c, from)} Hace un tiempo no sabemos de ustedes: ¿necesitan reponer algo? Tenemos disponibilidad y con gusto le enviamos el pedido.`)}>WhatsApp</a>
          </li>
        ))}</ul>
      )}
    </div>
  );
}

function ArrivalsCard({ rows }: { rows: Awaited<ReturnType<typeof arrivals>> }) {
  return (
    <div className="card flush">
      <div className="card-head"><h2>Llega esta semana</h2><Link className="small" href="/purchase-orders">Compras</Link></div>
      {rows.length === 0 ? <Empty title="No se espera mercancía esta semana" /> : (
        <ul className="rank">{rows.map((r) => {
          const today = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
          const late = r.day != null && r.day < today && r.status !== "port";
          return (
            <li key={r.kind + r.id}>
              <div><Link href={r.kind === "po" ? `/purchase-orders/${r.id}` : `/imports/${r.id}`}><b>{r.kind === "po" ? r.label : `Contenedor ${r.label}`}</b></Link><span>{r.supplier ?? ""}{r.status === "partial" ? " · llegó una parte" : ""}</span></div>
              {r.status === "port" ? <span className="pill low">En puerto</span> : late ? <span className="pill out">Atrasada · {r.day ? shortDay(r.day) : ""}</span> : <span className="pill in">{r.day === today ? "Hoy" : r.day ? shortDay(r.day) : "—"}</span>}
            </li>
          );
        })}</ul>
      )}
    </div>
  );
}

/** A salesperson's home: their month and goal, customers to wake up and to collect, their products and orders. */
async function SellerHome({ id, name, ok, error }: { id: number; name: string; ok?: string; error?: string }) {
  const goals = await getGoals();
  const [pace, mine, quiet, call, prods] = await Promise.all([
    monthPace(goals.byUser.get(id) ?? null, id), listOrders({ createdBy: id, limit: 8 }), quietCustomers(id), customersToCall(id), sellerProducts(id),
  ]);
  const waiting = mine.filter((o) => o.status === "confirmed").length;
  const [due, accepted, qs, com] = await Promise.all([followUpsDue(id), acceptedWaiting(id), quoteStats(90, id), commissionReport(todayISO().slice(0, 7), id)]);
  const myCom = com.rows[0];
  return (
    <>
      <PageHead title={`Hola, ${name.split(" ")[0]}`} sub={longDay().replace(/^./, (c) => c.toUpperCase())}>
        <Link className="btn ghost" href="/quotes/new">Cotizar</Link>
        <Link className="btn" href="/orders/new">Nuevo pedido</Link>
      </PageHead>
      <Flash ok={ok} error={error} />
      <div className="stats">
        <Link className="stat" href="/crm"><span>Seguimientos para hoy</span><b>{due}</b><small>{due ? "Llamadas y visitas pendientes" : "Al día"}</small></Link>
        <Link className="stat" href="/quotes?ver=aceptada"><span>Cotizaciones aceptadas</span><b>{accepted}</b><small>{accepted ? "Conviértelas en pedido" : `${money(qs.open_total)} en juego`}</small></Link>
        <Link className="stat" href="/quotes"><span>Tasa de cierre</span><b>{qs.winRate == null ? "—" : `${Math.round(qs.winRate * 100)} %`}</b><small>últimos 90 días</small></Link>
        {myCom && myCom.pct > 0 && <Link className="stat" href="/commissions"><span>Tu comisión este mes</span><b>{money(myCom.commission)}</b><small>{myCom.pct} % sobre lo {com.onPaid ? "recaudado" : "despachado"}</small></Link>}
      </div>
      <MonthCard pace={pace} title={`Tus ventas del ${span(pace.w.start, pace.w.today)}`} mine />
      {waiting > 0 && <p className="flash ok">{waiting} {waiting === 1 ? "pedido tuyo espera" : "pedidos tuyos esperan"} que bodega los despache.</p>}
      <div className="grid2">
        <QuietCard rows={quiet} mine />
        <CallCard rows={call} mine />
      </div>
      <div className="grid2" style={{ marginTop: 16 }}>
        <div className="card flush">
          <div className="card-head"><h2>Lo que más vendes: ¿hay?</h2><Link className="small" href="/products">Catálogo</Link></div>
          {prods.length === 0 ? <Empty title="Aún no tienes ventas en los últimos 90 días" /> : (
            <ul className="rank">{prods.map((p) => (
              <li key={p.id}>
                <div><Link href={`/products/${p.id}`}>{p.name}</Link><span>{p.sku}{p.transit ? ` · ${fmtQty(p.transit)} en camino` : ""}</span></div>
                {p.available <= 0 ? <span className="pill out">Agotado</span> : <span className={"pill " + (p.daysLeft != null && p.daysLeft < 15 ? "low" : "in")}>{fmtQty(p.available)} {unitShort(p.unit)}</span>}
              </li>
            ))}</ul>
          )}
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Tus últimos pedidos</h2><Link className="small" href="/orders?s=all">Ver todos</Link></div>
          {mine.length === 0 ? <Empty title="Todavía no tienes pedidos">Crea uno con «Nuevo pedido».</Empty> : (
            <ul className="rank">{mine.map((o) => (
              <li key={o.id}><div><Link href={`/orders/${o.id}`}><b>{orderLabel(o.id)}</b> · {o.customer}</Link><span>{dateTime(o.createdAt)}</span></div><OrderStatusPill status={o.status} /><b>{money(o.totalCents)}</b></li>
            ))}</ul>
          )}
        </div>
      </div>
    </>
  );
}
