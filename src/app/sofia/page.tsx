import Link from "next/link";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, assistantPending, users } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { claudeConfigured, costUsd, handleIncoming, SOFIA_MODEL } from "@/lib/sofia/agent";
import { whatsappConfigured } from "@/lib/sofia/whatsapp";
import { formatPhone } from "@/lib/sofia/phone";
import { trmOn } from "@/lib/trm";
import { ROLE_LABEL } from "@/lib/auth";
import { Empty, Flash, PageHead } from "@/components/ui";
import { SimBox, SofiaLive } from "@/components/SofiaLive";
import { int, money, todayISO } from "@/lib/format";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TOOL_LABEL: Record<string, string> = {
  buscar_productos: "buscando productos", listar_bodegas: "revisando las bodegas", proponer_entrada: "preparando una entrada",
  proponer_ajuste: "preparando un ajuste", proponer_traslado: "preparando un traslado", ultimos_movimientos: "revisando movimientos",
  proponer_deshacer: "preparando una anulación", cartera: "revisando la cartera", pedidos: "revisando pedidos",
  importaciones: "revisando contenedores", pendientes_del_dia: "revisando los pendientes del día", buscar_clientes: "buscando clientes",
};
const ICON: Record<string, string> = {
  in: "💬", out: "↩️", think: "🧠", tool: "🔎", proposal: "📝", confirmed: "✅", cancelled: "✖️", error: "⚠️", rejected: "🚫", done: "",
};
const time = (d: Date) => new Intl.DateTimeFormat("es-CO", { timeStyle: "short", timeZone: "America/Bogota" }).format(d);
const ago = (d: Date) => {
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  return s < 60 ? `hace ${s} s` : s < 3600 ? `hace ${Math.round(s / 60)} min` : `a las ${time(d)}`;
};
const convName = (conv: string, names: Map<number, string>, userId: number | null) =>
  (userId ? names.get(userId) : null) ?? (conv.startsWith("sim:") ? "Simulador" : formatPhone(conv));

async function simulate(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const userId = Number(formData.get("userId")) || me.id;
  const text = String(formData.get("text") ?? "").trim().slice(0, 1000);
  const dryRun = formData.get("real") !== "on";
  const conv = `sim:${userId}`;
  const back = `/sofia?c=${encodeURIComponent(conv)}`;
  if (!text) redirect(back);
  if (!dryRun && userId !== me.id) redirect(`${back}&error=${encodeURIComponent("Para guardar de verdad, simula con tu propio usuario. Como otra persona, solo en modo ensayo.")}`);
  const [u] = await db.select({ id: users.id, name: users.name, role: users.role, locationId: users.locationId, active: users.active }).from(users).where(eq(users.id, userId));
  if (!u?.active) redirect(`/sofia?error=${encodeURIComponent("Ese usuario no está activo.")}`);
  after(() => handleIncoming({ conv, channel: "simulador", user: { id: u.id, name: u.name, role: u.role, locationId: u.locationId }, text, dryRun }));
  redirect(back);
}

