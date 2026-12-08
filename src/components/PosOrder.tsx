"use client";
// Point-of-sale style order screen: product tiles on the left (tap or scan to add), the order ticket on the right.
// It lives inside the server <form> and sends the same fields as before (line_product / line_qty / line_price).
import { useEffect, useMemo, useRef, useState } from "react";
import { createBurstDetector } from "@/components/Scanner";
import { CameraScan } from "@/components/CameraScan";
import { pctText, unitPrice, type PriceRule } from "@/lib/price-rule";

export interface PosProduct {
  id: number; sku: string; name: string; barcode: string | null; unit: string; category: string | null;
  priceCents: number; avail: Record<number, number>;
}
export interface PosCustomer { id: number; name: string; city: string | null; overdue: boolean; list?: number | null }
export interface PosLocation { id: number; name: string }

const UNIT: Record<string, string> = { m2: "m²", und: "und" };
const DECIMALS = new Set(["m", "kg", "m2"]);
const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
const cop = (cents: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);
const parse = (s: string) => Number(s.replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const custLabel = (c: PosCustomer) => `${c.name}${c.city ? ` · ${c.city}` : ""}`;

type Line = { id: number; qty: string; price: string };

export interface PosPack { code: string; productId: number; qty: number; label: string }

export function PosOrder({ products, packs = [], rules = {}, customers, locations, defaultLocation, finance, prices = finance, canDispatch = true, initialCustomer, initialCode, restore, mode = "order", validDays = 15 }: {
  products: PosProduct[]; packs?: PosPack[]; rules?: Record<number, PriceRule>; customers: PosCustomer[]; locations: PosLocation[]; defaultLocation: number;
  finance: boolean; /** sees list prices and totals (salespeople) */ prices?: boolean; canDispatch?: boolean; initialCustomer?: number; initialCode?: string; restore?: boolean;
  /** "quote": saves a cotización instead of an order (nothing is reserved). */
  mode?: "order" | "quote"; validDays?: number;
}) {
  const quote = mode === "quote";
  const [lines, setLines] = useState<Line[]>([]);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [loc, setLoc] = useState(defaultLocation);
  const pre = customers.find((c) => c.id === initialCustomer);
  const [custText, setCustText] = useState(pre ? custLabel(pre) : "");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [hit, setHit] = useState<number | null>(null);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  // A code is a product (adds 1) or one of its packs (adds the pack: a box of 24, a 100 m roll).
  const byCode = useMemo(() => {
    const m = new Map<string, { p: PosProduct; qty: number; pack?: string }>();
    for (const k of packs) { const p = products.find((x) => x.id === k.productId); if (p) m.set(k.code.toLowerCase(), { p, qty: k.qty, pack: k.label }); }
    for (const p of products) { m.set(p.sku.toLowerCase(), { p, qty: 1 }); if (p.barcode) m.set(p.barcode.toLowerCase(), { p, qty: 1 }); }
    return m;
  }, [products, packs]);
  const customer = customers.find((c) => custLabel(c).toLowerCase() === custText.trim().toLowerCase())
    ?? customers.find((c) => c.name.toLowerCase() === custText.trim().toLowerCase());
  const rule = customer?.list ? rules[customer.list] : undefined;
  const priceOf = (p: PosProduct) => (p.priceCents > 0 ? unitPrice(rule, p) : 0);
  const categories = useMemo(() => [...new Set(products.map((p) => p.category || "Sin categoría"))].sort((a, b) => a.localeCompare(b, "es")), [products]);
  const shown = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    return products.filter((p) => (!cat || (p.category || "Sin categoría") === cat)
      && words.every((w) => fold(`${p.name} ${p.sku} ${p.barcode ?? ""} ${p.category ?? ""}`).includes(w)));
  }, [products, q, cat]);

  const say = (text: string, bad = false) => { setToast({ text, bad }); setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 2600); };
  const add = (p: PosProduct, by = 1) => {
    setLines((ls) => {
      const cur = ls.find((l) => l.id === p.id);
      if (cur) return ls.map((l) => (l.id === p.id ? { ...l, qty: String(Math.max(0, +(parse(l.qty || "0") + by).toFixed(3))) } : l));
      return [...ls, { id: p.id, qty: String(by), price: "" }];
    });
    setHit(p.id); setTimeout(() => setHit((h) => (h === p.id ? null : h)), 900);
    setError("");
  };
  const setLine = (id: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const remove = (id: number) => setLines((ls) => ls.filter((l) => l.id !== id));

  // Scanner: a scan anywhere adds the product (+1). Typed into the search or a quantity box, it is taken out again.
  const latest = useRef({ byCode, add, say });
  latest.current = { byCode, add, say };
  useEffect(() => {
    const onScan = (code: string) => {
      const hit = latest.current.byCode.get(code.trim().toLowerCase());
      if (hit) { latest.current.add(hit.p, hit.qty); latest.current.say(`+${fmt(hit.qty)} ${hit.p.name}${hit.pack ? ` (${hit.pack})` : ""}`); }
      else latest.current.say(`Código ${code} no encontrado`, true);
    };
    const onBarcode = (e: Event) => { e.preventDefault(); onScan((e as CustomEvent<{ code: string }>).detail.code); };
    let code = "";
    const detect = createBurstDetector((c) => { code = c; });
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (!(el instanceof HTMLInputElement) || !root.current?.contains(el) || el.list) return;
      if (!detect(e)) return;
      e.preventDefault(); e.stopPropagation();
      const strip = (v: string) => (v.endsWith(code) ? v.slice(0, -code.length) : v);
      if (el.id === "pos-search") setQ(strip);
      else if (el.dataset.line) { const id = Number(el.dataset.line), f = el.dataset.field as "qty" | "price"; setLines((ls) => ls.map((l) => (l.id === id ? { ...l, [f]: strip(l[f]) } : l))); }
      onScan(code);
    };
    window.addEventListener("barcode", onBarcode);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("barcode", onBarcode); window.removeEventListener("keydown", onKey, true); };
  }, []);
  // If the server sent us back with an error (credit limit, stock), bring the ticket back instead of starting over.
  const KEY = "cano_pos_ticket";
  useEffect(() => {
    try {
      if (restore) {
        const t = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { lines: Line[]; cust: string; loc: number } | null;
        if (t) { setLines(t.lines.filter((l) => byId.has(l.id))); if (!pre) setCustText(t.cust); if (t.loc) setLoc(t.loc); }
      } else sessionStorage.removeItem(KEY);
    } catch { /* storage unavailable: start empty */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { try { sessionStorage.setItem(KEY, JSON.stringify({ lines, cust: custText, loc })); } catch { /* ignore */ } }, [lines, custText, loc]);
  useEffect(() => {
    if (!initialCode) return;
    const hit = byCode.get(initialCode.toLowerCase());
    if (hit) add(hit.p, hit.qty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  let total = 0, units = 0;
  const rows = lines.map((l) => {
    const p = byId.get(l.id)!;
    const qty = parse(l.qty);
    const price = finance && l.price.trim() !== "" ? Math.round(parse(l.price) * 100) : priceOf(p);
    const sub = qty > 0 ? Math.round(qty * price) : 0;
    total += sub; units += qty > 0 ? qty : 0;
    const avail = p.avail[loc] ?? 0;
    return { l, p, qty, price, sub, avail, short: qty > avail, bad: !(qty > 0) || (!DECIMALS.has(p.unit) && !Number.isInteger(qty)) };
  });

  const check = (e: React.MouseEvent<HTMLButtonElement>) => {
    const why = !customer ? "Elige el cliente (escribe su nombre y selecciónalo de la lista)."
      : lines.length === 0 ? "Agrega al menos un producto."
      : rows.some((r) => r.bad) ? "Revisa las cantidades: deben ser mayores que cero (rollos y unidades, números enteros)."
      : "";
    if (why) { e.preventDefault(); setError(why); document.getElementById("pos-cart")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
  };

  return (
    <div className="pos" ref={root}>
      <section className="pos-cat">
        <div className="pos-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input id="pos-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar producto, color o código… (o escanea)" autoComplete="off"
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (shown.length === 1) { add(shown[0]); say(`+1 ${shown[0].name}`); setQ(""); } } }} />
          <CameraScan hint="Sigue escaneando: cada código suma 1 al pedido." />
        </div>
        {categories.length > 1 && (
          <div className="pos-chips">
            <button type="button" className={!cat ? "on" : ""} onClick={() => setCat(null)}>Todo</button>
            {categories.map((c) => <button type="button" key={c} className={cat === c ? "on" : ""} onClick={() => setCat(cat === c ? null : c)}>{c}</button>)}
          </div>
        )}
        <div className="pos-grid">
          {shown.length === 0 && <p className="muted" style={{ gridColumn: "1/-1" }}>Ningún producto coincide con «{q}».</p>}
          {shown.map((p) => {
            const a = p.avail[loc] ?? 0;
            const inCart = lines.find((l) => l.id === p.id);
            return (
              <button type="button" key={p.id} className={"pos-tile" + (a <= 0 ? " empty" : "") + (inCart ? " in" : "")} onClick={() => add(p)} title={`${p.sku}${p.barcode ? ` · ${p.barcode}` : ""}`}>
                {inCart && <span className="pos-badge">{fmt(parse(inCart.qty) || 0)}</span>}
                <span className="pos-name">{p.name}</span>
                <span className="pos-meta">
                  <span className={a <= 0 ? "out" : ""}>{a <= 0 ? "Agotado" : `${fmt(a)} ${UNIT[p.unit] ?? p.unit}`}</span>
                  {prices && p.priceCents > 0 && <b>{cop(priceOf(p))}</b>}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <aside className="pos-cart" id="pos-cart">
        <div className="pos-cart-head">
          <label>Cliente
            <input list="pos-customers" value={custText} onChange={(e) => { setCustText(e.target.value); setError(""); }} placeholder="Escribe el nombre del cliente…" autoComplete="off"
              className={custText && !customer ? "invalid" : ""} />
          </label>
          <datalist id="pos-customers">{customers.map((c) => <option key={c.id} value={custLabel(c)}>{finance && c.overdue ? "Tiene vencidos" : ""}</option>)}</datalist>
          <input type="hidden" name="customerId" value={customer?.id ?? ""} />
          {finance && customer?.overdue && <div className="pos-warn">Este cliente tiene facturas vencidas.</div>}
          {prices && rule && <div className="pos-list small">Lista <b>{rule.name}</b> · {pctText(rule.adjustPct)}{Object.keys(rule.items).length ? ` y ${Object.keys(rule.items).length} precios especiales` : ""}</div>}
          {locations.length > 1 ? (
            <label>{quote ? "Ver disponibilidad en" : "Despachar desde"}
              <select name="locationId" value={loc} onChange={(e) => setLoc(Number(e.target.value))}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            </label>
          ) : <input type="hidden" name="locationId" value={loc} />}
        </div>

        <div className="pos-lines">
          {rows.length === 0 ? (
            <div className="pos-empty">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 5h2l2 10h10l2-7H7M10 20h.01M17 20h.01" /></svg>
              <p>Toca un producto o escanea su código para agregarlo.</p>
            </div>
          ) : rows.map(({ l, p, sub, avail, short, bad }) => (
            <div key={l.id} className={"pos-line" + (hit === l.id ? " hit" : "")}>
              <input type="hidden" name="line_product" value={p.id} />
              <div className="pos-line-top">
                <b>{p.name}</b>
                <button type="button" className="pos-x" aria-label={`Quitar ${p.name}`} onClick={() => remove(l.id)}>✕</button>
              </div>
              <div className="pos-line-row">
                <div className="pos-step">
                  <button type="button" aria-label="Menos" onClick={() => (parse(l.qty) <= 1 ? remove(l.id) : add(p, -1))}>−</button>
                  <input name="line_qty" data-line={l.id} data-field="qty" inputMode="decimal" value={l.qty} aria-label={`Cantidad de ${p.name}`}
                    className={bad ? "invalid" : ""} onChange={(e) => setLine(l.id, { qty: e.target.value })} onFocus={(e) => e.target.select()} />
                  <button type="button" aria-label="Más" onClick={() => add(p, 1)}>+</button>
                </div>
                <span className="muted small">{UNIT[p.unit] ?? p.unit}</span>
                {finance && (
                  <label className="pos-price">Precio
                    <input name="line_price" data-line={l.id} data-field="price" inputMode="decimal" value={l.price} placeholder={String(priceOf(p) / 100)}
                      onChange={(e) => setLine(l.id, { price: e.target.value })} />
                  </label>
                )}
                {!finance && prices && <span className="muted small">{cop(priceOf(p))}</span>}
                {prices && <span className="pos-sub">{sub ? cop(sub) : "—"}</span>}
              </div>
              <div className={"small" + (short ? " out" : " muted")}>{short ? `No alcanza: hay ${fmt(avail)} disponibles` : `Disponible ${fmt(avail)}`}</div>
            </div>
          ))}
        </div>

        {lines.length > 0 && (quote ? (
          <details className="pos-more" open>
            <summary>Validez y notas para el cliente</summary>
            <label>Válida por (días)<input name="validDays" type="number" min={1} max={180} defaultValue={validDays} inputMode="numeric" /></label>
            <label>Notas para el cliente<input name="notes" placeholder="Ej. incluye transporte a Medellín" /></label>
          </details>
        ) : (
          <details className="pos-more">
            <summary>Orden de compra y notas</summary>
            <label>Orden de compra del cliente<input name="customerRef" placeholder="Opcional" /></label>
            <label>Notas para bodega<input name="notes" placeholder="Ej. entregar en portería 2" /></label>
            {finance && <label className="row-check"><input type="checkbox" name="overrideCredit" value="1" /> Autorizar sobrecupo</label>}
          </details>
        ))}

        <div className="pos-total">
          <span>{lines.length} {lines.length === 1 ? "producto" : "productos"} · {fmt(units)} unidades</span>
          {prices && <b>{cop(total)}</b>}
        </div>
        {error && <div className="flash error" role="alert" style={{ margin: "0 0 10px" }}>{error}</div>}
        <div className="pos-actions">
          {quote ? <button name="go" value="quote" className="pos-main" onClick={check}>Guardar cotización</button> : <>
          {canDispatch && <button name="go" value="dispatch" className="pos-main" onClick={check}>Crear y despachar</button>}
          <button name="go" value="order" className={canDispatch ? "ghost" : "pos-main"} onClick={check}>{canDispatch ? "Solo apartar (despachar después)" : "Crear pedido (bodega lo despacha)"}</button>
          </>}
        </div>
      </aside>

      {lines.length > 0 && (
        <a href="#pos-cart" className="pos-bar">
          <span>{quote ? "Ver cotización" : "Ver pedido"} · {lines.length} {lines.length === 1 ? "producto" : "productos"}</span>
          {prices ? <b>{cop(total)}</b> : <b>{fmt(units)} und</b>}
        </a>
      )}
      {toast && <div className={"pos-toast" + (toast.bad ? " bad" : "")} role="status">{toast.text}</div>}
    </div>
  );
}
