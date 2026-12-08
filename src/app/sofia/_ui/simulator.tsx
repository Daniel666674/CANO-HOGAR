import Link from "next/link";
import { conversation, run } from "@/lib/sofia/stats";
import { ROLE_LABEL } from "@/lib/auth";
import type { Role } from "@/db/schema";
import { simulate, clearSimulation } from "../actions";
import { ChatThread, RunInspector, secs, usd } from "./shared";
import { SimBox } from "@/components/SofiaLive";

const PRESETS: Record<Role, string[]> = {
  bodega: [
    "¿Qué tengo pendiente hoy?",
    "¿Cuántas toallas hay en mi bodega y dónde están?",
    "Entraron 2 bultos de cobijas, factura 4521",
    "Se dañaron 3 cobijas, réstalas",
    "Muéstrame mis últimos movimientos",
  ],
  vendedor: [
    "¿Qué pedidos tengo por despachar?",
    "¿Hay existencias de sábanas dobles?",
    "Busca el cliente Almacenes",
    "¿Cuánto vale la cobija burbuja?",
    "Pasa 10 cobijas a la otra bodega",
  ],
  admin: [
    "¿Cuánta cartera vencida hay a más de 30 días?",
    "¿Qué contenedores vienen en camino y cuáles faltan por nacionalizar?",
    "Dame los pendientes del día",
    "¿Cuántas cobijas hay en total y en qué bodegas?",
    "Traslada 20 toallas de Medellín a la otra bodega",
  ],
};
const ROLE_HINT: Record<Role, string> = {
  admin: "Ve todo: inventario, cartera, costos e importaciones.",
  bodega: "Inventario de su bodega, sin precios ni finanzas. Puede preparar entradas, ajustes, traslados y anulaciones.",
  vendedor: "Sus pedidos, clientes y existencias, con precios y sin costos. No mueve inventario.",
};

export async function SimulatorTab({ me, team, names, sp }: {
  me: { id: number }; team: { id: number; name: string; role: Role; active: boolean }[]; names: Map<number, string>; sp: { u?: string; run?: string };
}) {
  const active = team.filter((u) => u.active);
  const u = active.find((x) => x.id === Number(sp.u)) ?? active.find((x) => x.id === me.id) ?? active[0];
  const conv = `sim:${u.id}`;
  const detail = await conversation(conv);
  const lastRunId = [...detail.events].reverse().find((e) => e.type === "in")?.runId;
  const [lastRun, picked] = await Promise.all([lastRunId ? run(lastRunId) : null, sp.run ? run(sp.run) : null]);
  const thinking = lastRun && !lastRun.events.some((e) => e.type === "done");
  const base = `/sofia?tab=simulador&u=${u.id}`;

  return (
    <div className="sim-layout">
      <div>
        <div className="card">
          <h2>Probar como…</h2>
          <div className="sim-people">
            {active.map((x) => (
              <Link key={x.id} href={`/sofia?tab=simulador&u=${x.id}`} className={"chip" + (x.id === u.id ? " on" : "")}>{x.name.split(" ")[0]} · {ROLE_LABEL[x.role]}</Link>
            ))}
          </div>
          <p className="small muted">{ROLE_HINT[u.role]}</p>
          <form action={simulate} className="sofia-sim">
            <input type="hidden" name="userId" value={u.id} />
            <SimBox />
            <label className="check"><input type="checkbox" name="real" disabled={u.id !== me.id} /> Guardar cambios de verdad {u.id !== me.id ? "(solo con tu usuario)" : ""}</label>
            <button>Enviar a Sofía</button>
          </form>
          <p className="small muted">Sin marcar es <b>modo ensayo</b>: Sofía hace todo igual, pero al confirmar no guarda nada.</p>
        </div>

        <div className="card">
          <h2>Atajos</h2>
          <p className="small muted">Preguntas típicas de un {ROLE_LABEL[u.role].toLowerCase()}. Un clic y se envían (en modo ensayo).</p>
          <div className="sim-presets">
            {PRESETS[u.role].map((t) => (
              <form key={t} action={simulate}><input type="hidden" name="userId" value={u.id} /><input type="hidden" name="text" value={t} /><button className="preset">{t}</button></form>
            ))}
            <form action={simulate}><input type="hidden" name="userId" value={u.id} /><input type="hidden" name="text" value="sí" /><button className="preset yes">«sí» (confirmar lo preparado)</button></form>
            <form action={simulate}><input type="hidden" name="userId" value={u.id} /><input type="hidden" name="text" value="no, cancela" /><button className="preset">«no» (cancelar)</button></form>
          </div>
        </div>

        {lastRun && (
          <div className="card">
            <h2>Último mensaje</h2>
            <dl className="sim-kv">
              <dt>Estado</dt><dd>{thinking ? <span className="pill low">pensando…</span> : <span className="pill in">respondió</span>}</dd>
              <dt>Tiempo</dt><dd>{secs(lastRun.ms)}</dd>
              <dt>Costo</dt><dd>{usd(lastRun.usd, 4)}</dd>
              <dt>Consultas</dt><dd>{lastRun.events.filter((e) => e.type === "tool").length}</dd>
              <dt>Tokens</dt><dd>{lastRun.tokens.inputTokens + lastRun.tokens.cacheReadTokens + lastRun.tokens.cacheWriteTokens} entrada · {lastRun.tokens.outputTokens} salida</dd>
            </dl>
            <Link href={`${base}&run=${lastRun.events[0].runId}#run`} className="small">Ver todos los pasos</Link>
          </div>
        )}
      </div>

      <div>
        {picked && <RunInspector r={picked} names={names} close={base} />}
        <div className="card flush">
          <div className="card-head chat-head">
            <div className="grow"><h2>{u.name}</h2><div className="small muted">Simulador · {ROLE_LABEL[u.role]} · con cada consulta visible</div></div>
            {detail.events.length > 0 && <form action={clearSimulation}><input type="hidden" name="conv" value={conv} /><button className="sm ghost">Borrar conversación</button></form>}
          </div>
          <ChatThread events={detail.events} names={names} back={base} runHref={(r) => `${base}&run=${r}#run`} trace />
          {thinking && <div className="typing" aria-live="polite"><i /><i /><i /> Sofía está escribiendo…</div>}
        </div>
      </div>
    </div>
  );
}
