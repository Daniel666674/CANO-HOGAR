import { OpPage } from "@/components/OpPage";
import type { SP } from "@/lib/params";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: SP }) {
  return <OpPage title="Ventas" sub="Cada venta descuenta stock y guarda el precio y el costo del momento para calcular tu margen." path="/sales" types={["sale"]} kinds={["sale"]} defaultKind="sale" valueLabel="Total vendido" formTitle="Registrar venta" searchParams={searchParams} />;
}
