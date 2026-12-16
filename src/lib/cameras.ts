// Security cameras. The video never leaves the office: Frigate records and detects people and vehicles on the office
// computer, and a small agent there talks to this app, always calling out (no port is opened in the office router).
// It reports the cameras, sends each detection with a small photo, and takes the photos the team asks for.
// The app keeps only those photos (and deletes them after a few days); only administrators see them.
import { createHash, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { cameraEvents, cameraHub, cameraRequests, cameras, users } from "@/db/schema";
import { getAllSettings, type Settings } from "@/lib/settings";
import { deliver, realSender, type Sender } from "@/lib/sofia/notices";

const TZ = "America/Bogota";
export const ZONES = ["muelle", "bodega", "entrada", "oficina", "parqueadero", "otra"] as const;
export type Zone = (typeof ZONES)[number];
export const ZONE_LABEL: Record<Zone, string> = { muelle: "Muelle", bodega: "Bodega", entrada: "Entrada", oficina: "Oficina", parqueadero: "Parqueadero", otra: "Otra" };
export const LABEL: Record<string, string> = { person: "una persona", car: "un carro", truck: "un camión", motorcycle: "una moto", bicycle: "una bicicleta", dog: "un perro", cat: "un gato" };
/** What is worth a night alert. */
const ALERT_LABELS = new Set(["person", "car", "truck", "motorcycle"]);
/** The office computer counts as connected if it called in the last few minutes (at night it calls less often). */
const ONLINE_MS = 12 * 60e3;
const MAX_PHOTO = 700_000;
/** A photo nobody took in this time is dropped. */
const REQUEST_TTL_MS = 15 * 60e3;
/** After an alert or a request the computer checks in every few seconds for a while. */
const FAST_FOR_MS = 30 * 60e3;

export class CameraError extends Error {}

/* ── The office computer's key ── */

/** "ok" when the bearer matches CAMARAS_TOKEN; "off" when the app has no token set (nothing is accepted). */
export function agentAuth(header: string | null, token = process.env.CAMARAS_TOKEN): "ok" | "off" | "bad" {
  if (!token || token.length < 24) return "off";
  const got = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const a = createHash("sha256").update(got).digest(), b = createHash("sha256").update(token).digest();
  return got && timingSafeEqual(a, b) ? "ok" : "bad";
}

/* ── Opening hours ── */

function local(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday), h: Number(p.hour) + Number(p.minute) / 60 };
}

/** Outside the warehouse's hours (Bogotá time): before opening, after closing, Saturday afternoon, Sunday. */
export function isAfterHours(d: Date, s: Pick<Settings, "cam_open" | "cam_close" | "cam_sat_close" | "cam_sunday">) {
  const { dow, h } = local(d);
  const open = Number(s.cam_open), close = dow === 6 ? Number(s.cam_sat_close) : Number(s.cam_close);
  if (dow === 0 && !s.cam_sunday) return true;
  if (dow === 6 && !close) return true;
  return h < open || h >= close;
}

export const isJpeg = (b: Buffer) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
function photo(b64: unknown): Buffer | null {
  if (typeof b64 !== "string" || !b64 || b64.length > MAX_PHOTO * 1.4) return null;
  const b = Buffer.from(b64, "base64");
  return b.length <= MAX_PHOTO && isJpeg(b) ? b : null;
}
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const pretty = (key: string) => { const t = key.replace(/[_-]+/g, " ").trim(); return t[0].toUpperCase() + t.slice(1); };

/* ── What the office computer sends ── */

export interface SyncInput { version?: string; frigate?: boolean; diskFreeGb?: number | null; diskTotalGb?: number | null; note?: string | null; cameras?: { key: string; online?: boolean }[] }

/**
 * Every few seconds: the computer says it is alive and which cameras it has; it gets back each camera's settings,
 * the photos people asked for, and when to call again.
 */
