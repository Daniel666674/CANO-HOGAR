// Where a container really stands and what to do next. No database access, so every rule is tested exactly.
//
// The stored status is coarse (transit | port | received | cancelled). The stage is read from the dates:
//   pedido   ordered, not sailed yet (no sailing date, or it is in the future)
//   transito on the water
//   puerto   arrived in port, waiting for the customs release (levante)
//   levante  released from port, on its way to the warehouse
//   bodega   received in the warehouse
// The checklist turns the container into a short list of next steps, the most urgent first.

export type Stage = "pedido" | "transito" | "puerto" | "levante" | "bodega" | "anulado";
export const STAGES = ["pedido", "transito", "puerto", "levante", "bodega"] as const;
export const STAGE_LABEL: Record<Stage, string> = {
  pedido: "En producción", transito: "En el mar", puerto: "En puerto", levante: "Con levante", bodega: "En bodega", anulado: "Anulado",
};
export const STAGE_HINT: Record<Exclude<Stage, "anulado">, string> = {
  pedido: "Pedido hecho, aún no zarpa",
  transito: "Navegando hacia el puerto",
  puerto: "Llegó; falta el levante",
  levante: "Salió del puerto; va a bodega",
  bodega: "Recibido en bodega",
};

const day = (iso: string) => Date.parse(iso + "T00:00:00Z");
/** Whole days from a to b ("YYYY-MM-DD"). */
export const between = (a: string, b: string) => Math.round((day(b) - day(a)) / 864e5);

export interface ShipDates {
  status: "transit" | "port" | "received" | "cancelled";
  orderedOn: string | null; etd: string | null; eta: string | null; arrivedOn: string | null; releasedOn: string | null;
  receivedOn?: string | null;
}

export function stageOf(s: ShipDates, today: string): Stage {
  if (s.status === "cancelled") return "anulado";
  if (s.status === "received") return "bodega";
  if (s.status === "port" || s.arrivedOn) return s.releasedOn ? "levante" : "puerto";
  if (!s.etd || s.etd > today) return "pedido";
  return "transito";
}

export const stageIndex = (st: Stage) => (st === "anulado" ? -1 : STAGES.indexOf(st));

/** The arrival in plain words: countdown, delay, or how long it has been in port. */
export function arrivalInfo(s: ShipDates, today: string): { text: string; tone: "ok" | "warn" | "bad" | "muted"; late: number } {
  const st = stageOf(s, today);
  if (st === "anulado") return { text: "Anulado", tone: "muted", late: 0 };
  if (st === "bodega") {
    const total = s.orderedOn && s.receivedOn ? between(s.orderedOn, s.receivedOn) : null;
    return { text: total != null && total >= 0 ? `Recibido · ${total} días desde el pedido` : "Recibido en bodega", tone: "ok", late: 0 };
  }
  if (st === "puerto" || st === "levante") {
    const inPort = s.arrivedOn ? Math.max(0, between(s.arrivedOn, s.releasedOn ?? today)) : 0;
    if (st === "levante") return { text: `Levante tras ${inPort} ${inPort === 1 ? "día" : "días"} en puerto`, tone: "ok", late: 0 };
    return { text: `${inPort} ${inPort === 1 ? "día" : "días"} en puerto`, tone: inPort > 10 ? "warn" : "ok", late: 0 };
  }
  if (!s.eta) return { text: st === "pedido" ? "Sin fecha de zarpe ni llegada" : "Sin llegada estimada", tone: "muted", late: 0 };
  const left = between(today, s.eta);
  if (left < 0) return { text: `Atrasado ${-left} ${left === -1 ? "día" : "días"} (ETA pasó)`, tone: "bad", late: -left };
  if (left === 0) return { text: "Llega hoy", tone: "warn", late: 0 };
  return { text: `Llega en ${left} ${left === 1 ? "día" : "días"}`, tone: left <= 5 ? "warn" : "ok", late: 0 };
}

/** Days spent in each leg, for the timeline. null when a leg has not started. */
export function legDays(s: ShipDates, today: string) {
  const end = (a: string | null) => a ?? today;
  return {
    produccion: s.orderedOn && (s.etd || stageOf(s, today) === "pedido") ? Math.max(0, between(s.orderedOn, s.etd && s.etd <= today ? s.etd : today)) : null,
    mar: s.etd && s.etd <= today ? between(s.etd, end(s.arrivedOn)) : null,
    puerto: s.arrivedOn ? between(s.arrivedOn, end(s.releasedOn ?? s.receivedOn ?? null)) : null,
  };
}

/* ───────────── Next steps ───────────── */

export type Level = "bad" | "warn" | "todo" | "ok";
export interface Step { level: Level; text: string; tab: "resumen" | "costos" | "productos" | "documentos" | "datos"; key: string }

export interface HealthInput {
  dates: ShipDates;
  today: string;
  finance: boolean;              // the viewer sees money (bodega only sees operational steps)
  container: string;             // "POR ASIGNAR n" until known
  supplier: boolean;
  blNumber: boolean;
  nationalized: boolean;
  lines: number;
  docsMissing: number;
  docClock: { state: string; label: string };
  shortages?: number;            // lines received with less than expected
  // Money (only when finance):
  hasInvoice?: boolean;
  hasFreight?: boolean;
  hasCustoms?: boolean;
  missingFx?: boolean;
  invoiceMismatch?: boolean;
  overdue?: number;              // cost items overdue
  dueSoon?: number;              // cost items due within 7 days
  pendingCop?: number;
  costClosedAt?: string | null;  // ISO date of the last cost close
  lastPaymentOn?: string | null; // ISO date of the last abono
}

