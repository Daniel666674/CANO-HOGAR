import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser, requireUser, seesFinance } from "@/lib/session";
import { InventoryError, findByCode, listLocations, listStock, listSuppliers } from "@/lib/inventory";
import {
  addDoc, addLine, cancelShipment, getShipment, markArrived, receiveShipment, removeDoc, removeLine, setDoc, updateShipment,
} from "@/lib/imports";
import { parseAmount } from "@/lib/csv";
import { dateTime, fmtQty, money, todayISO } from "@/lib/format";
import { allowsDecimals, unitShort } from "@/lib/units";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { DocClockBar, DocClockPill, ShipmentPill } from "@/components/imports-ui";
import { ScanToRow } from "@/components/ScanToRow";
import { activePacks, packLabel } from "@/lib/codes";
import { labelsFor, labelsHref } from "@/lib/labels";

export const dynamic = "force-dynamic";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim() || null;
const money100 = (v: string | null) => { const n = v ? parseAmount(v) : NaN; return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null; };

async function act(back: string, ok: string, fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", ok));
}
const back = (f: FormData) => `/imports/${Number(f.get("id"))}`;

async function arrived(f: FormData) { "use server"; await requireUser(); await act(back(f), "Llegada registrada: empieza a contar el plazo de documentos.", () => markArrived(Number(f.get("id")), str(f, "on") ?? "")); }
async function docOn(f: FormData) { "use server"; await requireUser(); await act(back(f), "Documento marcado como recibido.", () => setDoc(Number(f.get("doc")), { receivedOn: str(f, "on") ?? todayISO(), number: str(f, "number") })); }
async function docOff(f: FormData) { "use server"; await requireUser(); await act(back(f), "Documento marcado como pendiente.", () => setDoc(Number(f.get("doc")), { receivedOn: null })); }
async function docAdd(f: FormData) { "use server"; await requireUser(); await act(back(f), "Documento agregado.", () => addDoc(Number(f.get("id")), str(f, "label") ?? "", f.get("required") === "1")); }
async function docDel(f: FormData) { "use server"; await requireUser(); await act(back(f), "Documento quitado.", () => removeDoc(Number(f.get("doc")))); }
async function lineDel(f: FormData) { "use server"; await requireUser(); await act(back(f), "Producto quitado.", () => removeLine(Number(f.get("line")))); }
async function cancel(f: FormData) { "use server"; await requireUser(); await act(back(f), "Contenedor anulado.", () => cancelShipment(Number(f.get("id")))); }

async function lineAdd(f: FormData) {
  "use server";
  const me = await requireUser();
  const code = str(f, "code");
  const pid = Number(f.get("productId")) || (code ? await findByCode(code) : null);
  if (!pid) redirect(msg(back(f), "error", code ? `No encontré el producto «${code}».` : "Elige un producto."));
  const q = Number(String(f.get("qty") ?? "").replace(",", "."));
  await act(back(f), "Producto agregado.", () => addLine(Number(f.get("id")), pid!, q, seesFinance(me) ? money100(str(f, "cost")) : null));
}

async function edit(f: FormData) {
  "use server";
  const me = await requireUser();
  const fin = seesFinance(me);
  const days = Number(f.get("docDays"));
  await act(back(f), "Datos guardados.", () => updateShipment(Number(f.get("id")), {
    supplierId: Number(f.get("supplierId")) || null, origin: str(f, "origin"), port: str(f, "port") ?? "Buenaventura", blNumber: str(f, "blNumber"),
    eta: str(f, "eta"), locationId: Number(f.get("locationId")) || undefined, notes: str(f, "notes"),
    ...(fin ? { freightCents: money100(str(f, "freight")), dutiesCents: money100(str(f, "duties")), docDays: Number.isInteger(days) && days > 0 && days <= 90 ? days : 15 } : {}),
  }));
}

async function receive(f: FormData) {
  "use server";
  const me = await requireUser();
  const got = new Map<number, number>();
  for (const [k, v] of f.entries()) if (k.startsWith("r_")) got.set(Number(k.slice(2)), Number(String(v).replace(",", ".") || 0));
  let n = 0;
  try { n = await receiveShipment(Number(f.get("id")), got, me.id); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back(f), "error", e.message)); throw e; }
  redirect(msg(back(f), "ok", `Recibido en bodega: ${n} productos entraron al inventario.`));
}

