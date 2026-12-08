import Link from "next/link";
import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, assistantPending } from "@/db/schema";
import { and, eq, gte } from "drizzle-orm";
import { attention, daily, inbox, summary } from "@/lib/sofia/stats";
import { dayStart } from "@/lib/sofia/pricing";
import { daysAgoISO, money } from "@/lib/format";
import { getAllSettings } from "@/lib/settings";
import { cancelProposal } from "../actions";
import { ago, Bars, convHref, convName, Delta, describe, ICON, secs, time, usd } from "./shared";

export async function PanelTab({ names, trm }: { names: Map<number, string>; trm: number | null }) {
  const today = dayStart();
  const yesterday = dayStart(daysAgoISO(1));
  const [now, before, att, feed, open, active, trend, s] = await Promise.all([
    summary(today),
    summary(yesterday, today),
    attention(),
    db.select().from(assistantEvents).where(sql`${assistantEvents.type} not in ('done', 'think')`).orderBy(desc(assistantEvents.id)).limit(25),
    db.select().from(assistantPending).where(and(eq(assistantPending.status, "pending"), gte(assistantPending.createdAt, new Date(Date.now() - 2 * 3600e3)))).orderBy(desc(assistantPending.id)),
    inbox({}),
    daily(14),
    getAllSettings(),
  ]);
  const cap = s.sofia_daily_cap_usd;
  const capPct = cap > 0 ? Math.min(100, Math.round((now.usd / cap) * 100)) : null;
  const okRate = now.msgs ? Math.round(((now.msgs - Math.min(now.errors, now.msgs)) / now.msgs) * 100) : null;
  const attCount = att.held.length + att.errors.length + att.bad.length + att.failed.length;

  return (
    <>
      <div className="stats">
        <div className="stat"><span>Mensajes hoy</span><b>{now.msgs}</b><small><Delta now={now.msgs} before={before.msgs} /></small></div>
        <div className="stat"><span>Personas atendidas</span><b>{now.people}</b><small>{now.human ? `${now.human} respuestas a mano` : "todas por Sofía"}</small></div>
        <div className="stat good"><span>Cambios guardados</span><b>{now.saved}</b><small>{now.proposals} preparados hoy</small></div>
        <div className="stat"><span>Tiempo de respuesta</span><b>{secs(now.avgMs)}</b><small>{now.p90Ms != null ? `9 de cada 10 en menos de ${secs(now.p90Ms)}` : "promedio"}</small></div>
        <div className={"stat" + (capPct != null && capPct >= 80 ? " warn" : "")}>
          <span>Costo hoy</span><b>{usd(now.usd)}</b>
          <small>{[trm ? `≈ ${money(Math.round(now.usd * trm * 100))}` : null, cap > 0 ? `tope ${usd(cap, 0)}` : "sin tope"].filter(Boolean).join(" · ")}</small>
          {capPct != null && <div className="meter" aria-label={`${capPct}% del tope diario`}><i style={{ width: `${capPct}%` }} /></div>}
        </div>
        <div className={"stat" + (now.errors ? " bad" : " good")}><span>Sin errores</span><b>{okRate == null ? "—" : `${okRate}%`}</b><small>{now.errors ? `${now.errors} errores hoy` : "ningún error hoy"}</small></div>
      </div>

      {attCount > 0 && (
        <div className="card flush sofia-attn">
          <div className="card-head"><h2>Necesita tu atención</h2><span className="pill out">{attCount}</span></div>
          <ul className="sofia-feed">
            {att.held.map((h) => (
              <li key={"h" + h.id} className="held">
                <span className="ico" aria-hidden>✋</span>
                <div className="grow"><b>{convName(h.conv, names, h.user_id)}</b> escribió y espera respuesta de una persona
                  <div className="small">«{h.text}» · {h.reason === "tomada" ? "conversación tomada" : h.reason === "pausa" ? "Sofía en pausa" : "acceso pausado"}</div></div>
                <Link className="btn sm" href={convHref(h.conv)}>Responder</Link>
              </li>
            ))}
            {att.failed.map((p) => (
              <li key={"f" + p.id} className="error"><span className="ico" aria-hidden>⚠️</span>
                <div className="grow"><b>{names.get(p.userId)}</b>: no se pudo guardar un cambio<div className="small">{p.summary} — {p.result}</div></div>
                <Link className="btn sm ghost" href={convHref(p.conv)}>Ver</Link></li>
            ))}
            {att.errors.slice(0, 5).map((e) => (
              <li key={"e" + e.id} className="error"><span className="ico" aria-hidden>⚠️</span>
                <div className="grow"><b>{convName(e.conv, names, e.userId)}</b> · {ago(e.createdAt)}<div className="small">{e.text}</div></div>
                <Link className="btn sm ghost" href={convHref(e.conv, `&run=${e.runId}#run`)}>Ver pasos</Link></li>
            ))}
            {att.bad.map((e) => (
              <li key={"b" + e.id}><span className="ico" aria-hidden>👎</span>
                <div className="grow"><b>Respuesta marcada como mala</b> · {convName(e.conv, names, e.userId)}<div className="small">«{(e.text ?? "").slice(0, 120)}»{e.ratingNote ? ` — ${e.ratingNote}` : ""}</div></div>
                <div className="att-actions"><Link className="btn sm" href={`/sofia?tab=saber&de=${e.id}`}>Enseñarle una regla</Link>
                  <Link className="btn sm ghost" href={convHref(e.conv, `&run=${e.runId}#run`)}>Revisar</Link></div></li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid2">
        <div className="card flush">
          <div className="card-head"><h2>En vivo</h2><span className="small"><Link href="/bodega-virtual">Verla en la bodega virtual</Link> · <Link href="/sofia?tab=registro">Registro completo</Link></span></div>
          {feed.length === 0 ? <div className="empty"><b>Sin actividad todavía</b>Cuando alguien le escriba (o pruebes el simulador), aquí aparece cada paso.</div> : (
            <ul className="sofia-feed">{feed.map((e) => (
              <li key={e.id} className={e.type}>
                <span className="ico" aria-hidden>{ICON[e.type] ?? "•"}</span>
                <div className="grow">
                  <Link href={convHref(e.conv, `&run=${e.runId}#run`)}><b>{convName(e.conv, names, e.userId)}</b></Link>
                  {e.channel === "simulador" && <span className="pill">simulador</span>}
                  <div className="small">{describe(e)}</div>
                </div>
                <span className="muted small nowrap">{time(e.createdAt)}</span>
              </li>
            ))}</ul>
          )}
        </div>

        <div>
          {open.length > 0 && (
            <div className="card flush">
              <div className="card-head"><h2>Esperando «sí»</h2><span className="muted small">vencen a los {s.sofia_confirm_minutes} min</span></div>
              <ul className="sofia-feed">{open.map((p) => (
                <li key={p.id}><span className="ico" aria-hidden>📝</span>
                  <div className="grow"><b>{names.get(p.userId)}</b>{p.dryRun && <span className="pill">ensayo</span>}<div className="small">{p.summary}</div><div className="muted small">{ago(p.createdAt)}</div></div>
                  <form action={cancelProposal}><input type="hidden" name="id" value={p.id} /><input type="hidden" name="back" value="/sofia" /><button className="sm danger">Cancelar</button></form>
                </li>
              ))}</ul>
            </div>
          )}

          <div className="card">
            <h2>Últimos 14 días</h2>
            <Bars label="Mensajes por día" fmt={(n) => String(Math.round(n))} height={110}
              data={trend.map((d) => ({ key: d.day, label: shortDay(d.day), value: d.msgs, note: `${d.saved} cambios · ${usd(d.usd)}` }))} />
            <Link href="/sofia?tab=metricas" className="small">Ver métricas</Link>
          </div>

          <div className="card flush">
            <div className="card-head"><h2>Conversaciones recientes</h2><Link href="/sofia?tab=conversaciones" className="small">Todas</Link></div>
            {active.length === 0 ? <div className="empty"><b>Ninguna todavía</b></div> : (
              <ul className="sofia-feed">{active.slice(0, 6).map((v) => (
                <li key={v.conv}>
                  <span className="ico" aria-hidden>{v.channel === "simulador" ? "🧪" : "📱"}</span>
                  <div className="grow"><Link href={convHref(v.conv)}><b>{convName(v.conv, names, v.user_id, v.perfil)}</b></Link>
                    {v.human && <span className="pill low">a mano</span>}{v.waiting > 0 && <span className="pill out">espera</span>}
                    <div className="small muted ellipsis">{v.preview_type === "out" ? "Sofía: " : ""}{v.preview}</div></div>
                  <span className="muted small nowrap">{ago(v.last)}</span>
                </li>
              ))}</ul>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

const shortDay = (iso: string) => new Intl.DateTimeFormat("es-CO", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(new Date(iso + "T12:00:00Z"));
export { shortDay };
