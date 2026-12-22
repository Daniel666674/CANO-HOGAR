"use client";
// The customer's online store: catalog at their prices, cart, and their account. Mobile first.
import { useEffect, useMemo, useState } from "react";
import type { StockLabel, StoreProduct } from "@/lib/portal";
import { sendStoreOrder } from "./actions";

interface Account {
  openCents: number; overdueCents: number; creditCents: number;
  open: { label: string; due: string; balance: number; days: number }[];
  statement: string;
  orders: { id: number; label: string; status: string; createdAt: string; dispatchedAt: string | null; totalCents: number; pdf: string | null }[];
  requests: { id: number; status: string; totalCents: number; createdAt: string; orderId: number | null; reason: string | null }[];
}

const cop = (cents: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);
const nf = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
const day = (iso: string) => new Date(iso.length === 10 ? iso + "T12:00:00" : iso).toLocaleDateString("es-CO", { day: "numeric", month: "short" });
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const LABEL: Record<StockLabel, string> = { disponible: "Disponible", pocas: "Pocas unidades", camino: "En camino", agotado: "Agotado" };
const ORDER: Record<string, string> = { confirmed: "En preparación", dispatched: "Despachado", cancelled: "Anulado" };
const REQ: Record<string, string> = { nueva: "Recibido, por confirmar", aprobada: "Confirmado", rechazada: "No se pudo confirmar" };

