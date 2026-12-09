import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser, requireWarehouse, seesFinance } from "@/lib/session";
import { fxFmt, usd } from "@/lib/import-costing";
import { board, type BoardRow } from "@/lib/import-board";
import { STAGES, STAGE_HINT, STAGE_LABEL } from "@/lib/import-health";
import { ensureTodayTrm, trmOn } from "@/lib/trm";
import { parseAmount } from "@/lib/csv";
import { money } from "@/lib/format";
import { InventoryError, defaultLocationId, listLocations, listSuppliers } from "@/lib/inventory";
import { INCOTERMS, createShipment, listShipments, missingInfo } from "@/lib/imports";
import { db } from "@/db";
import { shipments } from "@/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { fmtQty, todayISO } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { DocClockPill, NationalizedPill, StagePill, StageTrack } from "@/components/imports-ui";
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
// Old links used ?s=transit|port|received; they map onto the stages.
const LEGACY: Record<string, string> = { transit: "transito", port: "puerto", received: "bodega", all: "todos", open: "" };

export default async function Imports({ searchParams }: { searchParams: SP }) {
  await requireWarehouse();
  const fin = seesFinance(await currentUser());
  const sp = await searchParams;
  const rawStage = one(sp.e) || LEGACY[one(sp.s) ?? ""] || "";
  const stage = (["todos", ...STAGES] as string[]).includes(rawStage) ? rawStage : ""; // "" = all open
  const q = one(sp.q);
  const nat = NAT.find(([k]) => k === one(sp.n))?.[0] ?? "";
  const link = (p: { e?: string; n?: string }) => {
    const u = new URLSearchParams();
    const e = p.e ?? stage; if (e) u.set("e", e);
    const n = p.n ?? nat; if (n) u.set("n", n);
    if (q) u.set("q", q);
    const t = u.toString();
    return `/imports${t ? `?${t}` : ""}`;
  };
  const [all, sups, locs, defLoc, trm] = await Promise.all([
    listShipments({ q, nationalized: nat ? nat === "si" : undefined }), listSuppliers(), listLocations(), defaultLocationId(), ensureTodayTrm(),
  ]);
  const rows = await board(all, fin);
  const openRows = rows.filter((r) => r.stage !== "bodega");
  const shown = stage === "todos" ? rows : stage ? rows.filter((r) => r.stage === stage) : openRows;
  const byStage = new Map(STAGES.map((k) => [k, rows.filter((r) => r.stage === k)] as const));
  const sumOf = (xs: BoardRow[]) => xs.reduce((t, r) => t + (r.money?.total ?? 0), 0);
  const owed = rows.reduce((t, r) => t + (r.money?.pending ?? 0), 0);
  const overdue = rows.reduce((t, r) => t + (r.money?.overdue ?? 0), 0);
  const urgent = openRows.filter((r) => r.level === "bad").length;
  const late = openRows.filter((r) => r.arrival.late > 0).length;
  const showForm = one(sp.nuevo) === "1" || rows.length === 0;

  return (
    <>
      <PageHead title="Importaciones" sub="Cada contenedor desde el pedido hasta la bodega: dónde va, qué falta, cuánto cuesta y qué se debe.">
        {fin && <Link className="btn ghost" href="/payables">Cuentas por pagar</Link>}
        <Link className="btn" href="/imports?nuevo=1#nuevo">Nuevo contenedor</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      {rows.length > 0 && (
        <div className="stats">
          <div className="stat"><span>Contenedores abiertos</span><b>{openRows.length}</b><small>{late ? <span className="bad-text">{late} con la llegada atrasada</span> : "Ninguno atrasado"}</small></div>
          <div className={"stat" + (urgent ? " bad" : "")}><span>Necesitan atención</span><b>{urgent}</b><small>{urgent ? "Documentos, pagos o llegadas vencidas" : "Nada urgente"}</small></div>
          {fin && <div className="stat"><span>Valor de lo que viene</span><b>{money(sumOf(openRows))}</b><small>Costo estimado de los abiertos</small></div>}
          {fin && <Link className={"stat link" + (overdue ? " bad" : owed > 0 ? " warn" : "")} href="/payables"><span>Por pagar</span><b>{money(owed)}</b><small>{overdue ? `${overdue} ${overdue === 1 ? "pago vencido" : "pagos vencidos"} · ver →` : "Ver cuentas por pagar →"}</small></Link>}
          {fin && <TrmStat trm={trm} />}
        </div>
      )}

      {rows.length > 0 && (
        <nav className="pipeline" aria-label="Etapas">
          {STAGES.map((k, i) => {
            const xs = byStage.get(k)!;
            return (
              <Link key={k} href={link({ e: stage === k ? "" : k })} className={"pipe" + (stage === k ? " on" : "") + (xs.some((r) => r.level === "bad") && k !== "bodega" ? " alert" : "")}>
                <span className="pipe-n">{i + 1}</span>
                <span className="pipe-label">{STAGE_LABEL[k]}</span>
                <b>{xs.length}</b>
                <small>{fin && xs.length && k !== "bodega" ? money(sumOf(xs)) : STAGE_HINT[k]}</small>
              </Link>
            );
          })}
        </nav>
      )}

      <form className="filters ship-filters" action="/imports">
        {stage && <input type="hidden" name="e" value={stage} />}
        <label className="grow">Buscar<input type="search" name="q" defaultValue={q} placeholder="Contenedor, BL o proveedor" /></label>
        <label>Nacionalización<select name="n" defaultValue={nat}>{NAT.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <button>Filtrar</button>
      </form>
      <div className="chips">
        <Link className={"chip" + (stage === "" ? " on" : "")} href={link({ e: "" })}>Abiertos ({openRows.length})</Link>
        <Link className={"chip" + (stage === "bodega" ? " on" : "")} href={link({ e: "bodega" })}>Recibidos ({byStage.get("bodega")!.length})</Link>
        <Link className={"chip" + (stage === "todos" ? " on" : "")} href={link({ e: "todos" })}>Todos ({rows.length})</Link>
      </div>

      {shown.length === 0 ? (
        <div className="card"><Empty title={rows.length === 0 ? "Aún no hay contenedores" : "Sin contenedores aquí"}>{rows.length === 0 ? "Registra el primero con «Nuevo contenedor»: solo llena lo que sepas." : "Prueba otra etapa o quita los filtros."}</Empty></div>
      ) : (
        <div className="shiplist">
          {shown.map((r) => <ShipCard key={r.id} r={r} fin={fin} />)}
        </div>
      )}

      <details className="card newship" id="nuevo" open={showForm}>
        <summary><h2>Nuevo contenedor</h2><span className="muted small">Solo llena lo que sepas: todo se completa después.</span></summary>
        <form action={create} className="fields">
          <label>N.º de contenedor<input name="container" placeholder="Si aún no lo tiene, déjelo vacío" autoCapitalize="characters" /></label>
          <label>Proveedor<select name="supplierId" defaultValue=""><option value="">— Elegir —</option>{sups.filter((s) => s.kind === "fabricante").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Incoterm<select name="incoterm" defaultValue="FOB">{INCOTERMS.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label>Origen<select name="origin" defaultValue="China"><option>China</option><option>India</option><option>Otro</option></select></label>
          <label>Fecha de pedido<input name="orderedOn" type="date" defaultValue={todayISO()} /></label>
          <label>Zarpe (ETD)<input name="etd" type="date" /></label>
          <label>Llegada estimada (ETA)<input name="eta" type="date" /></label>
          <label>Ya llegó a puerto el<input name="arrivedOn" type="date" max={todayISO()} /></label>
          <label>Puerto<input name="port" defaultValue="Buenaventura" /></label>
          <label>N.º de BL<input name="blNumber" placeholder="Opcional" /></label>
          <label>¿Nacionalizado?<select name="nationalized" defaultValue="no"><option value="no">No, todavía no</option><option value="yes">Sí, ya está nacionalizado</option></select></label>
          <label>Bodega de destino<select name="locationId" defaultValue={defLoc}>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          {fin && <label>TRM estimada<select name="fxMode" defaultValue="auto"><option value="auto">Automática: la oficial de cada día{trm ? ` (hoy ${fxFmt(trm.rate)})` : ""}</option><option value="fixed">Fija: la que escriba</option></select></label>}
          {fin && <label>TRM fija (si la eliges)<input name="fx" inputMode="decimal" placeholder="Ej. 4.050" /></label>}
          <label className="span2">Notas<input name="notes" placeholder="Agente de aduanas, naviera…" /></label>
          <button>Crear contenedor</button>
        </form>
        <p className="muted small" style={{ marginBottom: 0 }}>Se crean solos los tres documentos: BL, lista de empaque y factura comercial. Puedes agregar otros (certificado de origen, póliza…).</p>
      </details>
    </>
  );
}

function ShipCard({ r, fin }: { r: BoardRow; fin: boolean }) {
  const href = (tab: string) => tab === "datos" ? `/imports/${r.id}?tab=${fin ? "resumen" : "productos"}&editar=1#datos` : `/imports/${r.id}?tab=${tab}`;
  const m = r.money;
  const paidPct = m && m.total > 0 ? Math.min(100, (m.paid / m.total) * 100) : 0;
  const first = r.steps[0];
  return (
    <article className={"ship lvl-" + r.level}>
      <header>
        <div className="ship-id">
          <Link className="ship-name" href={`/imports/${r.id}`}>{r.container}</Link>
          <span className="muted small">{[r.supplier ?? "Sin proveedor", r.origin, r.incoterm, r.blNumber ? `BL ${r.blNumber}` : null].filter(Boolean).join(" · ")}</span>
        </div>
        <div className="ship-tags">
          <StagePill stage={r.stage} />
          {r.stage !== "bodega" && <NationalizedPill on={r.nationalized} />}
        </div>
      </header>
      <StageTrack stage={r.stage} late={r.arrival.late > 0} />
      <div className="ship-facts">
        <div><span>Llegada</span><b className={"tone-" + r.arrival.tone}>{r.arrival.text}</b>
          <small className="muted">{r.arrivedOn ? `Llegó ${shortDate(r.arrivedOn)}` : r.eta ? `ETA ${shortDate(r.eta)}` : r.etd ? `Zarpe ${shortDate(r.etd)}` : "—"} · {r.location}</small></div>
        <div><span>Productos</span><b>{r.lines ? `${r.lines} ${r.lines === 1 ? "referencia" : "referencias"}` : "Sin productos"}</b>
          <small className="muted">{r.lines ? `${fmtQty(r.units)} unidades${r.shortages ? ` · ${r.shortages} con faltante` : ""}` : "Agrega la lista de empaque"}</small></div>
        <div><span>Documentos</span><b>{r.docs - r.missing} de {r.docs}</b>
          {r.stage !== "bodega" && r.missing > 0 && r.clock.state !== "waiting" ? <DocClockPill clock={r.clock} /> : <small className="muted">{r.clock.state === "waiting" && r.missing ? "El plazo empieza al llegar" : r.missing ? `${r.missing} pendientes` : "Completos"}</small>}</div>
        {fin && (
          <div><span>Costo y pagos</span>
            {m && m.total === 0 && m.usd > 0 ? <><b>{usd(m.usd)}</b><small className="bad-text">Sin TRM para pasarlo a pesos</small></> : m && m.total > 0 ? <>
              <b>{money(m.total)}</b>
              <i className="meter"><span style={{ width: `${paidPct}%` }} /></i>
              <small className={m.overdue ? "bad-text" : "muted"}>{Math.round(paidPct)}% pagado{m.overdue ? ` · ${m.overdue} vencido${m.overdue === 1 ? "" : "s"}` : m.next ? ` · próx. ${shortDate(m.next)}` : ""}{m.usd ? ` · ${usd(m.usd)}` : ""}</small>
            </> : <><b className="muted">Sin costos</b><small><Link href={`/imports/${r.id}?tab=costos`}>Registrar factura →</Link></small></>}
          </div>
        )}
      </div>
      <footer>
        {first ? <Link href={href(first.tab)} className={"ship-next lvl-" + first.level}><i aria-hidden /><span><b>Próximo paso:</b> {first.text}</span>{r.steps.length > 1 && <em>+{r.steps.length - 1}</em>}</Link>
          : <span className="ship-next lvl-ok"><i aria-hidden /><span>Todo al día</span></span>}
      </footer>
    </article>
  );
}
