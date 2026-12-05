"use client";
// Buttons for fingerprint / Face ID: sign in, add this device, and the one-time offer after signing in.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { browserSupportsWebAuthn, platformAuthenticatorIsAvailable, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { finishPasskeyLogin, finishPasskeyRegistration, startPasskeyLogin, startPasskeyRegistration } from "@/lib/passkey-actions";

const DEVICE_KEY = "cano-pk"; // "1" once this browser has a passkey for this site
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

/** What the browser said, in words people understand. */
function explain(e: unknown) {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "AbortError") return "Se canceló o se acabó el tiempo. Intenta de nuevo.";
  if (name === "InvalidStateError") return "Este dispositivo ya está registrado para entrar con huella o Face ID.";
  if (name === "NotSupportedError") return "Este dispositivo o navegador no tiene huella, Face ID ni bloqueo de pantalla disponible.";
  if (name === "SecurityError") return "El navegador bloqueó la solicitud. Abre la herramienta desde su dirección oficial (https).";
  return "No se pudo completar. Intenta de nuevo.";
}

const FINGER = <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 11v3a8 8 0 0 1-1.5 4.7M8 9.5a4 4 0 0 1 8 0V14c0 1.6-.3 3.1-.9 4.5M5 8a7.5 7.5 0 0 1 14 2.5V14M4.6 13.5V12M15.8 21c.5-.9.9-1.9 1.2-3M8.2 20.5A11 11 0 0 0 9 14v-2" /></svg>;

export function PasskeyLogin() {
  const [ok, setOk] = useState<boolean | null>(null);
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setOk(browserSupportsWebAuthn()); setMine(store.get(DEVICE_KEY) === "1"); }, []);
  if (!ok) return null;

  async function go() {
    setBusy(true); setErr(null);
    try {
      const start = await startPasskeyLogin();
      if (!start.ok) { setErr(start.error); return; }
      const resp = await startAuthentication({ optionsJSON: start.options });
      const done = await finishPasskeyLogin(resp);
      if (!done.ok) { setErr(done.error); return; }
      store.set(DEVICE_KEY, "1");
      window.location.href = done.to;
    } catch (e) { setErr(explain(e)); } finally { setBusy(false); }
  }

  return (
    <div className="pk-login">
      <button type="button" className={mine ? "" : "ghost"} onClick={go} disabled={busy} style={{ width: "100%" }}>
        {FINGER} {busy ? "Esperando tu huella o rostro…" : "Entrar con huella o Face ID"}
      </button>
      {err && <div className="flash error small" role="alert" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}

export function PasskeyRegister({ label = "Activar en este dispositivo", onDone }: { label?: string; onDone?: () => void }) {
  const router = useRouter();
  const [ok, setOk] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [needPw, setNeedPw] = useState(false);
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { platformAuthenticatorIsAvailable().then(setOk).catch(() => setOk(false)); }, []);

  if (ok === false) return <p className="muted small">Este navegador no ofrece huella, Face ID ni Windows Hello. Ábrelo desde tu celular (o desde la app instalada) para activarlo allí.</p>;
  if (ok === null) return null;

  async function go(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true); setErr(null);
    try {
      const start = await startPasskeyRegistration(needPw ? pw : undefined);
      if (!start.ok) { setErr(start.error); if (start.needPassword) setNeedPw(true); return; }
      const resp = await startRegistration({ optionsJSON: start.options });
      const r = await finishPasskeyRegistration(resp);
      if (!r.ok) { setErr(r.error); return; }
      store.set(DEVICE_KEY, "1");
      setDone(`Listo: ${r.name} ya puede entrar con huella o Face ID.`);
      setNeedPw(false); setPw("");
      onDone?.();
      router.refresh();
    } catch (e2) {
      if ((e2 as { name?: string })?.name === "InvalidStateError") store.set(DEVICE_KEY, "1");
      setErr(explain(e2));
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={go} className="pk-register">
      {needPw && <label>Tu contraseña<input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus autoComplete="current-password" /></label>}
      <button disabled={busy}>{FINGER} {busy ? "Sigue las instrucciones del dispositivo…" : needPw ? "Confirmar y activar" : label}</button>
      {err && <div className="flash error small" role="alert">{err}</div>}
      {done && <div className="flash ok small" role="status">{done}</div>}
    </form>
  );
}

/** Shown once, right after signing in with the password, on a phone or computer that has a fingerprint reader or Face ID. */
export function PasskeyOffer({ userId }: { userId: number }) {
  const [show, setShow] = useState(false);
  const key = `cano-pk-offer-${userId}`;
  useEffect(() => {
    if (store.get(DEVICE_KEY) === "1" || store.get(key)) return;
    platformAuthenticatorIsAvailable().then((v) => setShow(v)).catch(() => {});
  }, [key]);
  if (!show) return null;
  const close = () => { store.set(key, String(Date.now())); setShow(false); };
  return (
    <div className="pk-offer card" role="region" aria-label="Entrar con huella o Face ID">
      <div>
        <b>¿Entrar con tu huella o Face ID la próxima vez?</b>
        <p className="muted small" style={{ margin: "2px 0 0" }}>Más rápido que la contraseña y más seguro: solo funciona en este dispositivo y con tu dedo o rostro.</p>
      </div>
      <div className="pk-offer-actions">
        <PasskeyRegister label="Activar" onDone={() => { store.set(key, "done"); setTimeout(() => setShow(false), 2500); }} />
        <button type="button" className="link small" onClick={close}>Ahora no</button>
      </div>
    </div>
  );
}
