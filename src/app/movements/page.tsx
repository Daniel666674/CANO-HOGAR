import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { InventoryError, listLocations, listStock, recentMovements, recordMovement } from "@/lib/inventory";
import { movementType } from "@/db/schema";
import { MOVEMENT_LABEL, dateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

const schema = z.object({
  productId: z.coerce.number().int(), locationId: z.coerce.number().int(),
  type: z.enum(movementType.enumValues), quantity: z.coerce.number().int(),
  reference: z.string().trim().optional(), note: z.string().trim().optional(),
});

async function addMovement(formData: FormData) {
  "use server";
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/movements?error=Revisa+los+datos");
  const { type, ...rest } = parsed.data;
  if (type === "transfer_in" || type === "transfer_out") redirect("/movements?error=Los+traslados+se+habilitan+con+varias+sedes");
  try {
    await recordMovement({ ...rest, type });
  } catch (e) {
    if (e instanceof InventoryError) redirect("/movements?error=" + encodeURIComponent(e.message));
    throw e;
  }
  revalidatePath("/", "layout");
  redirect("/movements?ok=1");
}

export default async function Movements({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const [items, locs, history] = await Promise.all([listStock(), listLocations(), recentMovements()]);
  return (
    <>
      <h1>Movimientos</h1>
      <div className="card">
        {error && <p className="error">{error}</p>}
        {ok && <p style={{ color: "var(--accent)" }}>Movimiento registrado.</p>}
        <form action={addMovement} className="grid">
          <label>Producto<select name="productId" required>{items.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name} ({p.qty})</option>)}</select></label>
          <label>Tipo<select name="type">
            <option value="purchase">Compra (entrada)</option><option value="sale">Venta (salida)</option>
            <option value="return">Devolución (entrada)</option><option value="adjustment">Ajuste (+/−)</option></select></label>
          <label>Cantidad<input name="quantity" type="number" step="1" required /></label>
          <label>Sede<select name="locationId">{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          <label>Referencia<input name="reference" placeholder="Factura / pedido" /></label>
          <label>Nota<input name="note" /></label>
          <button>Registrar</button>
        </form>
        <p style={{ color: "var(--muted)", fontSize: 13, marginBottom: 0 }}>En «Ajuste», usa un número negativo para descontar (ej. −2 por daño).</p>
      </div>
      <div className="card table-wrap"><table>
        <thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th className="num">Cant.</th><th>Sede</th><th>Ref.</th><th>Nota</th></tr></thead>
        <tbody>{history.map((m) => (
          <tr key={m.id}><td>{dateTime(m.createdAt)}</td><td>{m.sku} — {m.product}</td><td><span className="badge">{MOVEMENT_LABEL[m.type]}</span></td>
            <td className={"num " + (m.qtyChange < 0 ? "out" : "")}>{m.qtyChange > 0 ? "+" : ""}{m.qtyChange}</td>
            <td>{m.location}</td><td>{m.reference ?? ""}</td><td>{m.note ?? ""}</td></tr>
        ))}</tbody>
      </table></div>
    </>
  );
}
