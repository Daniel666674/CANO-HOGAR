// Container stage, arrival, next steps and reception differences (pure rules). Run with `npm test`.
import assert from "node:assert/strict";
import { arrivalInfo, legDays, nextSteps, receptionDiff, stageOf, worst, type HealthInput, type ShipDates } from "../src/lib/import-health";

const T = "2026-12-09";
const d = (p: Partial<ShipDates>): ShipDates => ({ status: "transit", orderedOn: null, etd: null, eta: null, arrivedOn: null, releasedOn: null, ...p });

function main() {
  // Stage from the dates
  assert.equal(stageOf(d({ orderedOn: "2026-12-01" }), T), "pedido");
  assert.equal(stageOf(d({ etd: "2026-12-20" }), T), "pedido");           // sails in the future
  assert.equal(stageOf(d({ etd: "2026-12-01" }), T), "transito");
  assert.equal(stageOf(d({ status: "port", arrivedOn: "2026-12-01" }), T), "puerto");
  assert.equal(stageOf(d({ status: "port", arrivedOn: "2026-12-01", releasedOn: "2026-12-05" }), T), "levante");
  assert.equal(stageOf(d({ status: "received" }), T), "bodega");
  assert.equal(stageOf(d({ status: "cancelled", etd: "2026-12-01" }), T), "anulado");

  // Arrival
  assert.equal(arrivalInfo(d({ etd: "2026-11-01", eta: "2026-12-19" }), T).text, "Llega en 10 días");
  const late = arrivalInfo(d({ etd: "2026-11-01", eta: "2026-12-06" }), T);
  assert.deepEqual([late.tone, late.late], ["bad", 3]);
  assert.equal(arrivalInfo(d({ etd: "2026-11-01", eta: T }), T).text, "Llega hoy");
  assert.equal(arrivalInfo(d({ status: "port", arrivedOn: "2026-11-27" }), T).text, "12 días en puerto");
  assert.equal(arrivalInfo(d({ status: "port", arrivedOn: "2026-11-27" }), T).tone, "warn");
  assert.equal(arrivalInfo(d({ status: "port", arrivedOn: "2026-11-27", releasedOn: "2026-11-30" }), T).text, "Levante tras 3 días en puerto");
  assert.equal(arrivalInfo(d({ status: "received", orderedOn: "2026-09-10", receivedOn: "2026-12-09" }), T).text, "Recibido · 90 días desde el pedido");

  // Legs
  assert.deepEqual(legDays(d({ orderedOn: "2026-10-30", etd: "2026-11-19" }), T), { produccion: 20, mar: 20, puerto: null });
  assert.deepEqual(legDays(d({ orderedOn: "2026-12-01", etd: "2026-12-20" }), T), { produccion: 8, mar: null, puerto: null });
  assert.equal(legDays(d({ status: "port", orderedOn: "2026-10-01", arrivedOn: "2026-12-01" }), T).produccion, null); // no sailing date: unknown

  // Next steps
  const base: HealthInput = {
    dates: d({ etd: "2026-11-01", eta: "2026-12-19" }), today: T, finance: true, container: "MSKU 1", supplier: true, blNumber: true, nationalized: false,
    lines: 2, docsMissing: 3, docClock: { state: "waiting", label: "El plazo empieza al llegar a puerto" },
    hasInvoice: true, hasFreight: true, hasCustoms: false, missingFx: false, overdue: 0, dueSoon: 0, pendingCop: 100,
  };
  assert.deepEqual(nextSteps(base), []); // at sea with everything in order
  assert.deepEqual(nextSteps({ ...base, finance: false, hasInvoice: false }), []); // bodega never sees money steps
  const keys = (h: Partial<HealthInput>) => nextSteps({ ...base, ...h }).map((s) => s.key);
  assert.deepEqual(keys({ hasInvoice: false, overdue: 2 }), ["overdue", "invoice"]); // urgent first
  assert.deepEqual(keys({ dates: d({ etd: "2026-11-01", eta: "2026-12-06" }) }), ["eta"]);
  assert.deepEqual(keys({ lines: 0, container: "POR ASIGNAR 2" }), ["lines", "number"]);
  const port = { dates: d({ status: "port" as const, arrivedOn: "2026-11-27" }), docClock: { state: "soon", label: "Quedan 3 días" }, docsMissing: 1 };
  assert.deepEqual(keys(port), ["docs", "nat", "customs"]);
  assert.equal(nextSteps({ ...base, ...port }).find((s) => s.key === "docs")!.level, "warn");
  assert.deepEqual(keys({ ...port, docClock: { state: "late", label: "Plazo vencido hace 2 días" } }).slice(0, 1), ["docs"]);
  assert.equal(worst(nextSteps({ ...base, ...port, docClock: { state: "late", label: "x" } })), "bad");
  assert.equal(worst([]), "ok");
  const recv = { dates: d({ status: "received" as const }), docsMissing: 0, docClock: { state: "done", label: "" }, hasCustoms: true };
  assert.deepEqual(keys({ ...recv, pendingCop: 0, costClosedAt: null }), ["close"]);
  assert.equal(nextSteps({ ...base, ...recv, pendingCop: 0 })[0].level, "warn");
  assert.deepEqual(keys({ ...recv, pendingCop: 0, costClosedAt: "2026-12-05", lastPaymentOn: "2026-12-01" }), []); // closed after the last abono
  assert.deepEqual(keys({ ...recv, pendingCop: 0, costClosedAt: "2026-12-05", lastPaymentOn: "2026-12-07" }), ["close"]); // paid again since
  assert.deepEqual(keys({ ...recv, pendingCop: 5, costClosedAt: null, shortages: 1 }), ["short", "close"]);
  assert.deepEqual(nextSteps({ ...base, dates: d({ status: "cancelled" }), lines: 0 }), []);

  // Reception
  const r = receptionDiff([
    { id: 1, expected: 2000, received: 1960, landed: 6768_00 },
    { id: 2, expected: 500, received: 500, landed: 27686_00 },
    { id: 3, expected: 10, received: 12, landed: 100_00 },
  ]);
  assert.deepEqual([r.short, r.over, r.shortValue, r.overValue, r.expected, r.received], [1, 1, 40 * 6768_00, 2 * 100_00, 2510, 2472]);
  assert.equal(receptionDiff([]).fillPct, null);
  assert.equal(receptionDiff([{ id: 1, expected: 10.5, received: 10.25, landed: null }]).shortValue, 0);

  console.log("import health: ok");
}
main();
