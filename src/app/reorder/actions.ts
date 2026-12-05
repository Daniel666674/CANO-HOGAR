"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { suppliers } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import { addLine, cancelShipment, createShipment } from "@/lib/imports";
import { createPurchaseOrder, poLabel } from "@/lib/purchase-orders";
import { msg } from "@/lib/params";
import { todayISO } from "@/lib/format";

/** Turns the suggestion of one supplier into a purchase order (national) or a container (import). */
export async function orderFromSuggestion(formData: FormData) {
  const me = await requireAdmin();
  const supplierId = Number(formData.get("supplierId"));
  const locationId = Number(formData.get("locationId"));
  const kind = formData.get("kind") === "container" ? "container" : "po";
  const lines: { productId: number; qty: number }[] = [];
  for (const [k, v] of formData.entries()) {
    if (!k.startsWith("q_")) continue;
    const qty = Number(String(v).replace(",", "."));
    if (Number.isFinite(qty) && qty > 0) lines.push({ productId: Number(k.slice(2)), qty });
  }
  let target = "";
  try {
    if (!lines.length) throw new InventoryError("Escribe la cantidad de al menos un producto.");
    const [s] = await db.select().from(suppliers).where(eq(suppliers.id, supplierId));
    if (!s) throw new InventoryError("Proveedor no encontrado.");
    if (kind === "po") {
      const id = await createPurchaseOrder({
        supplierId, locationId, userId: me.id, lines,
        expectedOn: String(formData.get("expectedOn") ?? "") || null, notes: "Creada desde Por reponer",
      });
      target = msg(`/purchase-orders/${id}`, "ok", `${poLabel(id)} creada con ${lines.length} productos. Envíasela al proveedor.`);
    } else {
      const container = String(formData.get("container") ?? "").trim();
      if (!container) throw new InventoryError("Escribe el número del contenedor o de la proforma.");
      const id = await createShipment({ container, supplierId, locationId, userId: me.id, orderedOn: todayISO(), fxAuto: true, origin: s.country, notes: "Creado desde Por reponer" });
      try { for (const l of lines) await addLine(id, l.productId, l.qty, null); }
      catch (e) { await cancelShipment(id); throw e; }
      target = msg(`/imports/${id}`, "ok", `Contenedor creado con ${lines.length} productos. Completa precios en dólares, fechas y costos.`);
    }
  } catch (e) {
    if (e instanceof InventoryError) redirect(msg("/reorder", "error", e.message));
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(target);
}
