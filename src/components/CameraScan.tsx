"use client";
// Use the phone or tablet camera as the barcode scanner. Each code read is sent exactly like a USB scanner
// read (the "barcode" window event), so every screen that accepts the USB scanner also accepts the camera.
// If no screen takes the code, it opens the product in Escáner.
// Uses the browser's built-in BarcodeDetector when present (Android/Chrome) and ZXing otherwise (iPhone, etc.).
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"];
const REPEAT_MS = 1800; // the same code is counted again only after this pause

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx(); const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 1500; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.09); o.onended = () => ctx.close();
  } catch { /* no sound available */ }
  navigator.vibrate?.(60);
}

export function CameraScan({ label = "Cámara", className = "ghost", hint = "Sigue escaneando: cada código se agrega." }: { label?: string; className?: string; hint?: string }) {
  const [open, setOpen] = useState(false);
  const [can, setCan] = useState(false);
  useEffect(() => { setCan(!!navigator.mediaDevices?.getUserMedia); }, []);
  if (!can) return null;
  return (
    <>
      <button type="button" className={"cam-btn " + className} onClick={() => setOpen(true)} aria-label="Escanear con la cámara">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10" /></svg>
        <span>{label}</span>
      </button>
      {open && <CameraView onClose={() => setOpen(false)} hint={hint} />}
    </>
  );
}

function CameraView({ onClose, hint }: { onClose: () => void; hint: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState("Abriendo la cámara…");
  const [last, setLast] = useState<{ code: string; n: number } | null>(null);
  const [torch, setTorch] = useState<null | boolean>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  const router = useRouter();
  // The camera starts once; later re-renders of the page (each item added) must not restart it.
  const close = useRef(onClose); close.current = onClose;
  const nav = useRef(router); nav.current = router;

  useEffect(() => {
    let stopped = false, stream: MediaStream | null = null, timer: ReturnType<typeof setTimeout> | null = null;
    let zxingStop: (() => void) | null = null;
    let lastCode = "", lastAt = 0, count = 0;

    const found = (raw: string) => {
      const code = raw.trim();
      const now = Date.now();
      if (!code || (code === lastCode && now - lastAt < REPEAT_MS)) { if (code === lastCode) lastAt = now; return; }
      lastCode = code; lastAt = now; count++;
      beep(); setLast({ code, n: count });
      const ev = new CustomEvent("barcode", { detail: { code }, cancelable: true });
      if (window.dispatchEvent(ev)) { close.current(); nav.current.push(`/scan?code=${encodeURIComponent(code)}`); } // no screen took it
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        const v = video.current!; v.srcObject = stream; await v.play();
        track.current = stream.getVideoTracks()[0];
        const caps = (track.current.getCapabilities?.() ?? {}) as { torch?: boolean };
        if (caps.torch) setTorch(false);
        setStatus("Apunta al código de barras");

        const BD = (window as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
        const supported = BD?.getSupportedFormats ? await BD.getSupportedFormats().catch(() => []) : [];
        if (BD && supported.includes("ean_13")) {
          const det = new BD({ formats: FORMATS.filter((f) => supported.includes(f)) });
          const loop = async () => {
            if (stopped) return;
            try { if (v.readyState >= 2) { const r = await det.detect(v); if (r[0]) found(r[0].rawValue); } } catch { /* keep trying */ }
            timer = setTimeout(loop, 120);
          };
          loop();
        } else {
          const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([import("@zxing/browser"), import("@zxing/library")]);
          const hints = new Map();
          hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF]);
          hints.set(DecodeHintType.TRY_HARDER, true);
          const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });
          const controls = await reader.decodeFromVideoElement(v, (res) => { if (res) found(res.getText()); });
          zxingStop = () => controls.stop();
          if (stopped) zxingStop();
        }
      } catch (e) {
        const name = (e as { name?: string }).name;
        setStatus(name === "NotAllowedError" ? "Sin permiso para usar la cámara. Actívalo en los ajustes del navegador para este sitio y vuelve a intentar."
          : name === "NotFoundError" ? "No se encontró una cámara en este dispositivo." : "No se pudo abrir la cámara.");
      }
    })();

    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", onKey);
    document.body.classList.add("cam-open");
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      zxingStop?.();
      stream?.getTracks().forEach((t) => t.stop());
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("cam-open");
    };
  }, []);

  const toggleTorch = async () => {
    if (torch == null || !track.current) return;
    try { await track.current.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }); setTorch(!torch); } catch { /* not supported */ }
  };

  return (
    <div className="cam" role="dialog" aria-label="Escanear con la cámara">
      <video ref={video} playsInline muted />
      <div className="cam-frame"><span /></div>
      <div className="cam-top">
        <span>{status}</span>
        {torch != null && <button type="button" onClick={toggleTorch} aria-pressed={torch}>{torch ? "Apagar luz" : "Linterna"}</button>}
      </div>
      <div className="cam-bottom">
        {last ? <div className="cam-last">✓ {last.code}{last.n > 1 ? ` · ${last.n} leídos` : ""}</div> : <div className="cam-last muted">{hint}</div>}
        <button type="button" className="cam-done" onClick={onClose}>Listo</button>
      </div>
    </div>
  );
}
