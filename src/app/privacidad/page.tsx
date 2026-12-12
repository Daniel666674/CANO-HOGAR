// Public privacy policy for Sofía, the WhatsApp assistant. Meta requires its URL to publish the WhatsApp app.
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Política de privacidad · Sofía" };

const UPDATED = "9 de diciembre de 2026";
const CONTACT = "daniel.acosta@blackscale.consulting";

export default function Privacy() {
  return (
    <main className="legal">
      <p className="legal-kicker">BlackScale Consulting SAS</p>
      <h1>Política de privacidad de Sofía</h1>
      <p className="muted">Última actualización: {UPDATED}</p>

      <h2>1. Qué es Sofía</h2>
      <p>
        Sofía es un asistente por WhatsApp operado por <b>BlackScale Consulting SAS</b> (Colombia) para uso interno de los
        empleados autorizados de Cano Hogar. Sirve para consultar inventario, pedidos, cotizaciones y clientes, y para
        recibir avisos de trabajo. No es un servicio abierto al público: solo responde a números de teléfono que el
        administrador de Cano Hogar registró en su sistema.
      </p>

      <h2>2. Qué datos tratamos</h2>
      <ul>
        <li>El número de teléfono y el nombre del empleado registrado.</li>
        <li>El contenido de los mensajes que el empleado le envía a Sofía, incluidas las fotos y los documentos (PDF, Word, Excel), y las respuestas que ella genera. Las fotos y los documentos se usan solo para responder ese mensaje y no se guardan, salvo que el empleado le pida expresamente guardar un documento en un contenedor de importación de la empresa.</li>
        <li>Los datos del negocio que el empleado consulta o modifica a través de Sofía (productos, existencias, pedidos, clientes).</li>
        <li>Datos técnicos del mensaje que entrega WhatsApp (identificador, fecha y hora).</li>
      </ul>
      <p>Los mensajes de números que no están registrados no se procesan.</p>

      <h2>3. Para qué los usamos</h2>
      <ul>
        <li>Identificar al empleado y aplicar los permisos de su cargo.</li>
        <li>Responder sus consultas y ejecutar las acciones que confirme.</li>
        <li>Enviarle avisos de trabajo (por ejemplo, el resumen del día o una cotización aceptada).</li>
        <li>Dejar registro de los cambios hechos en el sistema, por control interno.</li>
      </ul>
      <p>No usamos estos datos para publicidad, no los vendemos y no los compartimos con terceros fuera de los indicados abajo.</p>

      <h2>4. Con quién se comparten</h2>
      <ul>
        <li><b>Meta Platforms (WhatsApp Business Platform):</b> transporta los mensajes y los documentos PDF (cotizaciones, remisiones, estados de cuenta, informes) que el empleado le pide a Sofía.</li>
        <li><b>Anthropic:</b> proveedor del modelo de inteligencia artificial que redacta las respuestas. Recibe el contenido de la conversación solo para generar la respuesta.</li>
        <li><b>Vercel y Neon:</b> alojamiento de la aplicación y de la base de datos.</li>
      </ul>

      <h2>5. Cuánto tiempo los guardamos</h2>
      <p>
        Las conversaciones se guardan mientras el empleado esté registrado y sean útiles para el soporte y el control
        interno. Cuando el administrador retira un número, Sofía deja de responderle de inmediato.
      </p>

      <h2 id="eliminar-datos">6. Tus derechos y cómo eliminar tus datos</h2>
      <p>
        De acuerdo con la Ley 1581 de 2012 de Colombia, puedes conocer, actualizar, rectificar y pedir la eliminación de
        tus datos. Para hacerlo, pídeselo al administrador de Cano Hogar o escríbenos a{" "}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>. Retiraremos tu
        número y eliminaremos tus conversaciones con Sofía en un plazo máximo de 15 días hábiles, salvo lo que la ley
        obligue a conservar.
      </p>

      <h2>7. Seguridad</h2>
      <p>
        Los mensajes viajan cifrados, el acceso al sistema está protegido por usuario y contraseña, y cada empleado solo
        ve la información que su cargo permite.
      </p>

      <h2>8. Cambios</h2>
      <p>Si cambiamos esta política, publicaremos la nueva versión en esta misma página con su fecha.</p>

      <h2>9. Contacto</h2>
      <p>
        BlackScale Consulting SAS · <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
      </p>
    </main>
  );
}
