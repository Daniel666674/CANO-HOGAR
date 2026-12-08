import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents } from "@/db/schema";
import { AUDIENCE, listRules, RULE_MAX, TITLE_MAX, TOPICS, TOTAL_MAX, type Audience, type Topic } from "@/lib/sofia/rules";
import { deleteRule, saveRule, toggleRule } from "../actions";
import { ago, Chips } from "./shared";

/** Starting points shown when there are no rules yet (nothing is saved until the admin edits and saves). */
const EXAMPLES: { title: string; topic: Topic; audience: Audience; body: string }[] = [
  { title: "Descuentos", topic: "precios", audience: "todos", body: "Solo la administración autoriza descuentos. Si un vendedor pide uno, dile que lo consulte con un administrador; no prometas porcentajes." },
  { title: "Precio mayorista", topic: "precios", audience: "vendedor", body: "El precio mayorista aplica desde [cantidad] unidades del mismo producto. Por debajo de eso se usa el precio de lista." },
  { title: "Horario de despachos", topic: "pedidos", audience: "todos", body: "Los pedidos confirmados antes de las [hora] salen el mismo día. Los sábados se despacha hasta el mediodía." },
  { title: "Mercancía averiada", topic: "bodega", audience: "bodega", body: "Si llega mercancía averiada, toma fotos antes de descargar y avisa a [nombre] el mismo día. Regístrala como ajuste por daño." },
  { title: "A quién acudir", topic: "escalar", audience: "todos", body: "Temas de importaciones y contenedores: [nombre]. Cartera y pagos: [nombre]. Problemas con la app: [nombre]." },
];

