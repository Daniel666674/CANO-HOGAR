import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser, requireAdmin, requireWarehouse, seesFinance } from "@/lib/session";
import { InventoryError, findByCode, listLocations, listStock, listSuppliers } from "@/lib/inventory";
import {
  INCOTERMS, addDoc, addLine, cancelShipment, getShipment, markArrived, receiveShipment, removeDoc, removeLine, setDoc, updateLine, updateShipment,
} from "@/lib/imports";
import { addCost, addInvoicePlan, addPayment, closeCosting, shipmentCosting, updateCost, voidCost, voidPayment, validFx } from "@/lib/import-finance";
import { COST_CONCEPTS, COST_GROUPS, conceptLabel, fxFmt, inCurrency, isConcept, usd, type CostGroup, type Currency } from "@/lib/import-costing";
import { listAccounts } from "@/lib/sales";
import { parseAmount } from "@/lib/csv";
import { dateTime, fmtQty, money, shortDay, todayISO } from "@/lib/format";
import { allowsDecimals, unitShort } from "@/lib/units";
import { ensureTodayTrm, trmOn } from "@/lib/trm";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { DocClockBar, DocClockPill, LevelPill, NationalizedPill, StagePill, StepList } from "@/components/imports-ui";
import { arrivalInfo, legDays, nextSteps, receptionDiff, stageOf, worst } from "@/lib/import-health";
import { bogotaDay } from "@/lib/import-board";
import { CostBar, DueBadge, PayStatePill, ShipTimeline } from "@/components/import-finance-ui";
import { ScanToRow } from "@/components/ScanToRow";
import { activePacks, packLabel } from "@/lib/codes";
import { labelsFor, labelsHref } from "@/lib/labels";
import { assertLocation } from "@/lib/scope";
import { db } from "@/db";
import { shipments } from "@/db/schema";
import { eq } from "drizzle-orm";
import { addShipmentFile, deleteShipmentFile, filesOf, isOffice, KIND_LABEL, listShipmentFiles, looseFiles, MAX_UPLOAD_BYTES, sizeLabel, type FileType, type ShipmentFile } from "@/lib/shipment-files";

const FILE_ICON: Record<string, string> = { PDF: "📄", foto: "🖼️", Word: "📝", Excel: "📊" };
import { DocFileUpload } from "@/components/DocFileUpload";

export const dynamic = "force-dynamic";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim() || null;
/** "95.912" / "28.773,60" / "4050,5" → number, or null. */
const num = (v: string | null) => { const n = v ? parseAmount(v) : NaN; return Number.isFinite(n) && n >= 0 ? n : null; };
/** FOB price per unit: a single comma or dot is always the decimal ("5,129" and "5.129" are 5,129 dollars, never 5.129). */
const unitUsd = (v: string | null) => { if (v && /^\s*\$?\s*\d+[.,]\d+\s*$/.test(v)) { const n = Number(v.replace(/[$\s]/g, "").replace(",", ".")); return n >= 0 ? n : null; } return num(v); };
const cents100 = (v: string | null) => { const n = num(v); return n == null ? null : Math.round(n * 100); };

async function act(back: string, ok: string, fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", ok));
}
// After adding a cost the form stays open, to register the next one (freight, customs…) right away.
const back = (f: FormData) => `/imports/${Number(f.get("id"))}${f.get("tab") ? `?tab=${f.get("tab")}` : ""}${f.get("agregar") ? `${f.get("tab") ? "&" : "?"}agregar=1` : ""}`;