export async function sync(input: SyncInput, now = new Date()) {
  const list = (Array.isArray(input.cameras) ? input.cameras : []).filter((c) => c && typeof c.key === "string" && KEY_RE.test(c.key)).slice(0, 64);
  const [hub] = await db.select().from(cameraHub).where(eq(cameraHub.id, 1));
  // A write every couple of minutes is enough to know it is alive.
  if (!hub?.lastSeenAt || now.getTime() - hub.lastSeenAt.getTime() > 2 * 60e3 || hub.version !== (input.version ?? null)) {
    const info = { frigate: !!input.frigate, diskFreeGb: num(input.diskFreeGb), diskTotalGb: num(input.diskTotalGb), note: typeof input.note === "string" ? input.note.slice(0, 200) : null };
    await db.insert(cameraHub).values({ id: 1, lastSeenAt: now, version: input.version?.slice(0, 40) ?? null, info })
      .onConflictDoUpdate({ target: cameraHub.id, set: { lastSeenAt: now, version: input.version?.slice(0, 40) ?? null, info } });
    const on = list.filter((c) => c.online !== false).map((c) => c.key);
    if (on.length) await db.update(cameras).set({ lastSeenAt: now }).where(inArray(cameras.key, on));
  }
  let cams = await db.select({ key: cameras.key, active: cameras.active }).from(cameras);
  // A camera added on the office computer shows up in the app right away.
  const fresh = list.filter((c) => !cams.some((k) => k.key === c.key));
  if (fresh.length) {
    await db.insert(cameras).values(fresh.map((c) => ({ key: c.key, name: pretty(c.key), lastSeenAt: c.online !== false ? now : null }))).onConflictDoNothing();
    cams = await db.select({ key: cameras.key, active: cameras.active }).from(cameras);
  }
  const pedidos = await takeRequests(now);
  return { cameras: cams, pedidos, next: await nextCall(now, pedidos.length > 0) };
}
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

/** Seconds until the computer should call again: quick when someone may be waiting for a photo. */
async function nextCall(now: Date, busy: boolean) {
  if (busy) return 3;
  const s = await getAllSettings();
  const recent = new Date(now.getTime() - FAST_FOR_MS);
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(cameraRequests).where(gte(cameraRequests.createdAt, recent));
  const [e] = await db.select({ n: sql<number>`count(*)::int` }).from(cameraEvents).where(and(gte(cameraEvents.createdAt, recent), isNotNull(cameraEvents.alertedAt)));
  if (r.n || e.n) return 5;
  // During the day people may ask at any time; at night the database rests between calls.
  return isAfterHours(now, s) ? 300 : 10;
}

/** Hands out the photos waiting to be taken (and gives up on the ones nobody took). */
async function takeRequests(now: Date) {
  const old = new Date(now.getTime() - REQUEST_TTL_MS);
  await db.update(cameraRequests).set({ status: "expired", error: "El computador de la oficina no respondió a tiempo" })
    .where(and(inArray(cameraRequests.status, ["pending", "taken"]), lt(cameraRequests.createdAt, old)));
  const rows = await db.update(cameraRequests).set({ status: "taken", takenAt: now })
    .where(eq(cameraRequests.status, "pending"))
    .returning({ id: cameraRequests.id, cameraId: cameraRequests.cameraId });
  if (!rows.length) return [];
  const keys = new Map((await db.select({ id: cameras.id, key: cameras.key }).from(cameras).where(inArray(cameras.id, rows.map((r) => r.cameraId)))).map((c) => [c.id, c.key]));
  return rows.map((r) => ({ id: r.id, key: keys.get(r.cameraId)! })).filter((r) => r.key);
}

export interface EventInput { id: string; camera: string; label: string; score?: number | null; start: number; end?: number | null; hasClip?: boolean; snapshot?: string | null }