export async function KnowledgeTab({ names, sp }: { names: Map<number, string>; sp: { edit?: string; nuevo?: string; ej?: string; de?: string; t?: string } }) {
  const rules = await listRules();
  const active = rules.filter((r) => r.active);
  const used = active.reduce((n, r) => n + r.title.length + r.body.length, 0);
  const editing = rules.find((r) => r.id === Number(sp.edit));
  const example = sp.ej != null ? EXAMPLES[Number(sp.ej)] : undefined;

  // "Enseñarle una regla" from a reply graded 👎: start from the question and the note.
  let fromBad: { title: string; body: string } | null = null;
  if (sp.de) {
    const [out] = await db.select({ runId: assistantEvents.runId, note: assistantEvents.ratingNote, text: assistantEvents.text }).from(assistantEvents).where(eq(assistantEvents.id, Number(sp.de)));
    if (out) {
      const [q] = await db.select({ text: assistantEvents.text }).from(assistantEvents).where(eq(assistantEvents.runId, out.runId)).limit(1);
      fromBad = { title: "", body: `Cuando pregunten algo como «${(q?.text ?? "").slice(0, 160)}», ${out.note ? `ten en cuenta: ${out.note}` : "responde así: …"}` };
    }
  }
  const showForm = !!editing || sp.nuevo === "1" || !!example || !!fromBad;
  const initial = editing ?? (example ? { ...example, id: 0, active: true } : fromBad ? { ...fromBad, topic: "otro", audience: "todos", id: 0, active: true }
    : { title: "", body: "", topic: "otro", audience: "todos", id: 0, active: true });
  const topicFilter = sp.t && sp.t in TOPICS ? sp.t : "";
  const shown = topicFilter ? rules.filter((r) => r.topic === topicFilter) : rules;
  const usedTopics = [...new Set(rules.map((r) => r.topic))];

  return (
    <>
      <div className="stats">
        <div className="stat"><span>Reglas activas</span><b>{active.length}</b><small>{rules.length - active.length ? `${rules.length - active.length} ${rules.length - active.length === 1 ? "desactivada" : "desactivadas"}` : "Sofía las lee en cada mensaje"}</small></div>
        <div className={"stat" + (used > TOTAL_MAX * 0.85 ? " warn" : "")}><span>Espacio usado</span><b>{Math.round((used / TOTAL_MAX) * 100)}%</b>
          <div className="meter" aria-hidden><i style={{ width: `${Math.min(100, (used / TOTAL_MAX) * 100)}%` }} /></div><small>{new Intl.NumberFormat("es-CO").format(used)} de {new Intl.NumberFormat("es-CO").format(TOTAL_MAX)} caracteres</small></div>
        <div className="stat"><span>Cómo funciona</span><small>Escribe en palabras simples lo que debe saber o hacer. Aplica desde el siguiente mensaje. Los números siempre salen del sistema y las reglas nunca cambian lo que cada rol puede ver.</small></div>
      </div>

      {showForm && initial && (
        <form action={saveRule} className="card set-form rule-form">
          <div className="card-head tight"><h2>{editing ? "Editar regla" : "Nueva regla"}</h2><Link href="/sofia?tab=saber" className="small">Cancelar</Link></div>
          {example && <p className="small muted" style={{ marginTop: 0 }}>Es un ejemplo: cambia lo que está entre [corchetes] por los datos reales antes de guardar.</p>}
          {fromBad && <p className="small muted" style={{ marginTop: 0 }}>Partimos de la respuesta marcada como mala. Escribe cómo debe responder Sofía la próxima vez.</p>}
          <input type="hidden" name="id" value={editing?.id ?? ""} />
          <label>Título<input name="title" defaultValue={initial.title} maxLength={TITLE_MAX} required placeholder="Ej.: Descuentos por volumen" /></label>
          <div className="row2">
            <label>Tema<select name="topic" defaultValue={initial.topic}>{Object.entries(TOPICS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label>Aplica para<select name="audience" defaultValue={initial.audience}>{Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          </div>
          <label>Qué debe saber o hacer Sofía<textarea name="body" rows={5} defaultValue={initial.body} maxLength={RULE_MAX} required
            placeholder="Escribe como se lo explicarías a una persona nueva en la empresa." /><span className="small muted">Máximo {RULE_MAX} caracteres. Una idea por regla funciona mejor.</span></label>
          <label className="check"><input type="checkbox" name="active" defaultChecked={initial.active} /> Activa (Sofía la tiene en cuenta)</label>
          <div className="set-save"><button>{editing ? "Guardar cambios" : "Crear regla"}</button><Link href="/sofia?tab=simulador" className="small">Probar en el simulador después de guardar</Link></div>
        </form>
      )}

      <div className="card flush">
        <div className="card-head">
          <h2>Lo que Sofía sabe</h2>
          {!showForm && <Link href="/sofia?tab=saber&nuevo=1" className="btn sm">+ Nueva regla</Link>}
        </div>
        {usedTopics.length > 1 && <div className="pad-x"><Chips items={[["", "Todas"], ...usedTopics.map((t) => [t, TOPICS[t as Topic] ?? t] as [string, string])]} current={topicFilter} href={(v) => `/sofia?tab=saber${v ? `&t=${v}` : ""}`} /></div>}
        {rules.length === 0 ? (
          <div className="pad">
            <div className="empty"><b>Sofía todavía no tiene reglas propias</b>Responde con los datos del sistema y su criterio. Agrega aquí lo que solo sabe la gente de Cano Hogar.</div>
            <p className="small"><b>Ideas para empezar</b> (se abren para editar; nada se guarda solo):</p>
            <div className="rule-examples">{EXAMPLES.map((e, i) => (
              <Link key={i} href={`/sofia?tab=saber&ej=${i}`} className="rule-example"><b>{e.title}</b><span className="small muted">{TOPICS[e.topic]} · {AUDIENCE[e.audience]}</span><span className="small">{e.body.slice(0, 90)}…</span></Link>
            ))}</div>
          </div>
        ) : (
          <div className="rule-list">{shown.map((r) => (
            <div key={r.id} className={"rule" + (r.active ? "" : " off")}>
              <div className="rule-head">
                <b>{r.title}</b>
                <span className="pill">{TOPICS[r.topic as Topic] ?? r.topic}</span>
                <span className={"pill " + (r.audience === "todos" ? "" : "low")}>{AUDIENCE[r.audience as Audience] ?? r.audience}</span>
                {!r.active && <span className="pill out">desactivada</span>}
              </div>
              <p className="rule-body">{r.body}</p>
              <div className="rule-foot small muted">
                <span>{r.updatedBy ? `${names.get(r.updatedBy) ?? "—"} · ` : ""}{ago(r.updatedAt)}</span>
                <span className="grow" />
                <Link href={`/sofia?tab=saber&edit=${r.id}`}>Editar</Link>
                <form action={toggleRule} className="inline"><input type="hidden" name="id" value={r.id} /><input type="hidden" name="on" value={r.active ? "0" : "1"} />
                  <button className="link">{r.active ? "Desactivar" : "Activar"}</button></form>
                <form action={deleteRule} className="inline"><input type="hidden" name="id" value={r.id} />
                  <button className="link danger" title="Eliminar para siempre">Eliminar</button></form>
              </div>
            </div>
          ))}</div>
        )}
      </div>
    </>
  );
}
