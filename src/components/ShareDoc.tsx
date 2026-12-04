"use client";
// Send a document by WhatsApp. "WhatsApp" opens the chat with the customer (message + link to the PDF).
// On phones, "Enviar PDF" attaches the PDF file itself through the phone's share menu (pick WhatsApp there).
import { useEffect, useState } from "react";

export interface ShareVariant { label: string; url: string; message: string }

export function ShareDoc({ variants, phone, fileName, waHref }: {
  variants: ShareVariant[];
  /** Digits with country code, or null to let WhatsApp ask for the contact. */
  phone: string | null;
  fileName: string;
  /** Use this address for the WhatsApp button instead (e.g. one that records the reminder). */
  waHref?: string;
}) {
  const [i, setI] = useState(0);
  const [canFiles, setCanFiles] = useState(false);
  const [note, setNote] = useState("");
  const v = variants[i];
  useEffect(() => {
    try { setCanFiles(!!navigator.canShare?.({ files: [new File([""], "x.pdf", { type: "application/pdf" })] })); } catch { setCanFiles(false); }
  }, []);

  async function sharePdf() {
    setNote("Preparando PDF…");
    try {
      const blob = await (await fetch(v.url)).blob();
      const file = new File([blob], fileName, { type: "application/pdf" });
      await navigator.share({ files: [file], text: v.message.replace(v.url, "").trim() });
      setNote("");
    } catch (e) {
      setNote((e as Error)?.name === "AbortError" ? "" : "No se pudo compartir el archivo. Usa el botón WhatsApp.");
    }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(v.url); setNote("Enlace copiado"); } catch { setNote(v.url); }
  }

  return (
    <div className="share">
      {variants.length > 1 && (
        <div className="seg" role="radiogroup" aria-label="Versión del documento">
          {variants.map((x, k) => <button key={x.label} type="button" role="radio" aria-checked={k === i} className={k === i ? "on" : ""} onClick={() => setI(k)}>{x.label}</button>)}
        </div>
      )}
      <div className="share-btns">
        <a className="btn wa" href={waHref ?? `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(v.message)}`} target="_blank" rel="noopener noreferrer">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.3c0-.1-.2-.2-.5-.3z" /></svg>
          {phone ? "WhatsApp al cliente" : "WhatsApp"}
        </a>
        {canFiles && <button type="button" className="ghost" onClick={sharePdf}>Enviar PDF</button>}
        <a className="btn ghost" href={v.url} target="_blank" rel="noopener noreferrer">Ver PDF</a>
        <button type="button" className="ghost" onClick={copy}>Copiar enlace</button>
      </div>
      {!phone && <p className="muted small">El cliente no tiene celular registrado: WhatsApp te pedirá elegir el contacto.</p>}
      {note && <p className="muted small" role="status">{note}</p>}
    </div>
  );
}