export default async function SofiaPage({ searchParams }: { searchParams: Promise<{ c?: string; error?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const today = new Date(todayISO() + "T05:00:00Z"); // midnight in Colombia (UTC−5, no daylight saving)

  const [feed, team, open, [day], convs, trm] = await Promise.all([
    db.select().from(assistantEvents).where(sql`${assistantEvents.type} <> 'done'`).orderBy(desc(assistantEvents.id)).limit(40),
    db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, active: users.active }).from(users).orderBy(users.name),
    db.select().from(assistantPending).where(and(eq(assistantPending.status, "pending"), gte(assistantPending.createdAt, new Date(Date.now() - 15 * 60e3)))).orderBy(desc(assistantPending.id)),
    db.select({
      msgs: sql<number>`count(*) filter (where type = 'in')::int`,
      tools: sql<number>`count(*) filter (where type = 'tool')::int`,
      saved: sql<number>`count(*) filter (where type = 'confirmed' and coalesce((data->>'ensayo')::boolean, false) = false)::int`,
      errors: sql<number>`count(*) filter (where type = 'error')::int`,
      inT: sql<number>`coalesce(sum(input_tokens), 0)::int`, outT: sql<number>`coalesce(sum(output_tokens), 0)::int`,
      readT: sql<number>`coalesce(sum(cache_read_tokens), 0)::int`, writeT: sql<number>`coalesce(sum(cache_write_tokens), 0)::int`,
    }).from(assistantEvents).where(gte(assistantEvents.createdAt, today)),
    db.execute<{ conv: string; user_id: number | null; last: Date; n: number; preview: string | null; channel: string }>(sql`
      select conv, max(user_id) as user_id, max(created_at) as last, count(*) filter (where type = 'in')::int as n, max(channel) as channel,
        (select text from assistant_events e2 where e2.conv = e.conv and e2.type in ('in','out') order by id desc limit 1) as preview
      from assistant_events e group by conv order by max(created_at) desc limit 12`),
    trmOn().catch(() => null),
  ]);
  const names = new Map(team.map((u) => [u.id, u.name]));
  const model = SOFIA_MODEL();
  const usd = costUsd(model, { inputTokens: day.inT, outputTokens: day.outT, cacheReadTokens: day.readT, cacheWriteTokens: day.writeT });

  // What she is doing right now: the newest run without its "done" in the last 2 minutes.
  const recent = await db.select().from(assistantEvents).where(gte(assistantEvents.createdAt, new Date(Date.now() - 120e3))).orderBy(desc(assistantEvents.id));
  const finished = new Set(recent.filter((e) => e.type === "done").map((e) => e.runId));
  const live = recent.find((e) => !finished.has(e.runId));
  const who = live ? convName(live.conv, names, live.userId) : "";
  const doing = !live ? null
    : live.type === "in" ? `Leyendo el mensaje de ${who}`
    : live.type === "tool" ? `${TOOL_LABEL[live.text ?? ""] ?? "consultando"} para ${who}`.replace(/^./, (c) => c.toUpperCase())
    : live.type === "proposal" ? `Preparó un cambio para ${who}`
    : `Pensando la respuesta para ${who}…`;
  const state = doing ? "work" : open.length ? "wait" : "idle";
  const last = feed[0];

  const c = sp.c;
  const chat = c ? await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, c), inArray(assistantEvents.type, ["in", "out", "tool", "proposal", "confirmed", "cancelled", "error", "rejected"])))
    .orderBy(desc(assistantEvents.id)).limit(60) : [];
  const simUser = c?.startsWith("sim:") ? Number(c.slice(4)) : null;
  const withPhone = team.filter((u) => u.active && u.phone).length;

  return (
    <>
      <PageHead title="Sofía" sub="La asistente por WhatsApp del equipo. Aquí ves lo que hace, en vivo.">
        <SofiaLive />
      </PageHead>
      <Flash error={sp.error} />

      <div className={"card sofia-desk " + state}>
        <div className="sofia-avatar" aria-hidden><span>S</span></div>
        <div className="grow">
          <div className="sofia-state">
            {state === "work" ? <><b>Trabajando</b> · {doing}</> : state === "wait" ? <><b>Esperando confirmación</b> · {open.length === 1 ? "un cambio preparado" : `${open.length} cambios preparados`}</> : <><b>Disponible</b>{last ? ` · última actividad ${ago(last.createdAt)}` : " · aún no ha recibido mensajes"}</>}
          </div>
          {state === "work" && <div className="sofia-dots" aria-hidden><i /><i /><i /></div>}
          <div className="sofia-pills">
            <span className={"pill " + (whatsappConfigured() ? "in" : "low")}>{whatsappConfigured() ? "WhatsApp conectado" : "WhatsApp sin conectar"}</span>
            <span className={"pill " + (claudeConfigured() ? "in" : "out")}>{claudeConfigured() ? "Claude conectado" : "Falta la clave de Claude"}</span>
            <span className="pill">{model}</span>
            <span className="pill">{withPhone} {withPhone === 1 ? "número autorizado" : "números autorizados"}</span>
          </div>
        </div>
      </div>

      <div className="stats">
        <div className="stat"><span>Mensajes hoy</span><b>{int(day.msgs)}</b></div>
        <div className="stat"><span>Consultas hechas</span><b>{int(day.tools)}</b></div>
        <div className="stat good"><span>Cambios guardados</span><b>{int(day.saved)}</b><small>sin contar ensayos</small></div>
        <div className={"stat" + (day.errors ? " warn" : "")}><span>Costo de Claude hoy</span><b>US$ {usd.toFixed(2)}</b><small>{trm ? `≈ ${money(Math.round(usd * trm.rate * 100))}` : "aprox."}{day.errors ? ` · ${day.errors} errores` : ""}</small></div>
      </div>

      <div className="grid2">
        <div>
          {c && (
            <div className="card flush">
              <div className="card-head"><h2>{convName(c, names, simUser ?? chat.find((e) => e.userId)?.userId ?? null)}</h2><Link href="/sofia" className="small">Cerrar</Link></div>
              <div className="sofia-chat">
                {chat.length === 0 && <Empty title="Sin mensajes todavía">Escribe en el simulador y mira cómo responde.</Empty>}
                {[...chat].reverse().map((e) => e.type === "in" ? (
                  <div key={e.id} className="bubble me"><p>{e.text}</p><small>{time(e.createdAt)}{(e.data as { ensayo?: boolean } | null)?.ensayo ? " · ensayo" : ""}</small></div>
                ) : e.type === "out" ? (
                  <div key={e.id} className="bubble her"><p>{e.text}</p><small>{time(e.createdAt)}</small></div>
                ) : (
                  <div key={e.id} className={"chat-step " + e.type}>{ICON[e.type]} {e.type === "tool" ? (TOOL_LABEL[e.text ?? ""] ?? e.text) + ((e.data as { ok?: boolean })?.ok === false ? " — no se pudo" : "") : e.text}</div>
                ))}
              </div>
            </div>
          )}

          <div className="card flush">
            <div className="card-head"><h2>En vivo</h2><span className="muted small">lo último que hizo</span></div>
            {feed.length === 0 ? <Empty title="Sin actividad">Cuando alguien le escriba (o pruebes el simulador), aquí aparece cada paso.</Empty> : (
              <ul className="sofia-feed">{feed.map((e) => (
                <li key={e.id} className={e.type}>
                  <span className="ico" aria-hidden>{ICON[e.type] ?? "•"}</span>
                  <div className="grow">
                    <Link href={`/sofia?c=${encodeURIComponent(e.conv)}`}><b>{convName(e.conv, names, e.userId)}</b></Link>
                    {e.channel === "simulador" && <span className="pill">simulador</span>}
                    <div className="small">{describe(e)}</div>
                  </div>
                  <span className="muted small">{time(e.createdAt)}</span>
                </li>
              ))}</ul>
            )}
          </div>
        </div>

        <div>
          <div className="card">
            <h2>Simulador</h2>
            <p className="muted small">Escríbele como si fuera por WhatsApp, haciéndote pasar por alguien del equipo. Responde con los permisos de esa persona.</p>
            <form action={simulate} className="sofia-sim">
              <label>Como
                <select name="userId" defaultValue={simUser ?? undefined}>
                  {team.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name} · {ROLE_LABEL[u.role]}</option>)}
                </select>
              </label>
              <SimBox />
              <label className="check"><input type="checkbox" name="real" /> Guardar cambios de verdad (solo con tu propio usuario)</label>
              <button className="btn primary">Enviar a Sofía</button>
              <p className="muted small">Sin marcar, es <b>modo ensayo</b>: hace todo igual pero al confirmar no guarda nada. La respuesta tarda unos segundos y aparece sola.</p>
            </form>
          </div>

          {open.length > 0 && (
            <div className="card flush">
              <div className="card-head"><h2>Esperando «sí»</h2><span className="muted small">vencen a los 15 min</span></div>
              <ul className="sofia-feed">{open.map((p) => (
                <li key={p.id}><span className="ico" aria-hidden>📝</span><div className="grow"><b>{names.get(p.userId)}</b>{p.dryRun && <span className="pill">ensayo</span>}<div className="small">{p.summary}</div></div><span className="muted small">{ago(p.createdAt)}</span></li>
              ))}</ul>
            </div>
          )}

          <div className="card flush">
            <div className="card-head"><h2>Conversaciones</h2></div>
            {convs.length === 0 ? <Empty title="Ninguna todavía" /> : (
              <ul className="sofia-feed">{convs.map((v) => (
                <li key={v.conv} className={v.conv === c ? "sel" : ""}>
                  <span className="ico" aria-hidden>{v.channel === "simulador" ? "🧪" : "📱"}</span>
                  <div className="grow"><Link href={`/sofia?c=${encodeURIComponent(v.conv)}`}><b>{convName(v.conv, names, v.user_id)}</b></Link>
                    <div className="small muted sofia-preview">{v.preview}</div></div>
                  <span className="muted small">{v.n} msj</span>
                </li>
              ))}</ul>
            )}
          </div>

          <div className="card">
            <h2>Quién puede escribirle</h2>
            <p className="muted small">Solo los números registrados en <Link href="/users">Usuarios</Link> (campo «Celular de WhatsApp»), de usuarios activos. Un número desconocido recibe un saludo y nada más.</p>
            <ul className="plain small">{team.filter((u) => u.active && u.phone).map((u) => <li key={u.id}>{u.name} · {formatPhone(u.phone!)} · {ROLE_LABEL[u.role]}</li>)}</ul>
          </div>
        </div>
      </div>
    </>
  );
}

