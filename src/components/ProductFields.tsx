import type { StockRow } from "@/lib/inventory";
import type { Supplier } from "@/db/schema";
import { UNITS } from "@/lib/units";

/** Shared fields for creating and editing a product. Prices are typed in pesos. */
export function ProductFields({ p, suppliers, finance = false }: { p?: StockRow; suppliers: Supplier[]; finance?: boolean }) {
  const known = UNITS.some((u) => u.code === p?.unit);
  return (
    <>
      <label>SKU<input name="sku" required defaultValue={p?.sku} /></label>
      <label>Nombre<input name="name" required defaultValue={p?.name} /></label>
      <label>Categoría<input name="category" defaultValue={p?.category ?? ""} list="cats" placeholder="Telas, Cobijas, Alfombras…" /></label>
      <label>Unidad de medida
        <select name="unit" defaultValue={p?.unit ?? "und"}>
          {UNITS.map((u) => <option key={u.code} value={u.code}>{u.label}{u.decimals ? " (acepta decimales)" : ""}</option>)}
          {p && !known && <option value={p.unit}>{p.unit}</option>}
        </select>
      </label>
      <label>Metros por rollo<input name="metersPerRoll" type="number" min="0" step="any" defaultValue={p?.metersPerRoll ?? ""} placeholder="Solo si la unidad es Rollo. Ej. 100" inputMode="decimal" /></label>
      {finance && <label>Costo (COP)<input name="cost" type="number" min="0" step="any" required defaultValue={p ? p.costCents / 100 : 0} /></label>}
      {finance && <label>Precio de venta (COP)<input name="price" type="number" min="0" step="any" required defaultValue={p ? p.priceCents / 100 : 0} /></label>}
      <label>Stock mínimo (alerta)<input name="reorderPoint" type="number" min="0" step="any" required defaultValue={p?.reorderPoint ?? 0} /></label>
      <label>Peso por {p ? "unidad" : "unidad"} (kg)<input name="weightKg" type="number" min="0" step="any" defaultValue={p?.weightKg ?? ""} placeholder="Opcional" inputMode="decimal" /></label>
      <label>Volumen por unidad (m³)<input name="volumeM3" type="number" min="0" step="any" defaultValue={p?.volumeM3 ?? ""} placeholder="Ej. 0,05" inputMode="decimal" /></label>
      <label>Código de barras<input name="barcode" defaultValue={p?.barcode ?? ""} inputMode="numeric" placeholder="Vacío = se crea uno interno" /></label>
      <label>Proveedor
        <select name="supplierId" defaultValue={p?.supplierId ?? ""}>
          <option value="">— Sin proveedor —</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
    </>
  );
}
