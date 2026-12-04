"use client";
// Scan into a list (physical count, receiving a container): each scan finds the product's row and either adds 1
// (rolls, units, packs) or jumps to its quantity box (meters, kilos) so the length or weight can be typed.
import { useEffect, useRef, useState } from "react";
import { createBurstDetector, isEditable } from "@/components/Scanner";

/** packs: codes of boxes, bales or rolls of this product; a scan adds the whole pack. */
export interface ScanRow { codes: string[]; input: string; label: string; whole: boolean; packs?: { code: string; qty: number; label: string }[] }

export function ScanToRow({ rows, hint = "Escanea un producto" }: { rows: ScanRow[]; hint?: string }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const handle = useRef<(code: string) => void>(() => {});

  handle.current = (code: string) => {
    const c = code.trim().toLowerCase();
    let pack: { qty: number; label: string } | undefined;
    const row = rows.find((r) => r.codes.some((x) => x && x.toLowerCase() === c))
      ?? rows.find((r) => (pack = r.packs?.find((k) => k.code.toLowerCase() === c)));
    if (!row) { setMsg({ ok: false, text: `«${code}» no está en esta lista` }); return; }
    const input = document.querySelector<HTMLInputElement>(`input[name="${row.input}"]`);
    if (!input) return;
    const tr = input.closest("tr");
    tr?.classList.remove("scan-hit"); void tr?.offsetWidth; tr?.classList.add("scan-hit");
    tr?.scrollIntoView({ block: "center", behavior: "smooth" });
    if (pack) {
      const n = Math.round(((Number(String(input.value).replace(",", ".")) || 0) + pack.qty) * 1000) / 1000;
      input.value = String(n);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      setMsg({ ok: true, text: `+${pack.qty} ${row.label} (${pack.label}) = ${n}` });
      box.current?.focus();
    } else if (row.whole) {
      const n = (Number(String(input.value).replace(",", ".")) || 0) + 1;
      input.value = String(n);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      setMsg({ ok: true, text: `${row.label}: ${n}` });
      box.current?.focus();
    } else {
      input.focus(); input.select();
      setMsg({ ok: true, text: `${row.label}: escribe la cantidad y vuelve a escanear` });
    }
  };

  useEffect(() => {
    // Scans while the cursor is outside any field arrive from the global Scanner as a "barcode" event.
    const onBarcode = (e: Event) => { e.preventDefault(); handle.current((e as CustomEvent<{ code: string }>).detail.code); };
    // A scan typed into a quantity box: take the code back out of the box and treat it as a scan.
    let code = "";
    const detect = createBurstDetector((c) => { code = c; });
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (!(el instanceof HTMLInputElement) || el === box.current || !isEditable(el) || !el.form?.contains(box.current)) return;
      if (detect(e)) {
        e.preventDefault(); e.stopPropagation(); // keep the field's own Enter handler (new line, submit) from running
        if (el.value.endsWith(code)) el.value = el.value.slice(0, -code.length);
        handle.current(code);
      }
    };
    window.addEventListener("barcode", onBarcode);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("barcode", onBarcode); window.removeEventListener("keydown", onKey, true); };
  }, []);

  return (
    <div className="scanbox">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M7 8v8M10 8v8M13 8v8M17 8v8" /></svg>
      <input ref={box} placeholder={hint} autoComplete="off" aria-label="Escanear código"
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const v = e.currentTarget.value; e.currentTarget.value = ""; if (v.trim()) handle.current(v); } }} />
      {msg && <span className={msg.ok ? "scan-ok" : "scan-err"}>{msg.text}</span>}
    </div>
  );
}
