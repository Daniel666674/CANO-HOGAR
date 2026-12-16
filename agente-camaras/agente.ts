// Agente de cámaras de Cano Hogar. Corre en el computador de la oficina, al lado de Frigate (el programa que graba
// y reconoce personas y vehículos). Lee a Frigate en la red de la oficina y le cuenta a la app lo que pasa, siempre
// llamando hacia afuera: no hay que abrir puertos en el router ni sacar las cámaras a internet.
//
//  · Cada pocos segundos le dice a la app que está vivo y qué cámaras hay; recibe las fotos que alguien pidió.
//  · Cada detección (persona, carro…) la manda con una foto pequeña. De noche la app avisa por WhatsApp.
//  · El video completo nunca sale de este computador.
//
// Necesita Node 22.18 o más nuevo (corre TypeScript directo). Sin dependencias. Variables: ver .env.example.
// Prueba rápida: node agente.ts --una-vez

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export {};

const VERSION = "1.0.0";
const APP = (process.env.APP_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.CAMARAS_TOKEN ?? "";
const FRIGATE = (process.env.FRIGATE_URL ?? "http://frigate:5000").replace(/\/+$/, "");
const STATE_FILE = process.env.STATE_FILE ?? "/data/estado.json";
const OBJECTS = (process.env.OBJETOS ?? "person,car,truck,motorcycle").split(",").map((s) => s.trim()).filter(Boolean);
const EVENTS_EVERY_MS = Number(process.env.EVENTOS_CADA_MS ?? 5000);
const ONCE = process.argv.includes("--una-vez");

interface FrigateEvent { id: string; camera: string; label: string; start_time: number; end_time: number | null; has_clip?: boolean; has_snapshot?: boolean; false_positive?: boolean | null; top_score?: number | null; score?: number | null; data?: { top_score?: number | null; score?: number | null } | null }
interface State { after: number; sent: Record<string, 0 | 1> }
interface SyncAnswer { pedidos?: { id: number; key: string }[]; next?: number; cameras?: { key: string; active: boolean }[] }

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/* ── Estado (qué eventos ya se mandaron), en un archivo para sobrevivir reinicios ── */

function loadState(): State {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8")) as State;
    if (typeof s.after === "number" && s.sent && typeof s.sent === "object") return s;
  } catch { /* primera vez */ }
  // Primera vez: no se manda la historia vieja, solo lo de los últimos 10 minutos.
  return { after: Date.now() / 1000 - 600, sent: {} };
}
function saveState(s: State) {
  const keys = Object.keys(s.sent);
  if (keys.length > 1500) for (const k of keys.slice(0, keys.length - 1000)) delete s.sent[k];
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE + ".tmp", JSON.stringify(s));
    renameSync(STATE_FILE + ".tmp", STATE_FILE);
  } catch (e) { log("No se pudo guardar el estado:", (e as Error).message); }
}

/* ── Hablar con Frigate y con la app ── */

async function get(url: string, ms = 10_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`${url} respondió ${res.status}`);
  return res;
}
const frigateJson = async <T>(path: string) => (await (await get(FRIGATE + path)).json()) as T;
async function frigateJpeg(path: string): Promise<string | null> {
  try {
    const b = Buffer.from(await (await get(FRIGATE + path, 15_000)).arrayBuffer());
    return b[0] === 0xff && b[1] === 0xd8 ? b.toString("base64") : null;
  } catch { return null; }
}

