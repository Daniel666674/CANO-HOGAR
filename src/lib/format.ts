const TZ = "America/Bogota";
export const money = (cents: number) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);
export const int = (n: number) => new Intl.NumberFormat("es-CO").format(n);
/** Quantities: up to 3 decimals (meters, kilos), none when whole. */
export const qty = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
export const dateTime = (d: Date) => new Intl.DateTimeFormat("es-CO", { dateStyle: "short", timeStyle: "short", timeZone: TZ }).format(d);
export const shortDay = (iso: string) => new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso + "T00:00:00Z"));
export const todayISO = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
export const daysAgoISO = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(Date.now() - n * 864e5));

export const MOVEMENT_LABEL: Record<string, string> = {
  purchase: "Compra", sale: "Venta", return: "Devolución", adjustment: "Ajuste",
  transfer_in: "Traslado entrada", transfer_out: "Traslado salida",
};
export const MOVEMENT_TONE: Record<string, string> = {
  purchase: "in", return: "in", transfer_in: "in", sale: "out", transfer_out: "out", adjustment: "adj",
};

export const fmtQty = qty;
