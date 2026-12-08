"use client";
import { useState } from "react";

/** A link with a "Copiar" button (for sending the store link by any channel). */
export function CopyLink({ url }: { url: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy-link">
      <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Enlace" />
      <button type="button" className="btn sm ghost" onClick={async () => { try { await navigator.clipboard.writeText(url); setDone(true); setTimeout(() => setDone(false), 2000); } catch { /* old browser: the field is selectable */ } }}>{done ? "Copiado ✓" : "Copiar"}</button>
    </div>
  );
}