/** One detection (a person or vehicle that Frigate followed). Sent when it starts and again when it ends. */
export async function recordEvent(e: EventInput, opts: { sender?: Sender; now?: Date } = {}) {
  if (typeof e?.id !== "string" || !/^[\w.-]{1,80}$/.test(e.id)) throw new CameraError("Evento sin identificador");
  if (typeof e.camera !== "string" || !KEY_RE.test(e.camera)) throw new CameraError("Cámara inválida");
  if (typeof e.label !== "string" || !/^[a-z_]{1,30}$/.test(e.label)) throw new CameraError("Tipo de objeto inválido");
  if (typeof e.start !== "number" || !Number.isFinite(e.start)) throw new CameraError("Hora inválida");
  const startedAt = new Date(e.start * 1000), endedAt = typeof e.end === "number" ? new Date(e.end * 1000) : null;
  const now = opts.now ?? new Date();
  if (startedAt.getTime() > now.getTime() + 10 * 60e3 || startedAt.getTime() < now.getTime() - 7 * 864e5) throw new CameraError("Hora fuera de rango");
  const s = await getAllSettings();
  await db.insert(cameras).values({ key: e.camera, name: pretty(e.camera) }).onConflictDoNothing();
  const [cam] = await db.select().from(cameras).where(eq(cameras.key, e.camera));
  const afterHours = isAfterHours(startedAt, s);
  const pic = photo(e.snapshot);
  const keep = pic && (afterHours || cam.dayPhotos) ? pic : null;
  const score = typeof e.score === "number" ? Math.max(0, Math.min(100, Math.round(e.score <= 1 ? e.score * 100 : e.score))) : null;
  const [row] = await db.insert(cameraEvents).values({ cameraId: cam.id, frigateId: e.id, label: e.label, score, startedAt, endedAt, afterHours, snapshot: keep, hasClip: !!e.hasClip })
    .onConflictDoUpdate({ target: cameraEvents.frigateId, set: {
      endedAt, hasClip: !!e.hasClip, score: sql`greatest(${cameraEvents.score}, ${score})`,
      ...(keep ? { snapshot: keep } : {}),
    } })
    .returning();
  let alerted = 0;
  if (afterHours && cam.active && cam.alerts && s.cam_alerts && ALERT_LABELS.has(e.label) && !row.alertedAt
    && now.getTime() - startedAt.getTime() < 15 * 60e3) alerted = await alert(row, cam, s, opts.sender ?? realSender, now);
  return { id: row.id, afterHours, kept: !!row.snapshot, alerted };
}

/** The night alert: the photo to every administrator who wants alerts. One per camera every few minutes. */
async function alert(ev: typeof cameraEvents.$inferSelect, cam: typeof cameras.$inferSelect, s: Settings, sender: Sender, now: Date) {
  const since = new Date(now.getTime() - Number(s.cam_cooldown) * 60e3);
  // Claim it first, so two calls for the same event (start and end) never both alert.
  const claimed = await db.update(cameraEvents).set({ alertedAt: now }).where(and(eq(cameraEvents.id, ev.id), sql`${cameraEvents.alertedAt} is null`,
    sql`not exists (select 1 from camera_events o where o.camera_id = ${cam.id} and o.id <> ${ev.id} and o.alerted_at >= ${since.toISOString()})`)).returning({ id: cameraEvents.id });
  if (!claimed.length) return 0;
  const admins = await db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, locationId: users.locationId })
    .from(users).where(and(eq(users.role, "admin"), eq(users.active, true), eq(users.sofiaEnabled, true), isNotNull(users.phone)));
  const when = new Intl.DateTimeFormat("es-CO", { timeZone: TZ, hour: "numeric", minute: "2-digit", weekday: "long" }).format(ev.startedAt);
  const body = `🚨 *Movimiento fuera de horario*\nLa cámara *${cam.name}* vio ${LABEL[ev.label] ?? ev.label} el ${when}.${ev.snapshot ? " Te mando la foto 👇" : ""}\nSi quieres ver cómo está ahora, dime «muéstrame ${cam.name.toLowerCase()}».`;
  let n = 0;
  // Security alerts go to every administrator with WhatsApp (not tied to the daytime "avisos urgentes" switch).
  for (const u of admins) {
    const out = await deliver(u, "camara", { body, keys: [`camara:${ev.id}`], count: 1, docs: ev.snapshot ? [{ kind: "foto_camara", ym: `e${ev.id}` }] : undefined }, s, sender, true);
    if (out.status === "sent" || out.status === "queued") n++;
  }
  return n;
}

