import Link from "next/link";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, assistantPending, users } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { claudeConfigured, SOFIA_MODEL } from "@/lib/sofia/pricing";
import { whatsappConfigured } from "@/lib/sofia/whatsapp";
import { attention, lastWhatsapp } from "@/lib/sofia/stats";
import { getAllSettings } from "@/lib/settings";
import { trmOn } from "@/lib/trm";
import { one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { SofiaLive } from "@/components/SofiaLive";
import { setPaused } from "./actions";
import { ago, convName, TOOL_LABEL } from "./_ui/shared";
import { PanelTab } from "./_ui/panel";
import { InboxTab } from "./_ui/inbox";
import { SimulatorTab } from "./_ui/simulator";
import { ChangesTab, LogTab } from "./_ui/records";
import { MetricsTab, SettingsTab, TeamTab } from "./_ui/insights";
import { NoticesTab } from "./_ui/notices";
import { KnowledgeTab } from "./_ui/knowledge";
import { ValueTab } from "./_ui/value";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TABS = [
  ["panel", "Panel"], ["conversaciones", "Conversaciones"], ["simulador", "Simulador"], ["cambios", "Cambios"],
  ["avisos", "Avisos"], ["valor", "Lo que hizo"], ["saber", "Lo que sabe"], ["registro", "Registro"], ["metricas", "Métricas"], ["equipo", "Equipo"], ["ajustes", "Ajustes"],
] as const;
type Tab = (typeof TABS)[number][0];
const LIVE: Tab[] = ["panel", "conversaciones", "simulador"];

export default async function SofiaPage({ searchParams }: { searchParams: SP }) {
  const me = await requireAdmin();
  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;
  const tab: Tab = (TABS.find(([t]) => t === sp.tab)?.[0] ?? "panel") as Tab;

  const [team, s, trm, recent, open, att, lastWa] = await Promise.all([
    db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, active: users.active, sofiaEnabled: users.sofiaEnabled, sofiaDigest: users.sofiaDigest, sofiaAlerts: users.sofiaAlerts, sofiaAutopilot: users.sofiaAutopilot, locationId: users.locationId }).from(users).orderBy(users.name),
    getAllSettings(),
    trmOn().catch(() => null),
    db.select().from(assistantEvents).where(gte(assistantEvents.createdAt, new Date(Date.now() - 120e3))).orderBy(desc(assistantEvents.id)),
    db.select({ n: sql<number>`count(*)::int` }).from(assistantPending).where(and(eq(assistantPending.status, "pending"), gte(assistantPending.createdAt, new Date(Date.now() - 2 * 3600e3)))),
    attention(),
    lastWhatsapp(),
  ]);
  const names = new Map(team.map((u) => [u.id, u.name]));
  const roles = new Map(team.map((u) => [u.id, u.role]));
  const waiting = att.held.length;

  // What she is doing right now: the newest message whose run has not finished (last 2 minutes).
  const finished = new Set(recent.filter((e) => e.type === "done").map((e) => e.runId));
  const live = recent.find((e) => !finished.has(e.runId));
  const who = live ? convName(live.conv, names, live.userId) : "";
  const doing = !live ? null
    : live.type === "in" ? `leyendo el mensaje de ${who}`
    : live.type === "tool" ? `${(TOOL_LABEL[live.text ?? ""] ?? "consultando").toLowerCase()} para ${who}`
    : live.type === "proposal" ? `preparó un cambio para ${who}`
    : `pensando la respuesta para ${who}`;
  const paused = !s.sofia_enabled;
  const state = paused ? "paused" : doing ? "work" : open[0].n ? "wait" : "idle";
  const lastAny = recent[0]?.createdAt ?? (await db.select({ at: assistantEvents.createdAt }).from(assistantEvents).orderBy(desc(assistantEvents.id)).limit(1))[0]?.at;
  const back = `/sofia${tab === "panel" ? "" : `?tab=${tab}`}`;
  const counts: Partial<Record<Tab, number>> = { conversaciones: waiting, cambios: open[0].n };

  return (
    <div className="sofia-page">
      <PageHead title="Sofía" sub="Centro de control de la asistente por WhatsApp.">
        {LIVE.includes(tab) && <SofiaLive />}
      </PageHead>
      <Flash ok={sp.ok} error={sp.error} />

      <div className={"card sofia-desk " + state}>
        <div className="sofia-avatar" aria-hidden><span>S</span></div>
        <div className="grow">
          <div className="sofia-state">
            {state === "paused" ? <><b>En pausa</b> · los mensajes esperan respuesta a mano{waiting ? ` (${waiting} esperando)` : ""}</>
              : state === "work" ? <><b>Trabajando</b> · {doing}<span className="sofia-dots" aria-hidden><i /><i /><i /></span></>
              : state === "wait" ? <><b>Esperando confirmación</b> · {open[0].n === 1 ? "un cambio preparado" : `${open[0].n} cambios preparados`}</>
              : <><b>Disponible</b>{lastAny ? ` · última actividad ${ago(lastAny)}` : " · aún no ha recibido mensajes"}</>}
          </div>
          <div className="sofia-pills">
            <Link href="/sofia?tab=ajustes" className={"pill " + (whatsappConfigured() ? "in" : "low")}>{whatsappConfigured() ? "WhatsApp conectado" : "WhatsApp sin conectar"}</Link>
            <Link href="/sofia?tab=ajustes" className={"pill " + (claudeConfigured() ? "in" : "out")}>{claudeConfigured() ? "Claude conectado" : "Falta la clave de Claude"}</Link>
            {!s.sofia_changes && <span className="pill low">solo consultas</span>}
            <span className="pill">{SOFIA_MODEL()}</span>
            {lastWa && <span className="pill">último WhatsApp {ago(lastWa)}</span>}
          </div>
        </div>
        <form action={setPaused} className="desk-action">
          <input type="hidden" name="on" value={paused ? "1" : "0"} /><input type="hidden" name="back" value={back} />
          <button className={paused ? "" : "ghost"}>{paused ? "▶ Reanudar" : "⏸ Pausar a Sofía"}</button>
        </form>
      </div>

      <nav className="set-tabs sofia-tabs" aria-label="Secciones de Sofía">
        {TABS.map(([t, label]) => (
          <Link key={t} href={t === "panel" ? "/sofia" : `/sofia?tab=${t}`} className={t === tab ? "on" : ""} aria-current={t === tab ? "page" : undefined}>
            {label}{counts[t] ? <span className="tab-count">{counts[t]}</span> : null}
          </Link>
        ))}
      </nav>

      {tab === "panel" && <PanelTab names={names} trm={trm?.rate ?? null} />}
      {tab === "conversaciones" && <InboxTab names={names} roles={roles} sp={sp} />}
      {tab === "simulador" && <SimulatorTab me={me} team={team} names={names} sp={sp} />}
      {tab === "cambios" && <ChangesTab names={names} sp={sp} />}
      {tab === "avisos" && <NoticesTab team={team} s={s} sp={sp} />}
      {tab === "valor" && <ValueTab sp={sp} />}
      {tab === "saber" && <KnowledgeTab names={names} sp={sp} />}
      {tab === "registro" && <LogTab names={names} team={team} sp={sp} />}
      {tab === "metricas" && <MetricsTab names={names} sp={sp} trm={trm?.rate ?? null} />}
      {tab === "equipo" && <TeamTab team={team} />}
      {tab === "ajustes" && <SettingsTab s={s} lastWa={lastWa} registered={team.filter((u) => u.active && u.phone).length} />}
    </div>
  );
}
