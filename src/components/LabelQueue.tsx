"use client";
// Label print list. Pick products (search, category, scanner or camera), set how many labels each one needs,
// then generate the preview. Box, bale and roll codes add a label for that pack.
import { useEffect, useMemo, useRef, useState } from "react";
import { CameraScan } from "@/components/CameraScan";
import { encodeItems, MAX_LABELS, type LabelItem } from "@/lib/labels";

export interface QProduct { id: number; name: string; sku: string; code: string; category: string; qty: number; whole: boolean; unit: string }
export interface QPack { id: number; productId: number; label: string; code: string; qty: number }

const key = (i: { kind: string; id: number }) => i.kind + i.id;
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);

export function LabelQueue({ products, packs, initial, rendered, children }: {
  products: QProduct[]; packs: QPack[]; initial: LabelItem[]; rendered: string; children: React.ReactNode;
}) {
  const [queue, setQueue] = useState<LabelItem[]>(initial);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const box = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const packById = useMemo(() => new Map(packs.map((k) => [k.id, k])), [packs]);
  const packsOf = useMemo(() => {
    const m = new Map<number, QPack[]>();
    for (const k of packs) m.set(k.productId, [...(m.get(k.productId) ?? []), k]);
    return m;
  }, [packs]);
  const cats = useMemo(() => [...new Set(products.map((p) => p.category).filter(Boolean))].sort(), [products]);
  const shown = useMemo(() => products.filter((p) =>
    (!cat || p.category === cat) && (!q || norm(`${p.name} ${p.sku} ${p.code}`).includes(norm(q)))), [products, q, cat]);

  const total = queue.reduce((s, i) => s + i.n, 0);
  const encoded = encodeItems(queue);
  const stale = encoded !== rendered;

  /** Labels that cover the stock: one per unit (rolls, units) or one per full pack. */
  const forStock = (i: { kind: "p" | "k"; id: number }) => {
    if (i.kind === "p") { const p = byId.get(i.id); return !p ? 1 : p.whole ? Math.max(1, Math.ceil(p.qty)) : 1; }
    const k = packById.get(i.id), p = k && byId.get(k.productId);
    return k && p ? Math.max(1, Math.floor(p.qty / k.qty)) : 1;
  };
  const clamp = (n: number) => Math.max(0, Math.min(Math.round(n) || 0, MAX_LABELS));

  function add(item: { kind: "p" | "k"; id: number }, by = 1) {
    setQueue((cur) => {
      const at = cur.findIndex((x) => key(x) === key(item));
      if (at < 0) return [{ ...item, n: clamp(by) }, ...cur];
      const next = [...cur];
      next[at] = { ...next[at], n: clamp(next[at].n + by) };
      return next;
    });
  }
  const setN = (item: LabelItem, n: number) => setQueue((cur) => cur.map((x) => (key(x) === key(item) ? { ...x, n: clamp(n) } : x)));
  // Puts every listed product not yet in the list, with 1 label each.
  const addShown = () => setQueue((cur) => [...shown.filter((p) => !cur.some((x) => x.kind === "p" && x.id === p.id)).map((p) => ({ kind: "p" as const, id: p.id, n: 1 })), ...cur]);
  const remove = (item: LabelItem) => setQueue((cur) => cur.filter((x) => key(x) !== key(item)));

  const handle = useRef<(code: string) => void>(() => {});
  handle.current = (code: string) => {
    const c = code.trim().toLowerCase();
    if (!c) return;
    const k = packs.find((x) => x.code.toLowerCase() === c);
    if (k) { add({ kind: "k", id: k.id }); setMsg({ ok: true, text: `+1 etiqueta: ${byId.get(k.productId)?.name} · ${k.label}` }); return; }
    const p = products.find((x) => x.code.toLowerCase() === c || x.sku.toLowerCase() === c);
    if (p) { add({ kind: "p", id: p.id }); setMsg({ ok: true, text: `+1 etiqueta: ${p.name}` }); return; }
    setMsg({ ok: false, text: `«${code}» no es de ningún producto activo` });
  };
  useEffect(() => {
    // Scans while the cursor is outside any field (USB scanner or camera) come as a "barcode" event.
    const onBarcode = (e: Event) => { e.preventDefault(); handle.current((e as CustomEvent<{ code: string }>).detail.code); };
    window.addEventListener("barcode", onBarcode);
    return () => window.removeEventListener("barcode", onBarcode);
  }, []);

  const label = (i: LabelItem) => {
    if (i.kind === "p") { const p = byId.get(i.id); return p ? { name: p.name, sub: p.code, extra: `${fmt(p.qty)} ${p.unit} en stock` } : null; }
    const k = packById.get(i.id), p = k && byId.get(k.productId);
    return k && p ? { name: p.name, sub: `${k.label} · ${k.code}`, extra: `${Math.floor(p.qty / k.qty)} ${k.label.split(" ")[0].toLowerCase()} en stock`, pack: true } : null;
  };

  return (
    <div className="lq">
      <section className="card lq-pick">
        <div className="scanbox">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M7 8v8M10 8v8M13 8v8M17 8v8" /></svg>
          <input ref={box} placeholder="Escanea o escribe un código y Enter" autoComplete="off" aria-label="Escanear código"
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const v = e.currentTarget.value; e.currentTarget.value = ""; handle.current(v); } }} />
          <CameraScan hint="Cada código agrega una etiqueta a la lista." />
        </div>
        {msg && <div className={msg.ok ? "scan-ok" : "scan-err"} role="status">{msg.text}</div>}
        <input type="search" className="lq-search" placeholder="Buscar por nombre, SKU o código" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto" />
        {cats.length > 1 && (
          <div className="chips">
            <button type="button" className={"chip" + (cat === "" ? " on" : "")} onClick={() => setCat("")}>Todas</button>
            {cats.map((c) => <button type="button" key={c} className={"chip" + (cat === c ? " on" : "")} onClick={() => setCat(c)}>{c}</button>)}
          </div>
        )}
        <div className="lq-head">
          <span className="muted small">{shown.length} {shown.length === 1 ? "producto" : "productos"}</span>
          {shown.length > 0 && <button type="button" className="link small" onClick={addShown}>Agregar {shown.length === products.length ? "todos" : "estos"} a la lista</button>}
        </div>
        <ul className="lq-list">
          {shown.map((p) => {
            const inQ = queue.find((x) => x.kind === "p" && x.id === p.id);
            return (
              <li key={p.id}>
                <div className="lq-row">
                  <div className="lq-txt"><b>{p.name}</b><span className="muted small">{p.code} · {fmt(p.qty)} {p.unit}</span></div>
                  <button type="button" className={inQ ? "sm" : "ghost sm"} onClick={() => add({ kind: "p", id: p.id })} aria-label={`Agregar etiqueta de ${p.name}`}>
                    {inQ ? `+1 (${inQ.n})` : "+ Agregar"}
                  </button>
                </div>
                {(packsOf.get(p.id) ?? []).map((k) => {
                  const kq = queue.find((x) => x.kind === "k" && x.id === k.id);
                  return (
                    <div className="lq-row lq-pack" key={k.id}>
                      <div className="lq-txt"><span className="pill in">{k.label}</span><span className="muted small">{k.code}</span></div>
                      <button type="button" className={kq ? "sm" : "ghost sm"} onClick={() => add({ kind: "k", id: k.id })} aria-label={`Agregar etiqueta de ${p.name} ${k.label}`}>
                        {kq ? `+1 (${kq.n})` : "+ Agregar"}
                      </button>
                    </div>
                  );
                })}
              </li>
            );
          })}
          {shown.length === 0 && <li className="muted lq-empty">Nada coincide con la búsqueda.</li>}
        </ul>
      </section>

      <section className="card lq-queue">
        <div className="lq-head">
          <h2 style={{ margin: 0 }}>Para imprimir <span className="lq-total">{total}</span></h2>
          {queue.length > 0 && (
            <span style={{ display: "flex", gap: 12 }}>
              <button type="button" className="link small" onClick={() => setQueue((cur) => cur.map((x) => ({ ...x, n: forStock(x) })))} title="Una etiqueta por cada unidad (o empaque completo) en stock">Todo según stock</button>
              <button type="button" className="link small" onClick={() => setQueue([])}>Vaciar</button>
            </span>
          )}
        </div>
        {queue.length === 0 ? (
          <p className="muted lq-empty">Agrega productos de la lista o escanéalos. Cada escaneo suma una etiqueta.</p>
        ) : (
          <ul className="lq-list lq-items">
            {queue.map((i) => {
              const l = label(i);
              if (!l) return null;
              return (
                <li key={key(i)} className="lq-row">
                  <div className="lq-txt"><b>{l.name}</b><span className="muted small">{l.pack && <span className="pill in" style={{ marginRight: 6 }}>Empaque</span>}{l.sub}</span>
                    <button type="button" className="link small" onClick={() => setN(i, forStock(i))}>Según stock ({forStock(i)})</button></div>
                  <div className="stepper">
                    <button type="button" className="ghost sm" onClick={() => (i.n <= 1 ? remove(i) : setN(i, i.n - 1))} aria-label={`Una etiqueta menos de ${l.name}`}>−</button>
                    <input type="number" min="0" max={MAX_LABELS} value={i.n} inputMode="numeric" aria-label={`Etiquetas de ${l.name}`}
                      onChange={(e) => setN(i, Number(e.target.value))} onBlur={() => i.n === 0 && remove(i)} />
                    <button type="button" className="ghost sm" onClick={() => setN(i, i.n + 1)} aria-label={`Una etiqueta más de ${l.name}`}>+</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <form action="/labels" className="lq-gen">
          <input type="hidden" name="items" value={encoded} />
          {children}
          {total > MAX_LABELS && <p className="scan-err">Máximo {MAX_LABELS} etiquetas por impresión: se imprimen las primeras {MAX_LABELS}.</p>}
          <button disabled={total === 0}>{stale || total === 0 ? `Generar vista previa (${Math.min(total, MAX_LABELS)})` : "Actualizar vista previa"}</button>
          {!stale && total > 0 && <span className="muted small">La vista previa está abajo.</span>}
        </form>
      </section>
    </div>
  );
}
