import { requireAdmin } from "@/lib/session";
import { count, max } from "drizzle-orm";
import { db } from "@/db";
import { locations, products, stockMovements, suppliers } from "@/db/schema";
import { dateTime, int } from "@/lib/format";
import { PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function DataPage() {
  await requireAdmin();
  const [[p], [m], [s], [l], [last]] = await Promise.all([
    db.select({ n: count() }).from(products), db.select({ n: count() }).from(stockMovements),
    db.select({ n: count() }).from(suppliers), db.select({ n: count() }).from(locations),
    db.select({ at: max(stockMovements.createdAt) }).from(stockMovements),
  ]);
  const exports = [
    ["/api/export/products", "Productos", "Catálogo completo con costos, precios, stock actual y proveedor."],
    ["/api/export/movements", "Movimientos", "Todo el historial: compras, ventas, devoluciones, ajustes y traslados."],
    ["/api/export/reorder", "Por reponer", "Lista de pedido sugerida por proveedor."],
    ["/api/export/template", "Plantilla de importación", "Archivo vacío con las columnas para cargar productos."],
  ];
  return (
    <>
      <PageHead title="Respaldo y datos" sub="Tu información es tuya: descárgala cuando quieras y ábrela en Excel o Google Sheets." />
      <div className="stats">
        <div className="stat"><span>Productos</span><b>{int(p.n)}</b></div><div className="stat"><span>Movimientos</span><b>{int(m.n)}</b></div>
        <div className="stat"><span>Proveedores</span><b>{int(s.n)}</b></div><div className="stat"><span>Bodegas</span><b>{int(l.n)}</b></div>
        <div className="stat"><span>Último movimiento</span><b style={{ fontSize: 16 }}>{last.at ? dateTime(last.at) : "—"}</b></div>
      </div>
      <div className="card flush">
        <div className="card-head"><h2>Descargas (CSV)</h2></div>
        <div className="table-wrap"><table><tbody>{exports.map(([href, name, desc]) => (
          <tr key={href}><td><b>{name}</b><div className="muted small wrap">{desc}</div></td><td style={{ textAlign: "right" }}><a className="btn ghost sm" href={href}>Descargar</a></td></tr>
        ))}</tbody></table></div>
      </div>
      <div className="card">
        <h2>Cómo se protege tu información</h2>
        <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8 }}>
          <li>Los datos viven en una base de datos Postgres (Neon) con copias de seguridad automáticas del proveedor.</li>
          <li>El historial de movimientos <b>nunca se edita ni se borra</b>: cada corrección es un nuevo movimiento.</li>
          <li>Los productos no se eliminan, se desactivan, para conservar su historial.</li>
          <li>Recomendado: descarga productos y movimientos una vez al mes como respaldo propio.</li>
        </ul>
      </div>
    </>
  );
}
