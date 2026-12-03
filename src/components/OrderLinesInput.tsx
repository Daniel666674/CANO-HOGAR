"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { createBurstDetector } from "@/components/Scanner";

export interface PickProduct { id: number; sku: string; name: string; barcode: string | null; unit: string; priceCents: number; avail: Record<number, number> }

const UNIT: Record<string, string> = { m2: "m²" };
const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
const cop = (cents: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);
const parse = (s: string) => Number(s.replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));

type Row = { key: number; code: string; qty: string; price: string };

/** Order lines: type or scan a code, pick the quantity. Admins also see and can change the price. */
export function OrderLinesInput({ products, locationIds, finance, initialCode }: { products: PickProduct[]; locationIds: number[]; finance: boolean; initialCode?: string }) {
  const [rows, setRows] = useState<Row[]>([{ key: 1, code: initialCode ?? "", qty: "", price: "" }]);
  const [loc, setLoc] = useState(locationIds[0]);
  const next = useRef(2);
  const byCode = useMemo(() => {
    const m = new Map<string, PickProduct>();
    for (const p of products) {
      m.set(p.sku.toLowerCase(), p);
      if (p.barcode) m.set(p.barcode.toLowerCase(), p);
      m.set(`${p.sku} · ${p.name}`.toLowerCase(), p);
    }
    return m;
  }, [products]);
  const find = (code: string) => byCode.get(code.trim().toLowerCase());
  const set = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const add = () => { const k = next.current++; setRows((rs) => [...rs, { key: k, code: "", qty: "", price: "" }]); setTimeout(() => document.getElementById(`code-${k}`)?.focus(), 0); };

  // A scan goes on the next free line, or on the line that already has that product, and the cursor jumps to its
  // quantity. Scans arrive from the global Scanner (cursor outside the fields) or are typed into a quantity/price box.
  const latest = useRef({ rows, find });
  latest.current = { rows, find };
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onScan = (code: string) => {
      const { rows: rs, find: f } = latest.current;
      const p = f(code);
      const same = p && rs.find((r) => f(r.code)?.id === p.id);
      const free = rs.find((r) => !r.code.trim());
      let k = same?.key ?? free?.key;
      if (k == null) { k = next.current++; setRows((x) => [...x, { key: k!, code, qty: "", price: "" }]); }
      else if (!same) set(k, { code });
      setTimeout(() => { const el = document.getElementById(p ? `qty-${k}` : `code-${k}`) as HTMLInputElement | null; el?.focus(); el?.select(); }, 0);
    };
    const onBarcode = (e: Event) => { e.preventDefault(); onScan((e as CustomEvent<{ code: string }>).detail.code); };
    let code = "";
    const detect = createBurstDetector((c) => { code = c; });
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (!(el instanceof HTMLInputElement) || !root.current?.contains(el) || el.list) return; // code boxes handle Enter themselves
      if (!detect(e)) return;
      e.preventDefault(); e.stopPropagation(); // keep the field's own Enter handler (new line, submit) from running
      const key = Number(el.closest("tr")?.dataset.key);
      const field = el.name === "line_price" ? "price" : "qty";
      const clean = el.value.endsWith(code) ? el.value.slice(0, -code.length) : el.value;
      setRows((rs) => rs.map((r) => (r.key === key ? { ...r, [field]: clean } : r)));
      onScan(code);
    };
    window.addEventListener("barcode", onBarcode);
    window.addEventListener("keydown", onKey, true);
    if (initialCode) setTimeout(() => document.getElementById("qty-1")?.focus(), 0);
    return () => { window.removeEventListener("barcode", onBarcode); window.removeEventListener("keydown", onKey, true); };
  }, [initialCode]);

  let total = 0;
  return (
    <div className="lines" ref={root}>
      <LocationWatcher onChange={setLoc} />
      <datalist id="order-products">{products.map((p) => <option key={p.id} value={`${p.sku} · ${p.name}`} />)}</datalist>
      <div className="table-wrap"><table className="lines-table">
        <thead><tr><th>Producto (código, SKU o nombre)</th><th className="num">Cantidad</th>{finance && <th className="num">Precio unit.</th>}<th className="num hide-sm">Disponible</th>{finance && <th className="num hide-sm">Subtotal</th>}<th></th></tr></thead>
        <tbody>{rows.map((r) => {
          const p = find(r.code);
          const q = parse(r.qty);
          const price = finance && r.price.trim() !== "" ? Math.round(parse(r.price) * 100) : p?.priceCents ?? 0;
          const sub = p && q > 0 ? Math.round(q * price) : 0;
          total += sub;
          const avail = p ? p.avail[loc] ?? 0 : null;
          const short = p && q > 0 && avail != null && q > avail;
          return (
            <tr key={r.key} data-key={r.key}>
              <td>
                <input id={`code-${r.key}`} list="order-products" value={r.code} autoComplete="off" placeholder="Escanea o escribe…"
                  onChange={(e) => set(r.key, { code: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (find(r.code)) document.getElementById(`qty-${r.key}`)?.focus(); } }} />
                <input type="hidden" name="line_product" value={p?.id ?? ""} />
                <div className="small muted">{p ? `${p.name} · por ${UNIT[p.unit] ?? p.unit}` : r.code ? <span style={{ color: "var(--out)" }}>Código no encontrado</span> : " "}</div>
              </td>
              <td className="num"><input id={`qty-${r.key}`} name="line_qty" inputMode="decimal" value={r.qty} placeholder="0" style={{ width: 96, textAlign: "right" }}
                onChange={(e) => set(r.key, { qty: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
                {p && <div className="small muted">{UNIT[p.unit] ?? p.unit}</div>}</td>
              {finance && <td className="num"><input name="line_price" inputMode="decimal" value={r.price} placeholder={p ? String(p.priceCents / 100) : ""} style={{ width: 110, textAlign: "right" }}
                onChange={(e) => set(r.key, { price: e.target.value })} /></td>}
              <td className="num hide-sm">{avail == null ? "—" : <span style={short ? { color: "var(--out)", fontWeight: 600 } : undefined}>{fmt(avail)}</span>}{short && <div className="small" style={{ color: "var(--out)" }}>No alcanza</div>}</td>
              {finance && <td className="num hide-sm">{sub ? cop(sub) : "—"}</td>}
              <td><button type="button" className="ghost sm" aria-label="Quitar línea" onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((x) => x.key !== r.key) : [{ ...r, code: "", qty: "", price: "" }]))}>✕</button></td>
            </tr>
          );
        })}</tbody>
      </table></div>
      <div className="lines-foot">
        <button type="button" className="ghost" onClick={add}>+ Agregar producto</button>
        {finance && <b>Total {cop(total)}</b>}
      </div>
      <p className="muted small">Tip: con el lector conectado, escanea un producto en cualquier momento: se agrega a la siguiente línea y queda listo para escribir la cantidad. Enter en la cantidad abre otra línea.</p>
    </div>
  );
}

/** Follows the warehouse <select name="locationId"> in the same form to show availability for that warehouse. */
function LocationWatcher({ onChange }: { onChange: (id: number) => void }) {
  return <span ref={(el) => {
    const sel = el?.closest("form")?.querySelector<HTMLSelectElement>('select[name="locationId"]');
    if (sel && !sel.dataset.watched) { sel.dataset.watched = "1"; sel.addEventListener("change", () => onChange(Number(sel.value))); onChange(Number(sel.value)); }
  }} hidden />;
}
