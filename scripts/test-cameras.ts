// Security cameras: the office computer's key, opening hours, check-ins, detections, night alerts, photo requests,
// Sofía's camera tools, dock photos on dispatch and clean-up. Runs against the local database with unique names.
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { assistantEvents, cameraEvents, cameraRequests, cameras, orders, users } from "../src/db/schema";
import { hashPassword } from "../src/lib/password";
import { getAllSettings } from "../src/lib/settings";
import { agentAuth, cameraPhoto, dispatchEvidence, fulfill, hubStatus, isAfterHours, orderEvidence, prune, recordEvent, requestPhoto, sync, waitForPhoto, CameraError } from "../src/lib/cameras";
import { runTool, toolsFor, type SofiaUser, type ToolCtx } from "../src/lib/sofia/tools";
import type { Sender } from "../src/lib/sofia/notices";

const jpeg = (n = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7), Buffer.from([0xff, 0xd9])]);
const b64 = (b: Buffer) => b.toString("base64");
const at = (iso: string) => new Date(iso);

async function main() {
  const tag = Date.now().toString().slice(-8);
  process.env.CAMARAS_TOKEN = "t".repeat(30) + tag;

  /* ── The key ── */
  assert.equal(agentAuth("Bearer " + process.env.CAMARAS_TOKEN), "ok");
  assert.equal(agentAuth("Bearer otra-clave-cualquiera-de-treinta"), "bad");
  assert.equal(agentAuth(null), "bad");
  assert.equal(agentAuth("Bearer x", ""), "off", "no token in the app: nothing is accepted");
  assert.equal(agentAuth("Bearer corta", "corta"), "off", "a short token does not count");

  /* ── Opening hours (defaults: 7 to 18, Saturday to 13, Sunday closed) ── */
  const s = await getAllSettings();
  const hrs = { cam_open: 7, cam_close: 18, cam_sat_close: 13, cam_sunday: false };
  assert.equal(isAfterHours(at("2026-12-14T10:00:00-05:00"), hrs), false, "Monday 10 a.m.");
  assert.equal(isAfterHours(at("2026-12-14T06:59:00-05:00"), hrs), true, "before opening");
  assert.equal(isAfterHours(at("2026-12-14T18:00:00-05:00"), hrs), true, "closing time");
  assert.equal(isAfterHours(at("2026-12-19T12:30:00-05:00"), hrs), false, "Saturday morning");
  assert.equal(isAfterHours(at("2026-12-19T13:30:00-05:00"), hrs), true, "Saturday afternoon");
  assert.equal(isAfterHours(at("2026-12-20T11:00:00-05:00"), hrs), true, "Sunday");
  assert.equal(isAfterHours(at("2026-12-20T11:00:00-05:00"), { ...hrs, cam_sunday: true }), false);
  assert.equal(isAfterHours(at("2026-12-19T09:00:00-05:00"), { ...hrs, cam_sat_close: 0 }), true, "closed on Saturdays");
  console.log("key and hours OK");

  /* ── People ── */
  const [admin] = await db.insert(users).values({ name: "Admin CAM", username: "acam" + tag, role: "admin", passwordHash: hashPassword("x12345678"), phone: "57311" + tag.slice(-7), sofiaEnabled: true }).returning();
  const [ven] = await db.insert(users).values({ name: "Vend CAM", username: "vcam" + tag, role: "vendedor", passwordHash: hashPassword("x12345678"), phone: "57312" + tag.slice(-7), sofiaEnabled: true }).returning();
  const su = (u: typeof admin): SofiaUser => ({ id: u.id, name: u.name, role: u.role, locationId: u.locationId, enabled: true });
  const sent: { to: string; kind: string; body?: string; mime?: string }[] = [];
  const sender: Sender = {
    text: async (to, body) => { sent.push({ to, kind: "texto", body }); },
    template: async (to) => { sent.push({ to, kind: "plantilla" }); },
    doc: async (to, _b, _n, _c, mime) => { sent.push({ to, kind: "doc", mime }); },
  };
  const mine = () => sent.filter((x) => x.to === admin.phone);
  // The admin wrote to Sofía a moment ago: notices go as free text (and the photo right after).
  await db.insert(assistantEvents).values({ runId: "cam" + tag, conv: admin.phone!, userId: admin.id, type: "in", text: "hola" });

  /* ── Check-in ── */
  const kDock = "muelle_" + tag, kStore = "bodega_" + tag;
  const first = await sync({ version: "1.0.0", frigate: true, diskFreeGb: 812.4, diskTotalGb: 1863, cameras: [{ key: kDock }, { key: kStore }, { key: "mal nombre!" }] });
  assert.ok(first.next >= 2);
  const camRows = await db.select().from(cameras).where(inArray(cameras.key, [kDock, kStore, "mal nombre!"]));
  assert.equal(camRows.length, 2, "invalid names are ignored");
  const dock = camRows.find((c) => c.key === kDock)!, store = camRows.find((c) => c.key === kStore)!;
  assert.equal(dock.name, `Muelle ${tag}`, "a readable name to start with");
  const hub = await hubStatus();
  assert.ok(hub.online && hub.configured);
  assert.equal(hub.info?.diskFreeGb, 812.4);
  await db.update(cameras).set({ zone: "muelle", name: "Muelle " + tag }).where(eq(cameras.id, dock.id));
  console.log("check-in OK");

  /* ── Detections ── */
  const now = new Date();
  const day = new Date(now.getTime() - 60e3);
  const dayAfter = isAfterHours(day, s);
  const ev1 = await recordEvent({ id: "ev1-" + tag, camera: kStore, label: "person", score: 0.82, start: day.getTime() / 1000, snapshot: b64(jpeg()) }, { sender });
  assert.equal(ev1.afterHours, dayAfter);
  assert.equal(ev1.kept, dayAfter, "daytime photos are not kept unless the camera asks for it");

  sent.length = 0; // the first one may also be at night, depending on when the test runs
  // A night event: recorded with an explicit time, compared with a clock set a minute later.
  const night = at("2026-12-15T23:40:00-05:00"), clock = new Date(night.getTime() + 60e3);
  const ev2 = await recordEvent({ id: "ev2-" + tag, camera: kDock, label: "person", score: 91, start: night.getTime() / 1000, snapshot: b64(jpeg()) }, { sender, now: clock });
  assert.equal(ev2.afterHours, true);
  assert.equal(ev2.kept, true);
  assert.ok(ev2.alerted >= 1, "night alert sent");
  const toAdmin = mine();
  assert.deepEqual(toAdmin.map((x) => x.kind), ["texto", "doc"], "the text, then the photo");
  assert.match(toAdmin[0].body!, /Movimiento fuera de horario/);
  assert.match(toAdmin[0].body!, new RegExp(`Muelle ${tag}`));
  assert.match(toAdmin[0].body!, /una persona/);
  assert.equal(toAdmin[1].mime, "image/jpeg", "sent as a photo");
  assert.ok(!sent.some((x) => x.to === ven.phone), "sellers get no camera alerts");
  // The same event ending: no second alert. Another one on the same camera right after: no alert (cool-down).
  const again = await recordEvent({ id: "ev2-" + tag, camera: kDock, label: "person", score: 95, start: night.getTime() / 1000, end: night.getTime() / 1000 + 40, hasClip: true }, { sender, now: clock });
  assert.equal(again.alerted, 0);
  const [e2] = await db.select().from(cameraEvents).where(eq(cameraEvents.frigateId, "ev2-" + tag));
  assert.equal(e2.score, 95); assert.equal(e2.hasClip, true); assert.ok(e2.snapshot, "the photo stays");
  const ev3 = await recordEvent({ id: "ev3-" + tag, camera: kDock, label: "car", start: night.getTime() / 1000 + 120 }, { sender, now: new Date(clock.getTime() + 120e3) });
  assert.equal(ev3.alerted, 0, "cool-down per camera");
  // A dog at night is recorded but does not wake anyone; a camera with alerts off neither.
  assert.equal((await recordEvent({ id: "ev4-" + tag, camera: kStore, label: "dog", start: night.getTime() / 1000 }, { sender, now: clock })).alerted, 0);
  await db.update(cameras).set({ alerts: false }).where(eq(cameras.id, store.id));
  assert.equal((await recordEvent({ id: "ev5-" + tag, camera: kStore, label: "person", start: night.getTime() / 1000 + 600 }, { sender, now: new Date(clock.getTime() + 600e3) })).alerted, 0);
  // An old event that arrives late never alerts.
  await db.update(cameras).set({ alerts: true }).where(eq(cameras.id, store.id));
  assert.equal((await recordEvent({ id: "ev6-" + tag, camera: kStore, label: "person", start: night.getTime() / 1000 - 3600 }, { sender, now: clock })).alerted, 0);
  // Bad data is refused.
  await assert.rejects(recordEvent({ id: "x y", camera: kStore, label: "person", start: night.getTime() / 1000 }, { now: clock }), CameraError);
  await assert.rejects(recordEvent({ id: "ok-" + tag, camera: kStore, label: "person", start: night.getTime() / 1000 + 864e3 }, { now: clock }), CameraError, "future");
  // A photo that is not a JPEG is not kept.
  const notJpeg = await recordEvent({ id: "ev7-" + tag, camera: kStore, label: "car", start: night.getTime() / 1000 + 7200, snapshot: b64(Buffer.from("<svg onload=x>")) }, { sender, now: new Date(clock.getTime() + 7200e3) });
  assert.equal(notJpeg.kept, false);
  const p = await cameraPhoto(`e${ev2.id}`);
  assert.ok(p && p.bytes[0] === 0xff && /Muelle/.test(p.caption));
  assert.equal(await cameraPhoto("x1"), null);
  console.log("detections and night alerts OK");

  /* ── Photo requests ── */
  const rq = await requestPhoto(store.id, "app", admin.id);
  const s2 = await sync({ version: "1.0.0", frigate: true, cameras: [{ key: kStore }] });
  const handed = s2.pedidos.find((x) => x.id === rq);
  assert.ok(handed && handed.key === kStore, "the computer gets the request");
  assert.equal(s2.next, 3, "quick while there are photos to take");
  assert.ok(!(await sync({ cameras: [] })).pedidos.some((x) => x.id === rq), "handed out once");
  assert.equal((await fulfill(rq, { snapshot: b64(jpeg()) })).ok, true);
  assert.equal((await waitForPhoto(rq, 1000)).status, "done");
  assert.equal((await fulfill(rq, { snapshot: b64(jpeg()) })).ok, false, "only once");
  // A photo the computer could not take.
  const rq2 = await requestPhoto(store.id, "app", admin.id);
  await sync({ cameras: [] });
  await fulfill(rq2, { error: "La cámara no entregó imagen" });
  const w2 = await waitForPhoto(rq2, 1000);
  assert.equal(w2.status, "failed"); assert.match(w2.error ?? "", /no entregó/);
  // Sofía already said "te la mando apenas llegue": the late photo goes on its own.
  sent.length = 0;
  const late = await requestPhoto(dock.id, "sofia", admin.id);
  await db.update(cameraRequests).set({ createdAt: new Date(Date.now() - 60e3) }).where(eq(cameraRequests.id, late));
  await sync({ cameras: [] });
  await fulfill(late, { snapshot: b64(jpeg()) }, { sender });
  assert.deepEqual(mine().map((x) => x.kind), ["texto", "doc"]);
  assert.match(mine()[0].body!, /la foto de \*Muelle/);
  // A request nobody took expires.
  const lost = await requestPhoto(dock.id, "app", admin.id);
  await db.update(cameraRequests).set({ createdAt: new Date(Date.now() - 20 * 60e3) }).where(eq(cameraRequests.id, lost));
  await sync({ cameras: [] });
  const [lr] = await db.select().from(cameraRequests).where(eq(cameraRequests.id, lost));
  assert.equal(lr.status, "expired");
  console.log("photo requests OK");

  /* ── Sofía ── */
  const names = (u: SofiaUser) => toolsFor(u).map((t) => t.name);
  assert.ok(names(su(admin)).includes("ver_camara") && names(su(admin)).includes("actividad_camaras"));
  assert.ok(!names(su(ven)).includes("ver_camara"), "cameras are for administrators");
  // The office computer, answering in the background while Sofía waits.
  let stop = false;
  const office = (async () => {
    while (!stop) {
      const r = await sync({ version: "1.0.0", frigate: true, cameras: [{ key: kDock }, { key: kStore }] });
      for (const x of r.pedidos) await fulfill(x.id, { snapshot: b64(jpeg()) });
      await new Promise((ok) => setTimeout(ok, 300));
    }
  })();
  const ctx: ToolCtx = { user: su(admin), conv: admin.phone!, runId: crypto.randomUUID(), dryRun: false, outbox: [] };
  const seen = await runTool("ver_camara", { camara: "el muelle " + tag }, ctx);
  assert.ok(seen.ok, JSON.stringify(seen));
  assert.deepEqual((seen.result as { enviadas: string[] }).enviadas, [`Muelle ${tag}`]);
  assert.equal(ctx.outbox?.length, 1); assert.equal((ctx.outbox?.[0] as { mime?: string }).mime, "image/jpeg");
  const byZone = await runTool("ver_camara", { camara: "Bodega " + tag }, { ...ctx, outbox: [] });
  assert.ok(byZone.ok);
  const none = await runTool("ver_camara", { camara: "cocina-que-no-existe" }, { ...ctx, outbox: [] });
  assert.equal(none.ok, false);
  stop = true; await office;
  const act = await runTool("actividad_camaras", { desde: "2026-12-15", hasta: "2026-12-16", camara: "Muelle " + tag, solo_fuera_de_horario: true, fotos: 2 }, { ...ctx, outbox: [] });
  assert.ok(act.ok, JSON.stringify(act));
  const ar = act.result as { total: number; eventos: { que: string; fuera_de_horario: boolean }[]; fotos_enviadas?: number };
  assert.equal(ar.total, 2, "the person and the car on the dock that night");
  assert.ok(ar.eventos.every((e) => e.fuera_de_horario));
  assert.equal(ar.fotos_enviadas, 1, "only the one with a photo");
  assert.equal((await runTool("actividad_camaras", { desde: "15/12/2026" }, ctx)).ok, false);
  assert.equal((await runTool("estado_camaras", {}, ctx)).ok, true);
  console.log("sofia cameras OK");

  /* ── Dock photo on dispatch ── */
  const [order] = await db.select({ id: orders.id }).from(orders).limit(1);
  if (order) {
    const n = await dispatchEvidence(order.id, admin.id);
    assert.ok(n >= 1, "every dock camera");
    const r = await sync({ cameras: [] });
    for (const x of r.pedidos) await fulfill(x.id, { snapshot: b64(jpeg()) });
    const evd = await orderEvidence(order.id);
    assert.ok(evd.some((x) => x.camera === `Muelle ${tag}` && x.status === "done"));
  }
  console.log("dispatch evidence OK");

  /* ── Clean-up ── */
  const old = await recordEvent({ id: "old-" + tag, camera: kStore, label: "person", start: night.getTime() / 1000 }, { now: clock });
  await db.update(cameraEvents).set({ startedAt: new Date(Date.now() - 400 * 864e5) }).where(eq(cameraEvents.id, old.id));
  const oldReq = await requestPhoto(store.id, "despacho", admin.id);
  await db.update(cameraRequests).set({ createdAt: new Date(Date.now() - 60 * 864e5) }).where(eq(cameraRequests.id, oldReq));
  await prune();
  assert.equal((await db.select().from(cameraEvents).where(eq(cameraEvents.id, old.id))).length, 0, "old photos go");
  assert.equal((await db.select().from(cameraRequests).where(eq(cameraRequests.id, oldReq))).length, 1, "dispatch evidence stays 90 days");
  assert.equal((await db.select().from(cameraEvents).where(and(eq(cameraEvents.id, ev2.id)))).length, 1, "recent ones stay");
  console.log("clean-up OK");

  console.log("cameras OK");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
