import Link from "next/link";
import { KIND_LABEL, LOG_TYPES, logPage, proposals, PROPOSAL_STATUS, run } from "@/lib/sofia/stats";
import { costUsd, SOFIA_MODEL } from "@/lib/sofia/pricing";
import { cancelProposal } from "../actions";
import { Chips, convHref, convName, dayTime, describe, ICON, RunInspector, TYPE_LABEL, usd } from "./shared";

const STATUS_TONE: Record<string, string> = { pending: "low", done: "in", cancelled: "", expired: "", failed: "out" };

export async function ChangesTab({ names, sp }: { names: Map<number, string>; sp: { st?: string; k?: string; m?: string; run?: string } }) {
  const st = sp.st && sp.st in PROPOSAL_STATUS ? sp.st : "";
  const k = sp.k && sp.k in KIND_LABEL ? sp.k : "";
  const m = sp.m === "real" || sp.m === "ensayo" ? sp.m : "";
  const { rows, tot } = await proposals({ status: st || undefined, kind: k || undefined, ensayo: m ? m === "ensayo" : undefined });
  const picked = sp.run ? await run(sp.run) : null;
  const href = (o: { st?: string; k?: string; m?: string }) => {
    const p = new URLSearchParams({ tab: "cambios" });
    const v = { st, k, m, ...o };
    if (v.st) p.set("st", v.st); if (v.k) p.set("k", v.k); if (v.m) p.set("m", v.m);
    return `/sofia?${p}`;
  };
  return (
    <>
      <p className="muted small">Todo lo que Sofía preparó para guardar en el inventario y qué pasó con cada cambio. Nada se guarda sin el «sí» de la persona.</p>
      <div className="stats">
        <Link href={href({ st: "done" })} className="stat good"><span>Guardados</span><b>{tot.done}</b><small>sin contar ensayos</small></Link>
        <Link href={href({ st: "pending" })} className="stat warn"><span>Esperando «sí»</span><b>{tot.pending}</b></Link>
        <Link href={href({ st: "cancelled" })} className="stat"><span>Cancelados</span><b>{tot.cancelled}</b></Link>
        <Link href={href({ st: "expired" })} className="stat"><span>Vencidos o reemplazados</span><b>{tot.expired}</b></Link>
        <Link href={href({ st: "failed" })} className={"stat" + (tot.failed ? " bad" : "")}><span>Fallaron al guardar</span><b>{tot.failed}</b></Link>
      </div>
      {picked && <RunInspector r={picked} names={names} close={href({})} />}
      <div className="card flush">
        <div className="filter-bar">
          <Chips items={[["", "Todos"], ...Object.entries(PROPOSAL_STATUS)] as [string, string][]} current={st} href={(v) => href({ st: v })} />
          <Chips items={[["", "Todo tipo"], ...Object.entries(KIND_LABEL)] as [string, string][]} current={k} href={(v) => href({ k: v })} />
          <Chips items={[["", "Reales y ensayos"], ["real", "Solo reales"], ["ensayo", "Solo ensayos"]]} current={m} href={(v) => href({ m: v })} />
        </div>
        {rows.length === 0 ? <div className="empty"><b>Sin cambios con estos filtros</b></div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Cuándo</th><th>Quién</th><th>Tipo</th><th>Cambio</th><th>Estado</th><th></th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap small">{dayTime(r.createdAt)}</td>
                <td>{r.who}</td>
                <td><span className="pill">{KIND_LABEL[r.kind] ?? r.kind}</span></td>
                <td className="wrap">{r.summary}{r.result && r.status !== "done" ? <div className="small muted">{r.result}</div> : null}</td>
                <td className="nowrap"><span className={"pill " + (STATUS_TONE[r.status] ?? "")}>{PROPOSAL_STATUS[r.status as keyof typeof PROPOSAL_STATUS] ?? r.status}</span>{r.dryRun && <span className="pill">ensayo</span>}</td>
                <td className="nowrap row-actions">
                  <Link href={`${href({})}&run=${r.runId}#run`} className="small">Pasos</Link>
                  <Link href={convHref(r.conv)} className="small">Chat</Link>
                  {r.status === "pending" && <form action={cancelProposal}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="back" value={href({})} /><button className="sm danger">Cancelar</button></form>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

export async function LogTab({ names, team, sp }: { names: Map<number, string>; team: { id: number; name: string }[]; sp: { type?: string; user?: string; q?: string; from?: string; to?: string; page?: string; run?: string } }) {
  const f = { type: sp.type || undefined, user: Number(sp.user) || undefined, q: sp.q?.trim() || undefined, from: valid(sp.from), to: valid(sp.to), page: Number(sp.page) || 1 };
  const [{ rows, total, page, pages }, picked] = await Promise.all([logPage(f), sp.run ? run(sp.run) : null]);
  const qs = (o: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    const v = { type: f.type, user: f.user, q: f.q, from: f.from, to: f.to, ...o };
    for (const [k, x] of Object.entries(v)) if (x !== undefined && x !== "" && x !== 0) p.set(k, String(x));
    return p.toString();
  };
  return (
    <>
      <form className="card log-filters" action="/sofia">
        <input type="hidden" name="tab" value="registro" />
        <label>Qué<select name="type" defaultValue={f.type ?? ""}><option value="">Todo</option>{LOG_TYPES.map((t) => <option key={t} value={t}>{ICON[t]} {TYPE_LABEL[t]}</option>)}</select></label>
        <label>Quién<select name="user" defaultValue={f.user ?? ""}><option value="">Todos</option>{team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>Texto o número<input name="q" defaultValue={f.q} placeholder="cobija, 300…" /></label>
        <label>Desde<input type="date" name="from" defaultValue={f.from} /></label>
        <label>Hasta<input type="date" name="to" defaultValue={f.to} /></label>
        <div className="log-buttons"><button>Filtrar</button><Link href="/sofia?tab=registro" className="btn ghost">Limpiar</Link>
          <a className="btn ghost" href={`/api/sofia/export?${qs({})}`}>Descargar CSV</a></div>
      </form>
      {picked && <RunInspector r={picked} names={names} close={`/sofia?tab=registro&${qs({ page })}`} />}
      <div className="card flush">
        <div className="card-head"><h2>Registro</h2><span className="muted small">{total.toLocaleString("es-CO")} eventos · página {page} de {pages}</span></div>
        {rows.length === 0 ? <div className="empty"><b>Sin eventos con estos filtros</b></div> : (
          <div className="table-wrap"><table className="table log-table">
            <thead><tr><th>Cuándo</th><th>Conversación</th><th>Qué</th><th>Detalle</th><th className="num">Costo</th><th></th></tr></thead>
            <tbody>{rows.map((e) => (
              <tr key={e.id} className={"t-" + e.type}>
                <td className="nowrap small">{dayTime(e.createdAt)}</td>
                <td className="nowrap"><Link href={convHref(e.conv)}>{convName(e.conv, names, e.userId)}</Link>{e.channel === "simulador" && <span className="pill">sim</span>}</td>
                <td className="nowrap">{ICON[e.type]} {TYPE_LABEL[e.type] ?? e.type}</td>
                <td className="wrap small">{describe(e)}{e.rating === -1 && <span className="pill out">👎 {e.ratingNote}</span>}{e.rating === 1 && <span className="pill in">👍</span>}</td>
                <td className="num small">{e.inputTokens + e.outputTokens > 0 ? usd(costUsd(SOFIA_MODEL(), e), 4) : ""}</td>
                <td><Link href={`/sofia?tab=registro&${qs({ page, run: e.runId })}#run`} className="small">Pasos</Link></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {pages > 1 && (
          <div className="pager">
            {page > 1 ? <Link href={`/sofia?tab=registro&${qs({ page: page - 1 })}`} className="btn sm ghost">← Más recientes</Link> : <span />}
            {page < pages ? <Link href={`/sofia?tab=registro&${qs({ page: page + 1 })}`} className="btn sm ghost">Más antiguos →</Link> : <span />}
          </div>
        )}
      </div>
    </>
  );
}
const valid = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
