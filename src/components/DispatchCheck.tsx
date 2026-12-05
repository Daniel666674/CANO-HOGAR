"use client";
// Dispatch table: how much of each product leaves now (the rest stays as a backorder) and, optionally,
// checking every product with the scanner before the truck leaves: a wrong product or a missing box shows at once.
import { useEffect, useRef, useState } from "react";
import { createBurstDetector, isEditable } from "@/components/Scanner";
import { CameraScan } from "@/components/CameraScan";

export interface DispatchLine {
  id: number; name: string; sku: string; unit: string; unitLabel: string; whole: boolean;
  qty: number; avail: number; bin: string | null; codes: string[]; packs: { code: string; qty: number; label: string }[];
}

const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);
const num = (s: string) => { const n = Number(s.replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function DispatchCheck({ lines }: { lines: DispatchLine[] }) {
  const [ship, setShip] = useState<Record<number, string>>(() =>
    Object.fromEntries(lines.map((l) => [l.id, String(r3(Math.max(0, Math.min(l.qty, l.avail))))])));
  const [seen, setSeen] = useState<Record<number, number>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const handle = useRef<(code: string) => void>(() => {});

  handle.current = (code: string) => {
    const c = code.trim().toLowerCase();
    let add = 1, label = "";
    let line = lines.find((l) => l.codes.some((x) => x && x.toLowerCase() === c));
    if (!line) {
      for (const l of lines) {
        const p = l.packs.find((k) => k.code.toLowerCase() === c);
        if (p) { line = l; add = p.qty; label = ` (${p.label})`; break; }
      }
    }
    if (!line) { setMsg({ ok: false, text: `«${code}» no va en este pedido` }); return; }
    const l = line;
    const target = num(ship[l.id] ?? "0");
    const next = l.whole ? r3((seen[l.id] ?? 0) + add) : Math.max(target, r3((seen[l.id] ?? 0) + add));
    setSeen((s) => ({ ...s, [l.id]: next }));
    const tr = document.getElementById(`dl-${l.id}`);
    tr?.classList.remove("scan-hit"); void tr?.offsetWidth; tr?.classList.add("scan-hit");
    tr?.scrollIntoView({ block: "center", behavior: "smooth" });
    if (l.whole && next > target) setMsg({ ok: false, text: `${l.name}: van ${fmt(next)} y salen ${fmt(target)}. Sobra mercancía.` });
    else setMsg({ ok: true, text: `${l.name}${label}: ${l.whole ? `${fmt(next)} de ${fmt(target)}` : "verificado"}` });
  };

  useEffect(() => {
    const onBarcode = (e: Event) => { e.preventDefault(); handle.current((e as CustomEvent<{ code: string }>).detail.code); };
    let code = "";
    const detect = createBurstDetector((c) => { code = c; });
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (!(el instanceof HTMLInputElement) || el === box.current || !isEditable(el) || !el.form?.contains(box.current)) return;
      if (detect(e)) { e.preventDefault(); e.stopPropagation(); if (el.value.endsWith(code)) el.value = el.value.slice(0, -code.length); handle.current(code); }
    };
    window.addEventListener("barcode", onBarcode);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("barcode", onBarcode); window.removeEventListener("keydown", onKey, true); };
  }, []);

  const rows = lines.map((l) => {
    const target = num(ship[l.id] ?? "0");
    const got = seen[l.id] ?? 0;
    const state = target <= 0 ? "none" : got === 0 ? "todo" : (l.whole ? got === target : got >= target) ? "ok" : got > target ? "over" : "part";
    return { l, target, got, state };
  });
  const scanning = Object.keys(seen).length > 0;
  const allOk = rows.every((r) => r.state === "ok" || r.state === "none") && rows.some((r) => r.state === "ok");
  const pending = rows.filter((r) => r.state !== "ok" && r.state !== "none").length;
  const partial = rows.some((r) => r.target < r.l.qty);

  return (
    <>
      <div className="scanbox">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M7 8v8M10 8v8M13 8v8M17 8v8" /></svg>
        <input ref={box} placeholder="Verificar: escanea cada producto o caja al cargar" autoComplete="off" aria-label="Verificar con escáner"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const v = e.currentTarget.value; e.currentTarget.value = ""; if (v.trim()) handle.current(v); } }} />
        <CameraScan label="Cámara" className="ghost sm" hint="Escanea cada producto: se marca en la lista." />
        {msg && <span className={msg.ok ? "scan-ok" : "scan-err"}>{msg.text}</span>}
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Producto</th><th className="hide-sm">Ubicación</th><th className="num">Pedido</th><th className="num">Disponible</th><th className="num">Sale ahora</th><th className="num">Verificado</th></tr></thead>
        <tbody>{rows.map(({ l, target, got, state }) => (
          <tr key={l.id} id={`dl-${l.id}`} className={state === "ok" ? "row-ok" : state === "over" ? "row-bad" : undefined}>
            <td className="prod"><b>{l.name}</b><div className="muted small">{l.sku}{l.bin ? <span className="show-sm"> · {l.bin}</span> : null}</div></td>
            <td className="hide-sm">{l.bin ? <span className="tag">{l.bin}</span> : <span className="muted">—</span>}</td>
            <td className="num">{fmt(l.qty)} {l.unitLabel}</td>
            <td className="num">{l.avail < l.qty ? <span className="pill out">{fmt(Math.max(0, l.avail))}</span> : fmt(l.avail)}</td>
            <td className="num"><input name={`d_${l.id}`} type="number" min="0" max={l.qty} step={l.whole ? 1 : "any"} value={ship[l.id] ?? ""} inputMode="decimal"
              onChange={(e) => setShip((s) => ({ ...s, [l.id]: e.target.value }))} style={{ width: 96, textAlign: "right" }} aria-label={`Sale ahora de ${l.name}`} /></td>
            <td className="num">{state === "none" ? <span className="muted">—</span> : state === "ok" ? <span className="pill in">✓ {l.whole ? fmt(got) : ""}</span>
              : state === "over" ? <span className="pill out">{fmt(got)} / {fmt(target)}</span> : got ? <span className="pill low">{fmt(got)} / {fmt(target)}</span> : <span className="muted">{scanning ? "falta" : "—"}</span>}</td>
          </tr>
        ))}</tbody>
      </table></div>
      <input type="hidden" name="verified" value={allOk ? "1" : ""} />
      <div style={{ padding: "10px 16px 0" }}>
        {partial && <p className="flash ok" style={{ margin: "0 0 8px" }}>Despacho parcial: lo que no sale ahora queda en un pedido de saldo, apartado para el mismo cliente.</p>}
        {scanning && (allOk
          ? <p className="flash ok" style={{ margin: "0 0 8px" }}>Todo verificado con el escáner.</p>
          : <p className="flash error" style={{ margin: "0 0 8px" }}>Faltan por verificar {pending} {pending === 1 ? "producto" : "productos"}. Puedes despachar igual, pero quedará sin verificar.</p>)}
      </div>
    </>
  );
}
