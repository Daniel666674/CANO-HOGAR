"use client";
// Bodega virtual: the warehouse floor plan at real scale, in 2D or 3D, with what each rack section holds and,
// live, where Sofía and each person are working. Administrators draw the plan here too.
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import type { Actor, FeedItem, TwinItem } from "@/lib/twin";
import {
  cleanLayout, horizontal, LIMITS, newId, spotPoint, ZONE_LABEL, ZONE_ROLES,
  type El, type Layout, type Rack, type Spot, type Zone, type ZoneRole,
} from "@/lib/twin-shape";
import { resetTwin, saveTwin } from "./actions";

interface Stock { cells: Record<string, TwinItem[]>; unplaced: TwinItem[]; units: number; skus: number }
interface Live { actors: Actor[]; feed: FeedItem[]; at: string }

// Real 3D (three.js) loads only when the 3D view is open.
const Twin3D = dynamic(() => import("./twin3d").then((m) => m.Twin3D), { ssr: false, loading: () => <div className="twin3d-loading">Cargando la bodega en 3D…</div> });

const ZONE_ICON: Record<ZoneRole, string> = { recepcion: "📥", despacho: "🚚", devoluciones: "↩️", oficina: "💻", otro: "▫️" };
const nf = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(n);
const pct = (v: number, of: number) => `${(v / of) * 100}%`;
const snap = (n: number) => Math.round(n * 4) / 4;
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
function ago(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "hace un momento";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  return `hace ${Math.round(s / 3600)} h`;
}
const spotKey = (s: Spot | null | undefined) => (s?.rackId ? `${s.rackId}:${s.module ?? 1}` : s?.zone ? "z:" + s.zone : "");

