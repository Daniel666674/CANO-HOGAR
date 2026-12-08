import Link from "next/link";
import { conversation, inbox, run, type InboxFilter } from "@/lib/sofia/stats";
import { formatPhone } from "@/lib/sofia/phone";
import { ROLE_LABEL } from "@/lib/auth";
import type { Role } from "@/db/schema";
import { sendHuman, takeOver, clearSimulation } from "../actions";
import { ago, ChatThread, Chips, convName, RunInspector } from "./shared";

const FILTERS: [NonNullable<InboxFilter["f"]>, string][] = [
  ["todas", "Todas"], ["atencion", "Necesitan atención"], ["whatsapp", "WhatsApp"], ["simulador", "Simulador"], ["tomadas", "Atendidas a mano"], ["errores", "Con errores"],
];

export async function InboxTab({ names, roles, sp }: { names: Map<number, string>; roles: Map<number, Role>; sp: { c?: string; q?: string; f?: string; run?: string } }) {
  const f = (FILTERS.some(([k]) => k === sp.f) ? sp.f : "todas") as InboxFilter["f"];
  const list = await inbox({ q: sp.q, f });
  const c = sp.c;
  const href = (o: { c?: string | null; f?: string; q?: string | null; run?: string | null }) => {
    const p = new URLSearchParams({ tab: "conversaciones" });
    const ff = o.f ?? f; if (ff && ff !== "todas") p.set("f", ff);
    const qq = o.q === undefined ? sp.q : o.q; if (qq) p.set("q", qq);
    const cc = o.c === undefined ? c : o.c; if (cc) p.set("c", cc);
    if (o.run) p.set("run", o.run);
    return `/sofia?${p}`;
  };
  const detail = c ? await conversation(c) : null;
  const runDetail = sp.run ? await run(sp.run) : null;
  const row = list.find((r) => r.conv === c);
  const userId = row?.user_id ?? detail?.events.find((e) => e.userId)?.userId ?? null;
  const lastIn = [...(detail?.events ?? [])].reverse().find((e) => e.type === "in");
  const isWa = !!c && /^\d{8,15}$/.test(c);
  const windowLeft = isWa && lastIn ? 24 * 3600e3 - (Date.now() - lastIn.createdAt.getTime()) : null;
  const back = href({});

  return (
    <div className={"inbox" + (c ? " has-chat" : "")}>
      <div className="card flush inbox-list">
        <form className="inbox-search" action="/sofia">
          <input type="hidden" name="tab" value="conversaciones" />
          {f !== "todas" && <input type="hidden" name="f" value={f} />}
          <input type="search" name="q" defaultValue={sp.q} placeholder="Buscar persona, número o texto…" aria-label="Buscar conversaciones" />
        </form>
        <Chips items={FILTERS} current={f ?? "todas"} href={(v) => href({ f: v, c: null })} />
        {list.length === 0 ? <div className="empty"><b>Nada por aquí</b>{sp.q ? "Prueba con otra búsqueda." : "Cuando alguien le escriba aparecerá aquí."}</div> : (
          <ul className="inbox-items">{list.map((v) => (
            <li key={v.conv} className={v.conv === c ? "sel" : ""}>
              <Link href={href({ c: v.conv })}>
                <span className="inbox-avatar" aria-hidden>{v.channel === "simulador" ? "🧪" : (convName(v.conv, names, v.user_id, v.perfil)[0] ?? "?").toUpperCase()}</span>
                <span className="grow">
                  <span className="inbox-top"><b className="ellipsis">{convName(v.conv, names, v.user_id, v.perfil)}</b><small className="muted nowrap">{ago(v.last)}</small></span>
                  <span className="small muted ellipsis">{v.preview_type === "out" ? "↩ " : ""}{v.preview}</span>
                  <span className="inbox-tags">
                    {v.user_id && roles.get(v.user_id) && <span className="pill">{ROLE_LABEL[roles.get(v.user_id)!]}</span>}
                    {!v.user_id && v.channel === "whatsapp" && <span className="pill out">no registrado</span>}
                    {v.human && <span className="pill low">a mano · {v.taken_by?.split(" ")[0]}</span>}
                    {v.waiting > 0 && <span className="pill out">espera respuesta</span>}
                    {v.errors > 0 && <span className="pill out">{v.errors} error{v.errors > 1 ? "es" : ""}</span>}
                    <span className="muted small">{v.msgs} msj</span>
                  </span>
                </span>
              </Link>
            </li>
          ))}</ul>
        )}
      </div>

      <div className="inbox-main">
        {!c || !detail ? (
          <div className="card"><div className="empty"><b>Elige una conversación</b>Verás el chat completo, cada consulta que hizo Sofía y podrás responder tú mismo.</div></div>
        ) : (
          <>
            {runDetail && <RunInspector r={runDetail} names={names} close={href({ run: null }) + "#chat"} />}
            <div className="card flush">
              <div className="card-head chat-head">
                <div className="grow">
                  <Link href={href({ c: null })} className="small back-link">← Conversaciones</Link>
                  <h2>{convName(c, names, userId, row?.perfil)}</h2>
                  <div className="small muted">
                    {userId && roles.get(userId) ? ROLE_LABEL[roles.get(userId)!] : isWa ? "Número no registrado" : "Simulador"}
                    {isWa && <> · {formatPhone(c)}</>}
                    {detail.state?.human ? <> · <b>Atendida a mano por {detail.state.by}</b></> : <> · Sofía atiende</>}
                  </div>
                </div>
                <div className="chat-actions">
                  {c.startsWith("sim:") ? (
                    <form action={clearSimulation}><input type="hidden" name="conv" value={c} /><button className="sm ghost">Borrar prueba</button></form>
                  ) : detail.state?.human ? (
                    <form action={takeOver}><input type="hidden" name="conv" value={c} /><input type="hidden" name="human" value="0" /><input type="hidden" name="back" value={back} /><button className="sm">Devolver a Sofía</button></form>
                  ) : (
                    <form action={takeOver}><input type="hidden" name="conv" value={c} /><input type="hidden" name="human" value="1" /><input type="hidden" name="back" value={back} /><button className="sm ghost" title="Sofía deja de responder aquí hasta que se la devuelvas">Tomar conversación</button></form>
                  )}
                </div>
              </div>
              <ChatThread events={detail.events} names={names} back={back} runHref={(r) => href({ run: r }) + "#run"} />
              {!c.startsWith("sim:") && (
                <form action={sendHuman} className="human-reply">
                  <input type="hidden" name="conv" value={c} /><input type="hidden" name="back" value={back} />
                  {windowLeft != null && windowLeft <= 0 ? (
                    <p className="small muted">Pasaron más de 24 horas desde su último mensaje: WhatsApp no deja escribirle primero. Cuando te escriba, podrás responder aquí.</p>
                  ) : (
                    <>
                      <textarea name="text" rows={2} required maxLength={3000} placeholder="Escribe tu respuesta (le llega por WhatsApp con tu nombre)…" />
                      <div className="human-row">
                        <label className="check small"><input type="checkbox" name="keep" defaultChecked={!detail.state || detail.state.human} /> Seguir atendiendo yo (Sofía no responde aquí)</label>
                        {windowLeft != null && <span className="muted small">Ventana de WhatsApp: quedan {Math.max(1, Math.round(windowLeft / 3600e3))} h</span>}
                        <button>Enviar</button>
                      </div>
                    </>
                  )}
                </form>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
