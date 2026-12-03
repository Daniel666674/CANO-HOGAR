import Link from "next/link";
import { PageHead } from "@/components/ui";

const FAQ: [string, string][] = [
  ["¿Por qué no puedo editar el stock directamente?", "Porque cada cambio debe dejar rastro. El stock es la suma de todos los movimientos; si algo está mal, registra un ajuste con una nota y queda claro quién, cuándo y por qué."],
  ["Vendí algo y no lo registré. ¿Qué hago?", "Regístralo ahora en Ventas (o en el Escáner). La fecha será la de hoy; pon la referencia del pedido en la nota para recordar el día real."],
  ["El sistema dice «Stock insuficiente» pero tengo el producto en la estantería.", "El sistema cree que no hay. Haz un Conteo físico de ese producto: el ajuste corrige la diferencia y deja el historial."],
  ["¿Cómo cargo todo mi catálogo de una vez?", "Productos → Importar CSV. Descarga la plantilla, llénala en Excel y súbela. Si incluyes la columna stock, se registra como compra inicial."],
  ["¿Qué pasa si cambio el precio de un producto?", "Las ventas anteriores conservan el precio con el que se hicieron, así tus reportes de margen siguen siendo correctos."],
  ["¿Puedo borrar un producto?", "No se borra, se desactiva (en su ficha). Así no pierdes el historial y puedes reactivarlo cuando quieras."],
  ["¿Cuándo uso Traslados?", "Cuando tengas dos o más bodegas. Sale de una y entra en la otra en un solo paso; nunca queda mercancía «en el aire»."],
  ["¿Cómo conecto el lector de códigos de barras?", "Un lector USB funciona como un teclado: abre la pestaña Escáner, haz clic en el campo y escanea. Guarda el código de barras en cada producto (o usa el SKU)."],
];

export default function Help() {
  return (
    <>
      <PageHead title="Ayuda" sub="Guía rápida para usar el inventario de Cano Hogar." />
      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Cómo funciona</h2>
          <p style={{ marginTop: 0 }}>El inventario se basa en un <b>libro de movimientos</b>: cada compra, venta, devolución, ajuste o traslado es un registro que nunca se modifica. El stock de hoy es la suma de todos esos registros.</p>
          <dl className="kv">
            <dt><span className="pill in">Compra</span></dt><dd>Entra mercancía (suma)</dd>
            <dt><span className="pill out">Venta</span></dt><dd>Sale mercancía (resta)</dd>
            <dt><span className="pill in">Devolución</span></dt><dd>El cliente devuelve (suma)</dd>
            <dt><span className="pill adj">Ajuste</span></dt><dd>Corrección, daño o pérdida (±)</dd>
            <dt><span className="pill adj">Traslado</span></dt><dd>Pasa de una bodega a otra</dd>
          </dl>
        </div>
        <div className="card">
          <h2>Tu día a día</h2>
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8 }}>
            <li>Al recibir mercancía → <Link href="/purchases">Compras</Link>.</li>
            <li>Al vender → <Link href="/scan">Escáner</Link> o <Link href="/sales">Ventas</Link>.</li>
            <li>Cada semana → revisa <Link href="/reorder">Por reponer</Link> y haz el pedido.</li>
            <li>Cada mes → <Link href="/count">Conteo físico</Link> de una categoría y <Link href="/reports">Reportes</Link>.</li>
            <li>De vez en cuando → <Link href="/abc">Análisis ABC</Link> y <Link href="/pricing">Precios</Link>.</li>
          </ol>
        </div>
      </div>
      <div className="card flush">
        <div className="card-head"><h2>Preguntas frecuentes</h2></div>
        {FAQ.map(([q, a]) => (
          <details key={q} style={{ borderBottom: "1px solid var(--line)", padding: "0 18px" }}>
            <summary style={{ cursor: "pointer", padding: "13px 0", fontWeight: 600 }}>{q}</summary>
            <p style={{ margin: "0 0 14px" }} className="muted">{a}</p>
          </details>
        ))}
      </div>
    </>
  );
}
