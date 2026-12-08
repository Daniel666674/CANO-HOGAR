import type { NextRequest } from "next/server";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { isAdmin } from "@/lib/session";
import { logPage } from "@/lib/sofia/stats";
import { costUsd, SOFIA_MODEL } from "@/lib/sofia/pricing";
import { toCsv } from "@/lib/csv";

export const dynamic = "force-dynamic";

/** Sofía's log as CSV, with the same filters as the Registro tab (up to 20.000 rows). */
export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return new Response("Solo administradores", { status: 403 });
  const sp = req.nextUrl.searchParams;
  const day = (k: string) => { const v = sp.get(k); return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined; };
  const { rows } = await logPage({ type: sp.get("type") || undefined, user: Number(sp.get("user")) || undefined, q: sp.get("q") || undefined, from: day("from"), to: day("to"), limit: 20000 });
  const ids = [...new Set(rows.map((r) => r.userId).filter((x): x is number => !!x))];
  const names = new Map((ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : []).map((u) => [u.id, u.name]));
  const csv = toCsv([
    ["fecha_utc", "conversacion", "persona", "canal", "tipo", "texto", "tokens_entrada", "tokens_salida", "costo_usd", "calificacion", "nota_calificacion", "id_mensaje"],
    ...rows.map((e) => [e.createdAt.toISOString(), e.conv, e.userId ? names.get(e.userId) ?? "" : "", e.channel, e.type, e.text ?? "",
      e.inputTokens + e.cacheReadTokens + e.cacheWriteTokens, e.outputTokens, e.inputTokens + e.outputTokens ? costUsd(SOFIA_MODEL(), e).toFixed(5) : "",
      e.rating ?? "", e.ratingNote ?? "", e.runId]),
  ]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="sofia-registro.csv"' } });
}
