import { and, desc, eq, lte, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { fxRates, shipments } from "@/db/schema";
import { todayISO } from "./format";

/**
 * Official TRM (Tasa Representativa del Mercado) published by the Superintendencia Financiera
 * as open data on datos.gov.co. Each row says the rate and the days it applies to
 * (Friday's TRM covers Saturday to Monday, holidays included).
 */
export const TRM_SOURCE = "https://www.datos.gov.co/resource/32sa-8pi3.json";
export const TRM_SOURCE_LABEL = "Superintendencia Financiera (datos.gov.co)";

export type TrmRow = { valor?: unknown; vigenciadesde?: unknown; vigenciahasta?: unknown };
export type DayRate = { day: string; rate: number };

const isoDay = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

/** One entry per day each published TRM applies to. Ignores anything that does not look like a TRM. */
export function parseTrmRows(rows: TrmRow[]): DayRate[] {
  const out = new Map<string, number>();
  for (const r of rows) {
    const from = isoDay(r.vigenciadesde), to = isoDay(r.vigenciahasta) ?? from;
    const rate = Math.round(Number(r.valor) * 100) / 100;
    if (!from || !to || !Number.isFinite(rate) || rate < 1000 || rate > 20000 || to < from) continue;
    for (let d = from, i = 0; d <= to && i < 10; d = addDays(d, 1), i++) out.set(d, rate);
  }
  return [...out].map(([day, rate]) => ({ day, rate })).sort((a, b) => a.day.localeCompare(b.day));
}

/** Downloads the last published TRMs. Throws on network errors or an unexpected answer. */
export async function fetchOfficialTrm(limit = 15): Promise<DayRate[]> {
  const url = `${TRM_SOURCE}?$order=vigenciadesde%20DESC&$limit=${limit}`;
  const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6000), headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`TRM: respuesta ${r.status}`);
  const data: unknown = await r.json();
  if (!Array.isArray(data)) throw new Error("TRM: respuesta inesperada");
  const days = parseTrmRows(data as TrmRow[]);
  if (!days.length) throw new Error("TRM: no vino ninguna tasa");
  return days;
}

/** TRM that applies to a day (the latest published on or before it). */
export async function trmOn(day = todayISO()): Promise<DayRate | null> {
  const [r] = await db.select({ day: fxRates.day, rate: fxRates.rate }).from(fxRates).where(lte(fxRates.day, day)).orderBy(desc(fxRates.day)).limit(1);
  return r ?? null;
}

/**
 * Saves the TRMs and moves the estimated TRM of every container set to "automatic".
 * `days` lets tests skip the network.
 */
export async function refreshTrm(days?: DayRate[]): Promise<{ today: DayRate | null; saved: number; containers: number }> {
  const list = days ?? (await fetchOfficialTrm());
  for (const d of list) {
    await db.insert(fxRates).values({ day: d.day, rate: d.rate })
      .onConflictDoUpdate({ target: fxRates.day, set: { rate: d.rate, fetchedAt: sql`now()` } });
  }
  const today = await trmOn();
  let containers = 0;
  if (today) {
    const moved = await db.update(shipments).set({ fxRate: today.rate })
      .where(and(eq(shipments.fxAuto, true), ne(shipments.status, "cancelled"), sql`${shipments.fxRate} is distinct from ${today.rate}`))
      .returning({ id: shipments.id });
    containers = moved.length;
  }
  return { today, saved: list.length, containers };
}

let lastFail = 0;
let inFlight: Promise<DayRate | null> | null = null;
/**
 * Called when an administrator opens Importaciones, a container or Cuentas por pagar: if today's TRM is not stored yet
 * (the daily job failed or has not run), fetch it. After a failure (or when today's TRM is not published yet), waits 30 minutes before trying again; never throws.
 */
export async function ensureTodayTrm(): Promise<DayRate | null> {
  const today = todayISO();
  const have = await trmOn(today);
  if (have?.day === today || Date.now() - lastFail < 30 * 60_000) return have;
  inFlight ??= refreshTrm().then((r) => { if (r.today?.day !== today) lastFail = Date.now(); return r.today; }).catch(() => { lastFail = Date.now(); return have; }).finally(() => { inFlight = null; });
  return inFlight;
}
