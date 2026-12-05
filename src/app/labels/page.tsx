import { listStock } from "@/lib/inventory";
import { barcodeSvg } from "@/lib/barcode";
import { money } from "@/lib/format";
import { currentUser, seesFinance, requireWarehouse } from "@/lib/session";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";
import { assignMissingBarcodes, missingBarcodeCount } from "@/lib/internal-barcode";
import { activePacks, packLabel } from "@/lib/codes";
import { decodeItems, encodeItems, MAX_LABELS, type LabelItem } from "@/lib/labels";
import { allowsDecimals, unitShort } from "@/lib/units";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { LabelPrefs } from "@/components/LabelPrefs";
import { LabelQueue } from "@/components/LabelQueue";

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
  await requireWarehouse();
  const n = await assignMissingBarcodes();
  redirect(msg("/labels", "ok", n ? `Se crearon ${n} códigos internos. Ya puedes agregarlos a la lista e imprimir.` : "Todos los productos ya tienen código."));
}

export const dynamic = "force-dynamic";

interface Printed { name: string; code: string; pack: string | null; priceCents: number }

export default async function Labels({ searchParams }: { searchParams: SP }) {
  await requireWarehouse();
  const sp = await searchParams;
  const fin = seesFinance(await currentUser());
  const [missing, stock, packs] = await Promise.all([missingBarcodeCount(), listStock(), activePacks()]);
  const all = stock.filter((p) => p.active);
  const byId = new Map(all.map((p) => [p.id, p]));
  const packById = new Map(packs.map((k) => [k.id, k]));

  // The list: ?items=p12x24,k3x2. Older links (?id=1&id=2&copies=3) still work.
  let items: LabelItem[] = decodeItems(one(sp.items));
  if (!items.length && sp.id) {
    const copies = Math.min(Math.max(Number(one(sp.copies) ?? 1) || 1, 1), 50);
    items = [sp.id].flat().filter(Boolean).map((v) => ({ kind: "p" as const, id: Number(v), n: copies })).filter((i) => Number.isInteger(i.id));
  }
  items = items.filter((i) => (i.kind === "p" ? byId.has(i.id) : packById.has(i.id)));

  const showPrice = fin && one(sp.price) !== "0";
  const labels: Printed[] = [];
  for (const i of items) {
    const p = i.kind === "p" ? byId.get(i.id)! : byId.get(packById.get(i.id)!.productId);
    if (!p) continue;
    const k = i.kind === "k" ? packById.get(i.id)! : null;
    const one_: Printed = k
      ? { name: p.name, code: k.barcode, pack: packLabel(k, p.unit), priceCents: Math.round(p.priceCents * k.qty) }
      : { name: p.name, code: p.barcode ?? p.sku, pack: null, priceCents: p.priceCents };
    for (let n = 0; n < i.n && labels.length < MAX_LABELS; n++) labels.push(one_);
  }

  // Format: a sticker size for the roll printer (remembered per device) or a letter sheet for a normal printer.
  const custom = parseSize(`${one(sp.w) ?? ""}x${one(sp.h) ?? ""}`);
  const chosen = one(sp.size) ?? (await cookies()).get("cano_label")?.value ?? "50x25";
  const sheet = chosen === "sheet" && !custom;
  const size = custom ?? parseSize(chosen) ?? { w: 50, h: 25 };
  const sizeKey = sheet ? "sheet" : `${size.w}x${size.h}`;
  const svgs = new Map<string, string>();
  const svgFor = (code: string) => {
    if (!svgs.has(code)) svgs.set(code, sheet ? barcodeSvg(code) : barcodeSvg(code).replace("<svg ", '<svg preserveAspectRatio="none" '));
    return svgs.get(code)!;
  };

  const qProducts = all.map((p) => ({ id: p.id, name: p.name, sku: p.sku, code: p.barcode ?? p.sku, category: p.category ?? "", qty: p.qty, whole: !allowsDecimals(p.unit), unit: unitShort(p.unit) }));
  const qPacks = packs.filter((k) => byId.has(k.productId)).map((k) => ({ id: k.id, productId: k.productId, label: packLabel(k, byId.get(k.productId)!.unit), code: k.barcode, qty: k.qty }));

  return (
    <>
      <div className="no-print">
        <PageHead title="Etiquetas" sub="Arma la lista de etiquetas: busca, filtra o escanea. Las cajas, bultos y rollos tienen su propia etiqueta.">
          {labels.length > 0 && <PrintButton label={`Imprimir ${labels.length} ${labels.length === 1 ? "etiqueta" : "etiquetas"}`} />}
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
        <LabelQueue products={qProducts} packs={qPacks} initial={items} rendered={labels.length ? encodeItems(items) : ""}>
          <div className="filters" style={{ margin: "12px 0" }}>
            <label>Formato<select name="size" defaultValue={sizeKey}>
              {SIZES.map((z) => <option key={z} value={z}>Rollo {z.replace("x", " × ")} mm</option>)}
              {!sheet && !SIZES.includes(sizeKey) && <option value={sizeKey}>Rollo {size.w} × {size.h} mm</option>}
              <option value="sheet">Hoja carta (impresora normal)</option>
            </select></label>
            <label>Otro tamaño (mm)<span style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <input type="number" name="w" min="20" max="110" placeholder="Ancho" defaultValue={custom?.w} style={{ minWidth: 0 }} />×
              <input type="number" name="h" min="15" max="200" placeholder="Alto" defaultValue={custom?.h} style={{ minWidth: 0 }} />
            </span></label>
            {fin && <label>Mostrar precio<select name="price" defaultValue={showPrice ? "1" : "0"}><option value="1">Sí</option><option value="0">No</option></select></label>}
          </div>
        </LabelQueue>
        {labels.length > 0 && !sheet && (
          <p className="muted small" style={{ margin: "16px 0 10px" }}>
            Al imprimir elige la impresora de etiquetas, tamaño de papel {size.w} × {size.h} mm, márgenes «Ninguno» y escala 100 %. Sale una etiqueta por adhesivo.
          </p>
        )}
      </div>
      <LabelPrefs value={sizeKey} />
      {!sheet && <style>{`@media print { @page { size: ${size.w}mm ${size.h}mm; margin: 0; } }`}</style>}
      <div className={sheet ? "labels" : "labels roll"} style={sheet ? undefined : ({ "--lw": `${size.w}mm`, "--lh": `${size.h}mm` } as React.CSSProperties)}>
        {labels.map((l, i) => (
          <div className={"label" + (l.pack ? " pack" : "")} key={i}>
            <div className="label-name">{l.name}</div>
            {l.pack && <div className="label-pack">{l.pack.toUpperCase()}</div>}
            <div className="label-bars" dangerouslySetInnerHTML={{ __html: svgFor(l.code) }} />
            <div className="label-meta"><span className="label-code">{l.code}</span>{showPrice && l.priceCents > 0 && <b>{money(l.priceCents)}</b>}</div>
          </div>
        ))}
      </div>
    </>
  );
}