async function nationalize(f: FormData) {
  "use server"; await requireWarehouse();
  const on = f.get("on") === "yes";
  await act(back(f), on ? "Marcado como nacionalizado." : "Marcado como sin nacionalizar.", () => updateShipment(Number(f.get("id")), { nationalized: on }));
}
async function arrived(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Llegada registrada: empieza a contar el plazo de documentos.", () => markArrived(Number(f.get("id")), str(f, "on") ?? "")); }
async function released(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Levante registrado: la mercancía puede salir del puerto.", () => updateShipment(Number(f.get("id")), { releasedOn: str(f, "on") })); }
async function docOn(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Documento marcado como recibido.", () => setDoc(Number(f.get("doc")), { receivedOn: str(f, "on") ?? todayISO(), number: str(f, "number") })); }
async function docOff(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Documento marcado como pendiente.", () => setDoc(Number(f.get("doc")), { receivedOn: null })); }
async function docAdd(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Documento agregado.", () => addDoc(Number(f.get("id")), str(f, "label") ?? "", f.get("required") === "1")); }
async function docDel(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Documento quitado.", () => removeDoc(Number(f.get("doc")))); }
/** Upload one document file (called from the browser, one file at a time). */
async function fileUpload(fd: FormData): Promise<{ error?: string }> {
  "use server";
  const me = await requireWarehouse();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Elige un archivo." };
  if (file.size > MAX_UPLOAD_BYTES) return { error: "El archivo pesa más de 4 MB: comprímelo y súbelo de nuevo." };
  try {
    await addShipmentFile({ shipmentId: Number(fd.get("id")), docId: Number(fd.get("doc")) || null, name: file.name, data: Buffer.from(await file.arrayBuffer()), userId: me.id });
    return {};
  } catch (e) { if (e instanceof InventoryError) return { error: e.message }; throw e; }
}
async function fileDel(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Archivo borrado.", () => deleteShipmentFile(Number(f.get("file")), Number(f.get("id")))); }

async function lineDel(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Producto quitado.", () => removeLine(Number(f.get("line")))); }
async function cancel(f: FormData) { "use server"; await requireWarehouse(); await act(back(f), "Contenedor anulado.", () => cancelShipment(Number(f.get("id")))); }

async function lineAdd(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  const code = str(f, "code");
  const pid = Number(f.get("productId")) || (code ? await findByCode(code) : null);
  if (!pid) redirect(msg(back(f), "error", code ? `No encontré el producto «${code}».` : "Elige un producto."));
  const q = Number(String(f.get("qty") ?? "").replace(",", "."));
  const fin = seesFinance(me);
  await act(back(f), "Producto agregado.", () => addLine(Number(f.get("id")), pid!, q, fin ? cents100(str(f, "cost")) : null, fin ? unitUsd(str(f, "usd")) : null));
}

async function lineEdit(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  const q = Number(String(f.get("qty") ?? "").replace(",", "."));
  await act(back(f), "Línea actualizada.", () => updateLine(Number(f.get("line")), {
    qtyExpected: q, ...(seesFinance(me) ? { unitPriceUsd: unitUsd(str(f, "usd")) } : {}),
  }));
}

async function edit(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  const fin = seesFinance(me);
  const days = Number(f.get("docDays"));
  const auto = str(f, "fxMode") === "auto";
  const fx = auto ? (await trmOn())?.rate ?? num(str(f, "fx")) : num(str(f, "fx"));
  await act(back(f), "Datos guardados.", () => updateShipment(Number(f.get("id")), {
    container: str(f, "container") ?? undefined, supplierId: Number(f.get("supplierId")) || null, origin: str(f, "origin"), port: str(f, "port") ?? "Buenaventura", blNumber: str(f, "blNumber"),
    eta: str(f, "eta"), etd: str(f, "etd"), orderedOn: str(f, "orderedOn"), releasedOn: str(f, "releasedOn"), incoterm: str(f, "incoterm") ?? "FOB",
    locationId: Number(f.get("locationId")) || undefined, notes: str(f, "notes"),
    ...(fin ? { fxRate: fx, fxAuto: auto, docDays: Number.isInteger(days) && days > 0 && days <= 90 ? days : 15 } : {}),
  }));
}

async function receive(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  const got = new Map<number, number>();
  const meters = new Map<number, number>();
  for (const [k, v] of f.entries()) if (k.startsWith("r_")) got.set(Number(k.slice(2)), Number(String(v).replace(",", ".") || 0));
  let n = 0;
  try {
    for (const [k, v] of f.entries()) {
      if (!k.startsWith("m_")) continue;
      const t = String(v).trim().toLowerCase().replace(/\s*(m|mts|metros?)$/, "");
      if (!t) continue;
      const x = parseAmount(t);
      if (!Number.isFinite(x) || x <= 0) throw new InventoryError("Escribe los metros totales como un número mayor que 0.");
      meters.set(Number(k.slice(2)), x);
    }
    const [sh] = await db.select({ loc: shipments.locationId }).from(shipments).where(eq(shipments.id, Number(f.get("id"))));
    assertLocation(me, sh?.loc);
    n = await receiveShipment(Number(f.get("id")), got, me.id, meters);
  }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back(f), "error", e.message)); throw e; }
  redirect(msg(back(f), "ok", `Recibido en bodega: ${n} productos entraron al inventario al costo puesto en bodega.`));
}

/* ── Money (administrators only) ── */

async function planAdd(f: FormData) {
  "use server";
  const me = await requireAdmin();
  const currency = (str(f, "currency") === "COP" ? "COP" : "USD") as Currency;
  await act(back(f), "Factura del proveedor registrada con su plan de pagos.", () => addInvoicePlan({
    shipmentId: Number(f.get("id")), supplierId: Number(f.get("supplierId")) || null, currency, totalCents: cents100(str(f, "total")) ?? 0,
    depositPct: Number(str(f, "pct") ?? 0), depositDue: str(f, "depDue"), balanceDue: str(f, "balDue"), fxRate: currency === "USD" ? num(str(f, "fx")) : null, userId: me.id,
  }));
}

async function costAdd(f: FormData) {
  "use server";
  const me = await requireAdmin();
  const concept = str(f, "concept") ?? "";
  const currency = (str(f, "currency") === "USD" ? "USD" : "COP") as Currency;
  const inCostRaw = str(f, "inCost");
  await act(back(f), "Gasto agregado.", () => addCost({
    shipmentId: Number(f.get("id")), concept, supplierId: Number(f.get("supplierId")) || null, description: str(f, "description"), currency,
    amountCents: cents100(str(f, "amount")) ?? 0, fxRate: currency === "USD" ? num(str(f, "fx")) : null, dueOn: str(f, "dueOn"),
    inCost: inCostRaw === "1" ? true : inCostRaw === "0" ? false : isConcept(concept) ? COST_CONCEPTS[concept].inCost : true, userId: me.id,
  }));
}

async function costEdit(f: FormData) {
  "use server";
  await requireAdmin();
  await act(back(f), "Gasto actualizado.", () => updateCost(Number(f.get("cost")), {
    dueOn: str(f, "dueOn"), amountCents: cents100(str(f, "amount")) ?? undefined, supplierId: Number(f.get("supplierId")) || null,
    ...(f.has("fx") ? { fxRate: num(str(f, "fx")) } : {}),
  }));
}

async function costVoid(f: FormData) { "use server"; const me = await requireAdmin(); await act(back(f), "Gasto anulado.", () => voidCost(Number(f.get("cost")), me.id)); }

async function payAdd(f: FormData) {
  "use server";
  const me = await requireAdmin();
  await act(back(f), "Abono registrado.", () => addPayment({
    costId: Number(f.get("cost")), paidOn: str(f, "paidOn") ?? "", amountCents: cents100(str(f, "amount")) ?? 0, fxRate: num(str(f, "fx")),
    accountId: Number(f.get("accountId")) || null, reference: str(f, "reference"), userId: me.id,
  }));
}

async function payVoid(f: FormData) { "use server"; const me = await requireAdmin(); await act(back(f), "Abono anulado.", () => voidPayment(Number(f.get("pay")), me.id)); }

async function closeCost(f: FormData) {
  "use server";
  const me = await requireAdmin();
  let n = 0;
  try { n = (await closeCosting(Number(f.get("id")), me.id)).length; }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back(f), "error", e.message)); throw e; }
  redirect(msg(back(f), "ok", n ? `Costo actualizado en ${n} ${n === 1 ? "producto" : "productos"} con lo que realmente costó el contenedor.` : "El costo del inventario ya estaba al día."));
}

const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 1000) / 10}%`);

export default async function ShipmentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireWarehouse();
  const fin = seesFinance(await currentUser());
  // Before reading the container: an automatic TRM may move with today's official one.
  const [{ id: raw }, sp, trm] = await Promise.all([params, searchParams, fin ? ensureTodayTrm() : Promise.resolve(null)]);
  const s = await getShipment(Number(raw));
  if (!s) notFound();
  const open = s.status === "transit" || s.status === "port";
  const TABS = (fin ? [["resumen", "Resumen"], ["costos", "Costos y pagos"]] : []).concat([["productos", "Productos y recepción"], ["documentos", "Documentos"]]);
  const tab = TABS.find(([k]) => k === one(sp.tab))?.[0] ?? TABS[0][0];
  const simFx = fin ? num(one(sp.fx) ?? null) : null;
  const [sups, locs, stock, packs, fc, accounts] = await Promise.all([
    listSuppliers(true), listLocations(), open && tab === "productos" ? listStock() : Promise.resolve([]), open && tab === "productos" ? activePacks() : Promise.resolve([]),
    fin ? shipmentCosting(s.id, validFx(simFx) ? simFx : null) : Promise.resolve(null), fin && tab === "costos" ? listAccounts() : Promise.resolve([]),
  ]);
  const files: ShipmentFile[] = tab === "documentos" ? await listShipmentFiles(s.id) : [];
  const fileRow = (x: ShipmentFile) => (
    <li key={x.id} className="docfile">
      <a href={`/api/imports/files/${x.id}`} {...(isOffice(x.mime) ? {} : { target: "_blank", rel: "noopener" })}>{FILE_ICON[KIND_LABEL[x.mime as FileType] ?? "PDF"]} {x.name}</a>
      <span className="muted small"> · {sizeLabel(x.bytes)} · {x.source === "whatsapp" ? "por WhatsApp" : "subido"}{x.by ? ` por ${x.by.split(" ")[0]}` : ""} {shortDay(x.createdAt.toISOString().slice(0, 10))}</span>
      <a className="small" href={`/api/imports/files/${x.id}?descargar=1`}>Descargar</a>
      <form action={fileDel}>{hidden("documentos")}<input type="hidden" name="file" value={x.id} /><button className="ghost sm" aria-label={`Borrar ${x.name}`}>✕</button></form>
    </li>
  );
  const c = fc?.costing;
  const toPrint = s.status === "received" ? s.lines.map((l) => ({ kind: "p" as const, id: l.productId, n: labelsFor(l.qtyReceived ?? 0, !allowsDecimals(l.unit)) })).filter((i) => i.n > 0) : [];
  const hidden = (t: string) => <><input type="hidden" name="id" value={s.id} /><input type="hidden" name="tab" value={t} /></>;
  const hasInvoice = !!fc?.items.some((i) => i.concept === "mercancia");
  const defaultSupplier = s.supplier;
  const units = c?.units ?? 0;
  const perHundred = c && units > 0 ? Math.round((c.fxExposureUsd * 100) / units) : 0; // COP cents per unit for +100 COP of TRM
  const avgLanded = c && units > 0 ? Math.round(c.landedTotal / units) : 0;
  // Invoice vs packing list: always against the quantities ordered (a shortage at reception is not an invoice error).
  const expectedUsd = Math.round(s.lines.reduce((t, l) => t + l.qtyExpected * (l.unitPriceUsd ?? 0) * 100, 0));
  const mismatch = c && c.invoiceUsd > 0 && expectedUsd > 0 && Math.abs(c.invoiceUsd - expectedUsd) > Math.max(100, c.invoiceUsd * 0.005);
  const today = todayISO();
  const dates = { status: s.status, orderedOn: s.orderedOn, etd: s.etd, eta: s.eta, arrivedOn: s.arrivedOn, releasedOn: s.releasedOn, receivedOn: bogotaDay(s.receivedAt) };
  const stage = stageOf(dates, today);
  const arrival = arrivalInfo(dates, today);
  const legs = legDays(dates, today);
  const itemStates = fc ? fc.items.map((i) => ({ i, st: c!.items.get(i.id)! })) : [];
  const steps = nextSteps({
    dates, today, finance: fin, container: s.container, supplier: !!s.supplierId, blNumber: !!s.blNumber, nationalized: s.nationalized,
    lines: s.lines.length, docsMissing: s.missing, docClock: s.clock,
    shortages: s.lines.filter((l) => l.qtyReceived != null && l.qtyReceived < l.qtyExpected).length,
    ...(fc && c ? {
      hasInvoice, hasFreight: fc.items.some((i) => i.concept === "flete"), hasCustoms: fc.items.some((i) => ["arancel", "agencia", "puerto", "nacionalizacion", "iva"].includes(i.concept)),
      missingFx: c.missingFx, invoiceMismatch: !!mismatch,
      overdue: itemStates.filter(({ st }) => st.balance > 0 && (st.daysLate ?? 0) > 0).length,
      dueSoon: itemStates.filter(({ st }) => st.balance > 0 && st.daysLate != null && st.daysLate <= 0 && st.daysLate >= -7).length,
      pendingCop: c.pendingCop, costClosedAt: bogotaDay(s.costClosedAt), lastPaymentOn: fc.payments.reduce<string | null>((m, p) => (!m || p.paidOn > m ? p.paidOn : m), null),
    } : {}),
  });
  const stepHref = (t: string) => (t === "datos" ? `/imports/${s.id}?tab=${tab}&editar=1#datos` : `/imports/${s.id}?tab=${t}`);
  const rec = s.status === "received" ? receptionDiff(s.lines.map((l) => ({ id: l.id, expected: l.qtyExpected, received: l.qtyReceived, landed: l.landedCents ?? c?.lines.get(l.id)?.landed ?? null }))) : null;
  const schedule = itemStates.filter(({ st }) => st.balance > 0).sort((a, b) => (a.i.dueOn ?? "9999").localeCompare(b.i.dueOn ?? "9999"));

  return (
    <>
      <PageHead title={s.container} sub={[s.supplier?.name, s.origin, s.incoterm, s.port, s.blNumber && `BL ${s.blNumber}`, `Destino ${s.location.name}`].filter(Boolean).join(" · ")}>
        <StagePill stage={stage} />
        {s.status !== "cancelled" && <NationalizedPill on={s.nationalized} />}
        <Link className="btn ghost" href="/imports">← Importaciones</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="ship-hero">
      <div className="card hero-track">
        <div className="hero-arrival">
          <span className={"tone-" + arrival.tone}>{arrival.text}</span>
          {s.status !== "cancelled" && <span className="muted small">{s.port} → {s.location.name}</span>}
        </div>
        <ShipTimeline steps={[
          { label: "Pedido", date: s.orderedOn, note: legs.produccion != null ? `${legs.produccion} d en producción` : null },
          { label: "Zarpe", date: s.etd, est: !!s.etd && s.etd > today, note: legs.mar != null ? `${legs.mar} d en el mar` : null },
          { label: "Llegada a puerto", date: s.arrivedOn ?? s.eta, est: !s.arrivedOn && !!s.eta, late: arrival.late > 0, note: legs.puerto != null ? `${legs.puerto} d en puerto` : null },
          { label: "Levante", date: s.releasedOn },
          { label: "En bodega", date: bogotaDay(s.receivedAt) },
        ]} />
        {open && (
          <div className="timeline-actions">
            {s.status === "transit" && (
              <form action={arrived} className="inline">{hidden(tab)}
                <label>Llegó a puerto el<input type="date" name="on" defaultValue={todayISO()} max={todayISO()} required /></label>
                <button className="sm">Registrar llegada</button>
              </form>
            )}
            {s.status === "port" && !s.releasedOn && (
              <form action={released} className="inline">{hidden(tab)}
                <label>Levante (salida de puerto) el<input type="date" name="on" defaultValue={todayISO()} max={todayISO()} min={s.arrivedOn ?? undefined} required /></label>
                <button className="sm">Registrar levante</button>
              </form>
            )}
            <form action={nationalize} className="inline">{hidden(tab)}
              <input type="hidden" name="on" value={s.nationalized ? "no" : "yes"} />
              <button className={"sm" + (s.nationalized ? " ghost" : "")}>{s.nationalized ? "Marcar como no nacionalizado" : "Marcar como nacionalizado"}</button>
            </form>
            {s.status === "port" && <span className="small"><DocClockPill clock={s.clock} /> <span className="muted">documentos</span></span>}
          </div>
        )}
      </div>
      {s.status !== "cancelled" && (
        <div className="card hero-steps">
          <div className="card-head-plain"><h2>Próximos pasos</h2><LevelPill level={worst(steps)} /></div>
          <StepList steps={steps} href={stepHref} max={5} />
        </div>
      )}
      </div>

      <div className="tabs">
        {TABS.map(([k, l]) => <Link key={k} className={"tab" + (tab === k ? " on" : "")} href={`/imports/${s.id}?tab=${k}`}>{l}</Link>)}
      </div>

      {/* ───────────── Resumen ───────────── */}
      {tab === "resumen" && c && fc && (
        <>
          {c.missingFx && <div className="flash error">Hay valores en dólares sin TRM. En «Editar datos» elige TRM automática o escribe una fija para ver el costo en pesos.</div>}
          {mismatch && <div className="flash error">La factura del proveedor suma {usd(c.invoiceUsd)} y la lista de productos {usd(expectedUsd)}. Revisa precios o cantidades.</div>}
          {fc.items.length === 0 && (
            <div className="card callout">
              <b>Empieza por la factura del proveedor.</b> En «Costos y pagos» registra el valor en dólares con el anticipo y el saldo; luego el flete, la nacionalización y el transporte. Aquí verás el costo real por unidad y el margen.
              <div style={{ marginTop: 10 }}><Link className="btn sm" href={`/imports/${s.id}?tab=costos`}>Registrar costos</Link></div>
            </div>
          )}
          <div className="stats">
            <div className="stat"><span>Costo puesto en bodega</span><b>{money(c.landedTotal)}</b><small>{c.vatTotal > 0 ? `+ IVA descontable ${money(c.vatTotal)}` : `${fmtQty(units)} unidades`}</small></div>
            <div className="stat"><span>Pagado</span><b>{money(c.paidCop)}</b>
              <small>{c.total > 0 ? `${pct(c.paidCop / c.total)} del total` : "—"}</small>
              <i className="meter"><span style={{ width: `${c.total > 0 ? Math.min(100, (c.paidCop / c.total) * 100) : 0}%` }} /></i></div>
            <div className={"stat" + (c.pendingCop > 0 ? " warn" : "")}><span>Por pagar</span><b>{money(c.pendingCop)}</b><small>{c.usdPending > 0 ? `${usd(c.usdPending)} a TRM ${fxFmt(simFx && validFx(simFx) ? simFx : s.fxRate ?? 0)}` : "Todo en pesos"}</small></div>
            <div className={"stat" + (c.profit < 0 ? " bad" : c.marginPct != null && c.marginPct < 0.1 ? " warn" : " good")}><span>Utilidad proyectada</span><b>{c.revenue > 0 ? money(c.profit) : "—"}</b><small>{c.revenue > 0 ? `Margen ${pct(c.marginPct)} sobre ventas de ${money(c.revenue)}` : "Pon precio de venta a los productos"}</small></div>
          </div>

          <div className="grid2" style={{ marginBottom: 16 }}>
            <div className="card">
              <h2>Composición del costo</h2>
              <CostBar groups={c.groups} total={c.landedTotal} />
              {c.goodsFromLines && c.landedTotal > 0 && <p className="muted small">Sin factura del proveedor registrada: la mercancía se valora con el costo unitario de cada producto.</p>}
            </div>
            <div className="card">
              <h2>Dólar (TRM)</h2>
              <dl className="kv">
                <dt>TRM estimada del contenedor</dt><dd>{s.fxRate ? fxFmt(s.fxRate) : <span className="pill out">Sin TRM</span>} <span className="muted small">{s.fxAuto ? "automática: la oficial de cada día" : "fija"}</span></dd>
                {trm && !s.fxAuto && <><dt>TRM oficial de hoy</dt><dd>{fxFmt(trm.rate)}</dd></>}
                <dt>TRM promedio pagada</dt><dd>{c.fxPaidAvg ? fxFmt(c.fxPaidAvg) : "—"}</dd>
                <dt>Dólares comprometidos</dt><dd>{usd(c.usdTotal)}</dd>
                <dt>Dólares por pagar</dt><dd>{usd(c.usdPending)}</dd>
                {units > 0 && c.fxExposureUsd > 0 && <><dt>Si el dólar sube $100</dt><dd>+{money(perHundred)} por unidad</dd></>}
                {c.breakEvenFx != null && <><dt>TRM de equilibrio</dt><dd><b>{fxFmt(c.breakEvenFx)}</b> <span className="muted small">por encima se pierde</span></dd></>}
              </dl>
              {c.fxExposureUsd > 0 && (
                <form className="inline" action={`/imports/${s.id}`} style={{ marginTop: 10 }}>
                  <input type="hidden" name="tab" value="resumen" />
                  <label>¿Y si la TRM es…?<input name="fx" inputMode="decimal" placeholder="Ej. 4.300" defaultValue={simFx ?? ""} /></label>
                  <button className="ghost sm">Simular</button>
                  {simFx != null && <Link className="small" href={`/imports/${s.id}?tab=resumen`}>Quitar simulación</Link>}
                </form>
              )}
              {simFx != null && validFx(simFx) && <p className="flash ok" style={{ marginTop: 10 }}>Simulación: lo que falta por pagar en dólares calculado a TRM {fxFmt(simFx)}.</p>}
            </div>
          </div>

          <div className="card flush" style={{ marginBottom: 16 }}>
            <div className="card-head"><h2>Costo y margen por producto</h2>{units > 0 && <span className="muted small">Promedio {money(avgLanded)} por unidad</span>}</div>
            {s.lines.length === 0 ? <p className="muted" style={{ padding: "0 16px" }}>Agrega los productos del contenedor.</p> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Producto</th><th className="num">Cantidad</th><th className="num hide-sm">FOB US$/u</th><th className="num">Costo puesto/u</th><th className="num">Precio venta</th><th className="num">Margen</th><th className="num hide-sm">Utilidad</th></tr></thead>
                <tbody>{s.lines.map((l) => {
                  const r = c.lines.get(l.id);
                  const q = s.status === "received" ? l.qtyReceived ?? 0 : l.qtyExpected;
                  return (
                    <tr key={l.id}>
                      <td><Link className="row" href={`/products/${l.productId}`}>{l.name}</Link><div className="muted small">{l.sku}</div></td>
                      <td className="num">{fmtQty(q)} {unitShort(l.unit)}</td>
                      <td className="num hide-sm">{l.unitPriceUsd != null ? usd(Math.round(l.unitPriceUsd * 100)) : "—"}</td>
                      <td className="num"><b>{r ? money(r.landed) : "—"}</b>{l.landedCents && r && l.landedCents !== r.landed && <div className="muted small">Entró a {money(l.landedCents)}</div>}</td>
                      <td className="num">{l.priceCents ? money(l.priceCents) : "—"}</td>
                      <td className="num">{r?.margin != null ? <span className={"pill " + (r.margin < 0 ? "out" : r.margin < 0.1 ? "low" : "in")}>{pct(r.margin)}</span> : "—"}</td>
                      <td className="num hide-sm">{r && l.priceCents ? money(r.profit) : "—"}</td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
            )}
            <p className="muted small" style={{ padding: "0 16px 14px", margin: 0 }}>
              Costo puesto en bodega = factura del proveedor + flete + seguro + nacionalización + transporte, repartido según el valor de cada producto.
              Lo pagado va a la TRM real de cada abono; lo pendiente, a la TRM estimada. El IVA de importación es descontable: no se suma al costo.
            </p>
          </div>

          {s.status === "received" && (
            <div className="card">
              <h2>Costo final en el inventario</h2>
              <p className="muted small">
                Cuando termines de pagar (o cambie la TRM de un abono), aplica el costo real al inventario. La diferencia se reparte en las unidades de este contenedor que siguen en bodega.
                {s.costClosedAt ? ` Última actualización: ${dateTime(s.costClosedAt).replace(/\.$/, "")}.` : ""}
              </p>
              <form action={closeCost}>{hidden("resumen")}
                <button>{c.pendingCop > 0 ? "Aplicar costo actual (con lo pendiente estimado)" : "Aplicar costo real al inventario"}</button>
              </form>
            </div>
          )}
        </>
      )}

      {/* ───────────── Costos y pagos ───────────── */}
      {tab === "costos" && c && fc && (
        <>
          <div className="stats">
            <div className="stat"><span>Total del contenedor</span><b>{money(c.total)}</b><small>{c.usdTotal > 0 ? `Incluye ${usd(c.usdTotal)}` : "En pesos"}</small></div>
            <div className="stat"><span>Pagado</span><b>{money(c.paidCop)}</b><small>{c.usdPaid > 0 ? `${usd(c.usdPaid)} a TRM prom. ${fxFmt(c.fxPaidAvg ?? 0)}` : "—"}</small></div>
            <div className={"stat" + (c.pendingCop > 0 ? " warn" : "")}><span>Saldo por pagar</span><b>{money(c.pendingCop)}</b><small>{c.usdPending > 0 ? `${usd(c.usdPending)} pendientes` : "—"}</small></div>
          </div>

          {schedule.length > 0 && (
            <div className="card flush" style={{ marginBottom: 12 }}>
              <div className="card-head"><h2>Calendario de pagos</h2><span className="muted small">Lo que falta, por fecha</span></div>
              <ol className="paysched">
                {schedule.map(({ i, st }) => (
                  <li key={i.id} className={(st.daysLate ?? -99) > 0 ? "late" : st.daysLate != null && st.daysLate >= -7 ? "soon" : ""}>
                    <span className="ps-date">{i.dueOn ? shortDay(i.dueOn) : "Sin fecha"}</span>
                    <span className="ps-what"><b>{i.description || conceptLabel(i.concept)}</b><span className="muted small">{i.supplier ?? "Sin beneficiario"}</span></span>
                    <span className="ps-amt"><b>{inCurrency(st.balance, i.currency)}</b>{i.currency === "USD" && <span className="muted small">{st.copPending != null ? `≈ ${money(st.copPending)}` : "sin TRM"}</span>}</span>
                    <DueBadge dueOn={i.dueOn} st={st} bare />
                  </li>
                ))}
              </ol>
            </div>
          )}

          {(Object.keys(COST_GROUPS) as CostGroup[]).map((g) => {
            const rows = fc.items.filter((i) => (isConcept(i.concept) ? COST_CONCEPTS[i.concept].group : "transporte") === g);
            if (!rows.length) return null;
            return (
              <div className="card flush" key={g} style={{ marginBottom: 12 }}>
                <div className="card-head"><h2>{COST_GROUPS[g]}</h2><span className="muted small">{money(rows.reduce((t, i) => t + (c.items.get(i.id)?.copTotal ?? c.items.get(i.id)?.copPaid ?? 0), 0))}</span></div>
                <ul className="payables">
                  {rows.map((i) => {
                    const st = c.items.get(i.id)!;
                    const pays = fc.payments.filter((p) => p.costId === i.id);
                    return (
                      <li key={i.id}>
                        <div className="pay-main">
                          <div className="pay-what">
                            <b>{i.description || conceptLabel(i.concept)}</b>
                            <div className="muted small">{[i.description ? conceptLabel(i.concept) : null, i.supplier, !i.inCost ? "no va al costo" : null].filter(Boolean).join(" · ") || "Sin beneficiario"}</div>
                            <div className="small"><DueBadge dueOn={i.dueOn} st={st} /></div>
                          </div>
                          <div className="pay-nums">
                            <div><span className="muted small">Valor</span><b>{inCurrency(st.amount, i.currency)}</b></div>
                            <div><span className="muted small">Abonado</span><b>{inCurrency(st.paid, i.currency)}</b></div>
                            <div><span className="muted small">Saldo</span><b className={st.balance ? "" : "muted"}>{inCurrency(st.balance, i.currency)}</b></div>
                            <div><span className="muted small">En pesos</span><b>{st.copTotal != null ? money(st.copTotal) : "—"}</b>
                              {i.currency === "USD" && <span className="muted small">{st.fxPaid ? `TRM pagada ${fxFmt(st.fxPaid)}` : ""}{st.fxPaid && st.balance ? " · " : ""}{st.balance ? `est. ${st.fxUsed ? fxFmt(st.fxUsed) : "sin TRM"}` : ""}</span>}</div>
                          </div>
                          <PayStatePill st={st} />
                        </div>
                        {pays.length > 0 && (
                          <ul className="abonos">{pays.map((p) => (
                            <li key={p.id}>
                              <span>{shortDate(p.paidOn)}</span><b>{inCurrency(p.amountCents, i.currency)}</b>
                              {p.fxRate && <span className="muted small">TRM {fxFmt(p.fxRate)} = {money(p.copCents)}</span>}
                              <span className="muted small">{[p.account, p.reference].filter(Boolean).join(" · ")}</span>
                              <form action={payVoid} className="push">{hidden("costos")}<input type="hidden" name="pay" value={p.id} /><button className="link small" aria-label="Anular abono">Anular</button></form>
                            </li>
                          ))}</ul>
                        )}
                        <div className="pay-actions">
                          {st.balance > 0 && (
                            <details className="edit">
                              <summary>Registrar abono</summary>
                              <form action={payAdd} className="fields">{hidden("costos")}<input type="hidden" name="cost" value={i.id} />
                                <label>Fecha<input type="date" name="paidOn" defaultValue={todayISO()} max={todayISO()} required /></label>
                                <label>Valor ({i.currency === "USD" ? "US$" : "$"})<input name="amount" inputMode="decimal" required defaultValue={String(st.balance / 100).replace(".", ",")} /></label>
                                {i.currency === "USD" && <label>TRM pagada<input name="fx" inputMode="decimal" required placeholder="Ej. 4.050,50" defaultValue={(trm?.rate ?? st.fxUsed) ? String(trm?.rate ?? st.fxUsed).replace(".", ",") : ""} title="Sugerida: la TRM oficial de hoy. Escribe la que te dio el banco." /></label>}
                                <label>Cuenta<select name="accountId" defaultValue=""><option value="">—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
                                <label>Referencia<input name="reference" placeholder="Swift, comprobante…" /></label>
                                <button>Guardar abono</button>
                              </form>
                            </details>
                          )}
                          <details className="edit">
                            <summary>Editar</summary>
                            <form action={costEdit} className="fields">{hidden("costos")}<input type="hidden" name="cost" value={i.id} />
                              <label>Valor ({i.currency === "USD" ? "US$" : "$"})<input name="amount" inputMode="decimal" defaultValue={String(st.amount / 100).replace(".", ",")} /></label>
                              <label>Vence<input type="date" name="dueOn" defaultValue={i.dueOn ?? ""} /></label>
                              <label>Beneficiario<select name="supplierId" defaultValue={i.supplierId ?? ""}><option value="">—</option>{sups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
                              {i.currency === "USD" && <label>TRM estimada de este pago<input name="fx" inputMode="decimal" defaultValue={i.fxRate ? String(i.fxRate).replace(".", ",") : ""} placeholder={s.fxRate ? `La del contenedor (${fxFmt(s.fxRate)})` : "Ej. 4.100"} /></label>}
                              <button className="ghost">Guardar</button>
                            </form>
                            {st.paid === 0 && <form action={costVoid} style={{ marginTop: 8 }}>{hidden("costos")}<input type="hidden" name="cost" value={i.id} /><button className="danger sm">Anular gasto</button></form>}
                          </details>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}

          <details className="card newship" id="agregar" open={fc.items.length === 0 || one(sp.agregar) === "1"}>
          <summary><h2>Registrar factura o gasto</h2><span className="muted small">Factura del proveedor con anticipo y saldo, flete, nacionalización, transporte…</span></summary>
          <div className="grid2">
            <div className="subcard" id="factura">
              <h2>{hasInvoice ? "Otra factura del proveedor" : "Factura del proveedor"}</h2>
              <p className="muted small">El valor total de la mercancía y cómo se paga: anticipo al hacer el pedido y saldo contra copia del BL (o lo que acuerdes).</p>
              <form action={planAdd} className="fields">{hidden("costos")}<input type="hidden" name="agregar" value="1" />
                <label>Proveedor<select name="supplierId" defaultValue={defaultSupplier?.id ?? ""}><option value="">—</option>{sups.filter((x) => x.kind === "fabricante" || x.id === defaultSupplier?.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
                <label>Moneda<select name="currency" defaultValue={defaultSupplier?.currency ?? "USD"}><option value="USD">Dólares (US$)</option><option value="COP">Pesos</option></select></label>
                <label>Valor total<input name="total" inputMode="decimal" required placeholder="Ej. 95.912" /></label>
                <label>Anticipo %<input name="pct" type="number" min="0" max="100" defaultValue={defaultSupplier?.depositPct ?? 30} /></label>
                <label>Anticipo vence<input type="date" name="depDue" defaultValue={s.orderedOn ?? todayISO()} /></label>
                <label>Saldo vence<input type="date" name="balDue" defaultValue={s.eta ?? ""} /></label>
                <label>TRM estimada<input name="fx" inputMode="decimal" placeholder={s.fxRate ? `La del contenedor (${fxFmt(s.fxRate)})` : "Ej. 4.050"} /></label>
                <button>Registrar factura</button>
              </form>
              {defaultSupplier?.paymentTerms && <p className="muted small">Condiciones de {defaultSupplier.name}: {defaultSupplier.paymentTerms}</p>}
            </div>
            <div className="subcard">
              <h2>Agregar gasto</h2>
              <p className="muted small">Flete marítimo, seguro, arancel, IVA, agencia de aduanas, puerto, transporte… Cada uno con su beneficiario y fecha de pago.</p>
              <form action={costAdd} className="fields">{hidden("costos")}<input type="hidden" name="agregar" value="1" />
                <label>Concepto<select name="concept" defaultValue="flete">{Object.entries(COST_CONCEPTS).filter(([k]) => k !== "mercancia").map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
                <label>Beneficiario<select name="supplierId" defaultValue=""><option value="">—</option>{sups.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
                <label>Detalle<input name="description" placeholder="Opcional" /></label>
                <label>Moneda<select name="currency" defaultValue="COP"><option value="COP">Pesos</option><option value="USD">Dólares (US$)</option></select></label>
                <label>Valor<input name="amount" inputMode="decimal" required placeholder="Ej. 3.800 o 12.500.000" /></label>
                <label>Vence<input type="date" name="dueOn" /></label>
                <label>TRM estimada (si es en US$)<input name="fx" inputMode="decimal" placeholder="La del contenedor" /></label>
                <label>¿Va al costo del producto?<select name="inCost" defaultValue=""><option value="">Automático (el IVA no)</option><option value="1">Sí</option><option value="0">No</option></select></label>
                <button>Agregar gasto</button>
              </form>
            </div>
          </div>
          </details>
        </>
      )}

      {/* ───────────── Productos y recepción ───────────── */}
      {tab === "productos" && (
        <>
          {s.status === "received" && (
            <div className="card">
              <p style={{ marginTop: 0 }}>Recibido en bodega {s.receivedAt ? dateTime(s.receivedAt) : ""}{s.receivedByName ? ` por ${s.receivedByName}` : ""}.</p>
              {rec && (
                <div className="recsum">
                  <div><span>Llegó</span><b>{rec.fillPct != null ? `${Math.round(rec.fillPct * 1000) / 10}%` : "—"}</b><small className="muted">{fmtQty(rec.received)} de {fmtQty(rec.expected)} unidades</small></div>
                  <div className={rec.short ? "bad" : ""}><span>Faltantes</span><b>{rec.short ? `${rec.short} ${rec.short === 1 ? "producto" : "productos"}` : "Ninguno"}</b>{fin && rec.shortValue > 0 && <small>Valen {money(rec.shortValue)} a costo puesto: reclámalos al proveedor</small>}</div>
                  <div><span>Sobrantes</span><b>{rec.over ? `${rec.over} ${rec.over === 1 ? "producto" : "productos"}` : "Ninguno"}</b>{fin && rec.overValue > 0 && <small className="muted">{money(rec.overValue)} a costo puesto</small>}</div>
                </div>
              )}
              {toPrint.length > 0 && <Link className="btn" href={labelsHref(toPrint)}>Imprimir etiquetas de lo recibido ({toPrint.reduce((t, i) => t + i.n, 0)})</Link>}
            </div>
          )}
          <div className="card flush">
            <div className="card-head"><h2>Productos del contenedor</h2>{fin && c && c.linesUsd > 0 && <span className="muted small">Lista de empaque {usd(c.linesUsd)}</span>}</div>
            {s.lines.length === 0 ? <p className="muted" style={{ padding: "0 16px" }}>Agrega lo que trae según la lista de empaque.</p> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Producto</th><th className="num">Esperado</th>{s.status === "received" && <th className="num">Recibido</th>}{fin && <><th className="num">FOB US$/u</th><th className="num">Costo puesto/u</th></>}{open && <th />}</tr></thead>
                <tbody>{s.lines.map((l) => {
                  const diff = l.qtyReceived != null ? l.qtyReceived - l.qtyExpected : 0;
                  return (
                    <tr key={l.id}>
                      <td><Link className="row" href={`/products/${l.productId}`}>{l.name}</Link><div className="muted small">{l.sku}</div></td>
                      <td className="num">{fmtQty(l.qtyExpected)} {unitShort(l.unit)}</td>
                      {s.status === "received" && <td className="num">{fmtQty(l.qtyReceived ?? 0)}{diff !== 0 && <div><span className={"pill " + (diff < 0 ? "out" : "in")}>{diff > 0 ? "+" : ""}{fmtQty(diff)}</span></div>}</td>}
                      {fin && <><td className="num">{l.unitPriceUsd != null ? usd(Math.round(l.unitPriceUsd * 100)) : "—"}</td><td className="num">{c?.lines.get(l.id) ? money(c.lines.get(l.id)!.landed) : "—"}</td></>}
                      {open && (
                        <td className="row-actions">
                          <details className="edit inline-edit"><summary aria-label={`Editar ${l.name}`}>Editar</summary>
                            <form action={lineEdit} className="fields">{hidden("productos")}<input type="hidden" name="line" value={l.id} />
                              <label>Cantidad<input name="qty" inputMode="decimal" defaultValue={String(l.qtyExpected)} /></label>
                              {fin && <label>FOB US$/u<input name="usd" inputMode="decimal" defaultValue={l.unitPriceUsd != null ? String(l.unitPriceUsd).replace(".", ",") : ""} /></label>}
                              <button className="sm">Guardar</button>
                            </form>
                          </details>
                          <form action={lineDel}>{hidden("productos")}<input type="hidden" name="line" value={l.id} /><button className="ghost sm" aria-label="Quitar">✕</button></form>
                        </td>
                      )}
                    </tr>
                  );
                })}</tbody>
              </table></div>
            )}
            {open && (
              <form action={lineAdd} className="fields" style={{ padding: "4px 16px 16px" }}>{hidden("productos")}
                <label>Código o SKU<input name="code" placeholder="Escanea o escribe" autoComplete="off" /></label>
                <label>…o producto<select name="productId" defaultValue=""><option value="">— Elegir —</option>{stock.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></label>
                <label>Cantidad<input name="qty" inputMode="decimal" required placeholder="Ej. 4.120 cobijas" /></label>
                {fin && <label>Precio FOB por unidad (US$)<input name="usd" inputMode="decimal" placeholder="Ej. 5,82" /></label>}
                <button>Agregar producto</button>
              </form>
            )}
          </div>

          {open && s.lines.length > 0 && (
            <div className="card">
              <h2>Recibir en {s.location.name}</h2>
              <p className="muted small">Cuenta lo que bajó del contenedor. Escanea cada rollo o paquete (suma 1) o escribe metros y kilos. Al confirmar, todo entra al inventario al costo puesto en bodega.{s.lines.some((l) => l.metersAvg && l.unit === "rollo") ? " En las telas con metraje promedio, escribe los metros totales que trajeron sus rollos: el promedio de metros por rollo se actualiza solo." : ""}</p>
              <form action={receive}>{hidden("productos")}
                <ScanToRow hint="Escanea aquí los productos que van bajando" rows={s.lines.map((l) => ({ codes: [l.barcode ?? "", l.sku], input: `r_${l.id}`, label: l.name, whole: !allowsDecimals(l.unit), packs: packs.filter((k) => k.productId === l.productId).map((k) => ({ code: k.barcode, qty: k.qty, label: packLabel(k, l.unit) })) }))} />
                <div className="table-wrap"><table>
                  <thead><tr><th>Producto</th><th className="num">Esperado</th><th className="num" style={{ width: 160 }}>Recibido</th>{s.lines.some((l) => l.metersAvg && l.unit === "rollo") ? <th className="num" style={{ width: 170 }}>Metros totales</th> : null}</tr></thead>
                  <tbody>{s.lines.map((l) => (
                    <tr key={l.id}>
                      <td><b>{l.name}</b><div className="muted small">{l.sku}{l.barcode ? ` · ${l.barcode}` : ""}</div></td>
                      <td className="num">{fmtQty(l.qtyExpected)} {unitShort(l.unit)}</td>
                      <td className="num"><input name={`r_${l.id}`} inputMode="decimal" defaultValue={String(l.qtyExpected)} style={{ maxWidth: 120, textAlign: "right" }} aria-label={`Recibido de ${l.name}`} /></td>
                      {s.lines.some((x) => x.metersAvg && x.unit === "rollo") ? <td className="num">{l.metersAvg && l.unit === "rollo"
                        ? <input name={`m_${l.id}`} inputMode="decimal" placeholder="Opcional · Ej. 15.000" style={{ maxWidth: 150, textAlign: "right" }} aria-label={`Metros totales de ${l.name}`} />
                        : null}</td> : null}
                    </tr>
                  ))}</tbody>
                </table></div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
                  <span className="muted small">{s.missing > 0 ? `Ojo: ${s.missing === 1 ? "falta 1 documento" : `faltan ${s.missing} documentos`}; puedes recibir igual.` : "Documentos completos."}</span>
                  <button>Confirmar recepción</button>
                </div>
              </form>
            </div>
          )}
        </>
      )}

      {/* ───────────── Documentos ───────────── */}
      {tab === "documentos" && (
        <div className="grid2" style={{ marginBottom: 16 }}>
          <div className="card">
            <h2>Plazo de documentos</h2>
            {s.status === "received" ? <p>Contenedor recibido en bodega.</p> : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                  <DocClockPill clock={s.clock} />
                  {"due" in s.clock && s.clock.due && <span className="muted small">Fecha límite {shortDate(s.clock.due)}</span>}
                </div>
                <DocClockBar clock={s.clock} days={s.docDays} />
                <p className="muted small" style={{ marginBottom: 0 }}>
                  {s.arrivedOn ? `Llegó a ${s.port} el ${shortDate(s.arrivedOn)}. Hay ${s.docDays} días para entregar los documentos.` : s.eta ? `Llegada estimada ${shortDate(s.eta)}. El plazo empieza al llegar a puerto.` : "Sin fecha de llegada estimada."}
                </p>
              </>
            )}
          </div>
          <div className="card flush">
            <div className="card-head"><h2>Documentos</h2><span className="muted small">{s.docs.filter((d) => d.receivedOn).length} de {s.docs.length}</span></div>
            <ul className="doclist">{s.docs.map((d) => (
              <li key={d.id} className={d.receivedOn ? "done" : ""}>
                <span className="check" aria-hidden>{d.receivedOn ? "✓" : ""}</span>
                <div className="grow">
                  <b>{d.label}</b>{!d.required && <span className="muted small"> · opcional</span>}
                  <div className="muted small">{d.receivedOn ? `Recibido ${shortDate(d.receivedOn)}${d.number ? ` · N.º ${d.number}` : ""}` : "Pendiente"}</div>
                </div>
                {d.receivedOn ? (
                  <form action={docOff}>{hidden("documentos")}<input type="hidden" name="doc" value={d.id} /><button className="ghost sm">Deshacer</button></form>
                ) : (
                  <form action={docOn} className="inline docform">{hidden("documentos")}<input type="hidden" name="doc" value={d.id} />
                    <input name="number" placeholder="N.º (opcional)" aria-label={`Número de ${d.label}`} />
                    <input type="date" name="on" defaultValue={todayISO()} max={todayISO()} aria-label="Fecha de recibido" />
                    <button className="sm">Recibido</button>
                  </form>
                )}
                {d.kind === "other" && !d.receivedOn && !filesOf(files, d.id).length && <form action={docDel}>{hidden("documentos")}<input type="hidden" name="doc" value={d.id} /><button className="ghost sm" aria-label="Quitar">✕</button></form>}
                <div className="docfiles">
                  {filesOf(files, d.id).length > 0 && <ul>{filesOf(files, d.id).map(fileRow)}</ul>}
                  <DocFileUpload shipmentId={s.id} docId={d.id} label={filesOf(files, d.id).length ? "Agregar otro" : "Subir archivo"} upload={fileUpload} />
                </div>
              </li>
            ))}</ul>
            <div className="docfiles loose">
              <b className="small">Otros archivos del contenedor</b>
              {looseFiles(files).length > 0 && <ul>{looseFiles(files).map(fileRow)}</ul>}
              <DocFileUpload shipmentId={s.id} label="Subir otro archivo" upload={fileUpload} />
              <p className="muted small">PDF, fotos, Word o Excel, hasta 4 MB cada uno. Al subir un archivo a un documento, queda marcado como recibido. Sofía los envía por WhatsApp cuando se los piden («mándame los documentos del contenedor {s.container}»), y también guarda los que le reenvíen, varios a la vez y de cualquier documento (si no está en la lista, lo crea).</p>
            </div>
            <form action={docAdd} className="inline" style={{ padding: "0 16px 14px" }}>{hidden("documentos")}
              <label>Otro documento<input name="label" placeholder="Certificado de origen, póliza…" /></label>
              <label className="row-check"><input type="checkbox" name="required" value="1" /> Obligatorio</label>
              <button className="ghost sm">Agregar</button>
            </form>
          </div>
        </div>
      )}

      <div className="card">
        <details className="edit" id="datos" open={one(sp.editar) === "1"}>
          <summary>Editar datos del contenedor</summary>
          <form action={edit} className="fields" style={{ marginTop: 6 }}>{hidden(tab)}
            <label>N.º de contenedor<input name="container" defaultValue={s.container.startsWith("POR ASIGNAR") ? "" : s.container} placeholder={s.container} autoCapitalize="characters" /></label>
            <label>Proveedor<select name="supplierId" defaultValue={s.supplierId ?? ""}><option value="">—</option>{sups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Origen<input name="origin" defaultValue={s.origin ?? ""} /></label>
            <label>Incoterm<select name="incoterm" defaultValue={s.incoterm}>{INCOTERMS.map((x) => <option key={x}>{x}</option>)}</select></label>
            <label>Puerto<input name="port" defaultValue={s.port} /></label>
            <label>N.º de BL<input name="blNumber" defaultValue={s.blNumber ?? ""} /></label>
            <label>Fecha de pedido<input type="date" name="orderedOn" defaultValue={s.orderedOn ?? ""} /></label>
            <label>Zarpe (ETD)<input type="date" name="etd" defaultValue={s.etd ?? ""} /></label>
            <label>Llegada estimada (ETA)<input type="date" name="eta" defaultValue={s.eta ?? ""} /></label>
            <label>Levante<input type="date" name="releasedOn" defaultValue={s.releasedOn ?? ""} max={todayISO()} /></label>
            {s.status !== "received" && <label>Bodega de destino<select name="locationId" defaultValue={s.locationId}>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
            {fin && <label>TRM estimada<select name="fxMode" defaultValue={s.fxAuto ? "auto" : "fixed"}><option value="auto">Automática: la oficial de cada día{trm ? ` (hoy ${fxFmt(trm.rate)})` : ""}</option><option value="fixed">Fija: la que escriba</option></select></label>}
            {fin && <label>TRM fija (COP por US$)<input name="fx" inputMode="decimal" defaultValue={s.fxRate ? String(s.fxRate).replace(".", ",") : ""} placeholder="Ej. 4.050" /></label>}
            {fin && <label>Días para documentos<input name="docDays" type="number" min="1" max="90" defaultValue={s.docDays} /></label>}
            <label>Notas<input name="notes" defaultValue={s.notes ?? ""} /></label>
            <button>Guardar</button>
          </form>
        </details>
        {open && (
          <form action={cancel} style={{ marginTop: 14 }}>{hidden(tab)}
            <button className="danger sm">Anular contenedor</button>
          </form>
        )}
      </div>
    </>
  );
}
