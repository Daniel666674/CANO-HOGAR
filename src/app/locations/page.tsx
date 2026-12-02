import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { locations } from "@/db/schema";
import { listLocations, listStock } from "@/lib/inventory";
import { int, money } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function addLocation(formData: FormData) {
  "use server";
  const name = String(formData.get("name") ?? "").trim();
  if (!name) redirect(msg("/locations", "error", "El nombre es obligatorio"));
  let failed = false;
  try { await db.insert(locations).values({ name }); } catch { failed = true; }
  if (failed) redirect(msg("/locations", "error", "Ya existe una sede con ese nombre"));
  redirect(msg("/locations", "ok", "Sede creada. Ya puedes hacer traslados entre sedes."));
}

async function renameLocation(formData: FormData) {
  "use server";
  const name = String(formData.get("name") ?? "").trim();
  if (!name) redirect(msg("/locations", "error", "El nombre es obligatorio"));
  let failed = false;
  try { await db.update(locations).set({ name }).where(eq(locations.id, Number(formData.get("id")))); } catch { failed = true; }
  redirect(failed ? msg("/locations", "error", "Ya existe una sede con ese nombre") : msg("/locations", "ok", "Sede actualizada"));
}

async function deactivateLocation(formData: FormData) {
  "use server";
  const id = Number(formData.get("id"));
  const [active, stock] = await Promise.all([listLocations(), listStock(id)]);
  if (active.length <= 1) redirect(msg("/locations", "error", "Debe quedar al menos una sede activa"));
  if (stock.some((p) => p.qty !== 0)) redirect(msg("/locations", "error", "Esa sede aún tiene stock: trasládalo o ajústalo antes de cerrarla"));
  await db.update(locations).set({ active: false }).where(eq(locations.id, id));
  redirect(msg("/locations", "ok", "Sede desactivada"));
}

export default async function Locations({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const locs = await listLocations();
  const per = await Promise.all(locs.map(async (l) => { const s = (await listStock(l.id)).filter((p) => p.active); return { l, units: s.reduce((a, p) => a + p.qty, 0), value: s.reduce((a, p) => a + p.qty * p.costCents, 0), skus: s.filter((p) => p.qty > 0).length }; }));
  return (
    <>
      <PageHead title="Sedes" sub="Bodegas o tiendas donde guardas inventario. Con dos o más sedes se habilitan los traslados." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="card">
        <h2>Nueva sede</h2>
        <form action={addLocation} className="fields"><label>Nombre<input name="name" required placeholder="Bodega, Tienda centro…" /></label><button>Agregar sede</button></form>
      </div>
      <div className="grid2">
        {per.map(({ l, units, value, skus }) => (
          <div className="card" key={l.id}>
            <h2>{l.name}</h2>
            <dl className="kv"><dt>Productos con stock</dt><dd>{skus}</dd><dt>Unidades</dt><dd>{int(units)}</dd><dt>Valor a costo</dt><dd>{money(value)}</dd></dl>
            <details className="edit" style={{ marginTop: 12 }}>
              <summary>Editar</summary>
              <form action={renameLocation} className="fields"><input type="hidden" name="id" value={l.id} /><label>Nombre<input name="name" defaultValue={l.name} required /></label><button>Guardar</button></form>
              <form action={deactivateLocation} style={{ marginTop: 10 }}><input type="hidden" name="id" value={l.id} /><button className="danger sm">Desactivar sede</button></form>
            </details>
          </div>
        ))}
      </div>
    </>
  );
}
