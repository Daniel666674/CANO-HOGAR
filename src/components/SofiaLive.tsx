"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** Keeps the virtual office live: reloads the server data every few seconds while the tab is visible. */
export function SofiaLive({ every = 3000 }: { every?: number }) {
  const router = useRouter();
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, every);
    return () => clearInterval(t);
  }, [on, every, router]);
  return (
    <button type="button" className={"sofia-live" + (on ? " on" : "")} onClick={() => setOn(!on)} title={on ? "Pausar la actualización" : "Reanudar"}>
      <i aria-hidden /> {on ? "En vivo" : "En pausa"}
    </button>
  );
}

/** Sends with Enter (Shift+Enter = new line), like a chat. */
export function SimBox() {
  return (
    <textarea
      name="text" rows={2} required maxLength={1000} placeholder="Ej: ¿cuántas cobijas burbuja hay en Medellín?"
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
      }}
    />
  );
}