export function Store({ token, customer, listName, welcome, minOrderCents, showQty, catalog, account }: {
  token: string; customer: { name: string; contact: string | null; city: string | null; creditDays: number };
  listName: string | null; welcome: string; minOrderCents: number; showQty: boolean; catalog: StoreProduct[]; account: Account;
}) {
  const key = "cano-cart-" + token.slice(-16);
  const [tab, setTab] = useState<"catalogo" | "pedido" | "cuenta">("catalogo");
  const [cart, setCart] = useState<Record<number, number>>({});
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [onlyAvail, setOnlyAvail] = useState(false);
  const [ref, setRef] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<number | null>(null);
  const [zoom, setZoom] = useState<StoreProduct | null>(null);

  useEffect(() => { try { const s = localStorage.getItem(key); if (s) setCart(JSON.parse(s)); } catch { /* private mode */ } }, [key]);
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(cart)); } catch { /* private mode */ } }, [cart, key]);

  const byId = useMemo(() => new Map(catalog.map((p) => [p.id, p])), [catalog]);
  const cats = useMemo(() => [...new Set(catalog.map((p) => p.category))], [catalog]);
  const shown = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    return catalog.filter((p) => (!cat || p.category === cat) && (!onlyAvail || p.status === "disponible" || p.status === "pocas")
      && words.every((w) => fold(`${p.name} ${p.sku} ${p.category}`).includes(w)));
  }, [catalog, q, cat, onlyAvail]);
  const lines = Object.entries(cart).map(([id, qty]) => ({ p: byId.get(Number(id)), qty })).filter((l): l is { p: StoreProduct; qty: number } => !!l.p && l.qty > 0);
  const total = lines.reduce((s, l) => s + Math.round(l.qty * l.p.priceCents), 0);
  const count = lines.length;
  const canBuy = (p: StoreProduct) => p.status === "disponible" || p.status === "pocas";

  const setQty = (p: StoreProduct, qty: number) => {
    const v = Math.max(0, p.decimals ? Math.round(qty * 100) / 100 : Math.round(qty));
    if (showQty && p.available != null && v > p.available) setError(`De «${p.name}» hay ${nf(p.available)} ${p.unit} disponibles.`); else setError("");
    setCart((c) => { const n = { ...c }; if (v > 0) n[p.id] = v; else delete n[p.id]; return n; });
  };
  const send = async () => {
    setError("");
    if (minOrderCents > 0 && total < minOrderCents) { setError(`El pedido mínimo es ${cop(minOrderCents)}.`); return; }
    setBusy(true);
    const r = await sendStoreOrder(token, lines.map((l) => ({ productId: l.p.id, qty: l.qty })), ref, note);
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    setDone(r.id); setCart({}); setRef(""); setNote("");
  };

  const first = customer.contact?.split(" ")[0];
  return (
    <div className="store">
      <header className="store-head">
        <div className="store-brand"><img src="/brand/mono.jpg" alt="" width={40} height={40} /><span><b>Cano Hogar</b><small>Lencería de hogar</small></span></div>
        <div className="store-who"><b>{customer.name}</b><small>{[customer.city, listName ? `Lista ${listName}` : null].filter(Boolean).join(" · ")}</small></div>
      </header>
      <nav className="store-tabs" aria-label="Secciones">
        <button type="button" className={tab === "catalogo" ? "on" : ""} onClick={() => setTab("catalogo")}>Catálogo</button>
        <button type="button" className={tab === "pedido" ? "on" : ""} onClick={() => { setTab("pedido"); setDone(null); }}>Mi pedido{count ? <span className="store-count">{count}</span> : null}</button>
        <button type="button" className={tab === "cuenta" ? "on" : ""} onClick={() => setTab("cuenta")}>Mi cuenta{account.overdueCents > 0 ? <span className="store-count bad">!</span> : null}</button>
      </nav>

      {tab === "catalogo" && (
        <section className="store-sec">
          <p className="store-welcome">{first ? `Hola ${first}. ` : ""}{welcome}</p>
          <div className="store-filters">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar producto o referencia" aria-label="Buscar" />
            <label className="store-check"><input type="checkbox" checked={onlyAvail} onChange={(e) => setOnlyAvail(e.target.checked)} /> Solo disponibles</label>
          </div>
          <div className="store-chips">
            <button type="button" className={!cat ? "on" : ""} onClick={() => setCat("")}>Todo</button>
            {cats.map((c) => <button type="button" key={c} className={cat === c ? "on" : ""} onClick={() => setCat(c)}>{c}</button>)}
          </div>
          {shown.length === 0 ? <p className="store-empty">No encontramos productos con esa búsqueda.</p> : (
            <div className="store-grid">
              {shown.map((p) => {
                const inCart = cart[p.id] ?? 0;
                return (
                  <article key={p.id} className={"store-card" + (canBuy(p) ? "" : " off")}>
                    <button type="button" className="store-photo" onClick={() => p.photo && setZoom(p)} aria-label={`Ver foto de ${p.name}`}>
                      {p.photo ? <img src={`/tienda/${token}/foto/${p.photo}`} alt={p.name} loading="lazy" /> : <span>{p.name.split(" ").slice(0, 2).map((w) => w[0]).join("")}</span>}
                      <i className={"store-badge " + p.status}>{LABEL[p.status]}{showQty && p.available != null && canBuy(p) ? ` · ${nf(p.available)}` : ""}</i>
                    </button>
                    <div className="store-info">
                      <b>{p.name}</b>
                      <small>{p.sku}</small>
                      <div className="store-price">{cop(p.priceCents)}<small> / {p.unit}</small>{p.priceCents < p.listCents && <s>{cop(p.listCents)}</s>}</div>
                      {p.metersPerRoll ? <div className="muted small">{p.metersAvg ? `Rollo de ≈ ${nf(Math.round(p.metersPerRoll))} m (promedio) · ≈ ` : `Rollo de ${nf(p.metersPerRoll)} m · `}{cop(Math.round(p.priceCents / p.metersPerRoll))} el metro</div> : null}
                    </div>
                    {canBuy(p) ? (inCart ? (
                      <div className="store-step">
                        <button type="button" onClick={() => setQty(p, inCart - 1)} aria-label="Menos">−</button>
                        <input inputMode="decimal" value={inCart} onChange={(e) => setQty(p, Number(e.target.value.replace(",", ".")) || 0)} aria-label={`Cantidad de ${p.name}`} />
                        <button type="button" onClick={() => setQty(p, inCart + 1)} aria-label="Más">+</button>
                      </div>
                    ) : <button type="button" className="store-add" onClick={() => setQty(p, 1)}>Agregar</button>)
                      : <div className="store-soon">{p.status === "camino" ? "Llega pronto" : "Sin existencias"}</div>}
                  </article>
                );
              })}
            </div>
          )}
          {count > 0 && <button type="button" className="store-float" onClick={() => setTab("pedido")}>Ver mi pedido · {count} producto{count === 1 ? "" : "s"} · {cop(total)}</button>}
        </section>
      )}

      {tab === "pedido" && (
        <section className="store-sec">
          {done ? (
            <div className="store-done">
              <div className="store-ok">✓</div>
              <h2>¡Recibimos tu pedido!</h2>
              <p>Lo revisamos y te lo confirmamos enseguida. Lo puedes seguir en <button type="button" className="store-link" onClick={() => setTab("cuenta")}>Mi cuenta</button>.</p>
              <button type="button" className="store-btn ghost" onClick={() => { setDone(null); setTab("catalogo"); }}>Seguir comprando</button>
            </div>
          ) : lines.length === 0 ? (
            <div className="store-done"><h2>Tu pedido está vacío</h2><p>Agrega productos desde el catálogo.</p><button type="button" className="store-btn" onClick={() => setTab("catalogo")}>Ir al catálogo</button></div>
          ) : (
            <>
              <ul className="store-lines">
                {lines.map(({ p, qty }) => (
                  <li key={p.id}>
                    <div className="grow"><b>{p.name}</b><small>{cop(p.priceCents)} / {p.unit}</small></div>
                    <div className="store-step sm">
                      <button type="button" onClick={() => setQty(p, qty - 1)} aria-label="Menos">−</button>
                      <input inputMode="decimal" value={qty} onChange={(e) => setQty(p, Number(e.target.value.replace(",", ".")) || 0)} aria-label={`Cantidad de ${p.name}`} />
                      <button type="button" onClick={() => setQty(p, qty + 1)} aria-label="Más">+</button>
                    </div>
                    <b className="store-sub">{cop(Math.round(qty * p.priceCents))}</b>
                  </li>
                ))}
              </ul>
              <div className="store-total"><span>Total</span><b>{cop(total)}</b></div>
              <p className="store-fine">{customer.creditDays > 0 ? `Crédito a ${customer.creditDays} días desde el despacho.` : "Pago de contado."} Precios con tus condiciones de cliente. La disponibilidad se confirma al aprobar el pedido.</p>
              <label className="store-field">Tu número de orden de compra (opcional)<input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={60} /></label>
              <label className="store-field">Notas para la entrega (opcional)<textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} /></label>
              {error && <div className="store-error" role="alert">{error}</div>}
              <button type="button" className="store-btn big" onClick={send} disabled={busy}>{busy ? "Enviando…" : `Enviar pedido · ${cop(total)}`}</button>
            </>
          )}
        </section>
      )}

      {tab === "cuenta" && (
        <section className="store-sec">
          <div className="store-stats">
            <div><span>Saldo por pagar</span><b>{cop(account.openCents)}</b></div>
            <div className={account.overdueCents > 0 ? "bad" : "good"}><span>Vencido</span><b>{cop(account.overdueCents)}</b></div>
            {account.creditCents > 0 && <div className="good"><span>Saldo a favor</span><b>{cop(account.creditCents)}</b></div>}
          </div>
          <a className="store-btn ghost" href={account.statement} target="_blank" rel="noreferrer">Descargar estado de cuenta (PDF)</a>
          {account.requests.length > 0 && (
            <>
              <h2 className="store-h">Pedidos enviados por la tienda</h2>
              <ul className="store-list">
                {account.requests.map((r) => (
                  <li key={r.id}><div className="grow"><b>Pedido del {day(r.createdAt)}</b><small className={"st-" + r.status}>{REQ[r.status] ?? r.status}{r.reason ? ` — ${r.reason}` : ""}</small></div><b>{cop(r.totalCents)}</b></li>
                ))}
              </ul>
            </>
          )}
          {account.open.length > 0 && (
            <>
              <h2 className="store-h">Remisiones por pagar</h2>
              <ul className="store-list">
                {account.open.map((r) => <li key={r.label}><div className="grow"><b>{r.label}</b><small className={r.days > 0 ? "st-rechazada" : ""}>{r.days > 0 ? `Vencida hace ${r.days} días` : `Vence el ${day(r.due)}`}</small></div><b>{cop(r.balance)}</b></li>)}
              </ul>
            </>
          )}
          <h2 className="store-h">Tus pedidos</h2>
          {account.orders.length === 0 ? <p className="store-empty">Aún no hay pedidos.</p> : (
            <ul className="store-list">
              {account.orders.map((o) => (
                <li key={o.id}>
                  <div className="grow"><b>{o.label}</b><small>{ORDER[o.status] ?? o.status} · {day(o.dispatchedAt ?? o.createdAt)}</small></div>
                  <span className="store-right"><b>{cop(o.totalCents)}</b>{o.pdf && <a href={o.pdf} target="_blank" rel="noreferrer">PDF</a>}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {zoom && (
        <div className="store-zoom" role="dialog" aria-label={zoom.name} onClick={() => setZoom(null)}>
          <img src={`/tienda/${token}/foto/${zoom.photo}`} alt={zoom.name} />
          <p>{zoom.name} · {cop(zoom.priceCents)} / {zoom.unit}</p>
        </div>
      )}
      <footer className="store-foot">Cano Hogar · Este enlace es personal para {customer.name}: no lo compartas.</footer>
    </div>
  );
}