class AppError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
async function app<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(APP + path, {
    method: "POST", signal: AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, "User-Agent": `agente-camaras/${VERSION}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = JSON.parse(text); } catch { /* no es JSON */ }
  if (!res.ok) throw new AppError((data as { error?: string } | null)?.error ?? `La app respondió ${res.status}`, res.status);
  return data as T;
}

/* ── Latido: cámaras, disco y fotos pedidas ── */

async function sync(): Promise<number> {
  let frigateOk = true;
  let cameras: { key: string; online: boolean }[] = [];
  let diskFreeGb: number | null = null, diskTotalGb: number | null = null;
  try {
    const [config, stats] = await Promise.all([
      frigateJson<{ cameras?: Record<string, { enabled?: boolean }> }>("/api/config"),
      frigateJson<Record<string, unknown>>("/api/stats").catch(() => ({} as Record<string, unknown>)),
    ]);
    const camStats = ((stats.cameras as Record<string, { camera_fps?: number }> | undefined) ?? (stats as Record<string, { camera_fps?: number }>));
    cameras = Object.entries(config.cameras ?? {}).filter(([, c]) => c?.enabled !== false)
      .map(([key]) => ({ key, online: (camStats?.[key]?.camera_fps ?? 1) > 0 }));
    const storage = (stats.service as { storage?: Record<string, { total?: number; free?: number }> } | undefined)?.storage ?? {};
    const rec = storage["/media/frigate/recordings"] ?? Object.values(storage)[0];
    if (rec?.total) { diskTotalGb = rec.total / 1024; diskFreeGb = (rec.free ?? 0) / 1024; }
  } catch (e) {
    frigateOk = false;
    log("Frigate no responde:", (e as Error).message);
  }
  const ans = await app<SyncAnswer>("/api/camaras-agente/sync", { version: VERSION, frigate: frigateOk, diskFreeGb, diskTotalGb, cameras, note: frigateOk ? null : "Frigate no responde" });
  for (const p of ans.pedidos ?? []) {
    const snapshot = frigateOk ? await frigateJpeg(`/api/${encodeURIComponent(p.key)}/latest.jpg?h=720`) : null;
    try {
      await app("/api/camaras-agente/foto", snapshot ? { id: p.id, snapshot } : { id: p.id, error: frigateOk ? "La cámara no entregó imagen" : "El programa de grabación no responde" });
      log(snapshot ? `Foto enviada (${p.key})` : `No se pudo tomar la foto de ${p.key}`);
    } catch (e) { log("No se pudo enviar la foto:", (e as Error).message); }
  }
  return Math.min(600, Math.max(2, Number(ans.next) || 10));
}

/* ── Detecciones ── */

async function events(state: State) {
  const list = await frigateJson<FrigateEvent[]>(`/api/events?after=${Math.floor(state.after - 120)}&limit=100&include_thumbnails=0`);
  let sent = 0;
  for (const e of [...list].sort((a, b) => a.start_time - b.start_time)) {
    if (!OBJECTS.includes(e.label) || e.false_positive) continue;
    const ended = e.end_time != null;
    const prev = state.sent[e.id];
    if (prev === 1 || (prev === 0 && !ended)) continue;
    const snapshot = e.has_snapshot !== false ? await frigateJpeg(`/api/events/${encodeURIComponent(e.id)}/snapshot.jpg?bbox=1&h=480&quality=70`) : null;
    const score = e.data?.top_score ?? e.top_score ?? e.data?.score ?? e.score ?? null;
    try {
      await app("/api/camaras-agente/evento", { id: e.id, camera: e.camera, label: e.label, score, start: e.start_time, end: e.end_time, hasClip: !!e.has_clip, snapshot });
      state.sent[e.id] = ended ? 1 : 0;
      sent++;
    } catch (err) {
      // Un evento que la app no acepta (dato raro) no se reintenta para siempre.
      if (err instanceof AppError && err.status === 400) { state.sent[e.id] = 1; log(`Evento ${e.id} rechazado: ${err.message}`); }
      else throw err;
    }
    state.after = Math.max(state.after, e.start_time);
  }
  if (sent) saveState(state);
  return sent;
}

/* ── Arranque ── */

async function main() {
  if (!APP.startsWith("https://") && !APP.startsWith("http://localhost") && !APP.startsWith("http://127.0.0.1")) throw new Error("Falta APP_URL (la dirección de la app, con https://)");
  if (TOKEN.length < 24) throw new Error("Falta CAMARAS_TOKEN (la misma clave que está en Vercel)");
  const state = loadState();
  log(`Agente de cámaras ${VERSION}: app ${APP}, Frigate ${FRIGATE}`);

  if (ONCE) {
    const next = await sync();
    const n = await events(state).catch((e) => { log("No se pudieron leer las detecciones:", (e as Error).message); return 0; });
    saveState(state);
    log(`Conectado ✅ La app respondió; próximo latido en ${next} s. Detecciones enviadas: ${n}.`);
    return;
  }

  let nextSync = 0, backoff = 0;
  for (;;) {
    try {
      if (Date.now() >= nextSync) nextSync = Date.now() + (await sync()) * 1000;
      await events(state);
      backoff = 0;
    } catch (e) {
      backoff = Math.min(300_000, backoff ? backoff * 2 : 15_000);
      log(`Error (reintento en ${backoff / 1000} s):`, (e as Error).message);
      if (e instanceof AppError && e.status === 401) log("La clave no coincide con la de la app: revisa CAMARAS_TOKEN.");
      nextSync = Date.now() + backoff;
      await sleep(backoff);
      continue;
    }
    await sleep(Math.max(1000, Math.min(EVENTS_EVERY_MS, nextSync - Date.now())));
  }
}

main().catch((e) => { log("❌", (e as Error).message); process.exit(1); });
