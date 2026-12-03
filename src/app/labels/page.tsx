import { listStock } from "@/lib/inventory";
import { barcodeSvg } from "@/lib/barcode";
import { money } from "@/lib/format";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";
import { assignMissingBarcodes, missingBarcodeCount } from "@/lib/internal-barcode";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { LabelPrefs } from "@/components/LabelPrefs";

// Sticker sizes (width x height in mm) for roll label printers such as the 4BARCODE 4B-2054TG.
const SIZES = ["50x25", "40x25", "50x30", "60x40", "76x51", "100x50", "100x75", "100x150"];
const parseSize = (v?: string) => {
  const m = /^(\d{2,3})x(\d{2,3})$/.exec(v ?? "");
  if (!m) return null;
  const w = Number(m[1]), h = Number(m[2]);
  return w >= 20 && w <= 110 && h >= 15 && h <= 200 ? { w, h } : null;
};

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
  // Format: a sticker size for the roll printer (remembered per device) or a letter sheet for a normal printer.
  const custom = parseSize(`${one(sp.w) ?? ""}x${one(sp.h) ?? ""}`);
  const chosen = one(sp.size) ?? (await cookies()).get("cano_label")?.value ?? "50x25";
  const sheet = chosen === "sheet" && !custom;
  const size = custom ?? parseSize(chosen) ?? { w: 50, h: 25 };
  const sizeKey = sheet ? "sheet" : `${size.w}x${size.h}`;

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
            <label>Formato<select name="size" defaultValue={sizeKey}>
              {SIZES.map((z) => <option key={z} value={z}>Rollo {z.replace("x", " × ")} mm</option>)}
              {!sheet && !SIZES.includes(sizeKey) && <option value={sizeKey}>Rollo {size.w} × {size.h} mm</option>}
              <option value="sheet">Hoja carta (impresora normal)</option>
            </select></label>
            <label>Otro tamaño (mm)<span style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <input type="number" name="w" min="20" max="110" placeholder="Ancho" defaultValue={custom?.w} style={{ minWidth: 0 }} />×
              <input type="number" name="h" min="15" max="200" placeholder="Alto" defaultValue={custom?.h} style={{ minWidth: 0 }} />
            </span></label>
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
      {labels.length > 0 && !sheet && (
        <p className="no-print muted small" style={{ margin: "0 0 10px" }}>
          Al imprimir elige la impresora de etiquetas, tamaño de papel {size.w} × {size.h} mm, márgenes «Ninguno» y escala 100 %. Sale una etiqueta por adhesivo.
        </p>
      )}
      <LabelPrefs value={sizeKey} />
      {!sheet && <style>{`@media print { @page { size: ${size.w}mm ${size.h}mm; margin: 0; } }`}</style>}
      <div className={sheet ? "labels" : "labels roll"} style={sheet ? undefined : ({ "--lw": `${size.w}mm`, "--lh": `${size.h}mm` } as React.CSSProperties)}>
        {labels.map((p, i) => (
          <div className="label" key={i}>
            <div className="label-name">{p.name}</div>
            <div className="label-bars" dangerouslySetInnerHTML={{ __html: sheet ? barcodeSvg(p.barcode ?? p.sku) : barcodeSvg(p.barcode ?? p.sku).replace("<svg ", '<svg preserveAspectRatio="none" ') }} />
            <div className="label-meta"><span>{p.barcode ?? p.sku}</span>{showPrice && p.priceCents > 0 && <b>{money(p.priceCents)}</b>}</div>
          </div>
        ))}
      </div>
    </>
  );
}
