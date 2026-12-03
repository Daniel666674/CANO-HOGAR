import { listStock } from "@/lib/inventory";
import { barcodeSvg } from "@/lib/barcode";
import { money } from "@/lib/format";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";
import { assignMissingBarcodes, missingBarcodeCount } from "@/lib/internal-barcode";
import { redirect } from "next/navigation";

async function assignCodes() {
  "use server";
  await requireUser();
  const n = await assignMissingBarcodes();
  redirect(msg("/labels?all=1", "ok", n ? `Se crearon ${n} códigos internos. Ya están marcados abajo: genera la vista previa e imprime.` : "Todos los productos ya tienen código."));
}

export const dynamic = "force-dynamic";

export default async function Labels({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const ids = new Set([sp.id].flat().filter(Boolean).map(Number));
  const markAll = one(sp.all) === "1";
  const missing = await missingBarcodeCount();
  const copies = Math.min(Math.max(Number(one(sp.copies) ?? 1) || 1, 1), 50);
  const fin = seesFinance(await currentUser());
  const showPrice = fin && one(sp.price) !== "0";
  const all = (await listStock()).filter((p) => p.active);
  const picked = all.filter((p) => ids.has(p.id));
  const labels = picked.flatMap((p) => Array.from({ length: copies }, () => p));

  return (
    <>
      <div className="no-print">
        <PageHead title="Etiquetas" sub="Imprime etiquetas con el código de barras de cada producto: el de fábrica o el interno que crea el sistema.">
          {labels.length > 0 && <PrintButton label={`Imprimir ${labels.length} etiquetas`} />}
        </PageHead>
        <Flash ok={one(sp.ok)} error={one(sp.error)} />
        {missing > 0 && (
          <form action={assignCodes} className="card" style={{ marginBottom: 16, display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <b>{missing === 1 ? "1 producto no tiene" : `${missing} productos no tienen`} código de barras.</b>
              <div className="muted small">Se le crea a cada uno un código interno (empieza por 29) para escanearlo e imprimir su etiqueta. Los códigos de fábrica no se tocan.</div>
            </div>
            <button>Crear códigos internos</button>
          </form>
        )}
        <form action="/labels" className="card" key={markAll ? "all" : "some"}>
          <div className="filters" style={{ marginBottom: 12 }}>
            <label>Copias por producto<input type="number" name="copies" min="1" max="50" defaultValue={copies} /></label>
            {fin && <label>Mostrar precio<select name="price" defaultValue={showPrice ? "1" : "0"}><option value="1">Sí</option><option value="0">No</option></select></label>}
            <button>Generar vista previa</button>
            <a className="small" href={markAll ? "/labels" : "/labels?all=1"} style={{ alignSelf: "center" }}>{markAll ? "Desmarcar todos" : "Marcar todos"}</a>
          </div>
          {all.length === 0 ? <Empty title="No hay productos" /> : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: 6, maxHeight: 280, overflow: "auto" }}>
              {all.map((p) => (
                <label key={p.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, color: "var(--ink)" }}>
                  <input type="checkbox" name="id" value={p.id} defaultChecked={markAll || ids.has(p.id)} style={{ width: 18, minHeight: 18 }} />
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
            <div className="label-meta"><span>{p.barcode ?? p.sku}</span>{showPrice && p.priceCents > 0 && <b>{money(p.priceCents)}</b>}</div>
          </div>
        ))}
      </div>
    </>
  );
}
