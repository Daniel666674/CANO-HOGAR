import Link from "next/link";
import { PageHead } from "@/components/ui";

const FAQ: [string, string][] = [
  ["¿Por qué no puedo editar el stock directamente?", "Porque cada cambio debe dejar rastro. El stock es la suma de todos los movimientos; si algo está mal, registra un ajuste con una nota y queda claro quién, cuándo y por qué."],
  ["¿Cuál es la diferencia entre un pedido y un despacho?", "El pedido aparta la mercancía (no sale todavía). Al despacharlo sale de la bodega, se numera la remisión y empieza a correr el plazo de pago del cliente."],
  ["Un cliente pagó. ¿Dónde lo registro?", "En Pagos (o desde la ficha del cliente). El pago se aplica solo a las remisiones más antiguas; si sobra, queda como saldo a favor y se usa en el próximo despacho."],
  ["La remisión salió mal o devolvieron todo.", "En el pedido despachado usa «Anular despacho» (solo administrador). La mercancía vuelve a la bodega y los pagos aplicados quedan como saldo a favor."],
  ["¿El sistema genera facturas electrónicas?", "No. Genera remisiones internas. Si facturas por fuera, escribe el número de la factura electrónica en el pedido para tenerlo a mano."],
  ["Me equivoqué al registrar un movimiento (cantidad, producto o bodega).", "Un administrador abre el movimiento (toca la fecha en Movimientos) y pulsa «Anular» con el motivo: se registra el movimiento contrario y los dos quedan en el historial. Luego se registra el correcto. Las ventas se corrigen desde el pedido, y lo que viene de un contenedor o un conteo, con un ajuste."],
  ["¿Por qué mi ajuste quedó «esperando aprobación»?", "Todo ajuste lleva motivo (daño, pérdida, muestra, uso interno…). Si bodega ajusta más del valor que fijó el administrador (por defecto $500.000 a costo), el stock no cambia hasta que un administrador lo apruebe en Ajustes y mermas."],
  ["¿Qué es «Disponible», «Apartado» y «En camino»?", "Apartado es lo que está en pedidos confirmados que aún no salen. Disponible = stock − apartado: lo que de verdad se puede vender. En camino es lo que viene en contenedores en tránsito o en puerto y en órdenes de compra abiertas."],
  ["¿Qué es el conteo cíclico?", "En vez de cerrar la bodega para contar todo, se cuenta una categoría a la vez. En Conteo físico la tabla dice qué toca: las categorías que más venden (clase A) cada 30 días, B cada 60 y C cada 90. Si una diferencia supera el % fijado (10% por defecto), se pide recontar antes de aprobar. La exactitud es el % de productos contados sin diferencia."],
  ["¿Cómo sabe el sistema cuánto pedir (Por reponer)?", "Mira lo que se vendió en los últimos 90 días (venta por día), cuánto tarda el proveedor en entregar y lo que ya viene en camino. Punto de pedido = venta por día × (días de entrega + días de seguridad). Cuando lo disponible más lo que viene en camino baja de ese punto, sugiere pedir lo necesario para cubrir los días de cobertura (60 por defecto), redondeado a empaques completos. «Urgente» quiere decir que se agota antes de que llegue un pedido nuevo. Los días de seguridad y de cobertura se cambian en Por reponer → «Cómo se calcula». Si el producto tiene un mínimo escrito a mano, se respeta."],
  ["¿Qué son los días de entrega del proveedor?", "Lo que tarda desde que le pides hasta que llega a la bodega. Escríbelo en la ficha del proveedor (Editar proveedor → Días de entrega). Si no lo escribes, el sistema usa el promedio real de sus entregas; si todavía no hay historial, estima 15 días para nacionales y 75 para importaciones. En la ficha del proveedor también ves su cumplimiento (% de lo pedido que sí llegó) y las entregas tarde."],
  ["¿Cómo funciona una orden de compra?", "Es para proveedores nacionales (para importaciones se crea un contenedor). Créala desde Por reponer con un clic o en Órdenes de compra → Nueva: productos, cantidades y costo pactado; se numera OC-00001 y se puede enviar por WhatsApp. Desde ese momento cuenta como «en camino». Cuando llega mercancía, bodega abre la orden y escribe lo que llegó: puede llegar por partes y no deja recibir más de lo pedido. Si el resto no va a llegar, un administrador la cierra con faltante. Si no ha llegado nada y ya no se necesita, se anula."],
  ["El sistema dice «Stock insuficiente» pero tengo el producto en la estantería.", "El sistema cree que no hay. Haz un Conteo físico de ese producto: al aprobarlo, el ajuste corrige la diferencia y deja el historial."],
  ["¿Cómo hago un conteo físico?", "En Conteo físico toca «Empezar conteo». Escanea cada producto con el lector o con la cámara del celular (cada escaneo suma 1), o escribe la cantidad (por ejemplo metros). Todo se guarda solo; puedes seguir otro día o desde otro celular. Al terminar toca «Enviar a revisión». Quien cuenta no ve cuánto dice el sistema, así nadie cuenta «lo que espera ver». Un administrador ve las diferencias (cuánto falta o sobra y su valor) y toca «Aprobar y ajustar», o lo devuelve para recontar. Lo que se venda mientras cuentas no se pierde. Lo que no cuentes no se toca."],
  ["¿Cómo cargo todo mi catálogo de una vez?", "Productos → Importar CSV. Descarga la plantilla, llénala en Excel y súbela. Si incluyes la columna stock, se registra como compra inicial."],
  ["¿Qué pasa si cambio el precio de un producto?", "Las ventas anteriores conservan el precio con el que se hicieron, así tus reportes de margen siguen siendo correctos."],
  ["¿Puedo borrar un producto?", "No se borra, se desactiva (en su ficha). Así no pierdes el historial y puedes reactivarlo cuando quieras."],
  ["¿Cuándo uso Traslados?", "Cuando tengas dos o más bodegas. Sale de una y entra en la otra en un solo paso; nunca queda mercancía «en el aire»."],
  ["¿Cómo conecto el lector de códigos de barras?", "Conéctalo por USB, no hay que instalar nada. Pruébalo en Administración → Probar lector. Escanea en cualquier pantalla y aparece la ficha del producto; en Nuevo pedido, Recibir contenedor y Conteo físico cada escaneo va directo a la lista. Si un código no existe, asígnalo a un producto desde el Escáner."],
  ["Mis productos no traen código de barras.", "El sistema le crea a cada producto un código interno (13 números que empiezan por 29) al crearlo o al importarlo, si no escribes uno de fábrica. Para los que ya existían, entra a Etiquetas y toca «Crear códigos internos». Después imprime las etiquetas y pégalas. Estos códigos sirven dentro de Cano Hogar; para vender en cadenas como Éxito o Falabella se necesitan códigos GS1 (empiezan por 770)."],
  ["¿Cómo imprimo etiquetas?", "En Etiquetas arma la lista: busca el producto, filtra por categoría o escanéalo (con el lector o la cámara); cada escaneo suma una etiqueta. Ajusta cuántas con − y +, o toca «Según stock» para sacar una por cada unidad en bodega. Elige el formato (rollo de la 4BARCODE u hoja carta) y toca «Generar vista previa» e «Imprimir». También puedes imprimir desde la ficha del producto y desde un contenedor recibido: sale exactamente lo que llegó."],
  ["¿Qué es un empaque (caja, bulto, rollo)?", "Es una presentación que trae varias unidades, por ejemplo una caja de 24 toallones o un rollo de 50 metros. En la ficha del producto, en «Códigos y empaques», agrega el empaque con lo que trae y su código (el de la caja o, si no tiene, el sistema crea uno). Imprime su etiqueta y pégala en la caja. Al escanearla en un pedido, un conteo o al recibir un contenedor, suma la caja completa, no 1."],
  ["El sistema dice que el código tiene un dígito mal.", "Los códigos de 8, 12 y 13 números traen un último número de control. Si al escribir uno a mano te equivocas en un dígito, el sistema lo detecta y te dice cuál debería ser. Revisa el código contra la etiqueta. Tampoco deja usar un código que ya tiene otro producto o empaque, para que un escaneo nunca sume al producto equivocado."],
  ["¿Cómo registro un contenedor?", "En Importaciones → Nuevo contenedor: proveedor, incoterm, fecha de pedido y la TRM estimada. En «Costos y pagos» registra la factura del proveedor (valor total en dólares y % de anticipo: se crean el anticipo y el saldo con su fecha) y agrega los demás gastos: flete marítimo, nacionalización, IVA, transporte… cada uno con su beneficiario y fecha de pago. En «Productos y recepción» agrega los productos con su precio FOB por unidad. Marca zarpe, llegada a puerto (desde ahí corren los 15 días de documentos) y levante. Al bajar la mercancía, cuenta con el lector y confirma la recepción."],
  ["¿Cómo registro un abono a un proveedor?", "En el contenedor → «Costos y pagos», o en Cuentas por pagar, toca «Registrar abono» en la obligación: fecha, valor, la TRM a la que realmente se pagó (si es en dólares), cuenta y referencia (Swift, comprobante). Puedes hacer varios abonos hasta completar el saldo; el sistema no deja pagar de más."],
  ["¿Qué es el costo puesto en bodega?", "La factura del proveedor más flete, seguro, nacionalización y transporte, repartidos según el valor FOB de cada producto. Lo ya pagado va a la TRM real de cada abono y lo pendiente a la TRM estimada. El IVA de importación es descontable, por eso se muestra aparte y no se suma. En el Resumen ves el costo por unidad, el margen, cuánto sube el costo si el dólar sube $100, la TRM de equilibrio y puedes simular otra TRM. Al recibir se promedia con lo que ya tenías en bodega; cuando termines de pagar, toca «Aplicar costo» para que el inventario quede con el costo real."],
  ["¿De dónde sale la TRM?", "El sistema consulta todas las mañanas la TRM oficial de la Superintendencia Financiera (datos abiertos del Gobierno) y la muestra en Importaciones y en Cuentas por pagar. Los contenedores con TRM «Automática» actualizan solos su TRM estimada cada día; los que tienen TRM «Fija» conservan la que escribiste (cámbialo en «Editar datos del contenedor»). Al registrar un abono en dólares se sugiere la TRM oficial del día, pero escribe la que te dio el banco: esa es la que cuenta para el costo."],
  ["¿Qué muestra Cuentas por pagar?", "Todo lo que se debe por los contenedores: lo vencido, lo de los próximos 7 y 30 días, el flujo de pagos de las próximas 8 semanas y el saldo por beneficiario (fabricante, naviera, agencia de aduanas, transportador). Los pagos vencidos o que vencen en 5 días aparecen en Alertas. Solo lo ven los administradores."],
  ["¿Cómo concilio el banco?", "Descarga los movimientos del banco en CSV y súbelos en Conciliación. Por cada abono el sistema sugiere el pago de cliente con el mismo valor; si no lo habías registrado, regístralo ahí mismo."],
  ["¿Cómo hago un pedido rápido?", "En Nuevo pedido toca cada producto (cada toque suma 1) o escanéalo con el lector. Ajusta la cantidad con − y + o escríbela (por ejemplo 12,5 metros). Escribe el nombre del cliente y elígelo de la lista. «Crear y despachar» saca la mercancía y numera la remisión en un solo paso; «Solo apartar» la reserva para despacharla después."],
  ["¿Puedo escanear con el celular?", "Sí. En Nuevo pedido toca «Cámara» (o en Escáner, «Escanear con la cámara») y apunta al código de barras: cada código leído suma 1 al pedido, con un pitido. La primera vez el celular pide permiso para usar la cámara: acéptalo. Si hay poca luz usa «Linterna». Toca «Listo» para volver."],
  ["¿Cómo envío la remisión o el pedido por WhatsApp?", "En el pedido, tarjeta «Enviar al cliente»: «WhatsApp al cliente» abre el chat con su celular y un mensaje con el enlace al PDF. En el celular, «Enviar PDF» adjunta el archivo directamente (elige WhatsApp). El administrador elige «Con precios» o «Sin precios»; bodega siempre envía sin precios. El enlace funciona 90 días y solo abre ese documento."],
  ["¿Cómo le recuerdo a un cliente que pague?", "En Cartera, botón «WhatsApp» junto al cliente (o en su ficha, «Estado de cuenta y recordatorio»). Abre WhatsApp con el saldo, el detalle por remisión con días de vencida y el enlace a su estado de cuenta en PDF. Queda registrado: verás «Recordado hace 3 días». Si el cliente no tiene celular registrado, WhatsApp te pide elegir el contacto."],
  ["¿Dónde veo cuánto gano por producto y cuánto me compra cada cliente?", "En Reportes: «Margen por producto» (ventas, costo, margen y %, ordenable; los de menos de 15% se marcan) y «Ventas por cliente» (3, 6 o 12 meses, mes a mes). Ambos se exportan a Excel. Los despachos anulados no cuentan."],
  ["¿Por qué no puedo registrar una venta directa?", "Toda venta pasa por un pedido y su despacho. Así la mercancía queda apartada, la remisión sale numerada sin saltos y la cartera del cliente siempre cuadra."],
  ["El pedido dice que el cliente superó su cupo.", "El cliente tiene un cupo de crédito y lo que debe más el nuevo pedido lo supera. Un administrador puede marcar «Autorizar sobrecupo» al crear el pedido, o registrar primero el pago pendiente."],
  ["Olvidé mi contraseña o quedé bloqueado.", "Tras 5 intentos fallidos el usuario se bloquea 15 minutos. Un administrador puede desbloquearte o asignarte una contraseña temporal en Usuarios; al entrar deberás crear una nueva."],
  ["¿Cómo activo la verificación en dos pasos?", "En Mi cuenta (clic en tu nombre abajo a la izquierda). Instala Google Authenticator o Microsoft Authenticator, escanea el código y escribe los 6 dígitos. Desde ahí, además de la contraseña te pedirá el código del celular. Recomendado para administradores."],
  ["Veo un ingreso que no reconozco.", "Cambia tu contraseña en Mi cuenta y usa «Cerrar sesión en los demás dispositivos». Avisa al administrador: en Usuarios aparece el registro de accesos con fecha, dispositivo e IP."],
  ["¿Para qué sirve la ubicación (estante) de un producto?", "Para encontrarlo rápido. Escribe la ubicación (ej. A-03-2: pasillo A, estante 3, nivel 2) en la ficha del producto o en el Escáner. La lista de alistamiento sale ordenada por ubicación, así se recorre la bodega una sola vez."],
  ["¿Cómo alisto varios pedidos a la vez?", "En Pedidos marca los que vas a cargar y pulsa «Alistar seleccionados» (o entra a Alistamiento). Sale una sola lista con el total de cada producto, su ubicación y cuántas cajas son. Imprímela o úsala en el celular."],
  ["¿Cómo verifico con el escáner antes de despachar?", "En el pedido, en «Despachar», escanea cada producto o caja mientras cargas (con el lector o la cámara). Cada línea se pone en verde al completarse; si escaneas algo que no va en el pedido, avisa al instante. El pedido queda marcado como «verificado con escáner»."],
  ["No alcanza todo el pedido. ¿Puedo despachar una parte?", "Sí. En «Sale ahora» escribe lo que sí sale. Al despachar, lo que falta queda en un pedido nuevo de saldo (ej. «Saldo de PED-00012»), apartado para el mismo cliente, y se despacha cuando llegue la mercancía."],
  ["¿Qué pasa con una devolución de un cliente?", "Se registra en Devoluciones (o en el Escáner) y queda «en revisión»: todavía no suma al inventario. Al revisar la mercancía separas lo bueno (vuelve al stock al costo con que salió) de lo dañado (queda como merma). Con la remisión, el sistema no deja devolver más de lo que salió."],
  ["¿Para qué el peso y el volumen?", "Si los llenas en la ficha del producto, cada pedido y cada lista de alistamiento muestra cuántos kilos y metros cúbicos son, para saber qué vehículo pedir."],
  ["¿Qué es el cierre del día?", "Al terminar la jornada, en Cierre del día ves lo que entró, salió, se despachó y lo que quedó pendiente. Al cerrar queda la constancia de quién revisó y cómo terminó el día; se puede enviar el resumen por WhatsApp. Cerrar no bloquea nada."],
  ["¿Qué puede hacer un vendedor?", "Crear pedidos, ver clientes, el catálogo con precios de lista y lo disponible, y el escáner para consultar. No ve costos, no despacha (bodega lo hace), no mueve inventario y solo ve sus propios pedidos. Sus ventas salen en Reportes → Ventas por vendedor."],
  ["¿Puedo limitar un usuario a una sola bodega?", "Sí. En Usuarios elige «Solo [bodega]» para esa persona. Solo podrá registrar movimientos, contar, recibir y despachar en esa bodega, y verá sus pedidos y devoluciones."],
  ["¿Dónde veo cómo ha cambiado el costo de un producto?", "En la ficha del producto (administrador), en «Historial de costo»: cada cambio del costo unitario con la fecha, quién y qué lo causó (una entrada, el costeo final de un contenedor, una devolución o una edición manual)."],
  ["¿Cómo agrego fotos a un producto?", "En la ficha del producto pulsa «Agregar fotos» (desde el celular puedes tomarla con la cámara). Se achican solas para que la app siga rápida. Hasta 8 fotos; la principal sale en la lista de productos, en el escáner y en los pedidos."],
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
            <dt><span className="pill out">Venta</span></dt><dd>Sale mercancía al despachar un pedido (resta)</dd>
            <dt><span className="pill in">Devolución</span></dt><dd>El cliente devuelve (suma)</dd>
            <dt><span className="pill adj">Ajuste</span></dt><dd>Corrección, daño o pérdida (±)</dd>
            <dt><span className="pill adj">Traslado</span></dt><dd>Pasa de una bodega a otra</dd>
          </dl>
        </div>
        <div className="card">
          <h2>Tu día a día</h2>
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8 }}>
            <li>Al recibir mercancía → <Link href="/purchases">Compras</Link>.</li>
            <li>Llega un pedido → <Link href="/orders/new">Nuevo pedido</Link>: toca o escanea los productos, elige el cliente y «Crear y despachar» (o «Solo apartar» si sale después). Imprime la remisión.</li>
            <li>Entra un pago → <Link href="/payments">Pagos</Link>; revisa la <Link href="/receivables">Cartera</Link> cada semana.</li>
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
