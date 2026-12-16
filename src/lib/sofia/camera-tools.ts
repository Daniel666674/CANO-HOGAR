// Sofía and the security cameras (administrators only): "muéstrame el muelle", "¿qué pasó anoche en la bodega?".
// The photos come from the office computer; if it takes longer than Sofía can wait, the photo arrives on its own.
import { cameraPhoto, findCameras, hubStatus, LABEL, listCameras, recentEvents, requestPhoto, waitForPhoto, ZONE_LABEL, type Zone } from "@/lib/cameras";
import { ToolError, int, isAdmin, obj, str, type ToolDef } from "@/lib/sofia/toolkit";

const TZ = "America/Bogota";
const bool = (description: string) => ({ type: "boolean", description });
const hour = (d: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
const ago = (d: Date | null) => {
  if (!d) return "nunca";
  const m = Math.round((Date.now() - d.getTime()) / 60e3);
  return m < 60 ? `hace ${m} min` : m < 48 * 60 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} días`;
};
const dayStart = (iso: string) => new Date(`${iso}T00:00:00-05:00`);
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });

async function needHub() {
  const h = await hubStatus();
  if (!h.configured) throw new ToolError("Las cámaras todavía no están conectadas a la app.");
  if (!h.online) throw new ToolError(`El computador de la oficina no está conectado (se reportó ${ago(h.lastSeenAt)}). Revisen que esté prendido y con internet.`);
  return h;
}

export const CAMERA_TOOLS: ToolDef[] = [
  {
    name: "estado_camaras",
    description: "Las cámaras de seguridad: si el computador de la oficina está conectado, qué cámaras hay, su zona y si mandan alertas de noche.",
    schema: obj({}),
    allowed: isAdmin,
    async run() {
      const [h, cams] = await Promise.all([hubStatus(), listCameras()]);
      return {
        computador: !h.configured ? "sin activar" : h.online ? "conectado" : `desconectado (último reporte ${ago(h.lastSeenAt)})`,
        disco_libre_gb: h.info?.diskFreeGb ?? null,
        camaras: cams.map((c) => ({ nombre: c.name, zona: ZONE_LABEL[c.zone as Zone] ?? c.zone, activa: c.active, alertas_de_noche: c.alerts, ultima_señal: ago(c.lastSeenAt) })),
      };
    },
  },
  {
    name: "ver_camara",
    description: "Toma una foto AHORA de una cámara (por nombre o zona: 'muelle', 'bodega', 'entrada'…, o 'todas', máximo 4) y se la manda por este WhatsApp. Después de usarla di en una frase qué le mandaste.",
    schema: obj({ camara: str("Nombre o zona de la cámara; 'todas' para todas") }),
    allowed: isAdmin,
    async run(i, ctx) {
      await needHub();
      const cams = (await findCameras(String(i.camara ?? ""))).slice(0, 4);
      if (!cams.length) {
        const all = await listCameras();
        throw new ToolError(`No encontré esa cámara. Las que hay: ${all.filter((c) => c.active).map((c) => `${c.name} (${ZONE_LABEL[c.zone as Zone] ?? c.zone})`).join(", ") || "ninguna todavía"}.`);
      }
      // In test mode nothing arrives later on its own.
      const ids = await Promise.all(cams.map((c) => requestPhoto(c.id, ctx.dryRun ? "app" : "sofia", ctx.user.id)));
      const res = await Promise.all(ids.map((id) => waitForPhoto(id)));
      const sent: string[] = [], later: string[] = [], failed: string[] = [];
      for (let k = 0; k < cams.length; k++) {
        const r = res[k];
        if (r.status === "done") {
          const p = await cameraPhoto(`r${ids[k]}`);
          if (p) { ctx.outbox?.push({ type: "doc", name: p.name, caption: p.caption, bytes: p.bytes, mime: "image/jpeg" }); sent.push(cams[k].name); continue; }
        }
        if (r.status === "failed" || r.status === "expired") failed.push(`${cams[k].name}: ${r.error ?? "no se pudo"}`);
        else later.push(cams[k].name);
      }
      return {
        enviadas: sent,
        ...(later.length ? { tardando: later, nota: "El computador de la oficina está tardando: esas fotos le llegan solas apenas las tome." } : {}),
        ...(failed.length ? { fallaron: failed } : {}),
      };
    },
  },
  {
    name: "actividad_camaras",
    description: "Qué vieron las cámaras (personas y vehículos) en un rango de días: cuántas veces, en qué cámara, a qué hora y si fue fuera del horario. Con fotos > 0 manda las fotos más recientes que haya guardadas (máximo 3).",
    schema: obj({
      desde: str("AAAA-MM-DD; vacío = hoy"),
      hasta: str("AAAA-MM-DD; vacío = igual a desde"),
      camara: str("Nombre o zona; vacío = todas"),
      solo_fuera_de_horario: bool("true = solo noches, madrugadas y días cerrados"),
      fotos: int("Cuántas fotos mandar (0 a 3)"),
    }, ["desde"]),
    allowed: isAdmin,
    async run(i, ctx) {
      const iso = /^\d{4}-\d{2}-\d{2}$/;
      const d1 = String(i.desde ?? "").trim() || today(), d2 = String(i.hasta ?? "").trim() || d1;
      if (!iso.test(d1) || !iso.test(d2)) throw new ToolError("Las fechas van como AAAA-MM-DD.");
      const from = dayStart(d1), to = new Date(dayStart(d2).getTime() + 864e5 - 1);
      if (to < from) throw new ToolError("La fecha final es antes de la inicial.");
      let cameraIds: number[] | null = null;
      if (String(i.camara ?? "").trim()) {
        const cams = await findCameras(String(i.camara));
        if (!cams.length) throw new ToolError("No encontré esa cámara.");
        cameraIds = cams.map((c) => c.id);
      }
      const all = (await recentEvents({ from, to, onlyAfterHours: !!i.solo_fuera_de_horario, limit: 500 }))
        .filter((e) => !cameraIds || cameraIds.includes(e.cameraId));
      const by = (f: (e: (typeof all)[number]) => string) => Object.entries(all.reduce<Record<string, number>>((m, e) => { m[f(e)] = (m[f(e)] ?? 0) + 1; return m; }, {})).map(([k, n]) => ({ que: k, veces: n })).sort((a, b) => b.veces - a.veces);
      const n = Math.max(0, Math.min(3, Number(i.fotos) || 0));
      const withPhoto = all.filter((e) => e.hasPhoto).slice(0, n);
      for (const e of withPhoto) {
        const p = await cameraPhoto(`e${e.id}`);
        if (p) ctx.outbox?.push({ type: "doc", name: p.name, caption: p.caption, bytes: p.bytes, mime: "image/jpeg" });
      }
      return {
        total: all.length,
        por_camara: by((e) => e.camera),
        por_tipo: by((e) => LABEL[e.label] ?? e.label),
        fuera_de_horario: all.filter((e) => e.afterHours).length,
        eventos: all.slice(0, 25).map((e) => ({ hora: hour(e.startedAt), camara: e.camera, que: LABEL[e.label] ?? e.label, fuera_de_horario: e.afterHours, con_foto: e.hasPhoto, con_video: e.hasClip })),
        ...(all.length > 25 ? { nota: `Muestro los 25 más recientes de ${all.length}.` } : {}),
        ...(withPhoto.length ? { fotos_enviadas: withPhoto.length } : n ? { nota_fotos: "No hay fotos guardadas en ese rango (de día solo se guardan si la cámara lo tiene activado)." } : {}),
        aclaracion: "El video completo está en el computador de la oficina.",
      };
    },
  },
];
