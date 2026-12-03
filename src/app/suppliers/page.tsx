import { requireUser, requireAdmin, seesFinance } from "@/lib/session";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { suppliers } from "@/db/schema";
import { listStock, listSuppliers, stockStatus, suggestOrder } from "@/lib/inventory";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const schema = z.object({ name: z.string().trim().min(1, "El nombre es obligatorio"), phone: z.string().trim().optional(), email: z.string().trim().optional(), notes: z.string().trim().optional() });
const clean = (d: z.infer<typeof schema>) => ({ name: d.name, phone: d.phone || null, email: d.email || null, notes: d.notes || null });

async function saveSupplier(formData: FormData) {
  "use server";
  const me = await requireUser();
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(msg("/suppliers", "error", parsed.error.issues[0]?.message ?? "Revisa los datos"));
  const id = Number(formData.get("id") || 0);
  let failed = false;
  try {
    if (id) await db.update(suppliers).set(clean(parsed.data)).where(eq(suppliers.id, id));
    else await db.insert(suppliers).values(clean(parsed.data));
  } catch { failed = true; }
  if (failed) redirect(msg("/suppliers", "error", "Ya existe un proveedor con ese nombre"));
  redirect(msg("/suppliers", "ok", id ? "Proveedor actualizado" : "Proveedor creado"));
}

async function toggleSupplier(formData: FormData) {
  "use server";
  const me = await requireUser();
  await db.update(suppliers).set({ active: formData.get("activate") === "1" }).where(eq(suppliers.id, Number(formData.get("id"))));
  redirect("/suppliers");
}

export default async function Suppliers({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const [list, stock] = await Promise.all([listSuppliers(true), listStock()]);
  const bySupplier = (id: number) => stock.filter((p) => p.supplierId === id && p.active);

  return (
    <>
      <PageHead title="Proveedores" sub="Quién te surte cada producto y qué necesitas pedirle." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="card">
        <h2>Nuevo proveedor</h2>
        <form action={saveSupplier} className="fields">
          <label>Nombre<input name="name" required /></label><label>Teléfono<input name="phone" inputMode="tel" /></label>
          <label>Correo<input name="email" type="email" /></label><label>Notas<input name="notes" /></label>
          <button>Agregar</button>
        </form>
      </div>

      {list.length === 0 ? <div className="card"><Empty title="Aún no hay proveedores" /></div> : list.map((s) => {
        const items = bySupplier(s.id), toOrder = items.filter((p) => stockStatus(p) !== "ok");
        return (
          <div className="card" key={s.id} style={s.active ? undefined : { opacity: 0.6 }}>
            <div className="card-head" style={{ padding: 0, border: 0 }}>
              <div><h2 style={{ marginBottom: 2 }}>{s.name} {!s.active && <span className="pill">Inactivo</span>}</h2>
                <div className="muted small">{[s.phone, s.email, s.notes].filter(Boolean).join(" · ") || "Sin datos de contacto"} · {items.length} productos</div></div>
              {toOrder.length > 0 && <span className="pill low">{toOrder.length} por pedir</span>}
            </div>
            {toOrder.length > 0 && (
              <div className="table-wrap" style={{ marginTop: 10 }}><table>
                <thead><tr><th>Por pedir</th><th className="num">Stock</th><th className="num">Mínimo</th><th className="num">Sugerido</th></tr></thead>
                <tbody>{toOrder.map((p) => <tr key={p.id}><td>{p.name} <span className="muted small">{p.sku}</span></td><td className="num">{p.qty}</td><td className="num">{p.reorderPoint}</td><td className="num"><b>{suggestOrder(p)}</b></td></tr>)}</tbody>
              </table></div>
            )}
            <details className="edit" style={{ marginTop: 12 }}>
              <summary>Editar</summary>
              <form action={saveSupplier} className="fields">
                <input type="hidden" name="id" value={s.id} />
                <label>Nombre<input name="name" required defaultValue={s.name} /></label><label>Teléfono<input name="phone" defaultValue={s.phone ?? ""} /></label>
                <label>Correo<input name="email" defaultValue={s.email ?? ""} /></label><label>Notas<input name="notes" defaultValue={s.notes ?? ""} /></label>
                <button>Guardar</button>
              </form>
              <form action={toggleSupplier} style={{ marginTop: 10 }}>
                <input type="hidden" name="id" value={s.id} /><input type="hidden" name="activate" value={s.active ? "0" : "1"} />
                <button className={s.active ? "danger sm" : "sm"}>{s.active ? "Desactivar" : "Activar"}</button>
              </form>
            </details>
          </div>
        );
      })}
    </>
  );
}
