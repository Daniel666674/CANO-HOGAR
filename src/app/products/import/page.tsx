import { requireUser, requireAdmin, seesFinance } from "@/lib/session";
import { redirect } from "next/navigation";
import { defaultLocationId, importProducts } from "@/lib/inventory";
import { parseCsv } from "@/lib/csv";
import { one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";

async function runImport(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const file = formData.get("file");
  const pasted = String(formData.get("text") ?? "");
  const text = file instanceof File && file.size > 0 ? await file.text() : pasted;
  if (!text.trim()) redirect("/products/import?error=" + encodeURIComponent("Sube un archivo o pega el contenido."));
  const r = await importProducts(parseCsv(text), await defaultLocationId(), me.id);
  const q = new URLSearchParams({ created: String(r.created), skipped: r.skipped.slice(0, 10).join(" | "), errors: r.errors.slice(0, 10).join(" | "), ns: String(r.skipped.length), ne: String(r.errors.length) });
  redirect(`/products/import?${q}`);
}

export default async function ImportPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const done = one(sp.created) !== undefined;
  return (
    <>
      <PageHead title="Importar productos" sub="Carga tu catálogo desde Excel o Google Sheets (guardado como CSV)." />
      <Flash error={one(sp.error)} />
      {done && (
        <div className="card">
          <div className="flash ok"><b>{one(sp.created)}</b> productos creados · {one(sp.ns)} omitidos · {one(sp.ne)} con error</div>
          {one(sp.skipped) && <p className="small"><b>Omitidos:</b> {one(sp.skipped)}</p>}
          {one(sp.errors) && <p className="small"><b>Errores:</b> {one(sp.errors)}</p>}
        </div>
      )}
      <div className="card">
        <h2>1. Descarga la plantilla</h2>
        <p className="muted">Columnas: <code>sku, nombre, categoria, presentacion, unidad, costo, precio, stock_minimo, codigo_de_barras, stock, bultos, unidades_por_bulto, metros_por_rollo, metros_totales, proveedor</code>. Solo <b>sku</b> y <b>nombre</b> son obligatorias. Los SKU que ya existen se omiten.</p>
        <ul className="muted small">
          <li><b>presentacion</b>: <code>rollo</code>, <code>bulto</code> o <code>unidad</code>.</li>
          <li><b>Bultos</b>: escribe <code>bultos</code> y <code>unidades_por_bulto</code>; en <code>stock</code> van las unidades sueltas. Ej. 4 bultos × 30 + 2 = 122 unidades, y el bulto queda con su propio código.</li>
          <li><b>Rollos que miden igual</b>: <code>stock</code> = rollos y <code>metros_por_rollo</code>.</li>
          <li><b>Rollos que varían</b>: <code>stock</code> = rollos y <code>metros_totales</code>; la app saca el promedio por rollo.</li>
          <li>Costo y precio van por unidad base: por rollo en telas y por unidad en bultos.</li>
        </ul>
        <a className="btn ghost" href="/api/export/template">Descargar plantilla</a>
      </div>
      <div className="card">
        <h2>2. Sube el archivo</h2>
        <form action={runImport} className="fields" style={{ gridTemplateColumns: "1fr" }}>
          <label>Archivo CSV<input type="file" name="file" accept=".csv,text/csv,text/plain" /></label>
          <label>…o pega el contenido<textarea name="text" placeholder="sku;nombre;categoria;costo;precio;stock&#10;ALM-010;Almohada premium;Dormitorio;25.000;49.900;12" /></label>
          <div><button>Importar</button></div>
        </form>
      </div>
    </>
  );
}
