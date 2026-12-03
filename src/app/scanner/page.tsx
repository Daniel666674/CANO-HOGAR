import { PageHead } from "@/components/ui";
import { ScannerTest } from "@/components/ScannerTest";

export default function ScannerPage() {
  return (
    <>
      <PageHead title="Probar el lector" sub="Conecta el lector USB y escanea cualquier código de barras para comprobar que funciona." />
      <ScannerTest />
      <div className="card">
        <h2>Cómo funciona</h2>
        <ul className="plain">
          <li>El lector (Jaltech u otro USB) funciona como un teclado: escribe el código muy rápido y termina con <b>Enter</b>. No hay que instalar nada.</li>
          <li><b>En cualquier pantalla</b>, si escaneas sin estar escribiendo en un campo, aparece la ficha del producto con su existencia y accesos a pedido, entrada/salida o ficha.</li>
          <li><b>En Nuevo pedido</b>, cada escaneo agrega el producto a la siguiente línea y salta a la cantidad.</li>
          <li><b>En Recibir contenedor y Conteo físico</b>, cada escaneo suma 1 (rollos, unidades, paquetes) o salta a la cantidad para escribir metros o kilos.</li>
          <li>Si el código no existe, puedes asignarlo a un producto desde el Escáner.</li>
        </ul>
      </div>
      <div className="card">
        <h2>Si algo no sale bien</h2>
        <ul className="plain">
          <li><b>No pasa nada al escanear:</b> revisa que el cable esté conectado y que el lector pite. Haz clic en un espacio vacío de la página y vuelve a escanear.</li>
          <li><b>Dice «sin Enter al final»:</b> el lector debe enviar Enter después de cada código (viene así de fábrica). En el manual del lector busca el código de configuración «Add CR / Enter suffix» y escanéalo.</li>
          <li><b>Salen letras o símbolos raros:</b> el lector está en otro idioma de teclado. En el manual escanea el código «Keyboard language: Spanish (Latin America)» o «US», el que coincida con tu teclado.</li>
          <li><b>Lee muy lento:</b> en el manual busca «Transmit speed / Keystroke delay» y elige la opción más rápida.</li>
        </ul>
      </div>
    </>
  );
}
