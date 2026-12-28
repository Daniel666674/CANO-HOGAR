import { addMovement } from "@/lib/movement-action";
import type { Location } from "@/db/schema";
import type { StockRow } from "@/lib/inventory";
import { fmtQty } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { ADJUST_REASONS } from "@/lib/reasons";

const KINDS: [string, string][] = [
  ["purchase", "Compra (entra al inventario)"], ["return", "Devolución de cliente (entra)"],
  ["adjust_add", "Ajuste: sumar"], ["adjust_sub", "Ajuste: restar (daño, pérdida)"], ["transfer", "Traslado entre bodegas"],
];

export function MovementForm({ products, locations, toLocations = locations, back, productId, defaultKind = "purchase", kinds, finance = false }: {
  products?: StockRow[]; locations: Location[]; toLocations?: Location[]; back: string; productId?: number; defaultKind?: string; kinds?: string[]; finance?: boolean;
}) {
  const multi = toLocations.length > 1;
  const options = KINDS.filter(([k]) => (kinds ? kinds.includes(k) : k !== "transfer" || multi));
  return (
    <form action={addMovement} className="fields">
      <input type="hidden" name="back" value={back} />
      {productId ? <input type="hidden" name="productId" value={productId} /> : (
        <>
          <label>Escanear o escribir código<input name="code" placeholder="SKU o código de barras…" autoComplete="off" autoFocus /></label>
          <label>…o elegir producto
            <select name="productId" defaultValue="">
              <option value="">— Elegir —</option>
              {products?.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku} ({fmtQty(p.qty)} {unitShort(p.unit)})</option>)}
            </select>
          </label>
        </>
      )}
      <label>Tipo
        <select name="kind" defaultValue={defaultKind}>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </label>
      {options.some(([k]) => k.startsWith("adjust")) && (
        <label>Motivo{options.every(([k]) => k.startsWith("adjust")) ? "" : " (solo ajustes)"}
          <select name="reason" defaultValue="">
            <option value="">— Elegir —</option>
            {([["out", "Para restar"], ["in", "Para sumar"], ["both", "Sumar o restar"]] as const).map(([dir, label]) => (
              <optgroup key={dir} label={label}>{Object.entries(ADJUST_REASONS).filter(([, v]) => v.dir === dir).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</optgroup>
            ))}
          </select>
        </label>
      )}
      <label>Cantidad (unidades, rollos o metros)<input name="quantity" inputMode="decimal" placeholder="Ej. 3 o 12,5" /></label>
      <label>…o bultos (se multiplican por las unidades del bulto)<input name="bultos" inputMode="numeric" placeholder="Ej. 4 · puedes sumar sueltas arriba" /></label>
      {options.some(([k]) => k === "purchase") && <label>Metros totales (compras de telas con metraje promedio)<input name="meters" inputMode="decimal" placeholder="Opcional · Ej. 15000" /></label>}
      <label>{multi ? "Bodega (origen)" : "Bodega"}<select name="locationId">{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      {multi && <label>Bodega destino (traslados)<select name="toLocationId" defaultValue=""><option value="">—</option>{toLocations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
      {finance && <label>Costo unitario (compras)<input name="cost" type="number" min="0" step="any" placeholder="Opcional" /></label>}
      {finance && <label>Precio unitario (ventas)<input name="price" type="number" min="0" step="any" placeholder="Por defecto el del producto" /></label>}
      <label>Referencia<input name="reference" placeholder="Factura, remisión o contenedor" /></label>
      <label>Nota<input name="note" /></label>
      <button>Registrar</button>
    </form>
  );
}
