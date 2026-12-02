import { addMovement } from "@/lib/movement-action";
import type { Location } from "@/db/schema";
import type { StockRow } from "@/lib/inventory";

const KINDS: [string, string][] = [
  ["sale", "Venta (sale del inventario)"], ["purchase", "Compra (entra al inventario)"], ["return", "Devolución de cliente (entra)"],
  ["adjust_add", "Ajuste: sumar"], ["adjust_sub", "Ajuste: restar (daño, pérdida)"], ["transfer", "Traslado entre sedes"],
];

export function MovementForm({ products, locations, back, productId, defaultKind = "sale", kinds }: {
  products?: StockRow[]; locations: Location[]; back: string; productId?: number; defaultKind?: string; kinds?: string[];
}) {
  const multi = locations.length > 1;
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
              {products?.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku} ({p.qty})</option>)}
            </select>
          </label>
        </>
      )}
      <label>Tipo
        <select name="kind" defaultValue={defaultKind}>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </label>
      <label>Cantidad<input name="quantity" type="number" min="1" step="1" required inputMode="numeric" /></label>
      <label>{multi ? "Sede (origen)" : "Sede"}<select name="locationId">{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      {multi && <label>Sede destino (traslados)<select name="toLocationId" defaultValue=""><option value="">—</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
      <label>Costo unitario (compras)<input name="cost" type="number" min="0" step="any" placeholder="Opcional" /></label>
      <label>Precio unitario (ventas)<input name="price" type="number" min="0" step="any" placeholder="Por defecto el del producto" /></label>
      <label>Referencia<input name="reference" placeholder="Factura / pedido" /></label>
      <label>Nota<input name="note" /></label>
      <button>Registrar</button>
    </form>
  );
}
