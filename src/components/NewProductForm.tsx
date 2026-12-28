"use client";
// New product, the way it arrives: by the roll, by the bale (bulto) or by the unit. The fields change with the choice,
// and the box at the bottom shows, while typing, exactly what will be saved ("4 bultos × 30 + 2 sueltas = 122 und")
// or what is wrong, with the same checks the server runs.
import { useMemo, useState } from "react";
import { planNewProduct, type NewProductInput, type Presentation } from "@/lib/new-product-plan";
import { parseAmount } from "@/lib/csv";

type Opt = { id: number; name: string };

const num = (v: string) => {
  const t = v.trim().toLowerCase().replace(/\s*(m|mts?|metros?|und|unidades|u)$/, "");
  return t ? parseAmount(t) : undefined;
};
const cop = (cents: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);

const KINDS: { k: Presentation; title: string; sub: string }[] = [
  { k: "rollo", title: "Rollos", sub: "Telas: cuántos rollos y sus metros" },
  { k: "bulto", title: "Bultos", sub: "Cobijas, colchas: bultos de N unidades" },
  { k: "unidad", title: "Unidades", sub: "Se cuentan una por una" },
  { k: "otra", title: "Otra", sub: "Metro, kilo, m² o paquete" },
];

export function NewProductForm({ action, suppliers, locations, categories, finance }: {
  action: (f: FormData) => void; suppliers: Opt[]; locations: Opt[]; categories: string[]; finance: boolean;
}) {
  const [kind, setKind] = useState<Presentation>("rollo");
  const [mode, setMode] = useState<"fijo" | "promedio">("fijo");
  const [v, setV] = useState<Record<string, string>>({ moneyRollo: "rollo", moneyBulto: "bulto", otherUnit: "m" });
  const set = (k: string) => (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value }));
  const field = (k: string) => ({ name: k, value: v[k] ?? "", onChange: set(k) });

  const input: NewProductInput = {
    presentation: kind, name: v.name?.trim() || "(nombre)", // the name is checked when saving
    rolls: num(v.rolls ?? ""), metersMode: mode, metersPerRoll: num(v.metersPerRoll ?? "") ?? null, totalMeters: num(v.totalMeters ?? "") ?? null,
    bultos: num(v.bultos ?? ""), perBulto: num(v.perBulto ?? ""), looseUnits: num(v.looseUnits ?? ""),
    units: num(v.units ?? ""), otherUnit: v.otherUnit,
    cost: finance ? num(v.cost ?? "") ?? null : null, price: finance ? num(v.price ?? "") ?? null : null,
    moneyPer: kind === "rollo" ? v.moneyRollo : kind === "bulto" ? v.moneyBulto : undefined,
  };
  const check = useMemo(() => {
    try { return { plan: planNewProduct(input), error: null }; }
    catch (e) { return { plan: null, error: (e as Error).message }; }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(input)]);
  const plan = check.plan;
  const base = plan ? (plan.unit === "rollo" ? "rollo" : plan.unit === "und" ? "unidad" : plan.unit === "m2" ? "m²" : plan.unit) : "";

  return (
    <form action={action} className="fields">
      <input type="hidden" name="presentation" value={kind} />
      <input type="hidden" name="metersMode" value={mode} />
      <fieldset style={{ border: 0, padding: 0, margin: 0, gridColumn: "1 / -1" }}>
        <legend className="small muted" style={{ marginBottom: 6 }}>¿Cómo llega este producto?</legend>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
          {KINDS.map((o) => (
            <button key={o.k} type="button" onClick={() => { if (o.k !== kind) { setKind(o.k); setV((s) => ({ ...s, cost: "", price: "" })); } }} aria-pressed={kind === o.k}
              className={kind === o.k ? "" : "ghost"} style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2, textAlign: "left", padding: "10px 12px", height: "auto" }}>
              <b style={{ display: "block" }}>{o.title}</b><span className="small" style={{ opacity: 0.8 }}>{o.sub}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <label>Nombre<input {...field("name")} required placeholder={kind === "rollo" ? "Ej. Jacquard gris" : kind === "bulto" ? "Ej. Colcha estampada doble" : "Ej. Toallón blanco"} /></label>
      <label>Categoría<input {...field("category")} list="np-cats" placeholder="Telas, Colchas, Cobijas…" /></label>
      <datalist id="np-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>

      {kind === "rollo" && (<>
        <label>¿Cuántos rollos llegan?<input {...field("rolls")} inputMode="numeric" placeholder="Ej. 845 · 0 si no hay todavía" /></label>
        <label>¿Todos los rollos miden igual?
          <select value={mode} onChange={(e) => setMode(e.target.value as "fijo" | "promedio")} aria-label="Medida de los rollos">
            <option value="fijo">Sí, todos miden lo mismo</option>
            <option value="promedio">No, varían (se lleva un promedio)</option>
          </select>
        </label>
        {mode === "fijo"
          ? <label>Metros por rollo<input {...field("metersPerRoll")} inputMode="decimal" placeholder="Ej. 100" /></label>
          : <label>Metros totales de los rollos que llegan<input {...field("totalMeters")} inputMode="decimal" placeholder="Ej. 61.000" /></label>}
      </>)}

      {kind === "bulto" && (<>
        <label>¿Cuántos bultos llegan?<input {...field("bultos")} inputMode="numeric" placeholder="Ej. 4" /></label>
        <label>Unidades por bulto<input {...field("perBulto")} inputMode="numeric" required placeholder="Ej. 30" /></label>
        <label>Unidades sueltas (fuera de bultos)<input {...field("looseUnits")} inputMode="numeric" placeholder="Ej. 2 · opcional" /></label>
      </>)}

      {kind === "unidad" && <label>¿Cuántas unidades llegan?<input {...field("units")} inputMode="numeric" placeholder="Ej. 952" /></label>}

      {kind === "otra" && (<>
        <label>Unidad<select {...field("otherUnit")}><option value="m">Metro</option><option value="kg">Kilo</option><option value="m2">Metro cuadrado</option><option value="paq">Paquete</option></select></label>
        <label>¿Cuánto llega?<input {...field("units")} inputMode="decimal" placeholder="Ej. 120,5" /></label>
      </>)}

      <label>Bodega donde entra<select name="locationId">{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label>Referencia<input {...field("reference")} placeholder="Factura o contenedor · opcional" /></label>

      {finance && (<>
        <label>Costo{kind === "rollo" ? (v.moneyRollo === "metro" ? " por metro" : " por rollo") : kind === "bulto" ? (v.moneyBulto === "unidad" ? " por unidad" : " por bulto") : " por unidad"} (COP)
          <input {...field("cost")} inputMode="decimal" placeholder="Opcional" /></label>
        <label>Precio de venta{kind === "rollo" ? (v.moneyRollo === "metro" ? " por metro" : " por rollo") : kind === "bulto" ? (v.moneyBulto === "unidad" ? " por unidad" : " por bulto") : " por unidad"} (COP)
          <input {...field("price")} inputMode="decimal" placeholder="Opcional" /></label>
        {kind === "rollo" && <label>Costo y precio van por<select {...field("moneyRollo")}><option value="rollo">Rollo</option><option value="metro">Metro</option></select></label>}
        {kind === "bulto" && <label>Costo y precio van por<select {...field("moneyBulto")}><option value="bulto">Bulto</option><option value="unidad">Unidad</option></select></label>}
      </>)}

      <label>Stock mínimo (en {kind === "rollo" ? "rollos" : kind === "otra" ? "la unidad elegida" : "unidades"})<input {...field("reorderPoint")} inputMode="decimal" placeholder="0" /></label>
      <label>Proveedor<select name="supplierId" defaultValue=""><option value="">— Sin proveedor —</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>SKU<input {...field("sku")} placeholder="Vacío = se crea solo" /></label>
      <label>Código de barras<input {...field("barcode")} inputMode="numeric" placeholder="Vacío = se crea uno interno" /></label>

      <div className="card" style={{ gridColumn: "1 / -1", margin: 0, background: "var(--bg-soft, rgba(0,0,0,0.03))" }} aria-live="polite">
        {check.error
          ? <p style={{ margin: 0, color: "var(--warn, #b26b00)" }}>{check.error}</p>
          : plan && <>
            <p style={{ margin: 0 }}><b>Entra al inventario: {plan.summary}</b></p>
            <p className="small muted" style={{ margin: "4px 0 0" }}>
              Se guarda por {base}.
              {plan.packQty ? ` Se crea el empaque «Bulto» de ${plan.packQty} unidades con su propio código: al escanearlo cuenta ${plan.packQty}.` : ""}
              {plan.metersAvg ? " Los metros por rollo serán un promedio que se actualiza con cada entrada que traiga sus metros." : ""}
              {finance && plan.costCents != null ? ` Costo por ${base}: ${cop(plan.costCents)}.` : ""}
              {finance && plan.priceCents != null ? ` Precio por ${base}: ${cop(plan.priceCents)}.` : ""}
            </p>
          </>}
      </div>
      <button disabled={!!check.error}>Crear producto{plan && plan.qty > 0 ? " y cargar su stock" : ""}</button>
    </form>
  );
}
