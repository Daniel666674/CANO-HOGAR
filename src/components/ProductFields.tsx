import type { StockRow } from "@/lib/inventory";
import type { Supplier } from "@/db/schema";

/** Shared fields for creating and editing a product. Prices are typed in pesos. */
export function ProductFields({ p, suppliers }: { p?: StockRow; suppliers: Supplier[] }) {
  return (
    <>
      <label>SKU<input name="sku" required defaultValue={p?.sku} /></label>
      <label>Nombre<input name="name" required defaultValue={p?.name} /></label>
      <label>Categoría<input name="category" defaultValue={p?.category ?? ""} list="cats" placeholder="Cocina, Dormitorio…" /></label>
      <label>Unidad<input name="unit" required defaultValue={p?.unit ?? "und"} /></label>
      <label>Costo (COP)<input name="cost" type="number" min="0" step="any" required defaultValue={p ? p.costCents / 100 : 0} /></label>
      <label>Precio de venta (COP)<input name="price" type="number" min="0" step="any" required defaultValue={p ? p.priceCents / 100 : 0} /></label>
      <label>Stock mínimo (alerta)<input name="reorderPoint" type="number" min="0" step="1" required defaultValue={p?.reorderPoint ?? 0} /></label>
      <label>Código de barras<input name="barcode" defaultValue={p?.barcode ?? ""} inputMode="numeric" placeholder="Opcional" /></label>
      <label>Proveedor
        <select name="supplierId" defaultValue={p?.supplierId ?? ""}>
          <option value="">— Sin proveedor —</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
    </>
  );
}
