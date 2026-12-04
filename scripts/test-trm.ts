// Official TRM: parsing the open-data answer, saving it and moving containers set to "automatic".
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db, sql } from "../src/db";
import { fxRates, locations, shipments, users } from "../src/db/schema";
import { cancelShipment, createShipment } from "../src/lib/imports";
import { ensureTodayTrm, parseTrmRows, refreshTrm, trmOn } from "../src/lib/trm";
import { hashPassword } from "../src/lib/password";
import { todayISO } from "../src/lib/format";

const shift = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

async function main() {
  /* ── Parsing ── */
  const parsed = parseTrmRows([
    { valor: "3517.43", vigenciadesde: "2026-12-05T00:00:00.000", vigenciahasta: "2026-12-07T00:00:00.000" }, // Friday's TRM covers the weekend
    { valor: "3468.37", vigenciadesde: "2026-12-04T00:00:00.000", vigenciahasta: "2026-12-04T00:00:00.000" },
    { valor: "abc", vigenciadesde: "2026-12-03T00:00:00.000" },              // junk
    { valor: "35.17", vigenciadesde: "2026-12-02T00:00:00.000" },             // not a TRM
    { valor: "3490.6", vigenciadesde: "2026-12-09", vigenciahasta: "2026-12-08" }, // backwards range
  ]);
  assert.deepEqual(parsed, [
    { day: "2026-12-04", rate: 3468.37 }, { day: "2026-12-05", rate: 3517.43 }, { day: "2026-12-06", rate: 3517.43 }, { day: "2026-12-07", rate: 3517.43 },
  ]);
  assert.deepEqual(parseTrmRows([{ valor: 3500, vigenciadesde: "2026-12-01" }]), [{ day: "2026-12-01", rate: 3500 }], "missing end date = one day");
  console.log("trm parse OK");

  /* ── Database ── */
  const today = todayISO(), y = shift(today, -1), t = shift(today, 1);
  const before = await db.select({ day: fxRates.day }).from(fxRates).where(inArray(fxRates.day, [y, today, t]));
  assert.equal(before.length, 0, "test needs a database without TRMs around today");

  const tag = Date.now().toString().slice(-7);
  const [loc] = await db.insert(locations).values({ name: "TRM" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Admin TRM", username: "trm" + tag, passwordHash: hashPassword("x12345678") }).returning();
  const auto = await createShipment({ container: "AUTO " + tag, locationId: loc.id, userId: u.id, fxAuto: true });
  const fixed = await createShipment({ container: "FIJA " + tag, locationId: loc.id, userId: u.id, fxRate: 4100 });
  const gone = await createShipment({ container: "ANUL " + tag, locationId: loc.id, userId: u.id, fxAuto: true });
  await cancelShipment(gone);
  const fx = async (id: number) => (await db.select({ fx: shipments.fxRate }).from(shipments).where(eq(shipments.id, id)))[0].fx;

  const r = await refreshTrm([{ day: y, rate: 3468.37 }, { day: today, rate: 3517.43 }, { day: t, rate: 3600 }]);
  assert.equal(r.saved, 3);
  assert.deepEqual(r.today, { day: today, rate: 3517.43 }, "today's TRM, not tomorrow's");
  assert.equal(await fx(auto), 3517.43, "automatic container takes today's TRM");
  assert.equal(await fx(fixed), 4100, "fixed container keeps its TRM");
  assert.equal(await fx(gone), null, "cancelled container is left alone");
  assert.deepEqual(await trmOn(y), { day: y, rate: 3468.37 });

  // Republished value replaces the stored one and moves the container again; a second run changes nothing.
  const r2 = await refreshTrm([{ day: today, rate: 3520 }]);
  assert.ok(r2.containers >= 1, "moved again");
  assert.equal(await fx(auto), 3520);
  assert.equal((await refreshTrm([{ day: today, rate: 3520 }])).containers, 0, "idempotent");

  // Today is stored: no network call.
  assert.deepEqual(await ensureTodayTrm(), { day: today, rate: 3520 });
  console.log("trm refresh OK");

  await db.delete(fxRates).where(inArray(fxRates.day, [y, today, t]));
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
