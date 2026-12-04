"use client";
// USB barcode scanners (like Jaltech POS) act as a keyboard: they "type" the code very fast and press Enter.
// This listener recognises that burst anywhere in the app. A page can take the code by listening to the
// "barcode" window event and calling preventDefault(); otherwise a quick product card pops up.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export const MAX_GAP_MS = 60; // scanners type a character every ~5-30 ms; people need 100+ ms
export const MIN_LEN = 3;

type Found = {
  found: true; code: string; pack?: { label: string; qty: number } | null;
  product: { id: number; sku: string; name: string; unit: string; barcode: string | null; active: boolean; priceCents?: number };
  stock: { location: string; qty: number; available: number }[];
};
type Result = Found | { found: false; code: string } | { loading: true; code: string };

const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
const unit = (u: string) => (u === "m2" ? "m²" : u);

export const isEditable = (el: Element | null) =>
  !!el && (el instanceof HTMLInputElement ? !["button", "submit", "checkbox", "radio", "range", "file"].includes(el.type) : el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);

/** Feeds keystrokes and calls onScan when a fast burst ends with Enter (or Tab). */
export function createBurstDetector(onScan: (code: string) => void) {
  let buf = "", last = 0, gaps: number[] = [];
  return (e: KeyboardEvent) => {
    const now = e.timeStamp || performance.now();
    const gap = now - last;
    last = now;
    if (e.key === "Enter" || e.key === "Tab") {
      const fast = buf.length >= MIN_LEN && gaps.length > 0 && gaps.reduce((a, b) => a + b, 0) / gaps.length < MAX_GAP_MS;
      const code = buf;
      buf = ""; gaps = [];
      if (fast) { onScan(code.trim()); return true; }
      return false;
    }
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (gap > MAX_GAP_MS * 2) { buf = ""; gaps = []; } else if (buf) gaps.push(gap);
    buf += e.key;
    return false;
  };
}

export function Scanner({ finance }: { finance: boolean }) {
  const [res, setRes] = useState<Result | null>(null);
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const detect = createBurstDetector(async (code) => {
      const ev = new CustomEvent("barcode", { detail: { code }, cancelable: true });
      if (!window.dispatchEvent(ev)) return; // a page used it
      setRes({ loading: true, code });
      try {
        const r = await fetch(`/api/lookup?code=${encodeURIComponent(code)}`, { cache: "no-store" });
        setRes(r.ok ? await r.json() : { found: false, code });
      } catch { setRes({ found: false, code }); }
    });
    const onKey = (e: KeyboardEvent) => {
      // When typing in a field the scanner just types there (the field decides what Enter does).
      if (isEditable(document.activeElement)) return;
      if (detect(e)) e.preventDefault();
      if (e.key === "Escape") setRes(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (res && !("loading" in res)) timer.current = setTimeout(() => setRes(null), 20000);
  }, [res]);

  if (!res) return null;
  const go = (href: string) => { setRes(null); router.push(href); };
  return (
    <div className="scanpop" role="dialog" aria-live="polite">
      <button className="scanpop-x" aria-label="Cerrar" onClick={() => setRes(null)}>×</button>
      <div className="scanpop-code">Código leído · <code>{res.code}</code></div>
      {"loading" in res ? <p className="muted">Buscando…</p> : res.found ? (
        <>
          <h3>{res.product.name}</h3>
          {res.pack && <div className="pill in" style={{ marginBottom: 4 }}>Empaque: {res.pack.label}</div>}
          <div className="muted small">{res.product.sku}{finance && res.product.priceCents != null ? ` · ${new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(res.product.priceCents / 100)} por ${unit(res.product.unit)}` : ""}{!res.product.active ? " · inactivo" : ""}</div>
          <ul className="scanpop-stock">{res.stock.map((s) => (
            <li key={s.location}><span>{s.location}</span><b>{fmt(s.qty)} {unit(res.product.unit)}</b>{s.available !== s.qty && <small>disponible {fmt(s.available)}</small>}</li>
          ))}</ul>
          <div className="scanpop-act">
            <button onClick={() => go(`/orders/new?add=${encodeURIComponent(res.code)}`)}>Nuevo pedido</button>
            <button className="ghost" onClick={() => go(`/scan?code=${encodeURIComponent(res.code)}`)}>Entrada / salida</button>
            <button className="ghost" onClick={() => go(`/products/${res.product.id}`)}>Ver ficha</button>
          </div>
        </>
      ) : (
        <>
          <h3>Código no registrado</h3>
          <p className="muted small">Ningún producto tiene este código de barras ni este SKU.</p>
          <div className="scanpop-act"><button onClick={() => go(`/scan?code=${encodeURIComponent(res.code)}`)}>Asignarlo a un producto</button></div>
        </>
      )}
    </div>
  );
}
