// "Lo que Sofía hizo por ti": what the assistant did in a month, in work the team did not have to do. Counts come
// from Sofía's own log (only real WhatsApp conversations, never the simulator or test mode) and each kind of work is
// valued with a deliberately low number of minutes, shown next to the result so anyone can check the math.
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, assistantNotices, assistantPending, payments, shipmentFiles, sofiaActions, users } from "@/db/schema";
import { getAllSettings } from "@/lib/settings";
import { monthName, previousMonth } from "@/lib/owner-report";

const TZ = "America/Bogota";
const start = (ym: string) => new Date(`${ym}-01T00:00:00-05:00`);
const nextYm = (ym: string) => { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
export const thisMonth = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: TZ }).slice(0, 7);

/** Minutes a person would spend on each kind of work. Low on purpose: the report must hold up to scrutiny. */
export const MINUTES = {
  respuesta: { min: 3, label: "Preguntas respondidas", how: "buscar el dato en el sistema o preguntarle a alguien" },
  cambio: { min: 4, label: "Cambios registrados", how: "pedidos, cotizaciones, pagos, despachos, entradas… digitados en el sistema" },
  documento: { min: 5, label: "Documentos PDF enviados", how: "generar el PDF y mandarlo por WhatsApp" },
  cobro: { min: 5, label: "Mensajes de cobro preparados", how: "revisar el saldo del cliente y redactar el mensaje" },
  resumen: { min: 10, label: "Resúmenes y alertas del día", how: "armar a mano el resumen de pendientes" },
  aviso: { min: 2, label: "Recordatorios y avisos pedidos", how: "estar pendiente y avisar a tiempo" },
  archivo: { min: 2, label: "Archivos guardados en contenedores", how: "descargar del WhatsApp y subirlo al contenedor" },
  contenedor: { min: 10, label: "Contenedores creados desde la lista", how: "crear cada contenedor en la app con su BL, proveedor y fechas" },
  linea: { min: 0.5, label: "Líneas de factura cargadas a contenedores", how: "digitar cada producto de la factura del proveedor" },
  piloto: { min: 8, label: "Acciones del piloto automático", how: "revisar existencias, cotizaciones, clientes, despachos y pagos, y hacer el seguimiento (órdenes de compra, tareas, avisos)" },
  revision: { min: 20, label: "Revisiones de la noche con hallazgos", how: "revisar a mano ventas, descuentos, pagos y ajustes del día" },
} as const;
export type WorkKind = keyof typeof MINUTES;

const CHANGE_LABEL: Record<string, string> = {
  pedido: "Pedidos", cotizacion: "Cotizaciones", convertir_cotizacion: "Cotizaciones convertidas en pedido", pago: "Pagos registrados", abono_proveedor: "Abonos a proveedores", pagos_extracto: "Pagos registrados desde el extracto", comprobante: "Comprobantes adjuntados", despacho: "Despachos",
  entrada: "Entradas de mercancía", ajuste: "Ajustes de inventario", traslado: "Traslados entre bodegas", cliente: "Clientes", producto: "Productos", precio: "Precios",
  devolucion: "Devoluciones", ubicacion: "Ubicaciones en bodega", guardar_documento: "Documentos guardados en contenedores", lineas_contenedor: "Facturas cargadas a contenedores", contenedores_lote: "Listas de contenedores creadas", actualizar_contenedores: "Contenedores actualizados desde la lista",
  contacto: "Llamadas y visitas registradas", recibir_oc: "Órdenes de compra recibidas", cierre_dia: "Cierres del día", contenedor: "Contenedores actualizados",
  anular_pedido: "Pedidos anulados", decidir_ajuste: "Ajustes aprobados o rechazados", revisar_devolucion: "Devoluciones revisadas", deshacer: "Correcciones",
};
const QUERY_GROUP: Record<string, string> = {
  buscar_productos: "Existencias y productos", ultimos_movimientos: "Existencias y productos", listar_bodegas: "Existencias y productos",
  pedidos: "Pedidos y despachos", ver_pedido: "Pedidos y despachos", pendientes_del_dia: "Pendientes del día", cotizaciones: "Cotizaciones",
  cartera: "Cartera y cobros", seguimiento_clientes: "Clientes", buscar_clientes: "Clientes", cuentas_de_dinero: "Caja y bancos", cuentas_por_pagar: "Cuentas por pagar", pagos_registrados: "Cuentas por pagar", flujo_caja: "Caja y bancos", piloto_automatico: "Piloto automático", revision_del_dia: "Revisión del día",
  ventas_del_mes: "Ventas", ventas_periodo: "Ventas", importaciones: "Importaciones", documentos_contenedor: "Importaciones", leer_archivo: "Importaciones",
  ordenes_de_compra: "Compras", aprobaciones_pendientes: "Aprobaciones", devoluciones_pendientes: "Devoluciones", mis_avisos: "Recordatorios", ver_camara: "Cámaras", actividad_camaras: "Cámaras", estado_camaras: "Cámaras",
};

