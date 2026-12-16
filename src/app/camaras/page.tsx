import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { cameras } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { hubStatus, LABEL, listCameras, recentEvents, recentRequests, requestPhoto, waitForPhoto, ZONE_LABEL, ZONES, type Zone } from "@/lib/cameras";
import { getAllSettings, keysOf, saveGroup, SettingError } from "@/lib/settings";
import { SettingField } from "@/components/SettingField";
import { dateTime } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TZ = "America/Bogota";
const when = (d: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
const ago = (d: Date | null) => {
  if (!d) return "nunca";
  const m = Math.round((Date.now() - d.getTime()) / 60e3);
  return m < 1 ? "hace un momento" : m < 60 ? `hace ${m} min` : m < 48 * 60 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} días`;
};

async function saveCamera(formData: FormData) {
  "use server";
  await requireAdmin();
  const id = Number(formData.get("id"));
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  const zone = String(formData.get("zone") ?? "otra") as Zone;
  if (!name) redirect(msg("/camaras", "error", "La cámara necesita un nombre."));
  await db.update(cameras).set({
    name, zone: ZONES.includes(zone) ? zone : "otra",
    alerts: formData.get("alerts") === "on", dayPhotos: formData.get("dayPhotos") === "on", active: formData.get("active") === "on",
  }).where(eq(cameras.id, id));
  revalidatePath("/camaras");
  redirect(msg("/camaras", "ok", `Cámara «${name}» guardada.`));
}

async function askPhoto(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  if (!(await hubStatus()).online) redirect(msg("/camaras", "error", "El computador de la oficina no está conectado."));
  const req = await requestPhoto(id, "app", me.id);
  const r = await waitForPhoto(req, 25_000);
  if (r.status === "done") redirect(msg(`/camaras?foto=${req}`, "ok", "Foto tomada."));
  redirect(msg("/camaras", "error", r.status === "failed" ? `No se pudo tomar la foto: ${r.error ?? ""}` : "El computador está tardando. La foto aparecerá abajo cuando llegue."));
}

async function saveCameraSettings(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  let n = 0;
  try { n = await saveGroup("camaras", formData, me.id); }
  catch (e) { if (e instanceof SettingError) redirect(msg("/camaras?tab=ajustes", "error", e.message)); throw e; }
  revalidatePath("/camaras");
  redirect(msg("/camaras?tab=ajustes", "ok", n === 0 ? "No había cambios para guardar." : "Ajustes de cámaras guardados."));
}

const RANGES: [string, string, number][] = [["hoy", "Hoy", 0], ["ayer", "Desde ayer", 1], ["7", "7 días", 7], ["30", "30 días", 30]];

export default async function CamerasPage({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;
  const tab = sp.tab === "ajustes" ? "ajustes" : "inicio";
  const range = RANGES.find((r) => r[0] === sp.r) ?? RANGES[1];
  const night = sp.n === "1";
  const camId = Number(sp.c) || null;
  const start = new Date(new Date().toLocaleDateString("en-CA", { timeZone: TZ }) + "T00:00:00-05:00");
  const from = new Date(start.getTime() - range[2] * 864e5);
  const [hub, cams, events, reqs, s] = await Promise.all([hubStatus(), listCameras(), recentEvents({ from, cameraId: camId, onlyAfterHours: night, limit: 120 }), recentRequests(8), getAllSettings()]);
  const nights = events.filter((e) => e.afterHours).length;
  const q = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams({ r: range[0], ...(night ? { n: "1" } : {}), ...(camId ? { c: String(camId) } : {}) });
    for (const [k, v] of Object.entries(patch)) v == null ? p.delete(k) : p.set(k, v);
    return `/camaras?${p}`;
  };

  return (
    <>
      <PageHead title="Cámaras" sub="El video se queda en el computador de la oficina. Aquí llegan las fotos de lo que ven las cámaras y las alertas de noche.">
        <Link className={"btn" + (tab === "inicio" ? "" : " ghost")} href="/camaras">Cámaras</Link>
        <Link className={"btn" + (tab === "ajustes" ? "" : " ghost")} href="/camaras?tab=ajustes">Horario y alertas</Link>
      </PageHead>
      <Flash ok={sp.ok} error={sp.error} />

      {tab === "ajustes" ? (
        <form action={saveCameraSettings} className="card set-form">
          <div><h2 style={{ marginBottom: 2 }}>Horario y alertas</h2><p className="muted small" style={{ margin: 0 }}>Fuera de este horario, si una cámara ve a una persona o un vehículo, Sofía les manda la foto a los administradores por WhatsApp.</p></div>
          <div>{keysOf("camaras").map((k) => <SettingField key={k} k={k} v={s[k]} />)}</div>
          <div className="set-save"><button>Guardar</button></div>
        </form>
      ) : (
        <>
          <div className="stats">
            <div className={"stat" + (hub.online ? " good" : " warn")}><span>Computador de la oficina</span><b>{!hub.configured ? "Sin activar" : hub.online ? "Conectado" : "Desconectado"}</b><small>{hub.lastSeenAt ? `Último reporte ${ago(hub.lastSeenAt)}` : "Nunca se ha conectado"}{hub.version ? ` · v${hub.version}` : ""}</small></div>
            <div className="stat"><span>Cámaras</span><b>{cams.filter((c) => c.active).length}</b><small>{cams.filter((c) => c.alerts && c.active).length} con alertas de noche</small></div>
            <div className="stat"><span>Detecciones ({range[1].toLowerCase()})</span><b>{events.length}</b><small>{nights} fuera de horario</small></div>
            <div className="stat"><span>Disco del computador</span><b>{hub.info?.diskFreeGb != null ? `${hub.info.diskFreeGb} GB libres` : "—"}</b><small>{hub.info?.diskTotalGb ? `de ${hub.info.diskTotalGb} GB` : hub.info?.frigate === false ? "El programa de grabación no responde" : ""}</small></div>
          </div>

          {!hub.lastSeenAt && (
            <div className="card">
              <h2>Cómo conectar las cámaras</h2>
              <ol className="cctv-steps">
                <li>En Vercel, crea la variable <b>CAMARAS_TOKEN</b> con una clave larga (32 letras y números al azar) y vuelve a desplegar.{hub.configured ? " ✅ Ya está." : ""}</li>
                <li>En el computador de la oficina instala Docker Desktop y copia la carpeta <b>agente-camaras</b> del proyecto.</li>
                <li>Llena el archivo <b>.env</b> con la dirección de la app, la misma clave y las cámaras (la guía INSTALAR.md lo explica paso a paso).</li>
                <li>Ejecuta <b>docker compose up -d</b>. En un minuto el computador aparece aquí como conectado, con sus cámaras.</li>
              </ol>
            </div>
          )}

          {cams.length > 0 && (
            <div className="card">
              <h2>Cámaras</h2>
              <p className="muted small">La zona «Muelle» toma una foto cada vez que se despacha un pedido (queda en el pedido como prueba). Las fotos de día solo se guardan si activas «Fotos de día».</p>
              {cams.map((c) => (
                <div key={c.id} className="cctv-cam">
                  <form action={saveCamera} id={`cam-${c.id}`} style={{ display: "contents" }}>
                    <input type="hidden" name="id" value={c.id} />
                    <label style={{ minWidth: 0 }}><span className="small muted">{c.key} · señal {ago(c.lastSeenAt)}</span><input name="name" defaultValue={c.name} maxLength={40} aria-label={`Nombre de ${c.key}`} /></label>
                    <label><span className="small muted">Zona</span>
                      <select name="zone" defaultValue={c.zone}>{ZONES.map((z) => <option key={z} value={z}>{ZONE_LABEL[z]}</option>)}</select>
                    </label>
                    <div style={{ display: "grid", gap: 4 }}>
                      <label className="tog"><input type="checkbox" name="alerts" defaultChecked={c.alerts} /> Alertas de noche</label>
                      <label className="tog"><input type="checkbox" name="dayPhotos" defaultChecked={c.dayPhotos} /> Fotos de día</label>
                      <label className="tog"><input type="checkbox" name="active" defaultChecked={c.active} /> Activa</label>
                    </div>
                    <button className="sm">Guardar</button>
                  </form>
                  <form action={askPhoto}><input type="hidden" name="id" value={c.id} /><button className="sm ghost" disabled={!hub.online || !c.active}>📷 Foto ahora</button></form>
                </div>
              ))}
            </div>
          )}

          {sp.foto && (
            <div className="card">
              <h2>Foto tomada</h2>
              <a href={`/api/camaras/foto/r${Number(sp.foto)}`} target="_blank" rel="noopener"><img src={`/api/camaras/foto/r${Number(sp.foto)}`} alt="Foto de la cámara" style={{ width: "100%", maxWidth: 900, borderRadius: 10 }} /></a>
            </div>
          )}

          <div className="card">
            <div className="card-head"><h2>Lo que vieron las cámaras</h2></div>
            <div className="chips">
              {RANGES.map(([k, l]) => <Link key={k} href={q({ r: k })} className={"chip" + (k === range[0] ? " on" : "")}>{l}</Link>)}
              <Link href={q({ n: night ? null : "1" })} className={"chip" + (night ? " on" : "")}>🌙 Solo fuera de horario</Link>
            </div>
            {cams.length > 1 && (
              <div className="chips">
                <Link href={q({ c: null })} className={"chip" + (!camId ? " on" : "")}>Todas</Link>
                {cams.map((c) => <Link key={c.id} href={q({ c: String(c.id) })} className={"chip" + (camId === c.id ? " on" : "")}>{c.name}</Link>)}
              </div>
            )}
            {events.length === 0 ? <p className="muted">{hub.lastSeenAt ? "Nada en este rango." : "Cuando el computador de la oficina esté conectado, aquí aparecen las personas y vehículos que vean las cámaras."}</p> : (
              <div className="cctv-grid">
                {events.map((e) => (
                  <div key={e.id} className={"cctv-card" + (e.afterHours ? " night" : "")}>
                    {e.hasPhoto ? <a href={`/api/camaras/foto/e${e.id}`} target="_blank" rel="noopener"><img src={`/api/camaras/foto/e${e.id}`} alt={`${e.camera}: ${LABEL[e.label] ?? e.label}`} loading="lazy" /></a> : <div className="noimg">Sin foto (de día no se guarda)</div>}
                    <div className="meta">
                      <b>{e.camera}</b> · {LABEL[e.label] ?? e.label}{e.score ? ` (${e.score}%)` : ""}<br />
                      <span className="muted">{when(e.startedAt)}</span>
                      {e.afterHours && <> · <span className="pill low">Fuera de horario</span></>}
                      {e.alerted && <> · <span className="pill">Alerta enviada</span></>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {reqs.length > 0 && (
            <div className="card">
              <h2>Fotos pedidas</h2>
              <div className="cctv-thumbs">
                {reqs.map((r) => r.status === "done"
                  ? <a key={r.id} href={`/api/camaras/foto/r${r.id}`} target="_blank" rel="noopener"><img src={`/api/camaras/foto/r${r.id}`} alt={r.camera} loading="lazy" /><span className="small muted">{r.camera} · {r.doneAt ? dateTime(r.doneAt) : ""}{r.reason === "despacho" && r.orderId ? <> · <Link href={`/orders/${r.orderId}`}>despacho</Link></> : r.reason === "sofia" ? " · por WhatsApp" : ""}</span></a>
                  : <span key={r.id} className="small muted" style={{ width: 180 }}>{r.camera}: {r.status === "pending" || r.status === "taken" ? "esperando al computador…" : (r.error ?? "no se pudo")}</span>)}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