/** The office computer sends a photo someone asked for (or says it could not). */
export async function fulfill(id: number, input: { snapshot?: string | null; error?: string | null }, opts: { sender?: Sender; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const pic = photo(input.snapshot);
  const [r] = await db.update(cameraRequests).set(pic ? { status: "done", snapshot: pic, doneAt: now } : { status: "failed", error: (input.error || "El computador no pudo tomar la foto").slice(0, 300), doneAt: now })
    .where(and(eq(cameraRequests.id, id), inArray(cameraRequests.status, ["pending", "taken"]))).returning();
  if (!r) return { ok: false as const };
  // Sofía already answered "te la mando apenas llegue": the photo goes on its own.
  if (pic && r.reason === "sofia" && r.userId && now.getTime() - r.createdAt.getTime() > WAIT_MS + 3000) {
    const [u] = await db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, locationId: users.locationId }).from(users).where(eq(users.id, r.userId));
    const [cam] = await db.select({ name: cameras.name }).from(cameras).where(eq(cameras.id, r.cameraId));
    if (u?.phone) await deliver(u, "camara", { body: `📷 Aquí está la foto de *${cam?.name ?? "la cámara"}* que me pediste.`, keys: [`foto:${r.id}`], count: 1, docs: [{ kind: "foto_camara", ym: `r${r.id}` }] }, await getAllSettings(), opts.sender ?? realSender, true);
  }
  return { ok: true as const, status: r.status };
}

/* ── Asking for photos ── */

export const WAIT_MS = 20_000;

export async function hubStatus(now = new Date()) {
  const [hub] = await db.select().from(cameraHub).where(eq(cameraHub.id, 1));
  const online = !!hub?.lastSeenAt && now.getTime() - hub.lastSeenAt.getTime() < ONLINE_MS;
  return { online, lastSeenAt: hub?.lastSeenAt ?? null, version: hub?.version ?? null, info: hub?.info ?? null, configured: !!process.env.CAMARAS_TOKEN };
}

export async function requestPhoto(cameraId: number, reason: "app" | "sofia" | "despacho", userId: number | null, orderId: number | null = null) {
  const [r] = await db.insert(cameraRequests).values({ cameraId, reason, userId, orderId }).returning({ id: cameraRequests.id });
  return r.id;
}

/** Waits for the office computer to answer a request (it checks in every few seconds). */
export async function waitForPhoto(id: number, ms = WAIT_MS, every = 1500) {
  const until = Date.now() + ms;
  for (;;) {
    const [r] = await db.select({ status: cameraRequests.status, error: cameraRequests.error }).from(cameraRequests).where(eq(cameraRequests.id, id));
    if (!r || r.status === "done" || r.status === "failed" || r.status === "expired" || Date.now() >= until) return r ?? { status: "expired", error: null };
    await new Promise((ok) => setTimeout(ok, every));
  }
}

/** Evidence of a dispatch: a photo of each dock camera, taken when the goods leave. Only if the computer is connected. */
export async function dispatchEvidence(orderId: number, userId: number | null) {
  if (!(await hubStatus()).online) return 0;
  const dock = await db.select({ id: cameras.id }).from(cameras).where(and(eq(cameras.active, true), eq(cameras.zone, "muelle")));
  for (const c of dock) await requestPhoto(c.id, "despacho", userId, orderId);
  return dock.length;
}

export async function orderEvidence(orderId: number) {
  return db.select({ id: cameraRequests.id, status: cameraRequests.status, at: cameraRequests.doneAt, camera: cameras.name, error: cameraRequests.error })
    .from(cameraRequests).innerJoin(cameras, eq(cameras.id, cameraRequests.cameraId))
    .where(and(eq(cameraRequests.orderId, orderId), eq(cameraRequests.reason, "despacho"))).orderBy(cameraRequests.id);
}

