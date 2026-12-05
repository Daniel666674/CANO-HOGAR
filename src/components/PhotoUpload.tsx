"use client";
// Takes or picks a photo, shrinks it in the browser (max 1200 px, JPEG) and uploads it.
// A phone photo of 4–8 MB becomes ~150–300 KB, so the app stays fast on mobile data.
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

const MAX = 1200;

async function shrink(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("No se pudo leer la foto")); i.src = url; });
    const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); // transparent PNGs get a white background
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("No se pudo procesar la foto"))), "image/jpeg", 0.82));
  } finally { URL.revokeObjectURL(url); }
}

export function PhotoUpload({ productId, upload, left }: { productId: number; upload: (fd: FormData) => Promise<{ error?: string }>; left: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  async function onPick(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true); setError(null);
    try {
      for (const f of Array.from(files).slice(0, left)) {
        if (!f.type.startsWith("image/")) throw new Error("Ese archivo no es una foto.");
        const fd = new FormData();
        fd.set("productId", String(productId));
        fd.set("photo", await shrink(f), "foto.jpg");
        const r = await upload(fd);
        if (r.error) throw new Error(r.error);
      }
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo subir la foto."); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  }

  if (left <= 0) return <p className="muted small">Ya tiene el máximo de fotos.</p>;
  return (
    <div>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => onPick(e.target.files)} aria-label="Elegir fotos" />
      <button type="button" className="ghost sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Subiendo…" : "Agregar fotos"}</button>
      {error && <span className="scan-err" style={{ marginLeft: 8 }}>{error}</span>}
    </div>
  );
}