export function Twin(props: {
  locationId: number; locationName: string; layout: Layout; saved: boolean;
  stock: Stock; live: Live; canEdit: boolean; startEditing: boolean;
}) {
  const { locationId, locationName, canEdit } = props;
  const router = useRouter();
  const [layout, setLayout] = useState<Layout>(props.layout);
  const [draft, setDraft] = useState<Layout | null>(canEdit && props.startEditing ? props.layout : null);
  const [stock, setStock] = useState<Stock>(props.stock);
  const [live, setLive] = useState<Live>(props.live);
  const [view, setView] = useState<"2d" | "3d">("3d");
  const [no3d, setNo3d] = useState(false);
  const [picked, setPicked] = useState<string | null>(null); // "rackId:module"
  const [selected, setSelected] = useState<string | null>(null); // element id in the editor
  const [flash, setFlash] = useState<string>("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const editing = draft != null;
  const plan = draft ?? layout;
  const racks = plan.elements.filter((e): e is Rack => e.kind === "rack");

  /* ── Live updates: people and Sofía every 5 s, the stock every minute ── */
  const tick = useRef(0);
  const refresh = useCallback(async () => {
    if (document.hidden) return;
    const withStock = tick.current++ % 12 === 11;
    try {
      const r = await fetch(`/api/twin?l=${locationId}${withStock ? "&stock=1" : ""}`, { cache: "no-store" });
      if (!r.ok) { setOffline(true); return; }
      const d = await r.json();
      setLive({ actors: d.actors, feed: d.feed, at: d.at });
      if (d.stock) setStock(d.stock);
      setOffline(false);
    } catch { setOffline(true); }
  }, [locationId]);
  useEffect(() => {
    const t = setInterval(refresh, 5000);
    const vis = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
  }, [refresh]);

  /* ── Pixels per meter, for 3D heights and for dragging in the editor ── */
  const floorRef = useRef<HTMLDivElement>(null);
  const [ppm, setPpm] = useState(20);
  useEffect(() => {
    const el = floorRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPpm(el.clientWidth / plan.widthM));
    ro.observe(el);
    return () => ro.disconnect();
  }, [plan.widthM]);

  /* ── Search: which sections hold a product ── */
  const matches = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const hit = (i: TwinItem) => { const t = norm(`${i.name} ${i.sku} ${i.bin ?? ""}`); return words.every((w) => t.includes(w)); };
    const keys = new Set<string>();
    const list: { key: string; item: TwinItem }[] = [];
    for (const [k, items] of Object.entries(stock.cells)) for (const i of items) if (hit(i)) { keys.add(k); list.push({ key: k, item: i }); }
    const loose = stock.unplaced.filter(hit);
    return { keys, list: list.slice(0, 12), loose };
  }, [q, stock]);

  /* ── Figures ── */
  const totalModules = racks.reduce((a, r) => a + r.modules, 0);
  const positions = racks.reduce((a, r) => a + r.modules * r.levels, 0);
  const used = racks.reduce((a, r) => a + Array.from({ length: r.modules }, (_, i) => stock.cells[`${r.id}:${i + 1}`]?.length ? 1 : 0).reduce((x: number, y) => x + y, 0), 0);
  const area = plan.widthM * plan.depthM;
  const working = live.actors.filter((a) => a.kind === "persona" && a.active).length;
  const sofia = live.actors.find((a) => a.kind === "sofia");

  const show = (key: string) => { setFlash(key); setTimeout(() => setFlash((f) => (f === key ? "" : f)), 2600); if (!key.startsWith("z:")) setPicked(key); };

  /* ── Editor ── */
  const drag = useRef<{ id: string; mode: "move" | "size"; sx: number; sy: number; el: El } | null>(null);
  const update = (id: string, patch: Partial<Rack> & Partial<Zone>) =>
    setDraft((d) => d && { ...d, elements: d.elements.map((e) => (e.id === id ? ({ ...e, ...patch } as El) : e)) });
  const onDown = (e: RPointerEvent, el: El, mode: "move" | "size") => {
    if (!editing) return;
    e.stopPropagation(); e.preventDefault();
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { id: el.id, mode, sx: e.clientX, sy: e.clientY, el };
    setSelected(el.id);
  };
  const onMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d || !draft) return;
    const dx = (e.clientX - d.sx) / ppm, dy = (e.clientY - d.sy) / ppm;
    if (d.mode === "move") update(d.id, { x: snap(Math.min(Math.max(0, d.el.x + dx), draft.widthM - d.el.w)), y: snap(Math.min(Math.max(0, d.el.y + dy), draft.depthM - d.el.h)) });
    else update(d.id, { w: snap(Math.min(Math.max(0.5, d.el.w + dx), draft.widthM - d.el.x)), h: snap(Math.min(Math.max(0.5, d.el.h + dy), draft.depthM - d.el.y)) });
  };
  const onUp = () => { drag.current = null; };
  const add = (kind: "rack" | "zona") => {
    if (!draft) return;
    const used = new Set(draft.elements.filter((e): e is Rack => e.kind === "rack").map((r) => r.code));
    const code = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").find((c) => !used.has(c)) ?? "R" + (used.size + 1);
    const el: El = kind === "rack"
      ? { id: newId(), kind: "rack", code, x: 1, y: 1, w: Math.min(7.2, draft.widthM - 1), h: 1.1, modules: 6, levels: 3, heightM: 2.5 }
      : { id: newId(), kind: "zona", role: "otro", label: "Zona", x: 1, y: 1, w: Math.min(5, draft.widthM - 1), h: Math.min(4, draft.depthM - 1) };
    setDraft({ ...draft, elements: [...draft.elements, el] });
    setSelected(el.id);
  };
  const save = async () => {
    if (!draft) return;
    setError("");
    let clean: Layout;
    try { clean = cleanLayout(draft); } catch (e) { setError(e instanceof Error ? e.message : "Revisa el plano."); return; }
    setBusy(true);
    const r = await saveTwin(locationId, JSON.stringify(clean));
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    setLayout(clean); setDraft(null); setSelected(null);
    router.refresh();
  };
  const restart = async () => {
    if (!confirm("¿Volver a dibujar el plano desde las ubicaciones que ya usan los productos? Se pierde el plano guardado.")) return;
    setBusy(true);
    await resetTwin(locationId);
    setBusy(false);
    setDraft(null);
    router.refresh();
  };
  const sel = editing ? plan.elements.find((e) => e.id === selected) ?? null : null;

  const pickedRack = picked ? racks.find((r) => r.id === picked.split(":")[0]) : undefined;
  const pickedModule = picked ? Number(picked.split(":")[1]) : 0;
  const pickedItems = picked ? stock.cells[picked] ?? [] : [];
  const is3d = view === "3d" && !editing && !no3d;
  const hits = useMemo(() => matches?.keys ?? null, [matches]);

  return (
    <div className="twin">
      <div className="stats">
        <div className="stat"><span>Área</span><b>{nf(area)} m²</b><small>{nf(plan.widthM)} × {nf(plan.depthM)} m</small></div>
        <div className="stat"><span>Estanterías</span><b>{racks.length}</b><small>{positions} posiciones ({totalModules} módulos)</small></div>
        <div className={"stat" + (totalModules && used / totalModules > 0.85 ? " warn" : "")}><span>Ocupación</span><b>{totalModules ? Math.round((used / totalModules) * 100) : 0}%</b><small>{used} de {totalModules} módulos con mercancía</small></div>
        <div className="stat"><span>En esta bodega</span><b>{nf(stock.units)}</b><small>unidades de {stock.skus} productos</small></div>
        <div className={"stat" + (stock.unplaced.length ? " warn" : " good")}><span>Sin ubicar en el plano</span><b>{stock.unplaced.length}</b><small>{stock.unplaced.length ? "productos con stock" : "todo tiene su lugar"}</small></div>
        <div className="stat good"><span>Trabajando ahora</span><b>{working + (sofia?.active ? 1 : 0)}</b><small>{sofia?.active ? "Sofía activa" : "Sofía atenta"}{working ? ` · ${working} persona${working === 1 ? "" : "s"}` : ""}</small></div>
      </div>

      <div className="twin-bar">
        {!editing && (
          <div className="chips" role="group" aria-label="Vista">
            <button type="button" className={"chip" + (view === "3d" ? " on" : "")} onClick={() => setView("3d")}>3D</button>
            <button type="button" className={"chip" + (view === "2d" ? " on" : "")} onClick={() => setView("2d")}>Plano</button>
          </div>
        )}
        {!editing && <label className="twin-search"><span className="sr-only">Dónde está</span><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="¿Dónde está…? producto, SKU o ubicación" /></label>}
        <span className="grow" />
        {offline && <span className="pill out">Sin conexión en vivo</span>}
        {!offline && !editing && <span className="twin-live"><i aria-hidden /> En vivo · {locationName}</span>}
        {canEdit && !editing && <button type="button" className="btn sm ghost" onClick={() => { setDraft(layout); setView("2d"); setPicked(null); }}>Editar plano</button>}
      </div>

      {!props.saved && !editing && (
        <div className="flash warn">Este plano se dibujó solo, a partir de las ubicaciones que ya tienen los productos (A-1, B-3…). {canEdit ? "Ajústalo con «Editar plano» para que quede igual a la bodega real: medidas, estanterías, pasillos y zonas." : "Un administrador puede ajustarlo a la bodega real."}</div>
      )}

      {editing && (
        <div className="card twin-editor">
          <div className="twin-edit-row">
            <b>Editando el plano</b>
            <label>Ancho (m)<input type="number" step="0.5" min={LIMITS.minSide} max={LIMITS.maxSide} value={plan.widthM} onChange={(e) => setDraft({ ...plan, widthM: Number(e.target.value) || plan.widthM })} /></label>
            <label>Fondo (m)<input type="number" step="0.5" min={LIMITS.minSide} max={LIMITS.maxSide} value={plan.depthM} onChange={(e) => setDraft({ ...plan, depthM: Number(e.target.value) || plan.depthM })} /></label>
            <button type="button" className="btn sm ghost" onClick={() => add("rack")}>+ Estantería</button>
            <button type="button" className="btn sm ghost" onClick={() => add("zona")}>+ Zona</button>
            <span className="grow" />
            <button type="button" className="btn sm ghost" onClick={restart} disabled={busy}>Rehacer desde ubicaciones</button>
            <button type="button" className="btn sm ghost" onClick={() => { setDraft(null); setSelected(null); setError(""); }} disabled={busy}>Cancelar</button>
            <button type="button" className="btn sm" onClick={save} disabled={busy}>{busy ? "Guardando…" : "Guardar plano"}</button>
          </div>
          <p className="small muted">Arrastra para mover; la esquina ▟ cambia el tamaño. Todo va en metros (cada cuadro de la cuadrícula es 1 m). El código de cada estantería es el inicio de sus ubicaciones: la estantería <b>A</b> con 6 módulos guarda A-1 … A-6, y A-2-3 es el módulo 2, nivel 3.</p>
          {error && <div className="flash error" role="alert">{error}</div>}
          {sel && (
            <div className="twin-edit-row props">
              {sel.kind === "rack" ? (
                <>
                  <label>Código<input value={sel.code} maxLength={6} onChange={(e) => update(sel.id, { code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} /></label>
                  <label>Módulos<input type="number" min={1} max={LIMITS.maxModules} value={sel.modules} onChange={(e) => update(sel.id, { modules: Math.max(1, Math.min(LIMITS.maxModules, Number(e.target.value) || 1)) })} /></label>
                  <label>Niveles<input type="number" min={1} max={LIMITS.maxLevels} value={sel.levels} onChange={(e) => update(sel.id, { levels: Math.max(1, Math.min(LIMITS.maxLevels, Number(e.target.value) || 1)) })} /></label>
                  <label>Alto (m)<input type="number" step="0.25" min={0.5} max={LIMITS.maxHeight} value={sel.heightM} onChange={(e) => update(sel.id, { heightM: Number(e.target.value) || sel.heightM })} /></label>
                </>
              ) : (
                <>
                  <label>Uso<select value={sel.role} onChange={(e) => update(sel.id, { role: e.target.value as ZoneRole, label: sel.label === ZONE_LABEL[sel.role] ? ZONE_LABEL[e.target.value as ZoneRole] : sel.label })}>
                    {ZONE_ROLES.map((r) => <option key={r} value={r}>{ZONE_LABEL[r]}</option>)}
                  </select></label>
                  <label>Nombre<input value={sel.label} maxLength={30} onChange={(e) => update(sel.id, { label: e.target.value })} /></label>
                </>
              )}
              <label>Largo (m)<input type="number" step="0.25" min={0.5} value={sel.w} onChange={(e) => update(sel.id, { w: Number(e.target.value) || sel.w })} /></label>
              <label>Fondo (m)<input type="number" step="0.25" min={0.5} value={sel.h} onChange={(e) => update(sel.id, { h: Number(e.target.value) || sel.h })} /></label>
              <button type="button" className="btn sm ghost" onClick={() => update(sel.id, { w: sel.h, h: sel.w })}>Girar 90°</button>
              <button type="button" className="btn sm ghost" onClick={() => { const c = { ...sel, id: newId(), x: Math.min(sel.x + 0.5, plan.widthM - sel.w), y: Math.min(sel.y + sel.h + 2, plan.depthM - sel.h) } as El; if (c.kind === "rack") c.code = c.code + "2"; setDraft({ ...plan, elements: [...plan.elements, c] }); setSelected(c.id); }}>Duplicar</button>
              <button type="button" className="btn sm danger" onClick={() => { setDraft({ ...plan, elements: plan.elements.filter((e) => e.id !== sel.id) }); setSelected(null); }}>Quitar</button>
            </div>
          )}
        </div>
      )}

      <div className={"twin-main" + (editing ? " wide" : "")}>
        {is3d ? (
          <div className="twin-stage is3d">
            <Twin3D plan={plan} cells={stock.cells} actors={live.actors} picked={picked} hits={hits} focus={flash}
              onPick={(k) => setPicked((cur) => (k && cur !== k ? k : null))} onFail={() => setNo3d(true)} />
          </div>
        ) : (
        <div className="twin-stage">
          {no3d && view === "3d" && <p className="small muted">Este navegador no puede mostrar el 3D: se ve el plano.</p>}
          <div
            ref={floorRef}
            className={"twin-floor" + (editing ? " editing" : "")}
            style={{ aspectRatio: `${plan.widthM} / ${plan.depthM}`, ["--ppm" as string]: ppm, ["--gx" as string]: pct(1, plan.widthM), ["--gy" as string]: pct(1, plan.depthM) }}
            onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}
            onClick={() => { if (editing) setSelected(null); }}
          >
            {plan.elements.filter((e): e is Zone => e.kind === "zona").map((z) => (
              <div key={z.id} className={`twin-zone z-${z.role}` + (flash === "z:" + z.role ? " flash" : "") + (selected === z.id ? " sel" : "")}
                style={{ left: pct(z.x, plan.widthM), top: pct(z.y, plan.depthM), width: pct(z.w, plan.widthM), height: pct(z.h, plan.depthM) }}
                onPointerDown={(e) => onDown(e, z, "move")} onClick={(e) => { if (editing) e.stopPropagation(); }}>
                <span className="twin-zone-label"><span aria-hidden>{ZONE_ICON[z.role]}</span> {z.label}</span>
                {editing && <span className="twin-handle" onPointerDown={(e) => onDown(e, z, "size")} aria-hidden>▟</span>}
              </div>
            ))}
            {racks.map((r) => (
              <div key={r.id} className={"twin-rack " + (horizontal(r) ? "hz" : "vt") + (selected === r.id ? " sel" : "")}
                style={{ left: pct(r.x, plan.widthM), top: pct(r.y, plan.depthM), width: pct(r.w, plan.widthM), height: pct(r.h, plan.depthM), ["--h" as string]: r.heightM, ["--lv" as string]: r.levels }}
                onPointerDown={(e) => onDown(e, r, "move")} onClick={(e) => { if (editing) e.stopPropagation(); }}>
                {Array.from({ length: r.modules }, (_, i) => {
                  const key = `${r.id}:${i + 1}`;
                  const items = stock.cells[key] ?? [];
                  const low = items.some((x) => x.low);
                  const cls = "twin-mod" + (items.length ? (low ? " low" : " full") : "") + (picked === key ? " on" : "") + (flash === key ? " flash" : "") + (matches ? (matches.keys.has(key) ? " hit" : " dim") : "");
                  return (
                    <button type="button" key={key} className={cls} disabled={editing}
                      title={`${r.code}-${i + 1}: ${items.length ? items.map((x) => `${x.name} (${nf(x.qty)} ${x.unit})`).join(", ") : "vacío"}`}
                      onClick={() => setPicked(picked === key ? null : key)}>
                      <span className="sr-only">{r.code}-{i + 1}</span>
                    </button>
                  );
                })}
                <span className="twin-rack-code" aria-hidden>{r.code}</span>
                <i className="twin-face front" aria-hidden /><i className="twin-face side" aria-hidden />
                {editing && <span className="twin-handle" onPointerDown={(e) => onDown(e, r, "size")} aria-hidden>▟</span>}
              </div>
            ))}
            {!editing && live.actors.map((a) => {
              const p = spotPoint(plan, a.spot);
              // People in the same spot stand side by side.
              const same = live.actors.filter((b) => spotKey(b.spot) === spotKey(a.spot));
              const k = same.indexOf(a);
              return (
                <div key={a.key} className={`twin-actor ${a.kind}` + (a.active ? " active" : " idle")}
                  style={{ left: pct(p.x, plan.widthM), top: pct(p.y, plan.depthM), ["--off" as string]: `${(k - (same.length - 1) / 2) * 30}px` }}>
                  <div className="twin-pin">
                    <span className="twin-bubble">{a.name}{a.kind === "sofia" || a.active ? <small>{a.text}</small> : <small>{ago(a.at)}</small>}</span>
                    <span className="twin-dot" title={`${a.name}: ${a.text} · ${ago(a.at)}`}>{a.kind === "sofia" ? "S" : a.initials}</span>
                    <i className="twin-stick" aria-hidden />
                  </div>
                  <i className="twin-base" aria-hidden />
                </div>
              );
            })}
          </div>
        </div>
        )}

        {!editing && (
          <aside className="twin-side">
            {matches && (
              <div className="card flush">
                <div className="card-head"><h2>Dónde está</h2><span className="pill">{matches.list.length + matches.loose.length}</span></div>
                {matches.list.length + matches.loose.length === 0 ? <p className="muted small pad">No hay stock de eso en esta bodega.</p> : (
                  <ul className="twin-list">
                    {matches.list.map(({ key, item }) => {
                      const r = racks.find((x) => x.id === key.split(":")[0]);
                      return <li key={key + item.id}><button type="button" className="linkish" onClick={() => show(key)}><b>{r?.code}-{key.split(":")[1]}{item.level ? `-${item.level}` : ""}</b> {item.name}</button><span className="muted">{nf(item.qty)} {item.unit}</span></li>;
                    })}
                    {matches.loose.map((i) => <li key={"l" + i.id}><span><b className="muted">{i.bin ?? "sin ubicación"}</b> {i.name}</span><span className="muted">{nf(i.qty)} {i.unit}</span></li>)}
                  </ul>
                )}
              </div>
            )}

            {picked && pickedRack && (
              <div className="card flush">
                <div className="card-head"><h2>Estantería {pickedRack.code} · módulo {pickedModule}</h2><button type="button" className="btn sm ghost" onClick={() => setPicked(null)} aria-label="Cerrar">✕</button></div>
                {pickedItems.length === 0 ? <p className="muted small pad">Vacío. Para guardar algo aquí, ponle al producto la ubicación <b>{pickedRack.code}-{pickedModule}</b>.</p> : (
                  <ul className="twin-list">
                    {pickedItems.map((i) => (
                      <li key={i.id}>
                        <span><Link href={`/products/${i.id}`}>{i.name}</Link><span className="muted small"> · {i.bin}{i.level ? ` (nivel ${i.level})` : ""}</span></span>
                        <span className={i.low ? "qty-out" : ""}>{nf(i.qty)} {i.unit}{i.low ? " · reponer" : ""}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="card flush">
              <div className="card-head"><h2>Qué está pasando</h2><span className="muted small">se actualiza solo</span></div>
              {sofia && (
                <div className={"twin-now" + (sofia.active ? " active" : "")}>
                  <span className="twin-dot sofia">S</span>
                  <div><b>Sofía</b> <span className="muted small">{sofia.active ? ago(sofia.at) : "esperando mensajes"}</span><div className="small">{sofia.text}</div></div>
                </div>
              )}
              {live.feed.length === 0 ? <p className="muted small pad">Nada en las últimas horas. Cuando alguien reciba, despache o mueva mercancía —en la app o por WhatsApp con Sofía— aparecerá aquí y en el plano.</p> : (
                <ul className="twin-feed">
                  {live.feed.map((f) => (
                    <li key={f.id}>
                      <button type="button" className="linkish" onClick={() => show(spotKey(f.spot))} disabled={!spotKey(f.spot)}>
                        <span className={"twin-dot sm " + f.kind}>{f.kind === "sofia" ? "S" : f.who.slice(0, 1)}</span>
                        <span className="grow"><b>{f.who}</b>{f.viaSofia ? <span className="pill sm">por WhatsApp</span> : null} {f.text}
                          <span className="muted small"> · {ago(f.at)}{f.spot.rackId ? ` · ${racks.find((r) => r.id === f.spot.rackId)?.code ?? ""}-${f.spot.module}` : f.spot.zone ? ` · ${ZONE_LABEL[f.spot.zone]}` : ""}</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {stock.unplaced.length > 0 && (
              <details className="card flush">
                <summary className="card-head"><h2>Sin ubicar en el plano</h2><span className="pill warn">{stock.unplaced.length}</span></summary>
                <p className="small muted pad">Tienen stock pero no tienen ubicación, o su ubicación no corresponde a ninguna estantería del plano. Ponles la ubicación en la ficha del producto (o por WhatsApp: «Sofía, el producto X está en A-3»).</p>
                <ul className="twin-list">
                  {stock.unplaced.slice(0, 40).map((i) => <li key={i.id}><span><Link href={`/products/${i.id}`}>{i.name}</Link><span className="muted small"> · {i.bin ?? "sin ubicación"}</span></span><span className="muted">{nf(i.qty)} {i.unit}</span></li>)}
                </ul>
              </details>
            )}

            <div className="twin-legend small muted">
              <span><i className="lg lg-full" /> con mercancía</span><span><i className="lg lg-low" /> por reponer</span><span><i className="lg lg-empty" /> vacío</span>
              <span><i className="lg lg-sofia" /> Sofía</span><span><i className="lg lg-persona" /> persona</span>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