/** A stored photo as a file: "e12" is an event, "r7" a request. */
export async function cameraPhoto(ref: string) {
  const m = /^([er])(\d{1,12})$/.exec(ref);
  if (!m) return null;
  const id = Number(m[2]);
  const fmt = (d: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: TZ, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
  if (m[1] === "e") {
    const [r] = await db.select({ snap: cameraEvents.snapshot, at: cameraEvents.startedAt, label: cameraEvents.label, cam: cameras.name }).from(cameraEvents)
      .innerJoin(cameras, eq(cameras.id, cameraEvents.cameraId)).where(eq(cameraEvents.id, id));
    if (!r?.snap) return null;
    return { bytes: new Uint8Array(r.snap), name: `camara-${ref}.jpg`, caption: `📷 ${r.cam} · ${fmt(r.at)} · ${LABEL[r.label] ?? r.label}` };
  }
  const [r] = await db.select({ snap: cameraRequests.snapshot, at: cameraRequests.doneAt, cam: cameras.name }).from(cameraRequests)
    .innerJoin(cameras, eq(cameras.id, cameraRequests.cameraId)).where(eq(cameraRequests.id, id));
  if (!r?.snap) return null;
  return { bytes: new Uint8Array(r.snap), name: `camara-${ref}.jpg`, caption: `📷 ${r.cam} · ${r.at ? fmt(r.at) : ""}` };
}

/* ── Reading ── */

export async function listCameras() {
  return db.select().from(cameras).orderBy(cameras.name);
}

/** Finds cameras by what people call them: the name, the zone ("el muelle") or "todas". */
export async function findCameras(q: string) {
  const all = (await listCameras()).filter((c) => c.active);
  const norm = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const w = norm(q).replace(/^(la|el|las|los)\s+/, "").replace(/^camara(s)?\s+(de(l)?\s+)?(la\s+)?/, "");
  if (!w || /^(todas|todo|todas las camaras)$/.test(w)) return all;
  const byName = all.filter((c) => norm(c.name) === w || c.key.toLowerCase() === w);
  if (byName.length) return byName;
  const byZone = all.filter((c) => norm(c.zone) === w || norm(ZONE_LABEL[c.zone as Zone] ?? "") === w);
  if (byZone.length) return byZone;
  return all.filter((c) => norm(c.name).includes(w) || w.includes(norm(c.name)));
}

export async function recentEvents(opts: { from: Date; to?: Date; cameraId?: number | null; onlyAfterHours?: boolean; limit?: number }) {
  const where = and(gte(cameraEvents.startedAt, opts.from), opts.to ? lte(cameraEvents.startedAt, opts.to) : undefined,
    opts.cameraId ? eq(cameraEvents.cameraId, opts.cameraId) : undefined, opts.onlyAfterHours ? eq(cameraEvents.afterHours, true) : undefined);
  return db.select({ id: cameraEvents.id, label: cameraEvents.label, score: cameraEvents.score, startedAt: cameraEvents.startedAt, endedAt: cameraEvents.endedAt,
    afterHours: cameraEvents.afterHours, hasPhoto: sql<boolean>`${cameraEvents.snapshot} is not null`, hasClip: cameraEvents.hasClip, alerted: sql<boolean>`${cameraEvents.alertedAt} is not null`,
    cameraId: cameraEvents.cameraId, camera: cameras.name })
    .from(cameraEvents).innerJoin(cameras, eq(cameras.id, cameraEvents.cameraId)).where(where)
    .orderBy(desc(cameraEvents.startedAt)).limit(opts.limit ?? 100);
}

/** Photos people asked for in the app, newest first. */
export async function recentRequests(limit = 12) {
  return db.select({ id: cameraRequests.id, status: cameraRequests.status, reason: cameraRequests.reason, error: cameraRequests.error, createdAt: cameraRequests.createdAt, doneAt: cameraRequests.doneAt, camera: cameras.name, orderId: cameraRequests.orderId })
    .from(cameraRequests).innerJoin(cameras, eq(cameras.id, cameraRequests.cameraId)).orderBy(desc(cameraRequests.id)).limit(limit);
}

/* ── Housekeeping ── */

/** Old photos go away (dispatch evidence is kept at least 90 days, for claims). */
export async function prune(now = new Date()) {
  const days = Number((await getAllSettings()).cam_days) || 30;
  const cut = new Date(now.getTime() - days * 864e5), cutEvidence = new Date(now.getTime() - Math.max(days, 90) * 864e5);
  const ev = await db.delete(cameraEvents).where(lt(cameraEvents.startedAt, cut)).returning({ id: cameraEvents.id });
  const rq = await db.delete(cameraRequests).where(or(
    and(lt(cameraRequests.createdAt, cut), sql`${cameraRequests.reason} <> 'despacho'`),
    lt(cameraRequests.createdAt, cutEvidence))).returning({ id: cameraRequests.id });
  return { events: ev.length, requests: rq.length };
}
