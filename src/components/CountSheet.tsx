"use client";
// Counting sheet for the phone, tablet or computer. Scan with the USB scanner or the camera (each scan adds 1),
// or type the quantity. Everything saves by itself a moment after each change, so a dropped connection or a
// closed tab loses nothing. The count is blind: the system quantity is not shown here.
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ScanToRow } from "@/components/ScanToRow";
import { CameraScan } from "@/components/CameraScan";
import { saveLines, sendCount } from "@/app/count/actions";

export interface CountItem {
  id: number; name: string; sku: string; barcode: string | null; category: string; unit: string; whole: boolean; counted: number | null;
  packs?: { code: string; qty: number; label: string }[];
}

type Save = "idle" | "saving" | "saved" | "error";

export function CountSheet({ countId, items }: { countId: number; items: CountItem[] }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [values, setValues] = useState(() => new Map(items.map((i) => [i.id, i.counted == null ? "" : String(i.counted)])));
  const [save, setSave] = useState<Save>("idle");
  const [error, setError] = useState("");
  const [sending, startSend] = useTransition();
  const dirty = useRef(new Map<number, string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<boolean> | null>(null);

  const cats = useMemo(() => [...new Set(items.map((i) => i.category))].sort(), [items]);
  const done = [...values.values()].filter((v) => v.trim() !== "").length;
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const visible = (i: CountItem) =>
    (!cat || i.category === cat) && (!onlyMissing || (values.get(i.id) ?? "").trim() === "") &&
    (!q || norm(`${i.name} ${i.sku} ${i.barcode ?? ""}`).includes(norm(q)));

  async function flush(): Promise<boolean> {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (inFlight.current) await inFlight.current;
    if (dirty.current.size === 0) return true;
    const batch = new Map(dirty.current);
    dirty.current.clear();
    const entries = [...batch].map(([productId, v]) => ({ productId, counted: v.trim() === "" ? null : Number(v.replace(",", ".")) }));
    if (entries.some((e) => e.counted != null && (!Number.isFinite(e.counted) || e.counted < 0))) {
      setSave("error"); setError("Hay una cantidad que no es un número válido.");
      return false;
    }
    setSave("saving");
    const p = saveLines(countId, entries).then((r) => {
      if (r.ok) { setSave("saved"); setError(""); return true; }
      setSave("error"); setError(r.error); return false;
    }).catch(() => {
      // No connection: keep the changes and try again shortly.
      for (const [k, v] of batch) if (!dirty.current.has(k)) dirty.current.set(k, v);
      setSave("error"); setError("Sin conexión. Se guardará cuando vuelva la señal.");
      schedule(5000);
      return false;
    }).finally(() => { inFlight.current = null; });
    inFlight.current = p;
    return p;
  }
  const flushRef = useRef(flush);
  flushRef.current = flush;
  function schedule(ms = 1200) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), ms);
  }

  function onInput(e: React.FormEvent<HTMLFormElement>) {
    const el = e.target as HTMLInputElement;
    if (!el.name?.startsWith("c_")) return;
    const id = Number(el.name.slice(2));
    const item = items.find((i) => i.id === id);
    // A scan of a product hidden by the filters: show everything again so the change can be seen.
    if (item && !visible(item)) { setQ(""); setCat(""); setOnlyMissing(false); }
    setValues((m) => new Map(m).set(id, el.value));
    dirty.current.set(id, el.value);
    setSave("idle");
    schedule();
  }

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current.size || inFlight.current) { void flushRef.current(); e.preventDefault(); } };
    const hide = () => { if (document.visibilityState === "hidden") void flushRef.current(); };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("visibilitychange", hide);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("visibilitychange", hide); };
  }, []);

  const send = () => startSend(async () => {
    if (!(await flush())) return;
    if (!confirm(`¿Enviar el conteo a revisión? Contaste ${done} de ${items.length} productos. Los que no contaste no se tocan.`)) return;
    await sendCount(countId);
  });

  const shown = items.filter(visible);
  return (
    <form className="count-sheet" onInput={onInput} onSubmit={(e) => e.preventDefault()}>
      <div className="count-bar">
        <div className="count-progress">
          <b>{done}</b> de {items.length} contados
          <i><span style={{ width: `${items.length ? (done / items.length) * 100 : 0}%` }} /></i>
        </div>
        <span className={"count-save " + save} role="status">
          {save === "saving" ? "Guardando…" : save === "saved" ? "Guardado ✓" : save === "error" ? error : ""}
        </span>
      </div>
      <div className="count-scan">
        <ScanToRow hint="Escanea cada producto: suma 1" rows={items.map((i) => ({ codes: [i.barcode ?? "", i.sku], input: `c_${i.id}`, label: i.name, whole: i.whole, packs: i.packs }))} />
        <CameraScan hint="Sigue escaneando: cada código suma 1 al conteo." />
      </div>
      <div className="count-filters">
        <input type="search" placeholder="Buscar producto" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto" />
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Categoría">
          <option value="">Todas las categorías</option>{cats.map((c) => <option key={c}>{c}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Solo sin contar</label>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Producto</th><th className="hide-sm">Categoría</th><th className="num" style={{ width: 170 }}>Contado</th></tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} style={visible(i) ? undefined : { display: "none" }} className={(values.get(i.id) ?? "") !== "" ? "counted" : undefined}>
              <td><b>{i.name}</b><div className="muted small">{i.sku}</div></td>
              <td className="hide-sm">{i.category}</td>
              <td className="num">
                <div className="count-input">
                  {i.whole && <button type="button" className="ghost sm" aria-label={`Restar 1 a ${i.name}`} onClick={(e) => bump(e.currentTarget, -1)}>−</button>}
                  <input name={`c_${i.id}`} type="number" min="0" step={i.whole ? "1" : "any"} inputMode="decimal" placeholder="—"
                    defaultValue={i.counted ?? ""} aria-label={`Contado de ${i.name}`} />
                  {i.whole && <button type="button" className="ghost sm" aria-label={`Sumar 1 a ${i.name}`} onClick={(e) => bump(e.currentTarget, 1)}>+</button>}
                  <span className="muted small">{i.unit}</span>
                </div>
              </td>
            </tr>
          ))}
          {shown.length === 0 && <tr><td colSpan={3} className="muted">Nada coincide con el filtro.</td></tr>}
        </tbody>
      </table></div>
      <div className="pager">
        <span className="muted small">Deja en blanco lo que no contaste: no se ajusta.</span>
        <button type="button" onClick={send} disabled={sending || done === 0}>{sending ? "Enviando…" : "Enviar a revisión"}</button>
      </div>
    </form>
  );
}

function bump(btn: HTMLButtonElement, by: number) {
  const input = btn.parentElement?.querySelector("input");
  if (!input) return;
  const n = Math.max(0, (Number(input.value) || 0) + by);
  input.value = String(n);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
