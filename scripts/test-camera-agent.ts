// The office computer's agent (agente-camaras/agente.ts), run as it runs there (plain Node, no build), against a
// fake Frigate and a fake app: check-in, a requested photo, detections with photos, nothing sent twice, wrong key.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 1), Buffer.from([0xff, 0xd9])]);
const TOKEN = "k".repeat(40);
const now = Date.now() / 1000;

const body = (req: IncomingMessage) => new Promise<string>((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); });
const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as { port: number }).port)));

async function main() {
  // Fake Frigate: two cameras, three events (a person still in view, a car that left, a dog).
  let events: Record<string, unknown>[] = [
    { id: "1.1-p", camera: "muelle", label: "person", start_time: now - 30, end_time: null, has_clip: true, has_snapshot: true, data: { top_score: 0.87 } },
    { id: "1.2-c", camera: "entrada", label: "car", start_time: now - 20, end_time: now - 5, has_clip: true, has_snapshot: true, top_score: 0.7 },
    { id: "1.3-d", camera: "entrada", label: "dog", start_time: now - 10, end_time: null, has_snapshot: true },
  ];
  const frigateHits: string[] = [];
  const frigate = createServer((req, res) => {
    frigateHits.push(req.url!);
    const u = new URL(req.url!, "http://x");
    if (u.pathname === "/api/config") return res.end(JSON.stringify({ cameras: { muelle: {}, entrada: {}, apagada: { enabled: false } } }));
    if (u.pathname === "/api/stats") return res.end(JSON.stringify({ cameras: { muelle: { camera_fps: 5 }, entrada: { camera_fps: 0 } }, service: { storage: { "/media/frigate/recordings": { total: 1907729, free: 1048576 } } } }));
    if (u.pathname === "/api/events") return res.end(JSON.stringify(events));
    if (/^\/api\/events\/[^/]+\/snapshot\.jpg$/.test(u.pathname) || /^\/api\/[^/]+\/latest\.jpg$/.test(u.pathname)) { res.setHeader("Content-Type", "image/jpeg"); return res.end(JPEG); }
    res.statusCode = 404; res.end();
  });
  // Fake app: records what arrives and asks for one photo on the first check-in.
  const got: { path: string; auth: string; json: Record<string, unknown> }[] = [];
  let ask = true;
  const app = createServer(async (req, res) => {
    const json = JSON.parse(await body(req) || "{}");
    got.push({ path: req.url!, auth: req.headers.authorization ?? "", json });
    res.setHeader("Content-Type", "application/json");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.statusCode = 401; return res.end(JSON.stringify({ error: "Llave inválida" })); }
    if (req.url === "/api/camaras-agente/sync") {
      const pedidos = ask ? [{ id: 77, key: "muelle" }] : [];
      ask = false;
      return res.end(JSON.stringify({ cameras: [], pedidos, next: 10 }));
    }
    res.end(JSON.stringify({ ok: true }));
  });
  const [fp, ap] = await Promise.all([listen(frigate), listen(app)]);
  const dir = mkdtempSync(join(tmpdir(), "agente-"));
  const run = (token = TOKEN) => new Promise<{ code: number; out: string }>((ok) => {
    execFile(process.execPath, ["agente-camaras/agente.ts", "--una-vez"], {
      env: { ...process.env, APP_URL: `http://127.0.0.1:${ap}`, CAMARAS_TOKEN: token, FRIGATE_URL: `http://127.0.0.1:${fp}`, STATE_FILE: join(dir, "estado.json") },
      timeout: 60_000,
    }, (err, stdout, stderr) => ok({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: stdout + stderr }));
  });

  try {
    const r1 = await run();
    assert.equal(r1.code, 0, r1.out);
    assert.match(r1.out, /Conectado ✅/);
    const sync = got.find((g) => g.path === "/api/camaras-agente/sync")!;
    assert.equal(sync.auth, `Bearer ${TOKEN}`);
    assert.deepEqual(sync.json.cameras, [{ key: "muelle", online: true }, { key: "entrada", online: false }], "disabled cameras are left out; no frames = offline");
    assert.equal(Math.round(sync.json.diskFreeGb as number), 1024);
    assert.equal(sync.json.frigate, true);
    const photo = got.find((g) => g.path === "/api/camaras-agente/foto")!;
    assert.equal(photo.json.id, 77);
    assert.equal(Buffer.from(photo.json.snapshot as string, "base64")[0], 0xff, "the camera's latest picture");
    assert.ok(frigateHits.some((h) => h.startsWith("/api/muelle/latest.jpg")));
    const evs = got.filter((g) => g.path === "/api/camaras-agente/evento").map((g) => g.json);
    assert.deepEqual(evs.map((e) => e.id), ["1.1-p", "1.2-c"], "people and vehicles, oldest first; no dogs");
    assert.equal(evs[0].score, 0.87); assert.equal(evs[0].end, null); assert.equal(evs[1].score, 0.7);
    assert.ok(typeof evs[0].snapshot === "string" && (evs[0].snapshot as string).length > 100);
    console.log("first run OK");

    // Second run: nothing new is sent again; the person leaves and is sent once more, with its end.
    got.length = 0;
    events = events.map((e) => (e.id === "1.1-p" ? { ...e, end_time: now } : e));
    const r2 = await run();
    assert.equal(r2.code, 0, r2.out);
    const evs2 = got.filter((g) => g.path === "/api/camaras-agente/evento").map((g) => g.json);
    assert.deepEqual(evs2.map((e) => e.id), ["1.1-p"]);
    assert.equal(evs2[0].end, now);
    got.length = 0;
    await run();
    assert.equal(got.filter((g) => g.path === "/api/camaras-agente/evento").length, 0, "nothing twice");
    console.log("no repeats OK");

    // Wrong key: it says so and stops.
    const bad = await run("x".repeat(40));
    assert.notEqual(bad.code, 0);
    assert.match(bad.out, /Llave inválida/);
    // Missing settings.
    const none = await run("corta");
    assert.match(none.out, /Falta CAMARAS_TOKEN/);
    console.log("errors OK");

    // Frigate down: still checks in and says so.
    frigate.close();
    got.length = 0;
    const r4 = await run();
    assert.equal(r4.code, 0, r4.out);
    assert.equal(got.find((g) => g.path === "/api/camaras-agente/sync")!.json.frigate, false);
    console.log("frigate down OK");
  } finally {
    app.close(); frigate.close();
    rmSync(dir, { recursive: true, force: true });
  }
  console.log("camera agent OK");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
