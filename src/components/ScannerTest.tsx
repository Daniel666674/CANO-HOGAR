"use client";
// Live check for the USB scanner: shows each code it types, how fast it types and whether it ends with Enter.
import { useEffect, useRef, useState } from "react";

interface Read { code: string; ms: number; enter: boolean; at: string; scan: boolean }

export function ScannerTest() {
  const [reads, setReads] = useState<Read[]>([]);
  const buf = useRef<{ chars: string; times: number[] }>({ chars: "", times: [] });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const finish = (enter: boolean) => {
      const { chars, times } = buf.current;
      buf.current = { chars: "", times: [] };
      if (!chars) return;
      const gaps = times.slice(1).map((t, i) => t - times[i]);
      const ms = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0;
      const at = new Date().toLocaleTimeString("es-CO");
      setReads((r) => [{ code: chars, ms, enter, at, scan: chars.length >= 3 && ms < 60 }, ...r].slice(0, 8));
    };
    const onKey = (e: KeyboardEvent) => {
      if (timer.current) clearTimeout(timer.current);
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); finish(true); return; }
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault(); e.stopImmediatePropagation();
      buf.current.chars += e.key; buf.current.times.push(performance.now());
      timer.current = setTimeout(() => finish(false), 400);
    };
    // Capture phase so the global pop-up doesn't open while testing.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const last = reads[0];
  return (
    <div className="card scantest">
      <div className={"scantest-big" + (last ? (last.scan && last.enter ? " ok" : " warn") : "")}>
        {last ? <><code>{last.code}</code><span>{last.scan && last.enter ? "¡Funciona! El lector está listo." : !last.enter ? "Leyó el código, pero sin Enter al final." : "Eso parece escrito a mano, no con el lector."}</span></> : <span>Esperando un escaneo…</span>}
      </div>
      {reads.length > 0 && (
        <div className="table-wrap"><table>
          <thead><tr><th>Hora</th><th>Código</th><th className="num">Caracteres</th><th className="num">Velocidad</th><th>Enter</th></tr></thead>
          <tbody>{reads.map((r, i) => (
            <tr key={i}><td>{r.at}</td><td><code>{r.code}</code></td><td className="num">{r.code.length}</td><td className="num">{r.ms} ms/tecla</td><td>{r.enter ? <span className="pill in">Sí</span> : <span className="pill out">No</span>}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}
