import { listStock } from "@/lib/inventory";
import { barcodeSvg } from "@/lib/barcode";
import { money } from "@/lib/format";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { one, type SP } from "@/lib/params";
import { Empty, PageHead } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";

export const dynamic = "force-dynamic";

export default async function Labels({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const ids = new Set([sp.id].flat().filter(Boolean).map(Number));
  const copies = Math.min(Math.max(Number(one(sp.copies) ?? 1) || 1, 1), 50);
  const fin = seesFinance(await currentUser());
  const showPrice = fin && one(sp.price) !== "0";
  const all = (await listStock()).filter((p) => p.active);
  const picked = all.filter((p) => ids.has(p.id));
  const labels = picked.flatMap((p) => Array.from({ length: copies }, () => p));

  return (
    <>
      <div className="no-print">
        <PageHead title="Etiquetas" sub="Imprime etiquetas con código de barras. Usa el código de barras del producto o, si no tiene, su SKU.">
          {labels.length > 0 && <PrintButton label={`Imprimir ${labels.length} etiquetas`} />}
        </PageHead>
        <form action="/labels" className="card">
          <div className="filters" style={{ marginBottom: 12 }}>
            <label>Copias por producto<input type="number" name="copies" min="1" max="50" defaultValue={copies} /></label>
            {fin && <label>Mostrar precio<select name="price" defaultValue={showPrice ? "1" : "0"}><option value="1">Sí</option><option value="0">No</option></select></label>}
            <button>Generar vista previa</button>
          </div>
          {all.length === 0 ? <Empty title="No hay productos" /> : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: 6, maxHeight: 280, overflow: "auto" }}>
              {all.map((p) => (
                <label key={p.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, color: "var(--ink)" }}>
                  <input type="checkbox" name="id" value={p.id} defaultChecked={ids.has(p.id)} style={{ width: 18, minHeight: 18 }} />
                  <span>{p.name} <span className="muted small">{p.barcode ?? p.sku}</span></span>
                </label>
              ))}
            </div>
          )}
        </form>
      </div>
      <div className="labels">
        {labels.map((p, i) => (
          <div className="label" key={i}>
            <div className="label-name">{p.name}</div>
            <div className="label-bars" dangerouslySetInnerHTML={{ __html: barcodeSvg(p.barcode ?? p.sku) }} />
            <div className="label-meta"><span>{p.barcode ?? p.sku}</span>{showPrice && <b>{money(p.priceCents)}</b>}</div>
          </div>
        ))}
      </div>
    </>
  );
}
