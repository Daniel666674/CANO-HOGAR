import Link from "next/link";
import { listLocations } from "@/lib/inventory";
import { myLocations, requireWarehouse } from "@/lib/session";
import { one, type SP } from "@/lib/params";
import { getLayout, liveActivity, twinStock } from "@/lib/twin";
import { Empty, PageHead } from "@/components/ui";
import { Twin } from "./twin";

export const dynamic = "force-dynamic";

export default async function BodegaVirtual({ searchParams }: { searchParams: SP }) {
  const me = await requireWarehouse();
  const sp = await searchParams;
  const locs = myLocations(me, await listLocations());
  if (locs.length === 0) return <><PageHead title="Bodega virtual" /><Empty title="No hay bodegas activas" /></>;
  const want = Number(one(sp.l));
  const loc = locs.find((l) => l.id === want) ?? locs[0];
  const { layout, saved, updatedAt } = await getLayout(loc.id);
  const [stock, live] = await Promise.all([twinStock(loc.id, layout), liveActivity(loc.id, layout)]);
  return (
    <>
      <PageHead title="Bodega virtual" sub="La bodega a escala real: cada estantería y módulo con lo que guarda, y en vivo dónde están trabajando Sofía y el equipo.">
        {locs.length > 1 && (
          <div className="chips">
            {locs.map((l) => <Link key={l.id} href={`/bodega-virtual?l=${l.id}`} className={"chip" + (l.id === loc.id ? " on" : "")}>{l.name}</Link>)}
          </div>
        )}
      </PageHead>
      <Twin
        key={loc.id + ":" + (updatedAt?.getTime() ?? 0)}
        locationId={loc.id} locationName={loc.name} layout={layout} saved={saved}
        stock={stock} live={live} canEdit={me.role === "admin"} startEditing={one(sp.editar) === "1"}
      />
    </>
  );
}
