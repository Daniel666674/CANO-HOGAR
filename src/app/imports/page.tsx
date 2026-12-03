import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { InventoryError, defaultLocationId, listLocations, listSuppliers } from "@/lib/inventory";
import { createShipment, listShipments, type ShipmentStatus } from "@/lib/imports";
import { todayISO } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { DocClockBar, DocClockPill, ShipmentPill } from "@/components/imports-ui";

export const dynamic = "force-dynamic";

async function create(formData: FormData) {
  "use server";
  const me = await requireUser();
  const s = (k: string) => String(formData.get(k) ?? "").trim() || null;
  let id = 0;
  try {
    id = await createShipment({
      container: s("container") ?? "", supplierId: Number(s("supplierId")) || null, origin: s("origin"), port: s("port"),
      blNumber: s("blNumber"), eta: s("eta"), arrivedOn: s("arrivedOn"), locationId: Number(s("locationId")), notes: s("notes"), userId: me.id,
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/imports", "error", e.message)); throw e; }
  redirect(msg(`/imports/${id}`, "ok", "Contenedor creado. Agrega los productos que trae y marca los documentos a medida que lleguen."));
}

const TABS = [["open", "Abiertos"], ["transit", "En tránsito"], ["port", "En puerto"], ["received", "Recibidos"], ["all", "Todos"]] as const;

export default async function Imports({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const tab = TABS.find(([k]) => k === one(sp.s))?.[0] ?? "open";
  const q = one(sp.q);
  const [rows, sups, locs, defLoc] = await Promise.all([
    listShipments({ status: tab === "all" ? undefined : (tab as ShipmentStatus | "open"), q }), listSuppliers(), listLocations(), defaultLocationId(),
  ]);
  const urgent = rows.filter((r) => r.clock.state === "late" || r.clock.state === "soon").length;

  return (
    <>
      <PageHead title="Importaciones" sub="Contenedores desde China e India por Buenaventura. Desde que llegan a puerto hay 15 días para entregar BL, lista de empaque y factura.">
        <a className="btn" href="#nuevo">Nuevo contenedor</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {urgent > 0 && tab === "open" && <div className="flash error">{urgent === 1 ? "1 contenedor tiene" : `${urgent} contenedores tienen`} el plazo de documentos vencido o por vencer.</div>}
      <div className="chips">
        {TABS.map(([k, l]) => <Link key={k} className={"chip" + (tab === k ? " on" : "")} href={`/imports?s=${k}`}>{l}</Link>)}
      </div>
      <form className="filters" action="/imports">
        <input type="hidden" name="s" value={tab} />
        <label className="grow">Buscar<input type="search" name="q" defaultValue={q} placeholder="Contenedor, BL o proveedor" /></label>
        <button>Buscar</button>
      </form>
      <div className="card flush">
        {rows.length === 0 ? <Empty title={tab === "open" ? "No hay contenedores abiertos" : "Sin resultados"}>Registra uno con «Nuevo contenedor».</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Contenedor</th><th>Proveedor</th><th>Estado</th><th className="hide-sm">Llegada</th><th>Documentos</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><Link className="row" href={`/imports/${r.id}`}>{r.container}</Link><div className="muted small">{r.blNumber ? `BL ${r.blNumber}` : "Sin BL"} · {r.lines} productos</div></td>
                <td>{r.supplier ?? "—"}{r.origin && <div className="muted small">{r.origin}</div>}</td>
                <td><ShipmentPill status={r.status} /></td>
                <td className="hide-sm">{r.arrivedOn ? `Llegó ${shortDate(r.arrivedOn)}` : r.eta ? `ETA ${shortDate(r.eta)}` : "—"}<div className="muted small">{r.port}</div></td>
                <td style={{ minWidth: 170 }}>
                  <div className="small">{r.docs - r.missing} de {r.docs} recibidos</div>
                  {r.status !== "received" && <DocClockPill clock={r.clock} />}
                  {r.status !== "received" && <DocClockBar clock={r.clock} days={r.docDays} />}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card" id="nuevo">
        <h2>Nuevo contenedor</h2>
        <form action={create} className="fields">
          <label>N.º de contenedor<input name="container" required placeholder="MSKU 220781-4" autoCapitalize="characters" /></label>
          <label>Proveedor<select name="supplierId" defaultValue=""><option value="">— Elegir —</option>{sups.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Origen<select name="origin" defaultValue="China"><option>China</option><option>India</option><option>Otro</option></select></label>
          <label>Puerto<input name="port" defaultValue="Buenaventura" /></label>
          <label>N.º de BL<input name="blNumber" placeholder="Opcional" /></label>
          <label>Llegada estimada (ETA)<input name="eta" type="date" /></label>
          <label>Ya llegó a puerto el<input name="arrivedOn" type="date" max={todayISO()} /></label>
          <label>Bodega de destino<select name="locationId" defaultValue={defLoc}>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          <label>Notas<input name="notes" placeholder="Agente de aduanas, naviera…" /></label>
          <button>Crear contenedor</button>
        </form>
        <p className="muted small" style={{ marginTop: 8 }}>Se crean solos los tres documentos: BL, lista de empaque y factura comercial. Puedes agregar otros (certificado de origen, póliza…).</p>
      </div>
    </>
  );
}
