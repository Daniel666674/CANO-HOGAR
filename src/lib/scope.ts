// Users limited to one warehouse (bodega or vendedor) only record, dispatch, receive and count there.
import { InventoryError } from "@/lib/errors";

export function assertLocation(u: { locationId: number | null } | null | undefined, locationId: number | null | undefined) {
  if (u?.locationId && locationId && u.locationId !== locationId) {
    throw new InventoryError("Tu usuario trabaja solo en otra bodega: esto no se puede registrar aquí.");
  }
}
