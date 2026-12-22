// Units of measure for textiles. Fabric goes by meter or kilo; blankets and rugs by unit.
export const UNITS = [
  { code: "m", label: "Metro", decimals: true },
  { code: "kg", label: "Kilo", decimals: true },
  { code: "m2", label: "Metro cuadrado", decimals: true },
  { code: "rollo", label: "Rollo", decimals: false },
  { code: "und", label: "Unidad", decimals: false },
  { code: "paq", label: "Paquete", decimals: false },
] as const;

export type UnitCode = (typeof UNITS)[number]["code"];

const ALIASES: Record<string, UnitCode> = {
  m: "m", mt: "m", mts: "m", metro: "m", metros: "m", ml: "m",
  kg: "kg", kgs: "kg", kilo: "kg", kilos: "kg", kilogramo: "kg", kilogramos: "kg",
  m2: "m2", "m²": "m2", mt2: "m2", metro2: "m2", metros2: "m2", "metro cuadrado": "m2", "metros cuadrados": "m2",
  rollo: "rollo", rollos: "rollo", rl: "rollo",
  und: "und", un: "und", u: "und", unidad: "und", unidades: "und", pza: "und", pieza: "und",
  paq: "paq", paquete: "paq", paquetes: "paq", pack: "paq",
};

/** Maps what people type ("Metros", "KG", "unidad") to a unit code, or null if unknown. */
export function normalizeUnit(v: string | null | undefined): UnitCode | null {
  const k = (v ?? "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\.$/, "");
  return ALIASES[k] ?? null;
}

/** Unknown units (data from before units were fixed) accept decimals rather than block work. */
export const allowsDecimals = (unit: string) => UNITS.find((u) => u.code === unit)?.decimals ?? true;
export const unitLabel = (unit: string) => UNITS.find((u) => u.code === unit)?.label ?? unit;
/** Short label shown next to quantities. */
export const unitShort = (unit: string) => (unit === "m2" ? "m²" : unit);

/** Rounds to the 3 decimals the database stores. */
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Meters in a quantity of rolls, for fabric where every roll of the product has the same length.
 * Null when the product is not sold by the roll or its meters per roll are not set yet.
 */
export const rollMeters = (qty: number, unit: string, metersPerRoll: number | null | undefined) =>
  unit === "rollo" && metersPerRoll && metersPerRoll > 0 ? round3(qty * metersPerRoll) : null;

/**
 * "1.800 m" for a quantity of rolls, or "" when there is nothing to show. With an average length per roll (rolls that
 * vary) it is an estimate: "≈ 61.000 m", rounded to whole meters.
 */
export function metersText(qty: number, unit: string, metersPerRoll: number | null | undefined, approx = false) {
  const m = rollMeters(qty, unit, metersPerRoll);
  if (m == null) return "";
  return approx ? `≈ ${Math.round(m).toLocaleString("es-CO")} m` : `${m.toLocaleString("es-CO", { maximumFractionDigits: 2 })} m`;
}

/** Reads "rollo 100 m", "rollo de 100mts", "x 100 metros" from a product name: the meters of one roll, if stated. */
export function metersFromName(name: string): number | null {
  const t = name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const m = t.match(/(?:rollo|rollos|rl|x)\s*(?:de\s*)?(\d{1,4}(?:[.,]\d+)?)\s*(?:m|mt|mts|metros?)\b/);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return n >= 5 && n <= 5000 ? n : null; // "1,50 m" is a width, not a roll length
}
