import Link from "next/link";
import { OpPage } from "@/components/OpPage";
import { listLocations } from "@/lib/inventory";
import type { SP } from "@/lib/params";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: SP }) {
  const single = (await listLocations()).length < 2;
  return (
    <OpPage title="Traslados" sub="Mueve mercancía entre tus bodegas. Sale de una y entra en la otra en un solo paso." path="/transfers"
      types={["transfer_in", "transfer_out"]} kinds={["transfer"]} defaultKind="transfer" valueLabel="Valor trasladado (a costo)" formTitle="Registrar traslado" searchParams={searchParams}
      blockForm={single ? <p className="muted" style={{ margin: 0 }}>Solo tienes una bodega. <Link href="/locations">Crea otra bodega</Link> para habilitar los traslados.</p> : undefined} />
  );
}
