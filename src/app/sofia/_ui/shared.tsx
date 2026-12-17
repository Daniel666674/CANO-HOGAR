// Pieces shared by the tabs of the Sofía control center.
import Link from "next/link";
import type { EventRow, RunDetail } from "@/lib/sofia/stats";
import { formatPhone } from "@/lib/sofia/phone";
import { rate } from "../actions";

export const TOOL_LABEL: Record<string, string> = {
  estado_camaras: "Estado de las cámaras", ver_camara: "Foto de una cámara", actividad_camaras: "Qué vieron las cámaras",
  buscar_productos: "Buscar productos", listar_bodegas: "Ver bodegas", proponer_entrada: "Preparar entrada",
  proponer_ajuste: "Preparar ajuste", proponer_traslado: "Preparar traslado", ultimos_movimientos: "Últimos movimientos",
  proponer_deshacer: "Preparar anulación", cartera: "Cartera", pedidos: "Pedidos",
  importaciones: "Contenedores", pendientes_del_dia: "Pendientes del día", buscar_clientes: "Buscar clientes",
  ver_pedido: "Ver pedido", ordenes_de_compra: "Órdenes de compra", aprobaciones_pendientes: "Aprobaciones pendientes",
  devoluciones_pendientes: "Devoluciones", ventas_del_mes: "Ventas del mes", cuentas_de_dinero: "Cuentas de dinero",
  proponer_pedido: "Preparar pedido", proponer_despacho: "Preparar despacho", proponer_anular_pedido: "Preparar anulación de pedido",
  proponer_pago: "Preparar pago", proponer_abono_proveedor: "Preparar abono a proveedor", proponer_adjuntar_comprobante: "Adjuntar comprobante", cuentas_por_pagar: "Cuentas por pagar", pagos_registrados: "Pagos registrados", revision_del_dia: "Revisión del día", piloto_automatico: "Piloto automático", ejecutar_acciones: "Hacer puntos de la lista", flujo_caja: "Flujo de caja", actualizar_saldo_bancos: "Guardar saldo en bancos", proponer_pagos_extracto: "Preparar pagos del extracto", proponer_contenedores_lote: "Preparar contenedores en lote", proponer_actualizar_contenedores: "Preparar cambios de contenedores", proponer_cliente: "Preparar cliente", proponer_precio: "Preparar precio", proponer_producto: "Preparar producto",
  proponer_decidir_ajuste: "Preparar aprobación", proponer_recibir_oc: "Preparar recepción de OC", proponer_devolucion: "Preparar devolución",
  proponer_revisar_devolucion: "Preparar revisión de devolución", proponer_ubicacion: "Preparar ubicación", proponer_cierre_dia: "Preparar cierre del día",
  proponer_contenedor: "Preparar contenedor", cotizaciones: "Cotizaciones", seguimiento_clientes: "Seguimiento de clientes",
  proponer_cotizacion: "Preparar cotización", proponer_convertir_cotizacion: "Preparar cotización a pedido", proponer_contacto: "Preparar contacto",
};
export const TYPE_LABEL: Record<string, string> = {
  in: "Mensaje recibido", out: "Respuesta", think: "Pensó", tool: "Consulta", proposal: "Cambio preparado", confirmed: "Guardado",
  cancelled: "Cancelado", held: "En espera de una persona", error: "Error", rejected: "Número no autorizado", done: "Terminó",
};
export const ICON: Record<string, string> = {
  in: "💬", out: "↩️", think: "🧠", tool: "🔎", proposal: "📝", confirmed: "✅", cancelled: "✖️", error: "⚠️", rejected: "🚫", held: "✋", done: "🏁",
};