const LEVEL_ORDER: Record<Level, number> = { bad: 0, warn: 1, todo: 2, ok: 3 };

/** What the container needs, most urgent first. Empty when there is nothing to do. */
export function nextSteps(h: HealthInput): Step[] {
  const st = stageOf(h.dates, h.today);
  if (st === "anulado") return [];
  const out: Step[] = [];
  const add = (level: Level, key: string, text: string, tab: Step["tab"]) => out.push({ level, key, text, tab });
  const open = st !== "bodega";
  const arr = arrivalInfo(h.dates, h.today);

  // Operations (everyone).
  if (open && arr.late > 0) add("bad", "eta", `La llegada estimada pasó hace ${arr.late} ${arr.late === 1 ? "día" : "días"}: registra la llegada o actualiza la ETA.`, "datos");
  if (open && (h.docClock.state === "late" || h.docClock.state === "soon")) add(h.docClock.state === "late" ? "bad" : "warn", "docs", `Documentos: ${h.docClock.label.toLowerCase()} y ${h.docsMissing === 1 ? "falta 1" : `faltan ${h.docsMissing}`}.`, "documentos");
  else if (open && h.docsMissing > 0 && (st === "puerto" || st === "levante")) add("todo", "docs", `${h.docsMissing === 1 ? "Falta 1 documento" : `Faltan ${h.docsMissing} documentos`} (${h.docClock.label.toLowerCase()}).`, "documentos");
  if (h.lines === 0) add(open ? "todo" : "warn", "lines", "Agrega los productos que trae según la lista de empaque.", "productos");
  if (h.container.startsWith("POR ASIGNAR")) add("todo", "number", "Falta el número del contenedor.", "datos");
  if (!h.supplier) add("todo", "supplier", "Falta el proveedor.", "datos");
  if (!h.blNumber && st !== "pedido") add("todo", "bl", "Falta el número de BL.", "datos");
  if (st === "puerto" && !h.nationalized) add("todo", "nat", "En puerto: falta nacionalizar y registrar el levante.", "datos");
  if (st === "levante" && h.lines > 0) add("todo", "receive", "Ya tiene levante: recibe la mercancía cuando llegue a bodega.", "productos");
  if (st === "bodega" && (h.shortages ?? 0) > 0) add("warn", "short", `Llegó menos de lo esperado en ${h.shortages} ${h.shortages === 1 ? "producto" : "productos"}: reclama al proveedor.`, "productos");

  // Money (administrators).
  if (h.finance) {
    if (h.missingFx) add("bad", "fx", "Hay valores en dólares sin TRM: el costo en pesos no está completo.", "datos");
    if ((h.overdue ?? 0) > 0) add("bad", "overdue", `${h.overdue === 1 ? "1 pago vencido" : `${h.overdue} pagos vencidos`}.`, "costos");
    if ((h.dueSoon ?? 0) > 0) add("warn", "soon", `${h.dueSoon === 1 ? "1 pago vence" : `${h.dueSoon} pagos vencen`} en los próximos 7 días.`, "costos");
    if (h.invoiceMismatch) add("warn", "mismatch", "La factura del proveedor no coincide con la lista de productos.", "resumen");
    if (!h.hasInvoice) add("todo", "invoice", "Registra la factura del proveedor con su anticipo y saldo.", "costos");
    if (!h.hasFreight && st !== "pedido") add("todo", "freight", "Falta el flete marítimo.", "costos");
    if (!h.hasCustoms && (st === "puerto" || st === "levante" || st === "bodega")) add("todo", "customs", "Faltan los gastos de nacionalización (agencia, arancel, puerto).", "costos");
    if (st === "bodega") {
      const stale = !h.costClosedAt || (h.lastPaymentOn != null && h.lastPaymentOn > h.costClosedAt);
      if ((h.pendingCop ?? 0) === 0 && stale) add("warn", "close", "Todo pagado: aplica el costo real al inventario.", "resumen");
      else if (!h.costClosedAt) add("todo", "close", "Cuando termines de pagar, aplica el costo real al inventario.", "resumen");
    }
  }
  return out.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

/** Worst level of a list of steps (for a single badge). */
export const worst = (steps: Step[]): Level => steps.reduce<Level>((w, s) => (LEVEL_ORDER[s.level] < LEVEL_ORDER[w] ? s.level : w), "ok");

/* ───────────── Reception ───────────── */

export interface RecLine { id: number; expected: number; received: number | null; landed: number | null }

/** Received against expected: lines short or over, and what the shortage is worth at landed cost (COP cents). */
export function receptionDiff(lines: RecLine[]) {
  let short = 0, over = 0, shortValue = 0, overValue = 0, expected = 0, received = 0;
  for (const l of lines) {
    const got = l.received ?? 0;
    expected += l.expected; received += got;
    const d = Math.round((got - l.expected) * 1000) / 1000;
    if (d < 0) { short++; shortValue += Math.round(-d * (l.landed ?? 0)); }
    if (d > 0) { over++; overValue += Math.round(d * (l.landed ?? 0)); }
  }
  return { short, over, shortValue, overValue, expected, received, fillPct: expected > 0 ? received / expected : null };
}
