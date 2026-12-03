"use client";
// Phone/tablet: a top bar with a menu button that slides the full sidebar in from the left.
// On desktop this renders nothing visible (hidden by CSS) and the sidebar stays fixed on the left.
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

export function MobileMenu() {
  const [open, setOpen] = useState(false);
  const path = usePathname();

  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    document.body.classList.toggle("menu-open", open);
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    // Tapping a link closes the menu, also when it points to the page already open.
    const onClick = (e: MouseEvent) => { if ((e.target as Element).closest?.(".side a")) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("click", onClick); };
  }, [open]);
  useEffect(() => () => document.body.classList.remove("menu-open"), []);

  return (
    <>
      <header className="mtop">
        <button type="button" className="mtop-btn" aria-label={open ? "Cerrar menú" : "Abrir menú"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d={open ? "M6 6l12 12M18 6 6 18" : "M4 7h16M4 12h16M4 17h16"} /></svg>
        </button>
        <a href="/" className="mtop-brand"><img src="/brand/mono.jpg" alt="" /><b>Cano Hogar</b></a>
      </header>
      <div className="mback" onClick={() => setOpen(false)} aria-hidden="true" />
    </>
  );
}
