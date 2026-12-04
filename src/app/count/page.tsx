import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { InventoryError, listLocations } from "@/lib/inventory";
import { COUNT_STATUS_LABEL, countLabel, listCounts, startCount } from "@/lib/counts";
import { dateTime } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function start(formData: FormData) {
  "use server";
  const me = await requireUser();
  let id = 0;
  try { id = await startCount({ locationId: Number(formData.get("locationId")), userId: me.id, note: String(formData.get("note") ?? "").trim().slice(0, 200) }); }
  catch (e) { if (e instanceof InventoryError) redirect(msg("/count", "error", e.message)); throw e; }
  redirect(`/count/${id}`);
}

const TONE = { open: "low", submitted: "out", approved: "in", cancelled: "" } as const;

export default async function Counts({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const sp = await searchParams;
  const [locations, rows] = await Promise.all([listLocations(), listCounts()]);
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
              <div><span className={"pill " + TONE[r.status]}>{COUNT_STATUS_LABEL[r.status]}</span> <b>{countLabel(r.id)}</b> · {r.location}</div>
              {r.note && <div>{r.note}</div>}
              <div className="muted small">{r.lines} productos contados · empezó {dateTime(r.created_at)}{r.created_by ? ` · ${r.created_by}` : ""}</div>
              <span className="btn sm">{r.status === "open" ? "Seguir contando" : me.role === "admin" ? "Revisar y aprobar" : "Ver"}</span>
            </Link>
          ))}
        </div>
      )}

      <div className="card">
        <h2>Empezar un conteo</h2>
        <form action={start} className="fields">
          <label>Bodega<select name="locationId" defaultValue={locations[0]?.id}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          <label>Nota<input name="note" maxLength={200} placeholder="Ej. Conteo mensual · toallas y colchas" /></label>
          <button>Empezar conteo</button>
        </form>
        <p className="muted small" style={{ marginTop: 10 }}>
          Mientras cuentas no ves cuánto dice el sistema (conteo a ciegas: así nadie cuenta «lo que espera ver»).
          Todo se guarda solo; puedes seguir otro día o desde otro celular. Las ventas que se hagan mientras cuentas no se pierden.
        </p>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Historial</h2></div>
        {past.length === 0 ? <Empty title="Aún no hay conteos cerrados" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Conteo</th><th>Bodega</th><th>Estado</th><th className="num">Contados</th><th className="num">Ajustados</th><th className="hide-sm">Cerrado</th></tr></thead>
            <tbody>{past.map((r) => (
              <tr key={r.id}>
                <td><Link className="row" href={`/count/${r.id}`}>{countLabel(r.id)}</Link>{r.note && <div className="muted small">{r.note}</div>}</td>
                <td>{r.location}</td>
                <td><span className={"pill " + TONE[r.status]}>{COUNT_STATUS_LABEL[r.status]}</span></td>
                <td className="num">{r.lines}</td>
                <td className="num">{r.adjusted ?? "—"}</td>
                <td className="hide-sm">{r.reviewed_at ? dateTime(r.reviewed_at) : "—"}{r.reviewed_by ? ` · ${r.reviewed_by}` : ""}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}
