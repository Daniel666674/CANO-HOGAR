"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin, requireWarehouse } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import {
  cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, getPurchaseOrder, poLabel, receivePurchaseOrder, removePurchaseOrderLine, setPurchaseOrderLine,
} from "@/lib/purchase-orders";
import { msg } from "@/lib/params";
import { assertLocation } from "@/lib/scope";

const num = (v: FormDataEntryValue | null) => { const n = Number(String(v ?? "").replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };
const pesos = (v: FormDataEntryValue | null) => { const s = String(v ?? "").trim(); if (!s) return null; const n = Number(s.replace(/[.\s$]/g, "").replace(",", ".")); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN; };
const note = (f: FormData, k = "note") => String(f.get(k) ?? "").trim().slice(0, 300) || null;

async function run(back: string, fn: () => Promise<string>) {
  let ok = "";
  try { ok = await fn(); } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", ok));
}

export async function createPo(formData: FormData) {
  const me = await requireAdmin();
  const lines = [];
  for (let i = 0; i < 30; i++) {
    const productId = Number(formData.get(`p_${i}`));
    if (!productId) continue;
    const qty = num(formData.get(`q_${i}`));
    const cost = pesos(formData.get(`c_${i}`));
    if (Number.isNaN(cost)) redirect(msg("/purchase-orders/new", "error", `Costo inválido en la fila ${i + 1}.`));
    lines.push({ productId, qty, unitCostCents: cost });
  }
  let id = 0;
  try {
    id = await createPurchaseOrder({
      supplierId: Number(formData.get("supplierId")), locationId: Number(formData.get("locationId")), userId: me.id, lines,
      expectedOn: String(formData.get("expectedOn") ?? "") || null, supplierRef: note(formData, "supplierRef"), notes: note(formData, "notes"),
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/purchase-orders/new", "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(`/purchase-orders/${id}`, "ok", `${poLabel(id)} creada.`));
}

export async function receivePo(formData: FormData) {
  const me = await requireWarehouse();
  const id = Number(formData.get("id"));
  const got = new Map<number, number>();
  for (const [k, v] of formData.entries()) if (k.startsWith("r_") && String(v).trim()) got.set(Number(k.slice(2)), num(v));
  await run(`/purchase-orders/${id}`, async () => {
    assertLocation(me, (await getPurchaseOrder(id))?.locationId);
    const r = await receivePurchaseOrder(id, got, me.id, note(formData, "deliveryRef"));
    return r.closed ? "Recibido todo: la orden quedó cerrada." : `Entrada registrada (${r.lines} productos). Lo que falta sigue en camino.`;
  });
}

export async function closePo(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await run(`/purchase-orders/${id}`, async () => { await closePurchaseOrder(id, note(formData)); return "Orden cerrada con faltante: lo que no llegó ya no cuenta como en camino."; });
}

export async function cancelPo(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await run(`/purchase-orders/${id}`, async () => { await cancelPurchaseOrder(id, note(formData)); return "Orden anulada."; });
}

export async function setPoLine(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const cost = pesos(formData.get("cost"));
  await run(`/purchase-orders/${id}`, async () => {
    if (Number.isNaN(cost)) throw new InventoryError("Costo inválido.");
    await setPurchaseOrderLine(id, Number(formData.get("productId")), num(formData.get("qty")), cost);
    return "Orden actualizada.";
  });
}

export async function removePoLine(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await run(`/purchase-orders/${id}`, async () => { await removePurchaseOrderLine(id, Number(formData.get("lineId"))); return "Producto quitado de la orden."; });
}
