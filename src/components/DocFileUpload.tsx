"use client";
// Uploads container documents: PDFs, Word and Excel as they are, photos shrunk in the browser (still sharp enough to read a
// document: max 2200 px). One button per document of the checklist, or one for "other files".
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

const MAX_SIDE = 2200;
const MAX_BYTES = 4_000_000;

async function shrink(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("No se pudo leer la foto")); i.src = url; });
    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("No se pudo procesar la foto"))), "image/jpeg", 0.85));
  } finally { URL.revokeObjectURL(url); }
}

export function DocFileUpload({ shipmentId, docId, label = "Subir archivo", upload }: {
  shipmentId: number; docId?: number; label?: string; upload: (fd: FormData) => Promise<{ error?: string }>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  async function onPick(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true); setError(null);
    try {
      for (const f of Array.from(files).slice(0, 10)) {
        const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
        const office = /\.(docx?|xlsx?)$/i.test(f.name);
        if (!isPdf && !office && !f.type.startsWith("image/")) throw new Error(`«${f.name}» no es PDF, foto, Word ni Excel.`);
        const keep = isPdf || office;
        const body = keep ? f : await shrink(f);
        if (body.size > MAX_BYTES) throw new Error(`«${f.name}» pesa ${(body.size / 1e6).toFixed(1)} MB; el máximo es 4 MB. Comprímelo (por ejemplo en ilovepdf.com) o mándaselo a Sofía por WhatsApp.`);
        const fd = new FormData();
        fd.set("id", String(shipmentId));
        if (docId) fd.set("doc", String(docId));
        fd.set("file", body, keep ? f.name : f.name.replace(/\.[^.]+$/, "") + ".jpg");
        const r = await upload(fd);
        if (r.error) throw new Error(r.error);
      }
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo subir el archivo."); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  }

  return (
    <span className="docfile-up">
      <input ref={input} type="file" accept="application/pdf,image/*,.doc,.docx,.xls,.xlsx" multiple hidden onChange={(e) => onPick(e.target.files)} aria-label={label} />
      <button type="button" className="ghost sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Subiendo…" : `📎 ${label}`}</button>
      {error && <span className="scan-err" style={{ marginLeft: 8 }}>{error}</span>}
    </span>
  );
}
