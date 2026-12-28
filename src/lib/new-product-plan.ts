// The pure part of creating a product the way it arrives (see new-product.ts): checks what was typed and converts
// it to the base unit. No database here, so the form can show the same totals and errors while typing.
import { InventoryError } from "@/lib/errors";
import { round3 } from "@/lib/units";

export type Presentation = "rollo" | "bulto" | "unidad" | "otra";
export const OTHER_UNITS = ["m", "kg", "m2", "paq"] as const;

export interface NewProductInput {
  presentation: Presentation;
  name: string;
  sku?: string;
  category?: string;
  supplierId?: number | null;
  barcode?: string;
  reorderPoint?: number;
  // Rollo
  rolls?: number;
  metersMode?: "fijo" | "promedio";
  metersPerRoll?: number | null;
  totalMeters?: number | null;
  // Bulto
  bultos?: number;
  perBulto?: number;
  looseUnits?: number;
  // Unidad / otra
  units?: number;
  otherUnit?: string;
  // Money, in pesos, per the chosen presentation
  cost?: number | null;
  price?: number | null;
  /** rollo: "rollo" | "metro" · bulto: "bulto" | "unidad" · otherwise ignored. */
  moneyPer?: string;
}

export interface ProductPlan {
  unit: string;
  /** Stock coming in, in the base unit. */
  qty: number;
  metersPerRoll: number | null;
  metersAvg: boolean;
  /** Total meters coming in (rolls with average meters): blended into the average by the movement. */
  meters: number | null;
  packQty: number | null;
  costCents: number | null;
  priceCents: number | null;
  /** "4 bultos × 30 + 2 sueltas = 122 und" */
  summary: string;
}

const nf = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
const bad = (m: string): never => { throw new InventoryError(m); };
const whole = (n: number | undefined, what: string) => {
  const v = n ?? 0;
  if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v)) bad(`${what}: escribe un número entero de 0 o más.`);
  return v;
};
const money = (n: number | null | undefined) => {
  if (n == null) return null;
  if (!Number.isFinite(n) || n < 0) bad("El costo y el precio deben ser 0 o más.");
  return n;
};

/** Checks what was typed and turns it into what is stored. Throws InventoryError with a plain message. */
export function planNewProduct(i: NewProductInput): ProductPlan {
  if (!i.name.trim()) bad("Escribe el nombre del producto.");
  const cost = money(i.cost), price = money(i.price);
  const cents = (pesos: number | null, divisor = 1, multiplier = 1) => (pesos == null ? null : Math.round((pesos * 100 * multiplier) / divisor));

  if (i.presentation === "rollo") {
    const rolls = whole(i.rolls, "Rollos");
    const avg = i.metersMode === "promedio";
    let mpr: number | null = null, meters: number | null = null;
    if (avg) {
      if (i.totalMeters != null) {
        if (!Number.isFinite(i.totalMeters) || i.totalMeters <= 0) bad("Los metros totales deben ser más de 0.");
        if (rolls === 0) bad("Para sacar el promedio con los metros totales escribe cuántos rollos llegan.");
        meters = round3(i.totalMeters);
        mpr = round3(meters / rolls);
      } else if (i.metersPerRoll != null) mpr = round3(i.metersPerRoll);
      else if (rolls > 0) bad("Rollos que varían: escribe los metros totales de los rollos que llegan.");
    } else if (i.metersPerRoll != null) mpr = round3(i.metersPerRoll);
    if (mpr != null && (!Number.isFinite(mpr) || mpr <= 0 || mpr > 100000)) bad(`Revisa los metros: saldrían ${nf(mpr)} m por rollo.`);
    // Fabric is often quoted per meter: the price of a roll is then meters × price per meter.
    const perMeter = i.moneyPer === "metro";
    if (perMeter && !mpr && (cost != null || price != null)) bad("Para poner el costo o el precio por metro, escribe los metros por rollo.");
    const m = perMeter ? mpr! : 1;
    const total = mpr ? round3(rolls * mpr) : null;
    return {
      unit: "rollo", qty: rolls, metersPerRoll: avg && meters != null ? null : mpr, metersAvg: avg, meters, packQty: null,
      costCents: cents(cost, 1, m), priceCents: cents(price, 1, m),
      summary: `${nf(rolls)} ${rolls === 1 ? "rollo" : "rollos"}${total != null ? ` · ${avg ? "≈ " : ""}${nf(avg ? Math.round(total) : total)} m (${avg ? "promedio " : ""}${nf(mpr!)} m por rollo)` : ""}`,
    };
  }

  if (i.presentation === "bulto") {
    const per = i.perBulto ?? 0;
    if (!Number.isInteger(per) || per < 2 || per > 100000) bad("Unidades por bulto: escribe un número entero de 2 o más.");
    const bultos = whole(i.bultos, "Bultos"), loose = whole(i.looseUnits, "Unidades sueltas");
    const qty = bultos * per + loose;
    const perBulto = i.moneyPer !== "unidad"; // default: cost and price of the whole bale
    return {
      unit: "und", qty, metersPerRoll: null, metersAvg: false, meters: null, packQty: per,
      costCents: cents(cost, perBulto ? per : 1), priceCents: cents(price, perBulto ? per : 1),
      summary: `${nf(bultos)} ${bultos === 1 ? "bulto" : "bultos"} × ${nf(per)}${loose ? ` + ${nf(loose)} ${loose === 1 ? "suelta" : "sueltas"}` : ""} = ${nf(qty)} und`,
    };
  }

  if (i.presentation === "unidad") {
    const qty = whole(i.units, "Unidades");
    return { unit: "und", qty, metersPerRoll: null, metersAvg: false, meters: null, packQty: null, costCents: cents(cost), priceCents: cents(price), summary: `${nf(qty)} und` };
  }

  const unit = OTHER_UNITS.find((u) => u === i.otherUnit) ?? bad("Elige la unidad: metro, kilo, metro cuadrado o paquete.");
  const qty = round3(i.units ?? 0);
  if (!Number.isFinite(qty) || qty < 0) bad("La cantidad debe ser 0 o más.");
  if (unit === "paq" && !Number.isInteger(qty)) bad("Los paquetes se cuentan en números enteros.");
  return { unit, qty, metersPerRoll: null, metersAvg: false, meters: null, packQty: null, costCents: cents(cost), priceCents: cents(price), summary: `${nf(qty)} ${unit === "m2" ? "m²" : unit}` };
}