export default async function ShipmentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const s = await getShipment(Number(raw));
  if (!s) notFound();
  const fin = seesFinance(await currentUser());
  const open = s.status === "transit" || s.status === "port";
  const [sups, locs, stock, packs] = await Promise.all([listSuppliers(true), listLocations(), open ? listStock() : Promise.resolve([]), open ? activePacks() : Promise.resolve([])]);
  const toPrint = s.status === "received" ? s.lines.map((l) => ({ kind: "p" as const, id: l.productId, n: labelsFor(l.qtyReceived ?? 0, !allowsDecimals(l.unit)) })).filter((i) => i.n > 0) : [];
  const goods = s.lines.reduce((t, l) => t + (l.qtyReceived ?? l.qtyExpected) * l.unitCostCents, 0);
  const extra = (s.freightCents ?? 0) + (s.dutiesCents ?? 0);

  return (
    <>
      <PageHead title={s.container} sub={[s.supplier?.name, s.origin, s.port, s.blNumber && `BL ${s.blNumber}`, `Destino ${s.location.name}`].filter(Boolean).join(" · ")}>
        <ShipmentPill status={s.status} />
        <Link className="btn ghost" href="/imports">← Importaciones</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Plazo de documentos</h2>
          {s.status === "received" ? (
            <>
              <p>Recibido en bodega {s.receivedAt ? dateTime(s.receivedAt) : ""}{s.receivedByName ? ` por ${s.receivedByName}` : ""}.</p>
              {toPrint.length > 0 && <Link className="btn" href={labelsHref(toPrint)}>Imprimir etiquetas de lo recibido ({toPrint.reduce((t, i) => t + i.n, 0)})</Link>}
            </>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                <DocClockPill clock={s.clock} />
                {"due" in s.clock && s.clock.due && <span className="muted small">Fecha límite {shortDate(s.clock.due)}</span>}
              </div>
              <DocClockBar clock={s.clock} days={s.docDays} />
              <p className="muted small" style={{ marginBottom: 0 }}>
                {s.arrivedOn ? `Llegó a ${s.port} el ${shortDate(s.arrivedOn)}. Hay ${s.docDays} días para entregar los documentos.` : s.eta ? `Llegada estimada ${shortDate(s.eta)}.` : "Sin fecha de llegada estimada."}
              </p>
              {s.status === "transit" && (
                <form action={arrived} className="inline" style={{ marginTop: 12 }}>
                  <input type="hidden" name="id" value={s.id} />
                  <label>Llegó a puerto el<input type="date" name="on" defaultValue={todayISO()} max={todayISO()} required /></label>
                  <button className="sm">Registrar llegada</button>
                </form>
              )}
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
                <form action={docOff}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="doc" value={d.id} /><button className="ghost sm">Deshacer</button></form>
              ) : (
                <form action={docOn} className="inline docform">
                  <input type="hidden" name="id" value={s.id} /><input type="hidden" name="doc" value={d.id} />
                  <input name="number" placeholder="N.º (opcional)" aria-label={`Número de ${d.label}`} />
                  <input type="date" name="on" defaultValue={todayISO()} max={todayISO()} aria-label="Fecha de recibido" />
                  <button className="sm">Recibido</button>
                </form>
              )}
              {d.kind === "other" && !d.receivedOn && <form action={docDel}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="doc" value={d.id} /><button className="ghost sm" aria-label="Quitar">✕</button></form>}
            </li>
          ))}</ul>
          <form action={docAdd} className="inline" style={{ padding: "0 16px 14px" }}>
            <input type="hidden" name="id" value={s.id} />
            <label>Otro documento<input name="label" placeholder="Certificado de origen, póliza…" /></label>
            <label className="row-check"><input type="checkbox" name="required" value="1" /> Obligatorio</label>
            <button className="ghost sm">Agregar</button>
          </form>
        </div>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Productos del contenedor</h2>{fin && goods > 0 && <span className="muted small">Mercancía {money(goods)}{extra ? ` + gastos ${money(extra)}` : ""}</span>}</div>
        {s.lines.length === 0 ? <p className="muted" style={{ padding: "0 16px" }}>Agrega lo que trae según la lista de empaque.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Esperado</th>{s.status === "received" && <th className="num">Recibido</th>}{fin && <><th className="num">Costo unit.</th><th className="num">Costo puesto en bodega</th></>}{open && <th />}</tr></thead>
            <tbody>{s.lines.map((l) => {
              const diff = l.qtyReceived != null ? l.qtyReceived - l.qtyExpected : 0;
              return (
                <tr key={l.id}>
                  <td><Link className="row" href={`/products/${l.productId}`}>{l.name}</Link><div className="muted small">{l.sku}</div></td>
                  <td className="num">{fmtQty(l.qtyExpected)} {unitShort(l.unit)}</td>
                  {s.status === "received" && <td className="num">{fmtQty(l.qtyReceived ?? 0)}{diff !== 0 && <div><span className={"pill " + (diff < 0 ? "out" : "in")}>{diff > 0 ? "+" : ""}{fmtQty(diff)}</span></div>}</td>}
                  {fin && <><td className="num">{money(l.unitCostCents)}</td><td className="num">{money(s.landed.get(l.id) ?? l.unitCostCents)}</td></>}
                  {open && <td><form action={lineDel}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="line" value={l.id} /><button className="ghost sm" aria-label="Quitar">✕</button></form></td>}
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
        {open && (
          <form action={lineAdd} className="fields" style={{ padding: "4px 16px 16px" }}>
            <input type="hidden" name="id" value={s.id} />
            <label>Código o SKU<input name="code" placeholder="Escanea o escribe" autoComplete="off" /></label>
            <label>…o producto<select name="productId" defaultValue=""><option value="">— Elegir —</option>{stock.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></label>
            <label>Cantidad<input name="qty" inputMode="decimal" required placeholder="Ej. 18 rollos o 4200 kg" /></label>
            {fin && <label>Costo unitario (COP)<input name="cost" inputMode="numeric" placeholder="Por defecto el actual" /></label>}
            <button>Agregar producto</button>
          </form>
        )}
        {fin && s.lines.length > 0 && <p className="muted small" style={{ padding: "0 16px 14px", margin: 0 }}>El costo puesto en bodega reparte el flete y la nacionalización según el valor de cada producto. Al recibir, queda como el costo del producto.</p>}
      </div>

      {open && s.lines.length > 0 && (
        <div className="card">
          <h2>Recibir en {s.location.name}</h2>
          <p className="muted small">Cuenta lo que bajó del contenedor. Escanea cada rollo o paquete (suma 1) o escribe metros y kilos. Al confirmar, todo entra al inventario en un solo paso.</p>
          <form action={receive}>
            <input type="hidden" name="id" value={s.id} />
            <ScanToRow hint="Escanea aquí los productos que van bajando" rows={s.lines.map((l) => ({ codes: [l.barcode ?? "", l.sku], input: `r_${l.id}`, label: l.name, whole: !allowsDecimals(l.unit), packs: packs.filter((k) => k.productId === l.productId).map((k) => ({ code: k.barcode, qty: k.qty, label: packLabel(k, l.unit) })) }))} />
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Esperado</th><th className="num" style={{ width: 160 }}>Recibido</th></tr></thead>
              <tbody>{s.lines.map((l) => (
                <tr key={l.id}>
                  <td><b>{l.name}</b><div className="muted small">{l.sku}{l.barcode ? ` · ${l.barcode}` : ""}</div></td>
                  <td className="num">{fmtQty(l.qtyExpected)} {unitShort(l.unit)}</td>
                  <td className="num"><input name={`r_${l.id}`} inputMode="decimal" defaultValue={String(l.qtyExpected)} style={{ maxWidth: 120, textAlign: "right" }} aria-label={`Recibido de ${l.name}`} /></td>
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

      <div className="card">
        <details className="edit">
          <summary>Editar datos{fin ? " y gastos de importación" : ""}</summary>
          <form action={edit} className="fields" style={{ marginTop: 6 }}>
            <input type="hidden" name="id" value={s.id} />
            <label>Proveedor<select name="supplierId" defaultValue={s.supplierId ?? ""}><option value="">—</option>{sups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label>Origen<input name="origin" defaultValue={s.origin ?? ""} /></label>
            <label>Puerto<input name="port" defaultValue={s.port} /></label>
            <label>N.º de BL<input name="blNumber" defaultValue={s.blNumber ?? ""} /></label>
            <label>ETA<input type="date" name="eta" defaultValue={s.eta ?? ""} /></label>
            {s.status !== "received" && <label>Bodega de destino<select name="locationId" defaultValue={s.locationId}>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
            {fin && <label>Flete internacional (COP)<input name="freight" inputMode="numeric" defaultValue={s.freightCents ? s.freightCents / 100 : ""} /></label>}
            {fin && <label>Nacionalización y transporte (COP)<input name="duties" inputMode="numeric" defaultValue={s.dutiesCents ? s.dutiesCents / 100 : ""} placeholder="Aranceles, IVA, agencia, camión" /></label>}
            {fin && <label>Días para documentos<input name="docDays" type="number" min="1" max="90" defaultValue={s.docDays} /></label>}
            <label>Notas<input name="notes" defaultValue={s.notes ?? ""} /></label>
            <button>Guardar</button>
          </form>
          {fin && s.status === "received" && <p className="muted small">Cambiar los gastos después de recibir no modifica los costos ya registrados.</p>}
        </details>
        {open && (
          <form action={cancel} style={{ marginTop: 14 }}>
            <input type="hidden" name="id" value={s.id} />
            <button className="danger sm">Anular contenedor</button>
          </form>
        )}
      </div>
    </>
  );
}
