import Link from "next/link";
import { requireAdmin } from "@/lib/session";
import { listLocations, listStock, listSuppliers } from "@/lib/inventory";
import { fmtQty, todayISO } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { one, numParam, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { createPo } from "../actions";

export const dynamic = "force-dynamic";

const ROWS = 8;

export default async function NewPurchaseOrder({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const [sups, locs, stock] = await Promise.all([listSuppliers(), listLocations(), listStock()]);
  const prods = stock.filter((p) => p.active);
  const first = numParam(sp.product);
  const supplier = numParam(sp.supplier) ?? (first ? prods.find((p) => p.id === first)?.supplierId ?? undefined : undefined);
  const inDays = (n: number) => new Date(Date.parse(todayISO() + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

  return (
    <>
      <PageHead title="Nueva orden de compra" sub="Para proveedores nacionales. Para importaciones crea un contenedor.">
        <Link className="btn ghost" href="/purchase-orders">← Órdenes</Link>
      </PageHead>
      <Flash error={one(sp.error)} />
      <form action={createPo}>
        <div className="card">
          <div className="fields">
            <label>Proveedor<select name="supplierId" required defaultValue={supplier ?? ""}><option value="">— Elegir —</option>{sups.map((s) => <option key={s.id} value={s.id}>{s.name}{s.country ? ` · ${s.country}` : ""}</option>)}</select></label>
            <label>Entregar en<select name="locationId">{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
            <label>Entrega esperada<input type="date" name="expectedOn" defaultValue={inDays(15)} /></label>
            <label>Cotización / ref. del proveedor<input name="supplierRef" placeholder="Opcional" /></label>
            <label className="wide">Notas<input name="notes" placeholder="Opcional" /></label>
          </div>
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Productos</h2><span className="muted small">Deja el costo vacío para usar el costo actual del producto.</span></div>
          <div className="table-wrap"><table className="lines-table">
            <thead><tr><th>Producto</th><th className="num">Cantidad</th><th className="num">Costo unitario (pesos)</th></tr></thead>
            <tbody>{Array.from({ length: ROWS }, (_, i) => (
              <tr key={i}>
                <td><select name={`p_${i}`} defaultValue={i === 0 && first ? first : ""} aria-label={`Producto ${i + 1}`}><option value="">—</option>{prods.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku} ({fmtQty(p.qty)} {unitShort(p.unit)})</option>)}</select></td>
                <td className="num"><input name={`q_${i}`} type="number" min="0" step="any" style={{ width: 110 }} aria-label={`Cantidad ${i + 1}`} /></td>
                <td className="num"><input name={`c_${i}`} inputMode="decimal" placeholder="Actual" style={{ width: 130 }} aria-label={`Costo ${i + 1}`} /></td>
              </tr>
            ))}</tbody>
          </table></div>
          <div style={{ padding: "12px 18px" }}><button>Crear orden de compra</button></div>
        </div>
      </form>
    </>
  );
}
