"use client";
// Put inside a customer or supplier form. Before saving, checks whether the NIT / RUT already exists and,
// if so, asks whether to repeat it (e.g. another branch of the same company).
import { useEffect, useRef, useState } from "react";
import { checkTaxId } from "@/lib/tax-id-actions";

type Match = { id: number; name: string; value: string | null };

export function TaxIdGuard({ kind, field, excludeId, initial }: { kind: "customer" | "supplier"; field: string; excludeId?: number; initial?: string | null }) {
  const ref = useRef<HTMLInputElement>(null);
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [value, setValue] = useState("");

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    async function onSubmit(e: SubmitEvent) {
      const ok = ref.current!;
      if (ok.value === "1") return; // already confirmed (or checked)
      const input = form!.elements.namedItem(field) as HTMLInputElement | null;
      const v = input?.value.trim() ?? "";
      const digits = v.replace(/\D/g, "");
      if (digits.length < 5 || digits === (initial ?? "").replace(/\D/g, "")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      let found: Match[] = [];
      try { found = await checkTaxId(kind, v, excludeId); } catch { found = []; }
      if (found.length === 0) { ok.value = "1"; form!.requestSubmit(e.submitter as HTMLElement | null ?? undefined); return; }
      setValue(v); setMatches(found);
    }
    form.addEventListener("submit", onSubmit);
    // Editing the number again means asking again.
    const reset = (e: Event) => { if ((e.target as HTMLInputElement).name === field && ref.current) ref.current.value = ""; };
    form.addEventListener("input", reset);
    return () => { form.removeEventListener("submit", onSubmit); form.removeEventListener("input", reset); };
  }, [kind, field, excludeId, initial]);

  const who = kind === "customer" ? "cliente" : "proveedor";
  return (
    <>
      <input type="hidden" name="dupTaxOk" ref={ref} defaultValue="" />
      {matches && (
        <div className="dup-tax" role="alertdialog" aria-label="NIT / RUT repetido">
          <b>Este NIT / RUT ya existe</b>
          <p className="small" style={{ margin: "4px 0 8px" }}>
            {value} ya está registrado en {matches.map((m, i) => <span key={m.id}>{i ? ", " : ""}<a href={`/${kind === "customer" ? "customers" : "suppliers"}/${m.id}`} target="_blank" rel="noreferrer">{m.name}</a></span>)}.
            {" "}¿Quieres guardar este {who} con el mismo NIT / RUT? Por ejemplo, otra sede o sucursal de la misma empresa.
          </p>
          <div className="actions">
            <button type="button" onClick={() => { const f = ref.current!.closest("form")!; ref.current!.value = "1"; setMatches(null); f.requestSubmit(); }}>Sí, repetir el NIT / RUT</button>
            <button type="button" className="ghost" onClick={() => { setMatches(null); (ref.current!.closest("form")!.elements.namedItem(field) as HTMLInputElement | null)?.focus(); }}>No, lo corrijo</button>
          </div>
        </div>
      )}
    </>
  );
}