function describe(e: typeof assistantEvents.$inferSelect) {
  const d = (e.data ?? {}) as Record<string, unknown>;
  switch (e.type) {
    case "in": return <>Escribió: «{e.text}»</>;
    case "out": return <>Respondió: «{(e.text ?? "").slice(0, 160)}{(e.text ?? "").length > 160 ? "…" : ""}»</>;
    case "tool": return <>{(TOOL_LABEL[e.text ?? ""] ?? e.text ?? "").replace(/^./, (c) => c.toUpperCase())}{d.ok === false ? ` — ${String((d.resultado as { error?: string })?.error ?? "no se pudo")}` : ""}{typeof d.ms === "number" ? <span className="muted"> · {d.ms} ms</span> : null}</>;
    case "think": return <>Pensó{Array.isArray(d.herramientas) && d.herramientas.length ? ` y decidió usar ${d.herramientas.length} herramienta${d.herramientas.length > 1 ? "s" : ""}` : " la respuesta"}<span className="muted"> · US$ {Number(d.costo_usd ?? 0).toFixed(4)}</span></>;
    case "proposal": return <>Preparó: {e.text} — esperando «sí»</>;
    case "confirmed": return <>{e.text}</>;
    case "cancelled": return <>Cancelado: {e.text}</>;
    case "rejected": return <>Número no autorizado: no se le respondió con datos</>;
    case "error": return <>Error: {e.text}</>;
    default: return <>{e.text}</>;
  }
}
