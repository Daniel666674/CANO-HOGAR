import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser, requireWarehouse, seesFinance } from "@/lib/session";
import { costsOf } from "@/lib/import-finance";
import { fxFmt, itemStatus, usd, type CostItem } from "@/lib/import-costing";
import { ensureTodayTrm, trmOn } from "@/lib/trm";
import { parseAmount } from "@/lib/csv";
import { money } from "@/lib/format";
import { InventoryError, defaultLocationId, listLocations, listSuppliers } from "@/lib/inventory";
import { INCOTERMS, createShipment, listShipments, missingInfo, type ShipmentStatus } from "@/lib/imports";
import { db } from "@/db";
import { shipments } from "@/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { todayISO } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { DocClockBar, DocClockPill, NationalizedPill, ShipmentPill } from "@/components/imports-ui";
import { TrmStat } from "@/components/import-finance-ui";

export const dynamic = "force-dynamic";

async function create(formData: FormData) {
  "use server";
  const me = await requireWarehouse();
  const s = (k: string) => String(formData.get(k) ?? "").trim() || null;
  // "auto": the estimated TRM follows the official one every day (bodega always creates it like that).
  const auto = !seesFinance(me) || s("fxMode") !== "fixed";
  const trm = auto ? await trmOn() : null;
  let id = 0;
  try {
    id = await createShipment({
      container: s("container") ?? "", supplierId: Number(s("supplierId")) || null, origin: s("origin"), port: s("port"),
      blNumber: s("blNumber"), eta: s("eta"), arrivedOn: s("arrivedOn"), locationId: Number(s("locationId")) || null, notes: s("notes"), userId: me.id,
      orderedOn: s("orderedOn"), etd: s("etd"), incoterm: s("incoterm"), nationalized: s("nationalized") === "yes",
      fxAuto: auto,
      fxRate: auto ? trm?.rate ?? null : s("fx") && Number.isFinite(parseAmount(s("fx")!)) ? parseAmount(s("fx")!) : null,
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/imports", "error", e.message)); throw e; }
  const [c] = await db.select().from(shipments).where(eq(shipments.id, id));
  const [twin] = await db.select({ id: shipments.id }).from(shipments).where(and(eq(shipments.container, c.container), ne(shipments.id, id))).limit(1);
  const missing = missingInfo(c);
  const next = seesFinance(me) ? "Registra la factura del proveedor con su anticipo y saldo, luego agrega los productos." : "Agrega los productos que trae.";
  const extra = [
    missing.length ? `Quedó guardado aunque falta: ${missing.join(", ")}. Lo puedes completar después en «Editar datos del contenedor».` : "",
    twin ? `Ojo: ya había otro contenedor con el número ${c.container}.` : "",
  ].filter(Boolean).join(" ");
  redirect(msg(`/imports/${id}${seesFinance(me) ? "?tab=costos" : "?tab=productos"}`, "ok", `Contenedor ${c.container} creado. ${extra ? extra + " " : ""}${next}`));
}

const NAT = [["", "Todos"], ["si", "Nacionalizados"], ["no", "Sin nacionalizar"]] as const;
const TABS = [["open", "Abiertos"], ["transit", "En tránsito"], ["port", "En puerto"], ["received", "Recibidos"], ["all", "Todos"]] as const;

export default async function Imports({ searchParams }: { searchParams: SP }) {
  await requireWarehouse();
  const fin = seesFinance(await currentUser());
  const sp = await searchParams;
  const tab = TABS.find(([k]) => k === one(sp.s))?.[0] ?? "open";
  const q = one(sp.q);
  const nat = NAT.find(([k]) => k === one(sp.n))?.[0] ?? "";
  const link = (p: { s?: string; n?: string }) => {
    const u = new URLSearchParams({ s: p.s ?? tab, ...(q ? { q } : {}) });
    const n = p.n ?? nat; if (n) u.set("n", n);
    return `/imports?${u}`;
  };
  const [rows, sups, locs, defLoc, trm] = await Promise.all([
    listShipments({ status: tab === "all" ? undefined : (tab as ShipmentStatus | "open"), q, nationalized: nat ? nat === "si" : undefined }), listSuppliers(), listLocations(), defaultLocationId(), ensureTodayTrm(),
  ]);
  const urgent = rows.filter((r) => r.clock.state === "late" || r.clock.state === "soon").length;
  // Money per container (administrators): total, paid and the next payment due.
  const money_ = new Map<number, { total: number; paid: number; usd: number; next: string | null; late: boolean }>();
  if (fin) {
    const { items, payments } = await costsOf(rows.map((r) => r.id));
    const fxOf = new Map(rows.map((r) => [r.id, r.fxRate]));
    const today = todayISO();
    for (const i of items) {
      const st = itemStatus(i as CostItem, payments.filter((p) => p.costId === i.id), fxOf.get(i.shipmentId) ?? null, today);
      const e = money_.get(i.shipmentId) ?? { total: 0, paid: 0, usd: 0, next: null, late: false };
      e.total += st.copTotal ?? st.copPaid; e.paid += st.copPaid; if (i.currency === "USD") e.usd += i.amountCents;
      if (st.balance > 0 && i.dueOn && (!e.next || i.dueOn < e.next)) e.next = i.dueOn;
      if (st.balance > 0 && (st.daysLate ?? 0) > 0) e.late = true;
      money_.set(i.shipmentId, e);
    }
  }
  const openRows = rows.filter((r) => r.status === "transit" || r.status === "port");
  const owed = [...money_.entries()].reduce((t, [, e]) => t + (e.total - e.paid), 0);
  const onWater = openRows.reduce((t, r) => t + (money_.get(r.id)?.total ?? 0), 0);

  return (
    <>
      <PageHead title="Importaciones" sub="Contenedores desde China e India por Buenaventura: costos en dólares y pesos, abonos a proveedores, documentos y recepción en bodega.">
        {fin && <Link className="btn ghost" href="/payables">Cuentas por pagar</Link>}
        <a className="btn" href="#nuevo">Nuevo contenedor</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {urgent > 0 && tab === "open" && <div className="flash error">{urgent === 1 ? "1 contenedor tiene" : `${urgent} contenedores tienen`} el plazo de documentos vencido o por vencer.</div>}
      {fin && rows.length > 0 && (
        <div className="stats">
          <div className="stat"><span>Contenedores abiertos</span><b>{openRows.length}</b><small>{openRows.filter((r) => r.status === "transit").length} en tránsito · {openRows.filter((r) => r.status === "port").length} en puerto</small></div>
          <div className="stat"><span>Valor de lo que viene</span><b>{money(onWater)}</b><small>Costo total estimado de los abiertos</small></div>
          <Link className={"stat link" + (owed > 0 ? " warn" : "")} href="/payables"><span>Por pagar</span><b>{money(owed)}</b><small>Ver cuentas por pagar →</small></Link>
          <TrmStat trm={trm} />
        </div>
      )}
      <div className="chips">
        {TABS.map(([k, l]) => <Link key={k} className={"chip" + (tab === k ? " on" : "")} href={link({ s: k })}>{l}</Link>)}
      </div>
      <div className="chips" aria-label="Nacionalización">
        <span className="muted small" style={{ alignSelf: "center" }}>Nacionalización:</span>
        {NAT.map(([k, l]) => <Link key={k} className={"chip" + (nat === k ? " on" : "")} href={link({ n: k })}>{l}</Link>)}
      </div>
      <form className="filters" action="/imports">
        <input type="hidden" name="s" value={tab} />
        {nat && <input type="hidden" name="n" value={nat} />}
        <label className="grow">Buscar<input type="search" name="q" defaultValue={q} placeholder="Contenedor, BL o proveedor" /></label>
        <button>Buscar</button>
      </form>
      <div className="card flush">
        {rows.length === 0 ? <Empty title={tab === "open" && !nat && !q ? "No hay contenedores abiertos" : "Sin resultados"}>Registra uno con «Nuevo contenedor».</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Contenedor</th><th>Proveedor</th><th>Estado</th><th className="hide-sm">Llegada</th>{fin && <th className="num">Costo y pagos</th>}<th>Documentos</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><Link className="row" href={`/imports/${r.id}`}>{r.container}</Link><div className="muted small">{r.blNumber ? `BL ${r.blNumber}` : "Sin BL"} · {r.lines} productos</div></td>
                <td>{r.supplier ?? "—"}{r.origin && <div className="muted small">{r.origin}</div>}</td>
                <td><ShipmentPill status={r.status} />{r.status !== "cancelled" && <div style={{ marginTop: 4 }}><NationalizedPill on={r.nationalized} /></div>}</td>
                <td className="hide-sm">{r.arrivedOn ? `Llegó ${shortDate(r.arrivedOn)}` : r.eta ? `ETA ${shortDate(r.eta)}` : "—"}<div className="muted small">{r.port}</div></td>
                {fin && (() => {
                  const e = money_.get(r.id);
                  if (!e) return <td className="num"><Link className="small" href={`/imports/${r.id}?tab=costos`}>Registrar costos</Link></td>;
                  const p = e.total > 0 ? Math.min(100, (e.paid / e.total) * 100) : 0;
                  return (
                    <td className="num" style={{ minWidth: 150 }}>
                      <b>{money(e.total)}</b>{e.usd > 0 && <div className="muted small">{usd(e.usd)}</div>}
                      <i className="meter"><span style={{ width: `${p}%` }} /></i>
                      <div className="small">{Math.round(p)}% pagado{e.next && <> · <span className={e.late ? "bad-text" : "muted"}>{e.late ? "pago vencido" : `próx. ${shortDate(e.next)}`}</span></>}</div>
                    </td>
                  );
                })()}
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
          <label>N.º de contenedor<input name="container" placeholder="Si aún no lo tiene, déjelo vacío" autoCapitalize="characters" /></label>
          <label>Proveedor<select name="supplierId" defaultValue=""><option value="">— Elegir —</option>{sups.filter((s) => s.kind === "fabricante").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Incoterm<select name="incoterm" defaultValue="FOB">{INCOTERMS.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label>Fecha de pedido<input name="orderedOn" type="date" defaultValue={todayISO()} /></label>
          <label>Zarpe (ETD)<input name="etd" type="date" /></label>
          <label>Origen<select name="origin" defaultValue="China"><option>China</option><option>India</option><option>Otro</option></select></label>
          <label>Puerto<input name="port" defaultValue="Buenaventura" /></label>
          <label>N.º de BL<input name="blNumber" placeholder="Opcional" /></label>
          <label>Llegada estimada (ETA)<input name="eta" type="date" /></label>
          <label>¿Nacionalizado?<select name="nationalized" defaultValue="no"><option value="no">No, todavía no</option><option value="yes">Sí, ya está nacionalizado</option></select></label>
          <label>Ya llegó a puerto el<input name="arrivedOn" type="date" max={todayISO()} /></label>
          <label>Bodega de destino<select name="locationId" defaultValue={defLoc}>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          {fin && <label>TRM estimada<select name="fxMode" defaultValue="auto"><option value="auto">Automática: la oficial de cada día{trm ? ` (hoy ${fxFmt(trm.rate)})` : ""}</option><option value="fixed">Fija: la que escriba</option></select></label>}
          {fin && <label>TRM fija (si la eliges)<input name="fx" inputMode="decimal" placeholder="Ej. 4.050" /></label>}
          <label>Notas<input name="notes" placeholder="Agente de aduanas, naviera…" /></label>
          <button>Crear contenedor</button>
        </form>
        <p className="muted small" style={{ marginTop: 8 }}>Solo llene lo que sepa: todo se puede completar después. Se crean solos los tres documentos: BL, lista de empaque y factura comercial. Puedes agregar otros (certificado de origen, póliza…).</p>
      </div>
    </>
  );
}