const TZ = "America/Bogota";
/** Raw SQL returns timestamps as text in UTC ("2026-12-08 20:15:00"); the query builder returns Dates. */
export const toDate = (v: Date | string) => (v instanceof Date ? v : new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : v.replace(" ", "T") + "Z"));
export const time = (d: Date | string) => new Intl.DateTimeFormat("es-CO", { timeStyle: "short", timeZone: TZ }).format(toDate(d));
export const dayTime = (d: Date | string) => new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: TZ }).format(toDate(d));
export function ago(v: Date | string) {
  const d = toDate(v);
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return dayTime(d);
}
export const secs = (ms: number | null | undefined) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1).replace(".", ",")} s`);
export const usd = (n: number, digits = 2) => `US$ ${n.toFixed(digits).replace(".", ",")}`;

export function convName(conv: string, names: Map<number, string>, userId: number | null | undefined, perfil?: string | null) {
  const u = userId ? names.get(userId) : null;
  if (u) return u;
  if (conv.startsWith("sim:")) return "Simulador";
  return perfil ? `${perfil} (${formatPhone(conv)})` : formatPhone(conv);
}
export const convHref = (conv: string, extra = "") => `/sofia?tab=conversaciones&c=${encodeURIComponent(conv)}${extra}`;

type D = Record<string, unknown>;
/** One line that says, in plain words, what happened in an event. */
export function describe(e: EventRow) {
  const d = (e.data ?? {}) as D;
  switch (e.type) {
    case "in": return <>«{e.text}»</>;
    case "out": return d.humano ? <>{String(d.humano)} respondió a mano: «{clip(e.text)}»</> : <>«{clip(e.text)}»</>;
    case "tool": return <>{TOOL_LABEL[e.text ?? ""] ?? e.text}{d.ok === false ? <span className="bad"> — {String((d.resultado as D)?.error ?? "no se pudo")}</span> : null}<span className="muted"> · {secs(d.ms as number)}</span></>;
    case "think": return <>Paso {String(d.paso ?? "")}{Array.isArray(d.herramientas) && d.herramientas.length ? `: decidió usar ${(d.herramientas as string[]).map((h) => TOOL_LABEL[h] ?? h).join(", ")}` : ": escribió la respuesta"}<span className="muted"> · {usd(Number(d.costo_usd ?? 0), 4)}</span></>;
    case "proposal": return <>{e.text} — esperando «sí»{d.ensayo ? " (ensayo)" : ""}</>;
    case "cancelled": return <>Cancelado: {e.text}</>;
    case "rejected": return <>Número no registrado{d.perfil ? ` (${String(d.perfil)})` : ""}: recibió solo un saludo</>;
    case "error": return <span className="bad">{e.text}</span>;
    default: return <>{e.text}</>;
  }
}
/** WhatsApp formatting (*bold*, _italic_, ~strike~) shown as it looks on the phone. */
export function WaText({ text }: { text: string | null }) {
  const parts = (text ?? "").split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g);
  return <>{parts.map((p, i) => p.length > 2 && p[0] === "*" && p.endsWith("*") ? <b key={i}>{p.slice(1, -1)}</b>
    : p.length > 2 && p[0] === "_" && p.endsWith("_") ? <i key={i}>{p.slice(1, -1)}</i>
    : p.length > 2 && p[0] === "~" && p.endsWith("~") ? <s key={i}>{p.slice(1, -1)}</s> : p)}</>;
}
const clip = (t: string | null, n = 140) => (t ?? "").length > n ? (t ?? "").slice(0, n) + "…" : (t ?? "");

/** Pretty JSON for the step inspector, cut so a huge result can't freeze the page. */
const pretty = (v: unknown) => { const s = JSON.stringify(v, null, 2) ?? ""; return s.length > 6000 ? s.slice(0, 6000) + "\n…" : s; };

/** Every step of one message: what came in, each thought, each tool with its input and result, the reply. */
export function RunInspector({ r, names, close }: { r: RunDetail; names: Map<number, string>; close: string }) {
  const first = r.events[0];
  const t0 = first.createdAt.getTime();
  const model = r.events.find((e) => e.type === "think")?.data as D | undefined;
  return (
    <div className="card flush sofia-run" id="run">
      <div className="card-head">
        <h2>Cómo lo pensó</h2>
        <Link href={close} className="small">Cerrar</Link>
      </div>
      <div className="run-meta">
        <span><b>{convName(first.conv, names, first.userId)}</b> · {dayTime(first.createdAt)}</span>
        <span>⏱ {secs(r.ms)}</span>
        <span>🪙 {usd(r.usd, 4)}</span>
        <span title="Tokens: entrada / salida / leídos de caché">{r.tokens.inputTokens + r.tokens.cacheReadTokens + r.tokens.cacheWriteTokens} → {r.tokens.outputTokens} tokens{r.tokens.cacheReadTokens ? ` (${r.tokens.cacheReadTokens} de caché)` : ""}</span>
        {model?.modelo ? <span>Modelo: {String(model.modelo)}</span> : null}
      </div>
      <ol className="run-steps">
        {r.events.map((e) => {
          const d = (e.data ?? {}) as D;
          return (
            <li key={e.id} className={e.type}>
              <span className="run-ico" aria-hidden>{ICON[e.type] ?? "•"}</span>
              <div className="grow">
                <div className="run-head"><b>{e.type === "tool" ? TOOL_LABEL[e.text ?? ""] ?? e.text : TYPE_LABEL[e.type] ?? e.type}</b><span className="muted small">+{secs(e.createdAt.getTime() - t0)}</span></div>
                {e.type === "tool" ? (
                  <div className="run-io">
                    <details><summary>Lo que pidió</summary><pre>{pretty(d.entrada)}</pre></details>
                    <details open={d.ok === false}><summary>{d.ok === false ? "❌ Respuesta (error)" : "Lo que obtuvo"}</summary><pre>{pretty(d.resultado)}</pre></details>
                  </div>
                ) : e.type === "think" ? (
                  <div className="small muted">{describe(e)} · {e.inputTokens + e.cacheReadTokens + e.cacheWriteTokens} → {e.outputTokens} tokens · fin: {String(d.stop ?? "")}</div>
                ) : e.type === "done" ? (
                  <div className="small muted">Total {secs(d.ms as number)}</div>
                ) : (
                  <div className="small run-text">{e.type === "in" || e.type === "out" ? <WaText text={e.text} /> : describe(e)}</div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The conversation as chat bubbles, with Sofía's steps in between and grading on her replies. */
export function ChatThread({ events, names, back, runHref, trace = false }: { events: EventRow[]; names: Map<number, string>; back: string; runHref: (runId: string) => string; trace?: boolean }) {
  let lastDay = "";
  return (
    <div className="sofia-chat" id="chat">
      {events.length === 0 && <div className="empty"><b>Sin mensajes todavía</b></div>}
      {events.map((e) => {
        const d = (e.data ?? {}) as D;
        const day = new Intl.DateTimeFormat("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: TZ }).format(e.createdAt);
        const sep = day !== lastDay ? <div className="chat-day" key={"d" + e.id}>{day}</div> : null;
        lastDay = day;
        if (e.type === "in") return [sep, (
          <div key={e.id} className="bubble me"><p><WaText text={e.text} /></p><small>{time(e.createdAt)}{d.ensayo ? " · ensayo" : ""}</small></div>
        )];
        if (e.type === "out") return [sep, (
          <div key={e.id} className={"bubble her" + (d.humano ? " human" : "") + (e.rating === -1 ? " rated-bad" : e.rating === 1 ? " rated-good" : "")}>
            {d.humano ? <b className="who">👤 {String(d.humano)}</b> : null}
            {d.aviso && d.aviso !== "pedido" ? <b className="who">📣 {d.aviso === "alerta" ? "Aviso urgente" : d.aviso === "entregado" ? "Aviso entregado al responder" : "Aviso automático"}</b> : null}
            <p><WaText text={e.text} /></p>
            <small>{time(e.createdAt)}</small>
            {!d.humano && !(d.aviso && d.aviso !== "pedido") && (
              <div className="bubble-tools">
                <form action={rate}><input type="hidden" name="id" value={e.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="v" value={e.rating === 1 ? 0 : 1} />
                  <button className={"chip" + (e.rating === 1 ? " on" : "")} title="Buena respuesta" aria-label="Buena respuesta">👍</button></form>
                <details className="bad-note">
                  <summary className={"chip" + (e.rating === -1 ? " on" : "")} title="Mala respuesta" aria-label="Mala respuesta">👎</summary>
                  <form action={rate} className="note-form"><input type="hidden" name="id" value={e.id} /><input type="hidden" name="back" value={back} />
                    <input name="note" placeholder="¿Qué estuvo mal? (opcional)" defaultValue={e.ratingNote ?? ""} maxLength={300} />
                    <button className="sm" name="v" value="-1">Guardar</button>
                    {e.rating === -1 && <button className="sm ghost" name="v" value="0">Quitar</button>}
                  </form>
                </details>
                <Link href={runHref(e.runId)} className="chip">Cómo lo pensó</Link>
              </div>
            )}
            {e.rating === -1 && <div className="rating-note">👎 {e.ratingNote ?? "Marcada como mala"} · <Link href={`/sofia?tab=saber&de=${e.id}`}>Enseñarle una regla</Link></div>}
          </div>
        )];
        if (!trace && e.type === "tool") return [sep, <Link key={e.id} href={runHref(e.runId)} className="chat-step tool">🔎 {TOOL_LABEL[e.text ?? ""] ?? e.text}{d.ok === false ? " — no se pudo" : ""}</Link>];
        if (trace && e.type === "tool") return [sep, (
          <details key={e.id} className={"chat-step tool open-step" + (d.ok === false ? " error" : "")}>
            <summary>🔎 {TOOL_LABEL[e.text ?? ""] ?? e.text} · {secs(d.ms as number)}{d.ok === false ? " — no se pudo" : ""}</summary>
            <div className="run-io"><b className="small">Pidió</b><pre>{pretty(d.entrada)}</pre><b className="small">Obtuvo</b><pre>{pretty(d.resultado)}</pre></div>
          </details>
        )];
        if (e.type === "think" && !trace) return null;
        return [sep, <div key={e.id} className={"chat-step " + e.type}>{ICON[e.type]} {describe(e)}</div>];
      })}
    </div>
  );
}

/** Single-series bar chart (one value per day). Native tooltips on every bar; a table view below for screen readers. */
export function Bars({ data, fmt, label, height = 140 }: { data: { key: string; label: string; value: number; note?: string }[]; fmt: (n: number) => string; label: string; height?: number }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const w = 100 / Math.max(1, data.length);
  const total = data.reduce((s, d) => s + d.value, 0);
  const peak = data.reduce((a, d) => (d.value > a.value ? d : a), data[0] ?? { key: "", label: "", value: 0 });
  return (
    <figure className="bars" aria-label={label}>
      <div className="bars-plot" style={{ height }}>
        <div className="bars-grid" aria-hidden><span>{fmt(max)}</span><span>{fmt(max / 2)}</span><span>0</span></div>
        <div className="bars-row">
          {data.map((d) => (
            <div key={d.key} className="vbar-slot" style={{ width: `${w}%` }} tabIndex={0} aria-label={`${d.label}: ${fmt(d.value)}`}>
              <div className="vbar" style={{ height: `${(d.value / max) * 100}%` }} />
              <div className="vbar-tip" role="tooltip"><b>{fmt(d.value)}</b><span>{d.label}</span>{d.note && <span>{d.note}</span>}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="bars-x" aria-hidden><span>{data[0]?.label}</span><span>{data[data.length - 1]?.label}</span></div>
      <figcaption className="small muted">Total {fmt(total)}{peak?.value ? ` · día más alto: ${peak.label} (${fmt(peak.value)})` : ""}</figcaption>
      <details className="bars-table"><summary className="small">Ver como tabla</summary>
        <table className="table small"><tbody>{data.map((d) => <tr key={d.key}><td>{d.label}</td><td className="num">{fmt(d.value)}</td>{d.note !== undefined && <td className="muted">{d.note}</td>}</tr>)}</tbody></table>
      </details>
    </figure>
  );
}

/** Small change indicator against a previous period. */
export function Delta({ now, before, better = "up" }: { now: number; before: number; better?: "up" | "down" }) {
  if (before === 0 && now === 0) return null;
  if (before === 0) return <span className="delta">nuevo</span>;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return <span className="delta">= ayer</span>;
  const good = better === "up" ? pct > 0 : pct < 0;
  return <span className={"delta " + (good ? "good" : "bad")}>{pct > 0 ? "▲" : "▼"} {Math.abs(pct)}% vs ayer</span>;
}

/** Filter chips that keep the other query params. */
export function Chips({ items, current, href }: { items: [string, string][]; current: string; href: (v: string) => string }) {
  return (
    <div className="sofia-chips" role="group">
      {items.map(([v, l]) => <Link key={v} href={href(v)} className={"chip" + (v === current ? " on" : "")} aria-current={v === current ? "true" : undefined}>{l}</Link>)}
    </div>
  );
}
