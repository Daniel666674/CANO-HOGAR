// Reasons for adjusting stock (no database code: safe to use in any component).
import { InventoryError } from "@/lib/errors";

export const ADJUST_REASONS = {
  dano: { label: "Daño", dir: "out" },
  perdida: { label: "Pérdida o robo", dir: "out" },
  muestra: { label: "Muestra o regalo", dir: "out" },
  uso_interno: { label: "Uso interno", dir: "out" },
  conteo: { label: "Diferencia de conteo", dir: "both" },
  registro: { label: "Corrección de registro", dir: "both" },
  sobrante: { label: "Sobrante encontrado", dir: "in" },
} as const;
export type AdjustReason = keyof typeof ADJUST_REASONS;
export const REASON_LABEL: Record<string, string> = {
  ...Object.fromEntries(Object.entries(ADJUST_REASONS).map(([k, v]) => [k, v.label])),
  anulacion: "Anulación",
};
export const isAdjustReason = (r: unknown): r is AdjustReason => typeof r === "string" && r in ADJUST_REASONS;

/** Checks the reason fits the direction (a "sobrante" can't take stock out, a "daño" can't add it). */
export function checkReason(reason: unknown, qty: number): AdjustReason {
  if (!isAdjustReason(reason)) throw new InventoryError("Elige el motivo del ajuste.");
  const dir = ADJUST_REASONS[reason].dir;
  if (dir === "out" && qty > 0) throw new InventoryError(`«${ADJUST_REASONS[reason].label}» solo sirve para restar.`);
  if (dir === "in" && qty < 0) throw new InventoryError(`«${ADJUST_REASONS[reason].label}» solo sirve para sumar.`);
  return reason;
}

