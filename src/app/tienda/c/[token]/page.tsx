// The quote as the customer sees it (no sign-in: the signed link opens only this quote).
import type { Metadata } from "next";
import { readQuoteToken } from "@/lib/auth";
import { getQuote, markViewed, quoteLabel } from "@/lib/quotes";
import { currentUser } from "@/lib/session";
import { docUrl } from "@/lib/whatsapp";
import { getAllSettings } from "@/lib/settings";
import { makeStoreToken } from "@/lib/auth";
import { acceptQuoteAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cano Hogar · Cotización", robots: { index: false, follow: false } };

const cop = (cents: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);
const nf = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
const day = (iso: string) => new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso + "T00:00:00Z"));

export default async function QuoteForCustomer({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; e?: string }> }) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const link = await readQuoteToken(token);
  const q = link ? await getQuote(link.id) : null;
  if (!q) {
    return <main className="store-closed"><img src="/brand/mono.jpg" alt="" width={72} height={72} /><h1>Cano Hogar</h1><p>Este enlace no es válido. Pide la cotización de nuevo a tu asesor.</p></main>;
  }
  // Only the customer's visits count as «vista» (not the team checking how it looks).
  if (!(await currentUser())) await markViewed(q.id);
  const [s, pdf] = await Promise.all([getAllSettings(), docUrl({ t: "cot", id: q.id, p: 1 })]);
  const c = q.customer;
  const store = c.portalVersion && s.store_enabled ? `/tienda/${await makeStoreToken(c.id, c.portalVersion)}` : null;
  const list = q.lines.reduce((t, l) => t + Math.round(l.qty * Math.max(l.listPriceCents, l.unitPriceCents)), 0);
  const first = c.contact?.split(" ")[0];
  return (
    <div className="store">
      <header className="store-head">
        <div className="store-brand"><img src="/brand/mono.jpg" alt="" width={40} height={40} /><span><b>{s.company_name}</b><small>Lencería de hogar</small></span></div>
        <div className="store-who"><b>{c.name}</b><small>Cotización {quoteLabel(q.id)}</small></div>
      </header>
      <section className="store-sec quote-pub">
        {sp.ok && <div className="quote-banner good">✅ ¡Gracias! Recibimos tu aceptación. {q.seller ? `${q.seller.name.split(" ")[0]} te confirma` : "Te confirmamos"} el pedido enseguida.</div>}
        {sp.e && <div className="store-error">{sp.e}</div>}
        <h1>{first ? `Hola ${first}, ` : ""}esta es tu cotización</h1>
        <p className="store-welcome">
          {q.view === "vencida" ? <>Esta cotización venció el {day(q.validUntil)}. Pide una actualizada a tu asesor.</>
            : q.status === "perdida" ? <>Esta cotización está cerrada.</>
            : q.status === "ganada" ? <>Ya es un pedido. ¡Gracias por tu compra!</>
            : q.status === "aceptada" ? <>La aceptaste el {new Intl.DateTimeFormat("es-CO", { dateStyle: "long", timeZone: "America/Bogota" }).format(q.acceptedAt!)}. Estamos preparando tu pedido.</>
            : <>Precios válidos hasta el <b>{day(q.validUntil)}</b>{c.creditDays > 0 ? ` · crédito a ${c.creditDays} días` : " · contado"}.</>}
        </p>
        <ul className="store-lines">
          {q.lines.map((l) => (
            <li key={l.id}>
              <div className="grow"><b>{l.name}</b><small>{l.sku} · {nf(l.qty)} {l.unit} × {cop(l.unitPriceCents)}{l.listPriceCents > l.unitPriceCents && <> <s>{cop(l.listPriceCents)}</s></>}</small></div>
              <b className="store-sub">{cop(Math.round(l.qty * l.unitPriceCents))}</b>
            </li>
          ))}
        </ul>
        <div className="store-total"><span>Total</span><b>{cop(q.totalCents)}</b></div>
        {list > q.totalCents && <p className="quote-save">Ahorras {cop(list - q.totalCents)} frente al precio de lista.</p>}
        {q.notes && <p className="store-fine">📝 {q.notes}</p>}
        {q.status === "abierta" && q.view !== "vencida" && (
          <form action={acceptQuoteAction}>
            <input type="hidden" name="token" value={token} />
            <button className="store-btn big">Aceptar cotización</button>
            <p className="store-fine">Al aceptar, tu asesor confirma la disponibilidad y crea el pedido. No se cobra nada ahora.</p>
          </form>
        )}
        <a className="store-btn ghost quote-pdf" href={pdf} target="_blank" rel="noreferrer">Descargar PDF</a>
        {q.seller?.phone && <a className="store-btn ghost quote-pdf" href={`https://wa.me/${q.seller.phone}`} target="_blank" rel="noreferrer">Escribir a {q.seller.name.split(" ")[0]} por WhatsApp</a>}
        {store && <a className="store-link" href={store}>Ver todo el catálogo con tus precios →</a>}
      </section>
    </div>
  );
}