/** Real WhatsApp traffic of the team: not the simulator, not test mode. */
const REAL = sql`${assistantEvents.channel} = 'whatsapp' and ${assistantEvents.userId} is not null and coalesce((${assistantEvents.data}->>'ensayo')::boolean, false) = false`;

async function activity(from: Date, to: Date) {
  const inRange = and(gte(assistantEvents.createdAt, from), lt(assistantEvents.createdAt, to), REAL);
  const [r] = await db.select({
    msgs: sql<number>`count(*) filter (where ${assistantEvents.type} = 'in')::int`,
    replies: sql<number>`count(*) filter (where ${assistantEvents.type} = 'out' and not coalesce(${assistantEvents.data} ?| array['aviso','documento','reenviar','humano'], false))::int`,
    docs: sql<number>`count(*) filter (where ${assistantEvents.type} = 'out' and ${assistantEvents.data} ? 'documento')::int`,
    people: sql<number>`count(distinct ${assistantEvents.userId}) filter (where ${assistantEvents.type} = 'in')::int`,
    afterHours: sql<number>`count(*) filter (where ${assistantEvents.type} = 'in' and (extract(hour from ${assistantEvents.createdAt} at time zone 'UTC' at time zone ${TZ}) not between 7 and 18
      or extract(dow from ${assistantEvents.createdAt} at time zone 'UTC' at time zone ${TZ}) = 0))::int`,
    avgMs: sql<number | null>`avg((${assistantEvents.data}->>'ms')::float) filter (where ${assistantEvents.type} = 'done' and ${assistantEvents.data} ? 'ms')`,
  }).from(assistantEvents).where(inRange);
  const changes = await db.select({ kind: sql<string>`${assistantEvents.data}->>'tipo'`, n: sql<number>`count(*)::int` }).from(assistantEvents)
    .where(and(inRange, eq(assistantEvents.type, "confirmed"))).groupBy(sql`1`);
  const tools = await db.select({ name: assistantEvents.text, n: sql<number>`count(*)::int` }).from(assistantEvents)
    .where(and(inRange, eq(assistantEvents.type, "tool"), sql`(${assistantEvents.data}->>'ok')::boolean`)).groupBy(assistantEvents.text);
  const byPerson = await db.select({ userId: assistantEvents.userId, name: users.name,
    msgs: sql<number>`count(*) filter (where ${assistantEvents.type} = 'in')::int`,
    changes: sql<number>`count(*) filter (where ${assistantEvents.type} = 'confirmed')::int` })
    .from(assistantEvents).innerJoin(users, eq(users.id, assistantEvents.userId)).where(inRange).groupBy(assistantEvents.userId, users.name);
  const busiest = await db.select({ day: sql<string>`to_char(${assistantEvents.createdAt} at time zone 'UTC' at time zone ${TZ}, 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
    .from(assistantEvents).where(and(inRange, eq(assistantEvents.type, "in"))).groupBy(sql`1`).orderBy(sql`2 desc`).limit(1);
  // Collection messages: which customers got one, and when.
  const cobros = await db.select({ at: assistantEvents.createdAt, data: assistantEvents.data }).from(assistantEvents)
    .where(and(inRange, eq(assistantEvents.type, "tool"), eq(assistantEvents.text, "preparar_cobros"), sql`(${assistantEvents.data}->>'ok')::boolean`));
  return { ...r, changes, tools, byPerson, busiest: busiest[0] ?? null, cobros };
}

export async function valueReport(ym: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new Error("Mes inválido");
  const from = start(ym), to = start(nextYm(ym));
  const partial = ym === thisMonth();
  const s = await getAllSettings();
  const a = await activity(from, to);
  const pa = await activity(start(previousMonth(ym)), from);

  const notices = await db.select({ kind: assistantNotices.kind, n: sql<number>`count(*)::int` }).from(assistantNotices)
    .where(and(gte(assistantNotices.createdAt, from), lt(assistantNotices.createdAt, to), inArray(assistantNotices.status, ["sent", "delivered"]))).groupBy(assistantNotices.kind);
  const nOf = (k: string[]) => notices.filter((x) => k.includes(x.kind)).reduce((t, x) => t + x.n, 0);
  const [{ files }] = await db.select({ files: sql<number>`count(*)::int` }).from(shipmentFiles)
    .where(and(eq(shipmentFiles.source, "whatsapp"), gte(shipmentFiles.createdAt, from), lt(shipmentFiles.createdAt, to)));
  const [{ lines }] = await db.select({ lines: sql<number>`coalesce(sum(jsonb_array_length(coalesce(${assistantPending.payload}->'items', '[]'::jsonb)) + jsonb_array_length(coalesce(${assistantPending.payload}->'news', '[]'::jsonb))), 0)::int` })
    .from(assistantPending).where(and(eq(assistantPending.kind, "lineas_contenedor"), eq(assistantPending.status, "done"), eq(assistantPending.dryRun, false),
      gte(assistantPending.decidedAt, from), lt(assistantPending.decidedAt, to)));

  // Containers Sofía created from the list, and their product lines (typed by hand otherwise).
  const [{ boxes, boxLines }] = await db.execute<{ boxes: number; boxLines: number }>(sql`
    select count(distinct s.id)::int as "boxes", count(l.id)::int as "boxLines" from shipments s left join shipment_lines l on l.shipment_id = s.id
    where s.notes like '%Creado por Sofía desde la lista%' and s.created_at >= ${from.toISOString()}::timestamptz and s.created_at < ${to.toISOString()}::timestamptz`);

  const [{ acts }] = await db.select({ acts: sql<number>`count(*)::int` }).from(sofiaActions)
    .where(and(eq(sofiaActions.status, "done"), gte(sofiaActions.decidedAt, from), lt(sofiaActions.decidedAt, to)));

  // Collections: customers reminded by Sofía and what they paid in the next 15 days.
  const reminded = new Map<number, Date>();
  let cobroMsgs = 0;
  for (const c of a.cobros) {
    const out = ((c.data as { resultado?: { mensajes?: number; clientes?: { cliente_id?: number }[] } })?.resultado) ?? {};
    cobroMsgs += Number(out.mensajes) || 0;
    for (const x of out.clientes ?? []) if (x.cliente_id && !reminded.has(x.cliente_id)) reminded.set(x.cliente_id, c.at);
  }
  let collectedAfter = 0, payers = 0;
  if (reminded.size) {
    const rows = await db.select({ customerId: payments.customerId, amount: payments.amountCents, on: payments.receivedOn }).from(payments)
      .where(inArray(payments.customerId, [...reminded.keys()]));
    const paid = new Set<number>();
    for (const p of rows) {
      const at = reminded.get(p.customerId)!;
      const day = new Date(`${p.on}T12:00:00-05:00`);
      if (day >= new Date(at.getTime() - 12 * 3600e3) && day.getTime() <= at.getTime() + 15 * 864e5) { collectedAfter += p.amount; paid.add(p.customerId); }
    }
    payers = paid.size;
  }

  const changesTotal = a.changes.reduce((t, c) => t + c.n, 0);
  const work: { kind: WorkKind; count: number }[] = [
    { kind: "respuesta", count: a.replies }, { kind: "cambio", count: changesTotal }, { kind: "documento", count: a.docs }, { kind: "cobro", count: cobroMsgs },
    { kind: "resumen", count: nOf(["resumen", "manual", "alerta"]) }, { kind: "aviso", count: nOf(["aviso"]) }, { kind: "archivo", count: files }, { kind: "contenedor", count: Number(boxes) }, { kind: "linea", count: lines + Number(boxLines) },
    { kind: "piloto", count: acts }, { kind: "revision", count: nOf(["guardian"]) },
  ];
  const rows = work.map((w) => ({ ...w, ...MINUTES[w.kind], hours: (w.count * MINUTES[w.kind].min) / 60 }));
  const hours = rows.reduce((t, r) => t + r.hours, 0);
  const prevHours = (pa.replies * MINUTES.respuesta.min + pa.changes.reduce((t, c) => t + c.n, 0) * MINUTES.cambio.min + pa.docs * MINUTES.documento.min) / 60;
  const hourValue = Number(s.sofia_hour_value) || 0;
  const fee = Number(s.sofia_fee) || 0;
  const value = Math.round(hours * hourValue);
  const humanCost = Number(s.sofia_human_cost) || 0;

  const queries = new Map<string, number>();
  for (const t of a.tools) {
    const g = t.name ? QUERY_GROUP[t.name] : undefined;
    if (g) queries.set(g, (queries.get(g) ?? 0) + t.n);
  }
  return {
    ym, name: monthName(ym), partial, prevName: monthName(previousMonth(ym)),
    msgs: a.msgs, replies: a.replies, people: a.people, afterHours: a.afterHours, avgSec: a.avgMs == null ? null : Math.round(a.avgMs / 100) / 10,
    busiest: a.busiest, prev: { msgs: pa.msgs, hours: Math.round(prevHours * 10) / 10 },
    changes: a.changes.filter((c) => c.kind).map((c) => ({ label: CHANGE_LABEL[c.kind] ?? "Otros cambios", n: c.n })).sort((x, y) => y.n - x.n),
    queries: [...queries].map(([label, n]) => ({ label, n })).sort((x, y) => y.n - x.n),
    team: a.byPerson.filter((p) => p.msgs > 0).sort((x, y) => y.msgs - x.msgs),
    docs: a.docs, files, lines, cobroMsgs, remindedCustomers: reminded.size, payers, collectedAfter,
    work: rows, hours: Math.round(hours * 10) / 10, hourValue, value, fee, ratio: fee > 0 ? value / fee : null,
    human: humanCost > 0 ? {
      cost: humanCost, saving: humanCost - fee, hoursMonth: HUMAN_HOURS_MONTH,
      share: hours / HUMAN_HOURS_MONTH, afterHours: a.afterHours,
      afterShare: a.msgs ? a.afterHours / a.msgs : 0,
    } : null,
    notices: { resumen: nOf(["resumen", "manual"]), alerta: nOf(["alerta"]), aviso: nOf(["aviso"]) },
  };
}
export type ValueReport = Awaited<ReturnType<typeof valueReport>>;

/** A full-time office job in Colombia: 42 hours a week (law 2101 of 2021, from July 2026) ≈ 182 hours a month. */
export const HUMAN_HOURS_MONTH = 182;

/** Sofía against hiring a person for the same job: the rows shown in the app and the PDF. */
export function humanRows(r: ValueReport, money: (cents: number) => string): [string, string, string][] {
  if (!r.human) return [];
  const h = r.human;
  return [
    ["Costo al mes", r.fee > 0 ? money(r.fee * 100) : "—", money(h.cost * 100)],
    ["Horario", "Todos los días, 24 horas", "42 horas a la semana, en la oficina"],
    ["Tiempo de respuesta", r.avgSec != null ? `${r.avgSec.toLocaleString("es-CO")} segundos` : "segundos", "minutos u horas, según lo que esté haciendo"],
    ["Mensajes fuera de horario", `${r.afterHours} atendidos`, "esperan al día siguiente"],
    ["Varias personas a la vez", "Sí, sin hacer fila", "Una a la vez"],
    ["Vacaciones, incapacidades, rotación", "No aplica", "15 días hábiles al año, más reemplazos y empalmes"],
    ["Inventario, cartera y precios", "Los consulta en el sistema al instante", "Los busca o pregunta"],
    ["Registro de lo que hizo", "Todo queda anotado en la app", "Depende de la persona"],
  ];
}

/** One line: what hiring a person would cost and how much of that person's month Sofía covered. */
export function humanLine(r: ValueReport, money: (cents: number) => string) {
  if (!r.human) return "";
  const h = r.human;
  const pct = Math.round(h.share * 100);
  const save = r.fee > 0 && h.saving > 0 ? ` Sofía cuesta ${money(h.saving * 100)} menos al mes${r.fee ? ` (${Math.round((r.fee / h.cost) * 100)}% del costo de la persona)` : ""}.` : "";
  return `Un asistente de oficina de tiempo completo costaría ${money(h.cost * 100)} al mes. Lo que hizo Sofía equivale al ${pct}% de su jornada${h.afterHours ? `, y ${h.afterHours} mensajes llegaron cuando esa persona no habría estado` : ""}.${save}`;
}

/** One short paragraph, the same in the PDF, the app and WhatsApp. */
export function valueHeadline(r: ValueReport, money: (cents: number) => string) {
  if (!r.msgs) return `En ${r.name} nadie del equipo le escribió a Sofía por WhatsApp.`;
  const h = r.hours.toLocaleString("es-CO", { maximumFractionDigits: 1 });
  const base = `En ${r.name}${r.partial ? " (hasta hoy)" : ""} Sofía atendió ${r.msgs} mensajes de ${r.people} ${r.people === 1 ? "persona" : "personas"} y le ahorró al equipo unas ${h} horas de trabajo`;
  if (!r.hourValue) return `${base}.`;
  const v = `${base}, que valen cerca de ${money(r.value * 100)}`;
  if (!r.ratio) return `${v}.`;
  return r.ratio >= 1.05 ? `${v}: ${r.ratio.toLocaleString("es-CO", { maximumFractionDigits: 1 })} veces lo que cuesta.` : `${v} (${Math.round(r.ratio * 100)}% de su mensualidad).`;
}
