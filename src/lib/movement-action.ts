"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { productPacks } from "@/db/schema";
import { InventoryError, findByCode, getProduct, recordMovement, transferStock } from "@/lib/inventory";
import { msg } from "@/lib/params";
import { MOVEMENT_LABEL, qty } from "@/lib/format";
import { requireWarehouse, seesFinance } from "@/lib/session";
import { unitShort } from "@/lib/units";
import { parseAmount } from "@/lib/csv";
import { assertLocation } from "@/lib/scope";
import { registerReturn, returnLabel } from "@/lib/warehouse";
import { REASON_LABEL, requestAdjustment } from "@/lib/control";

const schema = z.object({
  productId: z.string().optional(), code: z.string().trim().optional(),
  locationId: z.coerce.number().int().positive(), toLocationId: z.coerce.number().int().optional(),
  // Sales are not recorded here: they leave the warehouse only by dispatching an order (remisión + receivable).
  kind: z.enum(["purchase", "return", "adjust_add", "adjust_sub", "transfer"], { message: "Las ventas se registran con un pedido y su despacho." }),
  // Typed quantity, plus bales: "4 bultos" + "2" sueltas = 4 × units per bale + 2.
  quantity: z.string().trim().optional().transform((v) => (v ? Number(v.replace(",", ".")) : 0)).pipe(z.number({ message: "Escribe una cantidad válida" }).min(0, "La cantidad no puede ser negativa")),
  bultos: z.string().trim().optional().transform((v) => (v ? Number(v.replace(",", ".")) : 0)).pipe(z.number({ message: "Escribe los bultos como un número" }).int("Los bultos van en números enteros").min(0, "Los bultos no pueden ser negativos")),
  cost: z.string().optional(), price: z.string().optional(), meters: z.string().optional(),
  reference: z.string().trim().optional(), note: z.string().trim().optional(), reason: z.string().optional(),
});

const pesos = (v?: string) => { const n = v ? Number(v.replace(",", ".")) : NaN; return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null; };
// «15.000», «15000 m», «15000,5»: the total meters of the rolls coming in (only used by fabric with average meters).
function metersIn(v?: string) {
  const t = (v ?? "").trim().toLowerCase().replace(/\s*(m|mts|metros?)$/, "");
  if (!t) return null;
  const n = parseAmount(t);
  if (!Number.isFinite(n) || n <= 0) throw new InventoryError("Escribe los metros totales como un número mayor que 0.");
  return n;
}
/** The product's bale: a pack named «Bulto…», or its only pack. */
async function balePack(productId: number) {
  const packs = await db.select({ name: productPacks.name, qty: productPacks.qty }).from(productPacks)
    .where(and(eq(productPacks.productId, productId), eq(productPacks.active, true)));
  return packs.find((p) => /^bult/i.test(p.name)) ?? (packs.length === 1 ? packs[0] : null);
}
// Only allow redirects back into this app.
const safeBack = (v: FormDataEntryValue | null) => { const s = String(v ?? ""); return s.startsWith("/") && !s.startsWith("//") ? s : "/movements"; };

export async function addMovement(formData: FormData) {
  const me = await requireWarehouse();
  const fin = seesFinance(me);
  const back = safeBack(formData.get("back"));
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(msg(back, "error", parsed.error.issues[0]?.message ?? "Revisa los datos"));
  const d = parsed.data;

  let productId = d.code ? await findByCode(d.code) : d.productId ? Number(d.productId) : null;
  if (d.code && !productId) redirect(msg(back, "error", `No se encontró ningún producto con el código «${d.code}».`));
  if (!productId) redirect(msg(back, "error", "Elige un producto o escanea su código."));

  let error: string | null = null, done = "";
  try {
    const product = await getProduct(productId);
    if (!product) throw new InventoryError("Producto no encontrado.");
    if (!product.active) throw new InventoryError("Este producto está inactivo. Actívalo para registrar movimientos.");
    assertLocation(me, d.locationId);
    let bulto = "";
    if (d.bultos > 0) {
      const pack = await balePack(productId);
      if (!pack) throw new InventoryError(`${product.name} no tiene bultos definidos. Agrégale el empaque «Bulto» (con sus unidades) en la ficha del producto, o escribe la cantidad en unidades.`);
      d.quantity = Math.round((d.quantity + d.bultos * pack.qty) * 1000) / 1000;
      bulto = ` (${d.bultos} ${d.bultos === 1 ? "bulto" : "bultos"} × ${qty(pack.qty)}${d.quantity > d.bultos * pack.qty ? ` + ${qty(d.quantity - d.bultos * pack.qty)} sueltas` : ""})`;
    }
    if (!(d.quantity > 0)) throw new InventoryError("Escribe la cantidad o los bultos.");
    const common = { productId, reference: d.reference, note: d.note, userId: me.id };
    const amount = `${qty(d.quantity)} ${unitShort(product.unit)}${bulto}`;
    if (d.kind === "transfer") {
      if (!d.toLocationId) throw new InventoryError("Elige la bodega de destino.");
      await transferStock({ ...common, fromLocationId: d.locationId, toLocationId: d.toLocationId, quantity: d.quantity });
      done = `Traslado de ${amount} de ${product.name}`;
    } else if (d.kind === "adjust_add" || d.kind === "adjust_sub") {
      const q = d.kind === "adjust_sub" ? -d.quantity : d.quantity;
      const r = await requestAdjustment({ productId, locationId: d.locationId, qty: q, reason: d.reason ?? "", reference: d.reference, note: d.note, userId: me.id, isAdmin: me.role === "admin" });
      done = r.applied
        ? `Ajuste ${q > 0 ? "+" : "−"} (${REASON_LABEL[d.reason!]}): ${amount} de ${product.name}`
        : `Ajuste de ${amount} de ${product.name} enviado para aprobación: supera el límite que puede hacer bodega sin un administrador.`;
    } else if (d.kind === "return") {
      const id = await registerReturn({ productId, locationId: d.locationId, qty: d.quantity, reference: d.reference, note: d.note, userId: me.id });
      done = `${returnLabel(id)}: ${amount} de ${product.name} en revisión. Entra al inventario cuando la revisen en Devoluciones.`;
    } else {
      const type = d.kind;
      await recordMovement({
        ...common, locationId: d.locationId, type,
        quantity: d.quantity,
        // Only administrators may set costs and prices; everyone else uses the product's.
        unitCostCents: fin && d.kind === "purchase" ? pesos(d.cost) : null,
        meters: metersIn(d.meters),
      });
      done = `${MOVEMENT_LABEL[type]}: ${amount} de ${product.name}`;
    }
  } catch (e) {
    if (e instanceof InventoryError) error = e.message; else throw e;
  }
  if (error) redirect(msg(back, "error", error));
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", done));
}
