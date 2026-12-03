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
