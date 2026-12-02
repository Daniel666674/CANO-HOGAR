import { OpPage } from "@/components/OpPage";
import type { SP } from "@/lib/params";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: SP }) {
  return <OpPage title="Devoluciones" sub="Mercancía que un cliente te devuelve y vuelve al inventario." path="/returns" types={["return"]} kinds={["return"]} defaultKind="return" valueLabel="Valor devuelto (a costo)" formTitle="Registrar devolución" searchParams={searchParams} />;
}
