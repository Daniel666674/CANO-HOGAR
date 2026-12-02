import { OpPage } from "@/components/OpPage";
import type { SP } from "@/lib/params";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: SP }) {
  return <OpPage title="Compras" sub="Entradas de mercancía de tus proveedores. Si cambia el costo, el producto se actualiza." path="/purchases" types={["purchase"]} kinds={["purchase"]} defaultKind="purchase" valueLabel="Total comprado (a costo)" formTitle="Registrar compra" searchParams={searchParams} />;
}
