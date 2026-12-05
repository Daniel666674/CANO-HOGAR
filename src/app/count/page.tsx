import Link from "next/link";
import { redirect } from "next/navigation";
import { myLocations, requireWarehouse } from "@/lib/session";
import { InventoryError, listLocations, listStock } from "@/lib/inventory";
import { COUNT_STATUS_LABEL, CYCLE_DAYS, countLabel, cycleSchedule, listCounts, startCount } from "@/lib/counts";
import { shortDay } from "@/lib/format";
import { dateTime } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

import { assertLocation } from "@/lib/scope";

export const dynamic = "force-dynamic";

async function start(formData: FormData) {
  "use server";
  const me = await requireWarehouse();
  let id = 0;
  try { assertLocation(me, Number(formData.get("locationId"))); id = await startCount({ locationId: Number(formData.get("locationId")), userId: me.id, note: String(formData.get("note") ?? "").trim().slice(0, 200), category: String(formData.get("category") ?? "").slice(0, 100) }); }
  catch (e) { if (e instanceof InventoryError) redirect(msg("/count", "error", e.message)); throw e; }
  redirect(`/count/${id}`);
}

const TONE = { open: "low", submitted: "out", approved: "in", cancelled: "" } as const;

export default async function Counts({ searchParams }: { searchParams: SP }) {
  const me = await requireWarehouse();
  const sp = await searchParams;
  const [allLocs, rows, schedule, stock] = await Promise.all([listLocations(), listCounts(), cycleSchedule(), listStock()]);
  const locations = myLocations(me, allLocs);
  const cats = [...new Set(stock.filter((p) => p.active).map((p) => p.category ?? "Sin categoría"))].sort();
  const late = schedule.filter((r) => r.state === "late").length;
  const active = rows.filter((r) => r.status === "open" || r.status === "submitted");
  const past = rows.filter((r) => r.status !== "open" && r.status !== "submitted");

  return (
    <>
      <PageHead title="Conteo físico" sub="Cuenta lo que hay en la bodega con el lector o la cámara del celular. Un administrador revisa las diferencias y las aprueba." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      {active.length > 0 && (
        <div className="count-cards">
          {active.map((r) => (
            <Link key={r.id} href={`/count/${r.id}`} className={"card count-card " + r.status}>
              <div><span className={"pill " + TONE[r.status]}>{COUNT_STATUS_LABEL[r.status]}</span> <b>{countLabel(r.id)}</b> · {r.location}{r.category ? ` · ${r.category}` : " · toda la bodega"}</div>
              {r.note && <div>{r.note}</div>}
              <div className="muted small">{r.lines} productos contados · empezó {dateTime(r.created_at)}{r.created_by ? ` · ${r.created_by}` : ""}</div>
              <span className="btn sm">{r.status === "open" ? "Seguir contando" : me.role === "admin" ? "Revisar y aprobar" : "Ver"}</span>
            </Link>
          ))}
        </div>
      )}

      <div className="card">
        <h2 id="empezar">Empezar un conteo</h2>
        <form action={start} className="fields">
          <label>Bodega<select name="locationId" defaultValue={locations[0]?.id}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          <label>Qué contar<select name="category" key={one(sp.cat) ?? ""} defaultValue={one(sp.cat) ?? ""}><option value="">Toda la bodega</option>{cats.map((c) => <option key={c} value={c}>Solo {c}</option>)}</select></label>
          <label>Nota<input name="note" maxLength={200} placeholder="Ej. Conteo mensual · toallas y colchas" /></label>
          <button>Empezar conteo</button>
        </form>
        <p className="muted small" style={{ marginTop: 10 }}>
          Mientras cuentas no ves cuánto dice el sistema (conteo a ciegas: así nadie cuenta «lo que espera ver»).
          Todo se guarda solo; puedes seguir otro día o desde otro celular. Las ventas que se hagan mientras cuentas no se pierden.
        </p>
      </div>

      {schedule.length > 0 && (
        <div className="card flush">
          <div className="card-head"><h2>Conteo cíclico: qué toca contar</h2>{late > 0 && <span className="pill out">{late} {late === 1 ? "categoría atrasada" : "categorías atrasadas"}</span>}</div>
          <div className="table-wrap"><table>
            <thead><tr><th>Categoría</th><th title="A: lo que más se vende">Clase</th><th className="num hide-sm">Productos</th><th className="hide-sm">Último conteo</th><th>Próximo</th><th /></tr></thead>
            <tbody>{schedule.map((r) => (
              <tr key={r.category}>
                <td><b>{r.category}</b></td>
                <td><span className="tag">{r.cls}</span> <span className="muted small">cada {r.every} días</span></td>
                <td className="num hide-sm">{r.products}</td>
                <td className="hide-sm">{r.last ? shortDay(r.last) : <span className="muted">Nunca</span>}</td>
                <td><span className={"pill " + (r.state === "late" ? "out" : r.state === "soon" ? "low" : "in")}>{r.due == null ? "Contar ya" : r.daysLeft! < 0 ? `Atrasado ${-r.daysLeft!} días` : r.daysLeft === 0 ? "Hoy" : `En ${r.daysLeft} días`}</span></td>
                <td><Link className="btn sm ghost" href={`/count?cat=${encodeURIComponent(r.category)}#empezar`}>Contar</Link></td>
              </tr>
            ))}</tbody>
          </table></div>
          <p className="muted small" style={{ padding: "0 16px 14px" }}>
            En vez de cerrar la bodega para contar todo, cuenta una categoría a la vez. Las de clase A (las que más venden) se cuentan cada {CYCLE_DAYS.A} días,
            B cada {CYCLE_DAYS.B} y C cada {CYCLE_DAYS.C}. Un conteo de toda la bodega cuenta para todas.
          </p>
        </div>
      )}

      <div className="card flush">
        <div className="card-head"><h2>Historial</h2></div>
        {past.length === 0 ? <Empty title="Aún no hay conteos cerrados" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Conteo</th><th>Bodega</th><th>Estado</th><th className="num">Contados</th><th className="num">Ajustados</th><th className="num" title="Productos contados sin diferencia">Exactitud</th><th className="hide-sm">Cerrado</th></tr></thead>
            <tbody>{past.map((r) => (
              <tr key={r.id}>
                <td><Link className="row" href={`/count/${r.id}`}>{countLabel(r.id)}</Link><div className="muted small">{r.category ?? "Toda la bodega"}{r.note ? ` · ${r.note}` : ""}</div></td>
                <td>{r.location}</td>
                <td><span className={"pill " + TONE[r.status]}>{COUNT_STATUS_LABEL[r.status]}</span></td>
                <td className="num">{r.lines}</td>
                <td className="num">{r.adjusted ?? "—"}</td>
                <td className="num">{r.accuracy == null ? "—" : <span className={"pill " + (r.accuracy >= 97 ? "in" : r.accuracy >= 90 ? "low" : "out")}>{Math.round(r.accuracy)}%</span>}</td>
                <td className="hide-sm">{r.reviewed_at ? dateTime(r.reviewed_at) : "—"}{r.reviewed_by ? ` · ${r.reviewed_by}` : ""}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
