// "Recuérdame el jueves llamar a Marta", "avísame cuando llegue el contenedor", "avísame si la cobija gris baja de 20".
// Sofía writes them down here; an hourly job checks them and sends each one once, through the same channel as the
// other notices (free text inside WhatsApp's 24 hours, the approved template outside it).
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { locations, products, shipments, sofiaWatches, stockMovements, users } from "@/db/schema";
import { getAllSettings } from "@/lib/settings";
import { SHIPMENT_STATUS_LABEL } from "@/lib/imports";
import { unitShort } from "@/lib/units";
import { deliver, realSender, type Sender } from "@/lib/sofia/notices";
import { ToolError, int, obj, str, type SofiaUser, type ToolDef } from "@/lib/sofia/toolkit";

const TZ = "America/Bogota";
const MAX_ACTIVE = 30;
const enm = (values: string[], description?: string) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
const num = (description: string) => ({ type: "number", description });

/** Colombia has no daylight saving: always UTC−5. */
export const bogota = (day: string, time: string) => new Date(`${day}T${time}:00-05:00`);
const fmt = (d: Date) => new Intl.DateTimeFormat("es-CO", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: TZ }).format(d);
const nf = (n: number) => n.toLocaleString("es-CO", { maximumFractionDigits: 3 });

async function stockOf(productId: number, locationId: number | null) {
  const [r] = await db.select({ q: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` }).from(stockMovements)
    .where(and(eq(stockMovements.productId, productId), locationId ? eq(stockMovements.locationId, locationId) : undefined));
  return Number(r.q);
}

export const WATCH_TOOLS: ToolDef[] = [
  {
    name: "crear_aviso",
    description: "Anota algo para avisarle MÁS TARDE a la persona que escribe, por este WhatsApp. tipo recordatorio: a una fecha y hora («recuérdame el jueves a las 3 llamar a Marta»). tipo contenedor: cuando el contenedor llegue a puerto. tipo stock: cuando las existencias de un producto bajen de un número (en una bodega o en total). Se guarda de una vez, sin «¿Confirmo?». Cada aviso sale una sola vez.",
    schema: obj({
      tipo: enm(["recordatorio", "contenedor", "stock"]),
      texto: str("Recordatorio: qué hay que recordar, en pocas palabras (ej. 'Llamar a Marta de Almacén La 14 por el pago'). Vacío en los otros tipos"),
      fecha: str("Recordatorio: AAAA-MM-DD (hora de Colombia). Vacío en los otros"),
      hora: str("Recordatorio: HH:MM en 24 horas; vacío = 08:00"),
      contenedor_id: int("Tipo contenedor: de importaciones; 0 si no"),
      producto_id: int("Tipo stock: de buscar_productos; 0 si no"),
      bodega_id: int("Tipo stock: una bodega; 0 = todas juntas"),
      menos_de: num("Tipo stock: avisar cuando haya menos de esta cantidad; 0 si no"),
    }, ["tipo"]),
    allowed: () => true,
    async run(i, ctx) {
      const u = ctx.user;
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(sofiaWatches).where(and(eq(sofiaWatches.userId, u.id), eq(sofiaWatches.status, "active")));
      if (n >= MAX_ACTIVE) throw new ToolError(`Ya tienes ${n} avisos pendientes: cancela alguno (mis_avisos) antes de crear otro.`);
      const base = { userId: u.id, kind: String(i.tipo) };
      if (i.tipo === "recordatorio") {
        const text = String(i.texto ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
        if (!text) throw new ToolError("¿Qué te recuerdo?");
        const day = String(i.fecha ?? "").trim();
        const time = String(i.hora ?? "").trim() || "08:00";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ToolError("¿Para qué día? (AAAA-MM-DD)");
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new ToolError("La hora va en formato HH:MM de 24 horas (ej. 15:00).");
        const due = bogota(day, time);
        if (Number.isNaN(due.getTime())) throw new ToolError("Esa fecha no existe.");
        if (due.getTime() < Date.now() - 60e3) throw new ToolError("Esa fecha y hora ya pasaron.");
        if (due.getTime() > Date.now() + 366 * 864e5) throw new ToolError("Puedo recordar hasta con un año de anticipación.");
        if (ctx.dryRun) return { ensayo: true, nota: `Modo ensayo: no se guardó. Te habría recordado el ${fmt(due)}.` };
        const [w] = await db.insert(sofiaWatches).values({ ...base, text, dueAt: due }).returning({ id: sofiaWatches.id });
        const h = Number(time.slice(0, 2));
        return { creado: true, aviso_id: w.id, cuando: fmt(due), nota: h < 6 || h >= 22 ? "Los avisos salen entre 6 a. m. y 10 p. m.: este sale a las 6 a. m. siguientes." : "Sale a esa hora o hasta una hora después." };
      }
      if (i.tipo === "contenedor") {
        if (u.role === "vendedor") throw new ToolError("Las importaciones no están disponibles para tu rol.");
        const [s] = await db.select().from(shipments).where(eq(shipments.id, Number(i.contenedor_id) || 0));
        if (!s || s.status === "cancelled") throw new ToolError("Ese contenedor no existe. Búscalo con importaciones.");
        if (s.status !== "transit") throw new ToolError(`El contenedor ${s.container} ya está ${SHIPMENT_STATUS_LABEL[s.status as keyof typeof SHIPMENT_STATUS_LABEL].toLowerCase()}.`);
        if (ctx.dryRun) return { ensayo: true, nota: `Modo ensayo: no se guardó. Te habría avisado cuando llegue el ${s.container}.` };
        const [w] = await db.insert(sofiaWatches).values({ ...base, text: `Llegada del contenedor ${s.container}`, shipmentId: s.id }).returning({ id: sofiaWatches.id });
        return { creado: true, aviso_id: w.id, nota: `Te aviso cuando marquen el ${s.container} como llegado a puerto${s.eta ? ` (ETA ${s.eta})` : ""}.` };
      }
      if (i.tipo === "stock") {
        const [p] = await db.select().from(products).where(and(eq(products.id, Number(i.producto_id) || 0), eq(products.active, true)));
        if (!p) throw new ToolError("¿Cuál producto? Búscalo con buscar_productos.");
        const below = Number(i.menos_de);
        if (!(below > 0)) throw new ToolError("¿Por debajo de cuántas unidades te aviso?");
        let locId = Number(i.bodega_id) || null;
        if (u.role === "bodega" && u.locationId) locId = u.locationId; // warehouse staff watch their own warehouse
        const [loc] = locId ? await db.select({ name: locations.name }).from(locations).where(eq(locations.id, locId)) : [null];
        if (locId && !loc) throw new ToolError("Esa bodega no existe.");
        const now = await stockOf(p.id, locId);
        const where = loc ? ` en ${loc.name}` : " sumando todas las bodegas";
        if (now < below) return { creado: false, ya_esta_por_debajo: true, nota: `Ya hay ${nf(now)} ${unitShort(p.unit)}${where}, menos de ${nf(below)}. Díselo; si quiere, ofrece avisarle con un número menor.` };
        if (ctx.dryRun) return { ensayo: true, nota: `Modo ensayo: no se guardó.` };
        const [w] = await db.insert(sofiaWatches).values({ ...base, text: `${p.name}: menos de ${nf(below)} ${unitShort(p.unit)}${where}`, productId: p.id, locationId: locId, below })
          .returning({ id: sofiaWatches.id });
        return { creado: true, aviso_id: w.id, hoy_hay: `${nf(now)} ${unitShort(p.unit)}${where}`, nota: `Te aviso cuando baje de ${nf(below)}. Reviso cada hora.` };
      }
      throw new ToolError("Tipo de aviso desconocido.");
    },
  },
  {
    name: "mis_avisos",
    description: "Los recordatorios y avisos pendientes de la persona que escribe (con su aviso_id para cancelarlos).",
    schema: obj({}),
    allowed: () => true,
    async run(_i, ctx) {
      const rows = await db.select().from(sofiaWatches).where(and(eq(sofiaWatches.userId, ctx.user.id), eq(sofiaWatches.status, "active"))).orderBy(asc(sofiaWatches.dueAt), asc(sofiaWatches.id));
      return { avisos: rows.map((w) => ({ aviso_id: w.id, tipo: w.kind, que: w.text, cuando: w.dueAt ? fmt(w.dueAt) : "cuando pase" })), ...(rows.length ? {} : { nota: "No tiene avisos pendientes." }) };
    },
  },
  {
    name: "cancelar_aviso",
    description: "Cancela uno de los avisos pendientes de la persona (aviso_id de mis_avisos). Se hace de una vez.",
    schema: obj({ aviso_id: int("") }),
    allowed: () => true,
    async run(i, ctx) {
      const [w] = await db.select().from(sofiaWatches).where(and(eq(sofiaWatches.id, Number(i.aviso_id) || 0), eq(sofiaWatches.userId, ctx.user.id)));
      if (!w || w.status !== "active") throw new ToolError("No tienes un aviso pendiente con ese número. Revisa mis_avisos.");
      if (!ctx.dryRun) await db.update(sofiaWatches).set({ status: "cancelled" }).where(eq(sofiaWatches.id, w.id));
      return { cancelado: w.text };
    },
  },
];

/** What a watch says when it fires, or null while it should keep waiting. */
async function due(w: typeof sofiaWatches.$inferSelect, now: Date): Promise<{ body: string } | { cancel: true } | null> {
  if (w.kind === "recordatorio") return w.dueAt && w.dueAt <= now ? { body: `⏰ *Recordatorio*\n${w.text}` } : null;
  if (w.kind === "contenedor" && w.shipmentId) {
    const [s] = await db.select().from(shipments).where(eq(shipments.id, w.shipmentId));
    if (!s || s.status === "cancelled") return { cancel: true };
    if (s.status === "transit") return null;
    return { body: `🚢 *El contenedor ${s.container} llegó a puerto*${s.arrivedOn ? ` (${s.arrivedOn})` : ""}.\nYa corre el plazo de documentos: revisa que estén completos.` };
  }
  if (w.kind === "stock" && w.productId) {
    const [p] = await db.select({ name: products.name, unit: products.unit, active: products.active }).from(products).where(eq(products.id, w.productId));
    if (!p?.active) return { cancel: true };
    const q = await stockOf(w.productId, w.locationId);
    if (q >= Number(w.below)) return null;
    const [loc] = w.locationId ? await db.select({ name: locations.name }).from(locations).where(eq(locations.id, w.locationId)) : [null];
    return { body: `📉 *${p.name}* bajó a ${nf(q)} ${unitShort(p.unit)}${loc ? ` en ${loc.name}` : " sumando todas las bodegas"}.\nMe pediste avisarte si había menos de ${nf(Number(w.below))}.` };
  }
  return { cancel: true };
}

export interface WatchRun { checked: number; sent: number; queued: number; failed: number; cancelled: number; skipped?: string }

/** The hourly check: everything that is due goes out once. */
export async function runWatches(opts: { now?: Date; sender?: Sender } = {}): Promise<WatchRun> {
  const now = opts.now ?? new Date();
  const s = await getAllSettings();
  const res: WatchRun = { checked: 0, sent: 0, queued: 0, failed: 0, cancelled: 0 };
  if (!s.sofia_notices) return { ...res, skipped: "Los avisos de Sofía están apagados" };
  const rows = await db.select().from(sofiaWatches).where(and(eq(sofiaWatches.status, "active"),
    sql`(${sofiaWatches.kind} <> 'recordatorio' or ${lte(sofiaWatches.dueAt, now)})`)).orderBy(asc(sofiaWatches.id)).limit(500);
  if (!rows.length) return res;
  const people = new Map((await db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, locationId: users.locationId, active: users.active, sofia: users.sofiaEnabled })
    .from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.userId))]))).map((u) => [u.id, u]));
  for (const w of rows) {
    res.checked++;
    const u = people.get(w.userId);
    if (!u?.active || !u.sofia) { await db.update(sofiaWatches).set({ status: "cancelled" }).where(eq(sofiaWatches.id, w.id)); res.cancelled++; continue; }
    const d = await due(w, now);
    if (!d) continue;
    if ("cancel" in d) { await db.update(sofiaWatches).set({ status: "cancelled" }).where(eq(sofiaWatches.id, w.id)); res.cancelled++; continue; }
    const out = await deliver({ id: u.id, name: u.name, role: u.role, phone: u.phone, locationId: u.locationId }, "aviso",
      { body: d.body, keys: [`aviso:${w.id}`], count: 1 }, s, opts.sender ?? realSender, true);
    if (out.status === "sent" || out.status === "queued") {
      await db.update(sofiaWatches).set({ status: "done", firedAt: now }).where(eq(sofiaWatches.id, w.id));
      res[out.status === "sent" ? "sent" : "queued"]++;
    } else if (out.status === "failed") res.failed++; // tried again next hour
    else { await db.update(sofiaWatches).set({ status: "cancelled" }).where(eq(sofiaWatches.id, w.id)); res.cancelled++; } // no phone
  }
  return res;
}

/** For the control center: everything still waiting, with whose it is. */
export async function activeWatches() {
  return db.select({ id: sofiaWatches.id, kind: sofiaWatches.kind, text: sofiaWatches.text, dueAt: sofiaWatches.dueAt, createdAt: sofiaWatches.createdAt, who: users.name })
    .from(sofiaWatches).innerJoin(users, eq(users.id, sofiaWatches.userId)).where(eq(sofiaWatches.status, "active"))
    .orderBy(sql`${sofiaWatches.dueAt} asc nulls last`, asc(sofiaWatches.id)).limit(100);
}
export async function cancelWatch(id: number) {
  await db.update(sofiaWatches).set({ status: "cancelled" }).where(and(eq(sofiaWatches.id, id), eq(sofiaWatches.status, "active")));
}
