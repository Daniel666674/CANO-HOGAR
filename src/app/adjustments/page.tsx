import { OpPage } from "@/components/OpPage";
import type { SP } from "@/lib/params";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: SP }) {
  return <OpPage title="Ajustes y mermas" sub="Correcciones, daños, pérdidas y diferencias de conteo. Cada ajuste deja nota y queda en el historial." path="/adjustments" types={["adjustment"]} kinds={["adjust_sub","adjust_add"]} defaultKind="adjust_sub" valueLabel="Valor ajustado (a costo)" formTitle="Registrar ajuste" searchParams={searchParams} />;
}
