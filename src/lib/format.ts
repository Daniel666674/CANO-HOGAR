export const money = (cents: number) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);
export const dateTime = (d: Date) => new Intl.DateTimeFormat("es-CO", { dateStyle: "short", timeStyle: "short" }).format(d);
export const MOVEMENT_LABEL: Record<string, string> = {
  purchase: "Compra", sale: "Venta", return: "Devolución", adjustment: "Ajuste", transfer_in: "Traslado entrada", transfer_out: "Traslado salida",
};
